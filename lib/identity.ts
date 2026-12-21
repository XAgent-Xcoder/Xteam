import { join } from "node:path";
import { dataDir, productionEmail, runtimeMode } from "./runtime.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { store } from "./store.ts";

export class Failure extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function check(
  ok: unknown,
  status = 403,
  message = "无权执行此操作",
): asserts ok {
  if (!ok) throw new Failure(status, message);
}

const demoUsers = [
  { id: "tl", name: "团队负责人", role: "tl" },
  { id: "lin", name: "林青", role: "dev" },
  { id: "chen", name: "陈宇", role: "dev" },
  { id: "review", name: "独立审核", role: "review" },
];
const demoProjects = [
  { name: "移动端", owner: "lin" },
  { name: "服务端", owner: "chen" },
];
const demoOrg = "demo";

const idField = z.string().trim().min(1).max(64);
const memberSchema = z
  .object({
    id: idField,
    name: z.string().trim().min(1).max(120),
    role: z.enum(["tl", "dev", "review"]),
    org: idField,
    token: z.string().trim().min(16).max(256),
    email: z.string().trim().pipe(z.email().max(200)).optional(),
  })
  .strict();
const orgSchema = z
  .object({
    id: idField,
    name: z.string().trim().min(1).max(120),
    projects: z
      .array(
        z
          .object({ name: z.string().trim().min(1).max(120), owner: idField })
          .strict(),
      )
      .max(100),
  })
  .strict();
const teamSchema = z
  .object({
    orgs: z.array(orgSchema).min(1).max(50),
    members: z.array(memberSchema).min(1).max(200),
  })
  .strict();

type Member = z.infer<typeof memberSchema>;
type Team = z.infer<typeof teamSchema>;

export type Identity = {
  id: string;
  name: string;
  role: string;
  roles: string[];
  org: string;
  orgName: string;
  teamMode: boolean;
  users: { id: string; name: string; role: string; roles: string[] }[];
  projects: { name: string; owner: string }[];
};

// 展示用主角色：业务角色优先于管理角色
export function primaryRole(roles: string[]): string {
  return ["tl", "dev", "review", "admin"].find((r) => roles.includes(r)) ?? roles[0];
}

type MembershipRow = { member: string; org: string; roles: string; status: string };
export function membership(
  db: ReturnType<typeof store>,
  member: string,
  org: string,
): { roles: string[]; status: string } | undefined {
  const row = db
    .prepare("SELECT roles,status FROM memberships WHERE member=? AND org=?")
    .get(member, org) as MembershipRow | undefined;
  return row ? { roles: JSON.parse(row.roles), status: row.status } : undefined;
}

// 本组织全部有效成员：team.json 静态成员与邀请加入的库内成员合并
function usersOf(db: ReturnType<typeof store>, org: string, staticUsers: { id: string; name: string; role: string }[]): Identity["users"] {
  const rows = db
    .prepare(
      "SELECT m.id,m.name,ms.roles FROM members m JOIN memberships ms ON ms.member=m.id WHERE ms.org=? AND ms.status='active'",
    )
    .all(org) as { id: string; name: string; roles: string }[];
  const users = new Map<string, Identity["users"][number]>();
  for (const u of staticUsers) {
    const row = membership(db, u.id, org);
    if (row?.status === "removed") continue;
    const roles = row?.roles ?? [u.role];
    users.set(u.id, { id: u.id, name: u.name, role: primaryRole(roles), roles });
  }
  for (const r of rows)
    if (!users.has(r.id)) {
      const roles = JSON.parse(r.roles);
      users.set(r.id, { id: r.id, name: r.name, role: primaryRole(roles), roles });
    }
  return [...users.values()];
}

export function loadTeam() {
  try {
    return teamSchema.parse(
      JSON.parse(readFileSync(".local/team.json", "utf8")),
    );
  } catch (error) {
    console.error(error);
    throw new Failure(500, "团队身份配置无效，请检查 .local/team.json");
  }
}

function identityOf(team: Team, me: Member, db: ReturnType<typeof store>): Identity {
  const org = team.orgs.find((o) => o.id === me.org);
  check(org, 500, "团队身份配置无效：成员 " + me.id + " 的组织不存在");
  const row = membership(db, me.id, me.org);
  check(row?.status !== "removed", 403, "你已被移出组织，凭据失效");
  const roles = row?.roles ?? [me.role];
  return {
    id: me.id,
    name: me.name,
    role: primaryRole(roles),
    roles,
    org: me.org,
    orgName: org.name,
    teamMode: true,
    users: usersOf(db, me.org, team.members.filter((u) => u.org === me.org)),
    projects: org.projects,
  };
}

function validatedTeam() {
  const team = loadTeam();
  check(
    new Set(team.members.map((m) => m.id)).size === team.members.length,
    500,
    "团队身份配置无效：成员编号重复",
  );
  check(
    new Set(team.orgs.map((o) => o.id)).size === team.orgs.length,
    500,
    "团队身份配置无效：组织编号重复",
  );
  for (const org of team.orgs)
    for (const project of org.projects)
      check(
        team.members.some(
          (m) => m.id === project.owner && m.org === org.id,
        ),
        500,
        "团队身份配置无效：项目 " + org.id + "/" + project.name + " 负责人无效",
      );
  return team;
}

// 首次使用时把 team.json 导入本地组织库：只补缺，不覆盖库内的移除与角色变更
export function importTeam(db: ReturnType<typeof store>, team: Team) {
  const addOrg = db.prepare(
    "INSERT OR IGNORE INTO organizations(id,name,projects) VALUES(?,?,?)",
  );
  const addMember = db.prepare(
    "INSERT OR IGNORE INTO members(id,name,email) VALUES(?,?,?)",
  );
  const addMembership = db.prepare(
    "INSERT OR IGNORE INTO memberships(member,org,roles) VALUES(?,?,?)",
  );
  for (const o of team.orgs)
    addOrg.run(o.id, o.name, JSON.stringify(o.projects));
  for (const m of team.members) {
    addMember.run(m.id, m.name, m.email ?? null);
    // 团队配置中的 TL 同时承担成员管理（admin），可经角色变更分离
    addMembership.run(
      m.id,
      m.org,
      JSON.stringify(m.role === "tl" ? ["tl", "admin"] : [m.role]),
    );
  }
}

function teamIdentity(token: string): Identity | undefined {
  const team = validatedTeam();
  const me = team.members.find((m) => token && m.token === token);
  if (!me) return undefined;
  const db = store();
  try {
    db.exec("BEGIN");
    importTeam(db, team);
    const identity = identityOf(team, me, db);
    db.exec("COMMIT");
    return identity;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

// XT-107：Better Auth 会话 Cookie → 成员身份。
// Bearer 令牌未命中个人令牌后，再当作会话 token 查 session 表：
//   session.token → session.userId → members.auth_user_id → member 行
// 成员必须已激活（status='active'），unclaimed（已批准未设密）不可进工作台。
// 仅当 Better Auth 表存在时才查（老库没跑过迁移，避免 no such table）。
export function sessionIdentity(sessionToken: string): Identity | undefined {
  if ((runtimeMode() !== "local" && !productionEmail()) || !sessionToken || !existsSync(join(dataDir(),"workflow.db"))) return undefined;
  // Cookie 值是「原始会话 token + 点 + 签名」，库内只存原始 token。
  // 取第一个点之前的部分，并做 URL 解码（签名里的特殊字符被编码过）。
  const raw = decodeURIComponent(sessionToken.split(".")[0]);
  const db = store();
  try {
    const hasSessionTable = !!(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='session'",
        )
        .get() as { name: string } | undefined
    );
    if (!hasSessionTable) return undefined;
    const row = db
      .prepare(
        "SELECT m.id AS member, m.name, ms.org, ms.roles, ms.status " +
          "FROM session s " +
          "JOIN members m ON m.auth_user_id = s.userId " +
          "JOIN memberships ms ON ms.member = m.id " +
          "WHERE s.token = ? AND s.expiresAt > ?",
      )
      .get(raw, new Date().toISOString()) as
      | { member: string; name: string; org: string; roles: string; status: string }
      | undefined;
    if (!row) return undefined;
    if (row.status !== "active") return undefined;
    const me = db
      .prepare("SELECT id, name FROM members WHERE id = ?")
      .get(row.member) as { id: string; name: string } | undefined;
    if (!me) return undefined;
    // 演示模式的 organizations/demo 行由 seedDemo 在首次请求时建立，
    // 会话登录可能先于任何静态令牌请求到达，这里补 seed 保证 org 数据存在
    if (!productionEmail()) seedDemo(db);
    const orgRow = db
      .prepare("SELECT id, name, projects FROM organizations WHERE id = ?")
      .get(row.org) as
      | { id: string; name: string; projects: string }
      | undefined;
    if (!orgRow) return undefined;
    const roles: string[] = JSON.parse(row.roles);
    return {
      id: me.id,
      name: me.name,
      role: primaryRole(roles),
      roles,
      org: orgRow.id,
      orgName: orgRow.name,
      teamMode: productionEmail() || orgRow.id !== demoOrg,
      users: usersOf(db, orgRow.id, []),
      projects: JSON.parse(orgRow.projects),
    };
  } finally {
    db.close();
  }
}

// 演示身份映射到本地组织库：可经成员管理接口调整角色与移除，行为与演示模式保持兼容
function seedDemo(db: ReturnType<typeof store>) {
  db.prepare("INSERT OR IGNORE INTO organizations(id,name,projects) VALUES(?,?,?)")
    .run(demoOrg, "本地演示", JSON.stringify(demoProjects));
  const addMember = db.prepare("INSERT OR IGNORE INTO members(id,name) VALUES(?,?)");
  const addMembership = db.prepare(
    "INSERT OR IGNORE INTO memberships(member,org,roles) VALUES(?,?,?)",
  );
  const roles: Record<string, string[]> = {
    tl: ["tl", "admin"],
    lin: ["dev"],
    chen: ["dev"],
    review: ["review"],
  };
  for (const u of demoUsers) {
    addMember.run(u.id, u.name);
    addMembership.run(u.id, demoOrg, JSON.stringify(roles[u.id] ?? [u.role]));
  }
}

function demoIdentity(token: string): Identity | undefined {
  if (!existsSync(join(dataDir(),"keys.json")))
    throw new Failure(401, "缺少身份配置，请先运行 pnpm run init");
  let keys: Record<string, string>;
  try {
    keys = JSON.parse(readFileSync(join(dataDir(),"keys.json"), "utf8"));
  } catch (error) {
    console.error(error);
    throw new Failure(500, "身份配置无效，请检查 .local/keys.json");
  }
  const me = demoUsers.find((u) => token && keys[u.id] === token);
  if (!me) return undefined;
  const db = store();
  try {
    db.exec("BEGIN");
    seedDemo(db);
    const row = membership(db, me.id, demoOrg);
    check(row?.status !== "removed", 403, "你已被移出组织，凭据失效");
    const roles = row?.roles ?? [me.role];
    const org = db
      .prepare("SELECT name,projects FROM organizations WHERE id=?")
      .get(demoOrg) as { name: string; projects: string };
    const identity: Identity = {
      id: me.id,
      name: me.name,
      role: primaryRole(roles),
      roles,
      org: demoOrg,
      orgName: org.name,
      teamMode: false,
      users: usersOf(db, demoOrg, demoUsers),
      projects: JSON.parse(org.projects),
    };
    db.exec("COMMIT");
    return identity;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

// 邀请加入的成员：凭据与组织归属全部落在数据库，每次请求重查成员状态
function dbIdentityBy(byEmail: string | undefined, token: string): Identity | undefined {
  if (!byEmail && !token) return undefined;
  const db = store();
  try {
    const row = byEmail
      ? (db
          .prepare("SELECT id,name FROM members WHERE email=? COLLATE NOCASE")
          .get(byEmail) as { id: string; name: string } | undefined)
      : (db
          .prepare("SELECT id,name FROM members WHERE token=?")
          .get(token) as { id: string; name: string } | undefined);
    if (!row) return undefined;
    const rows = db
      .prepare(
        "SELECT org,roles FROM memberships WHERE member=? AND status='active'",
      )
      .all(row.id) as { org: string; roles: string }[];
    if (rows.length === 0) throw new Failure(403, "你已被移出组织，凭据失效");
    check(rows.length === 1, 409, "同一凭据属于多个组织，暂不支持切换");
    const orgRow = db
      .prepare("SELECT id,name,projects FROM organizations WHERE id=?")
      .get(rows[0].org) as { id: string; name: string; projects: string } | undefined;
    check(orgRow, 500, "组织配置缺失：" + rows[0].org);
    const roles = JSON.parse(rows[0].roles);
    return {
      id: row.id,
      name: row.name,
      role: primaryRole(roles),
      roles,
      org: orgRow.id,
      orgName: orgRow.name,
      // 演示组织保持单机模式语义（全部任务可见），其他组织按归属过滤
      teamMode: orgRow.id !== demoOrg,
      users: usersOf(db, orgRow.id, []),
      projects: JSON.parse(orgRow.projects),
    };
  } finally {
    db.close();
  }
}

// Supabase 会话验证通过后按邮箱映射到组织成员；未匹配即未加入组织。
export function resolveMember(email: string): Identity {
  const key = email.trim().toLowerCase();
  if (runtimeMode()==="local" && existsSync(".local/team.json")) {
    const team = validatedTeam();
    const me = key
      ? team.members.find((m) => (m.email ?? "").toLowerCase() === key)
      : undefined;
    if (me) {
      const db = store();
      try {
        db.exec("BEGIN");
        importTeam(db, team);
        const identity = identityOf(team, me, db);
        db.exec("COMMIT");
        return identity;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        db.close();
      }
    }
  }
  const identity = dbIdentityBy(key || undefined, undefined);
  if (!identity) throw new Failure(403, "尚未加入组织，请联系管理员邀请");
  return identity;
}

export function resolve(token: string): Identity {
  check(runtimeMode()!=="production",401,"生产环境不接受本地凭据");
  if (runtimeMode()==="local" && existsSync(".local/team.json")) {
    const identity = teamIdentity(token);
    if (identity) return identity;
  } else {
    const identity = demoIdentity(token);
    if (identity) return identity;
  }
  const identity = dbIdentityBy(undefined, token);
  if (identity) return identity;
  throw new Failure(401, "请输入有效的个人凭据");
}

// 个人令牌映射：按摘要匹配 personal_tokens，命中后校验未撤销、未过期，
// 再重查该成员在签发组织的 membership 当前角色与状态。令牌不含角色声明。
// 数据库文件不存在时直接跳过，保持"缺少身份配置返回 401"的回退语义。
export function tokenIdentity(token: string): Identity | undefined {
  if (!token || !existsSync(join(dataDir(),"workflow.db"))) return undefined;
  const hash = createHash("sha256").update(token).digest("hex");
  const db = store();
  try {
    const row = db
      .prepare("SELECT member,org FROM personal_tokens WHERE hash=?")
      .get(hash) as { member: string; org: string } | undefined;
    if (!row) return undefined;
    const now = Math.floor(Date.now() / 1000);
    const valid = db
      .prepare(
        "SELECT id FROM personal_tokens WHERE hash=? AND revoked=0 AND expires>?",
      )
      .get(hash, now);
    if (!valid) throw new Failure(401, "个人令牌已撤销或已过期，请重新签发");
    const ms = membership(db, row.member, row.org);
    if (!ms || ms.status !== "active")
      throw new Failure(403, "你已被移出组织，凭据失效");
    const me = db
      .prepare("SELECT id,name FROM members WHERE id=?")
      .get(row.member) as { id: string; name: string } | undefined;
    check(me, 500, "成员记录缺失：" + row.member);
    const orgRow = db
      .prepare("SELECT id,name,projects FROM organizations WHERE id=?")
      .get(row.org) as
      | { id: string; name: string; projects: string }
      | undefined;
    check(orgRow, 500, "组织配置缺失：" + row.org);
    return {
      id: me.id,
      name: me.name,
      role: primaryRole(ms.roles),
      roles: ms.roles,
      org: orgRow.id,
      orgName: orgRow.name,
      teamMode: runtimeMode() === "production" || orgRow.id !== demoOrg,
      users: usersOf(db, orgRow.id, []),
      projects: JSON.parse(orgRow.projects),
    };
  } finally {
    db.close();
  }
}
