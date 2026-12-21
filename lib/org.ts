import { productionOwnerId, runtimeMode } from "./runtime.ts";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";
import { authenticate, authenticateAny, authMode } from "./auth.ts";
import {
  check,
  Failure,
  loadTeam,
  membership,
  type Identity,
} from "./identity.ts";
import { store } from "./store.ts";

// 组织与成员生命周期：建组织、邀请、加入、移除、角色变更。权限校验全部在服务端。
const idField = z.string().trim().min(1).max(64);
const emailField = z.string().trim().pipe(z.email().max(200));
const rolesField = z
  .array(z.enum(["admin", "tl", "dev", "review"]))
  .min(1)
  .max(4);

const orgCreate = z
  .object({
    name: z.string().trim().min(1).max(120),
    id: idField.optional(),
    roles: rolesField.optional(),
    projects: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(120),
            owner: z.string().trim().min(1).max(64),
          })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();
const inviteCreate = z
  .object({
    org: idField,
    email: emailField,
    name: z.string().trim().min(1).max(120),
    roles: rolesField,
    expires_in: z.number().int().min(60).max(2592000).optional(),
  })
  .strict();
const inviteAccept = z
  .object({ token: z.string().trim().min(16).max(256) })
  .strict();
const memberRemove = z.object({ org: idField, member: idField }).strict();
const memberRoles = z
  .object({ org: idField, member: idField, roles: rolesField })
  .strict();

// 成员管理权：TL 与 admin 均可（与前端「成员」台的 canManage 一致）。
// 早期只有 admin，导致纯 TL 账号看得见管理台、每个操作却 403
function requireMemberManager(
  db: ReturnType<typeof store>,
  member: string,
  org: string,
) {
  const row = membership(db, member, org);
  check(
    row &&
      row.status === "active" &&
      (row.roles.includes("admin") || row.roles.includes("tl")),
    403,
    "仅团队负责人或组织管理员可管理成员",
  );
}

function takenIds(db: ReturnType<typeof store>): Set<string> {
  const ids = new Set(
    (db.prepare("SELECT id FROM members").all() as { id: string }[]).map(
      (r) => r.id,
    ),
  );
  if (runtimeMode()==="local" && existsSync(".local/team.json"))
    for (const m of loadTeam().members) ids.add(m.id);
  return ids;
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base,
    n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

const slug = (text: string) =>
  text
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 64) || "member";

// Supabase 模式下未加入组织的已验证用户首次入库；已存在成员原样返回
function ensureMember(
  db: ReturnType<typeof store>,
  email: string,
  name: string,
): string {
  const found = db
    .prepare("SELECT id FROM members WHERE email=? COLLATE NOCASE")
    .get(email) as { id: string } | undefined;
  if (found) return found.id;
  const id = uniqueId(slug(email), takenIds(db));
  db.prepare("INSERT INTO members(id,name,email,token) VALUES(?,?,?,NULL)").run(
    id,
    name,
    email,
  );
  return id;
}

function createOrg(
  db: ReturnType<typeof store>,
  identity: Identity | null,
  email: string | null,
  body: unknown,
) {
  const input = orgCreate.parse(body);
  const actorId = identity
    ? identity.id
    : ensureMember(db, email!, email!); // Supabase 已验证但未加入组织的用户
  const orgId =
    input.id ?? uniqueId(slug(input.name), takenIds(db));
  check(
    !db.prepare("SELECT id FROM organizations WHERE id=?").get(orgId),
    409,
    "组织编号已存在",
  );
  if (runtimeMode()==="local" && existsSync(".local/team.json"))
    check(
      !loadTeam().orgs.some((o) => o.id === orgId),
      409,
      "组织编号已存在",
    );
  for (const project of input.projects ?? [])
    check(project.owner === actorId, 400, "建组织时项目负责人只能是本人");
  db.prepare("INSERT INTO organizations(id,name,projects) VALUES(?,?,?)").run(
    orgId,
    input.name,
    JSON.stringify(input.projects ?? []),
  );
  db.prepare(
    "INSERT INTO memberships(member,org,roles,status) VALUES(?,?,?,'active')",
  ).run(actorId, orgId, JSON.stringify(input.roles ?? ["admin"]));
  return {
    ok: true,
    org: orgId,
    name: input.name,
    roles: input.roles ?? ["admin"],
  };
}

function createInvitation(
  db: ReturnType<typeof store>,
  me: Identity,
  body: unknown,
) {
  const input = inviteCreate.parse(body);
  requireMemberManager(db, me.id, input.org);
  check(
    db.prepare("SELECT id FROM organizations WHERE id=?").get(input.org),
    404,
    "组织不存在",
  );
  if (runtimeMode() === "production") {
    check(!db.prepare(`SELECT 1 FROM members m JOIN memberships s ON s.member=m.id
      WHERE m.email=? COLLATE NOCASE AND s.org=? AND s.status='active'`).get(input.email,input.org),
      409,"该邮箱已加入团队");
  }
  const expires =
    Math.floor(Date.now() / 1000) + (input.expires_in ?? 7 * 24 * 3600);
  const invitation = randomBytes(24).toString("hex");
  db.prepare(
    "INSERT INTO invitations(token,org,email,name,roles,expires) VALUES(?,?,?,?,?,?)",
  ).run(
    invitation,
    input.org,
    input.email.toLowerCase(),
    input.name,
    JSON.stringify(input.roles),
    expires,
  );
  return {
    ok: true,
    invitation,
    org: input.org,
    email: input.email.toLowerCase(),
    roles: input.roles,
    expires,
  };
}

function acceptInvitation(
  db: ReturnType<typeof store>,
  session: { identity: Identity | null; email: string | null } | null,
  body: unknown,
) {
  const input = inviteAccept.parse(body);
  const invite = db
    .prepare("SELECT * FROM invitations WHERE token=?")
    .get(input.token) as
    | { token: string; org: string; email: string; name: string; roles: string; expires: number; status: string }
    | undefined;
  check(invite, 404, "邀请不存在");
  check(invite.status === "pending", 409, "邀请已被使用或撤销");
  check(invite.expires > Math.floor(Date.now() / 1000), 403, "邀请已过期");
  // Supabase 模式必须用已验证会话绑定邮箱；本地模式邀请令牌本身即凭据
  const inviteeEmail =
    authMode() === "supabase"
      ? (check(session?.email, 401, "请先登录后再接受邀请"),
        check(
          session!.email === invite.email.toLowerCase(),
          403,
          "邀请与当前登录账号不一致",
        ),
        session!.email!)
      : invite.email.toLowerCase();
  const roles = JSON.parse(invite.roles) as string[];
  let memberId: string;
  const existing = db
    .prepare("SELECT id,token FROM members WHERE email=? COLLATE NOCASE")
    .get(inviteeEmail) as { id: string; token: string | null } | undefined;
  let token: string | undefined;
  if (existing) {
    memberId = existing.id;
    if (runtimeMode() === "production")
      check(membership(db,memberId,invite.org)?.status !== "active",409,"已加入团队");
    if (authMode() !== "supabase" && !existing.token) {
      token = randomBytes(32).toString("hex");
      db.prepare("UPDATE members SET token=? WHERE id=?").run(token, memberId);
    }
  } else {
    memberId = uniqueId(slug(inviteeEmail), takenIds(db));
    if (authMode() === "supabase")
      db.prepare("INSERT INTO members(id,name,email) VALUES(?,?,?)").run(
        memberId,
        invite.name,
        inviteeEmail,
      );
    else {
      token = randomBytes(32).toString("hex");
      db.prepare("INSERT INTO members(id,name,email,token) VALUES(?,?,?,?)").run(
        memberId,
        invite.name,
        inviteeEmail,
        token,
      );
    }
  }
  // 曾被移出的成员凭新邀请重新加入，状态与角色以邀请为准
  db.prepare(
    "INSERT OR REPLACE INTO memberships(member,org,roles,status) VALUES(?,?,?,'active')",
  ).run(memberId, invite.org, invite.roles);
  db.prepare("UPDATE invitations SET status='accepted' WHERE token=?").run(
    invite.token,
  );
  return {
    ok: true,
    org: invite.org,
    member: memberId,
    roles,
    ...(token ? { token } : {}),
  };
}

export function dispatch(
  path: string[],
  method: string,
  token: string,
  body: unknown,
  // XT-107：会话 Cookie，透传给 authenticate（邮箱登录态）
  sessionToken = "",
) {
  check(runtimeMode()!=="production" || path[0]!=="orgs",403,"生产实例只允许启动时创建组织");
  const accepting = path[0] === "invitations" && path[1] === "accept";
  const relaxed = accepting || (path[0] === "orgs" && path.length === 1);
  // 本地模式接受邀请只凭邀请令牌本身；Supabase 模式建组织与接受邀请
  // 放宽到已验证但未加入组织的用户
  const session =
    relaxed && authMode() === "supabase" ? authenticateAny(token) : null;
  const me: Identity | null =
    accepting && authMode() !== "supabase"
      ? null
      : session
        ? session.identity
        : authenticate(token, sessionToken);
  const db = store();
  try {
    db.exec("BEGIN IMMEDIATE");
    if (path[0] === "orgs") {
      check(method === "POST" && path.length === 1, 404, "接口不存在");
      const result = createOrg(db, me, session?.email ?? null, body);
      db.exec("COMMIT");
      return result;
    }
    if (path[0] === "invitations") {
      if (method === "POST" && path.length === 1) {
        check(me, 401, "请输入有效的个人凭据");
        const result = createInvitation(db, me as Identity, body);
        db.exec("COMMIT");
        return result;
      }
      check(
        method === "POST" && path.length === 2 && path[1] === "accept",
        404,
        "接口不存在",
      );
      const result = acceptInvitation(db, session, body);
      db.exec("COMMIT");
      return result;
    }
    if (path[0] === "members") {
      check(me, 401, "请输入有效的个人凭据");
      const actor = me as Identity;
      check(
        method === "POST" &&
          path.length === 2 &&
          (path[1] === "remove" || path[1] === "roles"),
        404,
        "接口不存在",
      );
      const input =
        path[1] === "remove"
          ? memberRemove.parse(body)
          : memberRoles.parse(body);
      requireMemberManager(db, actor.id, input.org);
      check(runtimeMode() !== "production" || input.member !== productionOwnerId(),403,"不能移除或更改初始负责人权限");
      const row = membership(db, input.member, input.org);
      check(row, 404, "成员不存在");
      if (path[1] === "roles") {
        check(row.status === "active", 409, "成员已被移出组织，请先重新邀请");
        db.prepare("UPDATE memberships SET roles=? WHERE member=? AND org=?").run(
          JSON.stringify((input as z.infer<typeof memberRoles>).roles),
          input.member,
          input.org,
        );
      } else
        // 移除立即生效：所有请求都会重查成员状态，现有凭据随即失效
        db.prepare(
          "UPDATE memberships SET status='removed' WHERE member=? AND org=?",
        ).run(input.member, input.org);
      db.exec("COMMIT");
      return { ok: true, org: input.org, member: input.member };
    }
    throw new Failure(404, "接口不存在");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    try {
      if (db.isTransaction) db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
}
