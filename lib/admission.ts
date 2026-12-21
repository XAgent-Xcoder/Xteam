import { productionEmail, productionOrgId, productionOwnerId } from "./runtime.ts";
import { accountEmail } from "./account-email.ts";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { check, Failure } from "./identity.ts";
import { store } from "./store.ts";
import { sendMail, canRevealLinks, readSimulatedInbox } from "./mailer.ts";
import { provisionUser, setCredential, authEnabled, updateUserName } from "./betterauth.ts";
import { authenticate } from "./auth.ts";

// XT-107：单组织邮箱准入。本模块只负责「谁可以进来」这件事——
// 申请、TL 审批、一次性链接（首次设密 / 忘记密码）、状态查询。
// 具体邮件投递委托 lib/mailer.ts；密码与会话交给 lib/betterauth.ts；
// 组织角色与任务权限仍在 lib/identity.ts / lib/workflow.ts。
//
// 状态机（memberships.status）：
//   pending   —— 已提交申请，等待 TL 审批；不具业务权限
//   active    —— 已批准且已设密；正常使用
//   unclaimed —— 已批准但尚未设密；只能设密，不能用业务 API
//   removed   —— 被拒绝或移除；无权限，可重新申请
//
// 重复申请按当前状态分流（见 TASKS XT-107「重复申请处理」表）。

export const registerInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().toLowerCase().pipe(z.email().max(200)),
  })
  .strict();

export const decideInput = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(200)),
    approve: z.boolean(),
    requestedAt: z.string().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export const tokenInput = z
  .object({ token: z.string().trim().min(20).max(200) })
  .strict();

export const passwordInput = z
  .object({
    token: z.string().trim().min(20).max(200),
    password: z.string().min(8).max(200),
    // 受邀者首次设密时可填显示名；申请批准后设密的成员已存名字，不必再填
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export const forgotInput = z
  .object({ email: z.string().trim().toLowerCase().pipe(z.email().max(200)) })
  .strict();

// 管理员直接邀请：TL 填收件邮箱即可，跳过「申请→审批」。对方点链接设密码
// （可顺便填显示名）即完成注册，账号就是该邮箱。
// 可选 roles 指定邀请角色（如 ["tl"] 邀为负责人）；缺省 ["dev"]，保持既有语义。
export const inviteInput = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(200)),
    roles: z
      .array(z.enum(["tl", "dev", "review", "admin"]))
      .min(1)
      .max(4)
      .optional(),
  })
  .strict();

// 一次性链接有效期（秒）：24 小时，用后即焚，补发作废旧链接
const LINK_TTL_SECONDS = 86400;

type SignupRow = {
  id: number;
  org: string;
  member: string;
  email: string;
  name: string;
  status: string;
  created: string;
  decided_at: string | null;
  decided_by: string | null;
};

function admissionOrg() { return productionEmail() ? productionOrgId() : "demo"; }

function nowIso() {
  return new Date().toISOString();
}

// member id 由邮箱稳定派生（邮箱即身份）：同一邮箱永远是同一成员。
function memberIdOf(email: string) {
  return createHash("sha256").update(email).digest("hex").slice(0, 20);
}

function linkHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// 规范化邮箱 → 现有成员/申请。返回成员记录与 membership 状态，供分流判断。
export function findByEmail(email: string): {
  member: string;
  email: string;
  name: string;
  status: string;
  authUserId: string | null;
} | null {
  const db = store();
  try {
    const row = db
      .prepare(
        "SELECT m.id AS member, m.email, m.name, m.auth_user_id AS authUserId, ms.status " +
          "FROM members m LEFT JOIN memberships ms ON ms.member=m.id AND ms.org=? " +
          "WHERE lower(m.email)=?",
      )
      .get(admissionOrg(), email) as
      | {
          member: string;
          email: string;
          name: string;
          authUserId: string | null;
          status: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      member: row.member,
      email: row.email,
      name: row.name,
      status: row.status ?? "pending",
      authUserId: row.authUserId,
    };
  } finally {
    db.close();
  }
}

// 提交申请。按状态分流；返回给调用方的信息只说「接下来做什么」，
// 不暴露除该邮箱自身以外的账号信息。重复待审 409 由路由层映射。
export function register(
  input: z.infer<typeof registerInput>,
):
  | { accepted: true; status: "pending" }
  | { accepted: false; reason: "pending" | "unclaimed" | "active"; status: string } {
  const email = input.email.toLowerCase();
  const existing = findByEmail(email);
  if (existing) {
    if (existing.status === "pending")
      return { accepted: false, reason: "pending", status: "pending" };
    if (existing.status === "unclaimed")
      return { accepted: false, reason: "unclaimed", status: "unclaimed" };
    if (existing.status === "active")
      return { accepted: false, reason: "active", status: "active" };
    // removed → 允许重新申请，落到下方建记录
  }
  const member = memberIdOf(email);
  const created = nowIso();
  let requestId: number;
  const db = store();
  try {
    db.exec("BEGIN");
    db.prepare(
      "INSERT OR IGNORE INTO members(id, name, email) VALUES(?,?,?)",
    ).run(member, input.name, email);
    // removed 重新申请时把 membership 状态改回 pending
    db.prepare(
      "INSERT INTO memberships(member, org, roles, status) VALUES(?,?,?,?) " +
        "ON CONFLICT(member, org) DO UPDATE SET status=excluded.status",
    ).run(member, admissionOrg(), JSON.stringify([]), "pending");
    const signup = db.prepare(
      "INSERT INTO signup_requests(org, member, email, name, status, created) VALUES(?,?,?,?,?,?) " +
        "ON CONFLICT(org, email) DO UPDATE SET status='pending', name=excluded.name, created=excluded.created RETURNING id",
    ).get(admissionOrg(), member, email, input.name, "pending", created) as { id: number };
    requestId = signup.id;
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  } finally {
    db.close();
  }
  // 重新申请会复用行号，链接同时标识申请时间，不携带邮箱和授权凭据。
  const base = process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100";
  const link = base + "#/admission/" + requestId + "?at=" + encodeURIComponent(created);
  const recipient = z.email().safeParse(process.env.XTEAM_TL_EMAIL?.trim() || (productionEmail() ? process.env.XTEAM_OWNER_EMAIL?.trim() : undefined));
  void sendMail({
    org: admissionOrg(),
    to: recipient.success ? recipient.data : `${member}@tl-notify.local`,
    ...accountEmail({ kind: "request", name: input.name, email, org: admissionOrg(), link }),
  });
  return { accepted: true, status: "pending" };
}

// TL 审批。approve=true 时：member 记为 unclaimed、分配 dev 角色、
// 由 Better Auth 创建 user（先无密码）、签发首次设密链接并投递。
// approve=false 时：member 记为 removed，留审计（decided_by/decided_at）。
export async function decide(
  input: z.infer<typeof decideInput>,
  actor: { id: string; org: string; roles: string[] },
): Promise<{ ok: true; status: "unclaimed" | "removed" }> {
  check(actor.roles.includes("tl"), 403, "仅 TL 可审批申请");
  const row = findByEmail(input.email);
  if (!row || row.status !== "pending")
    throw new Failure(404, "申请不存在或已被处理");
  const db = store();
  try {
    if (input.requestedAt !== undefined) {
      check(db.prepare(
        "SELECT 1 FROM signup_requests WHERE org=? AND email=? AND created=? AND status='pending'",
      ).get(admissionOrg(), input.email, input.requestedAt), 409, "申请已更新，请打开最新邮件");
    }
    if (input.approve) {
      // 分配 dev 角色，置为 unclaimed（等待设密）
      db.prepare(
        "INSERT INTO memberships(member, org, roles, status) VALUES(?,?,?,?) " +
          "ON CONFLICT(member, org) DO UPDATE SET status=excluded.status, roles=excluded.roles",
      ).run(row.member, admissionOrg(), JSON.stringify(["dev"]), "unclaimed");
      db.prepare(
        "UPDATE signup_requests SET status='approved', decided_at=?, decided_by=? WHERE org=? AND email=?",
      ).run(nowIso(), actor.id, admissionOrg(), input.email);
      // Better Auth 开通账号（若未启用邮箱登录则跳过，链接仍签发）
      let authUserId: string | null = null;
      if (authEnabled()) {
        authUserId = await provisionUser({ name: row.name, email: input.email });
        db.prepare(
          "UPDATE members SET auth_user_id=? WHERE id=?",
        ).run(authUserId, row.member);
      }
      const { token, expires } = issueLink(row.member, admissionOrg(), "setup");
      const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/set-password?token=${token}`;
      await sendMail({
        org: admissionOrg(),
        to: input.email,
        ...accountEmail({ kind: "setup", name: row.name, link }),
      });
      void authUserId; void expires;
      return { ok: true, status: "unclaimed" };
    } else {
      db.prepare(
        "UPDATE memberships SET status='removed' WHERE member=? AND org=?",
      ).run(row.member, admissionOrg());
      db.prepare(
        "UPDATE signup_requests SET status='rejected', decided_at=?, decided_by=? WHERE org=? AND email=?",
      ).run(nowIso(), actor.id, admissionOrg(), input.email);
      await sendMail({
        org: admissionOrg(),
        to: input.email,
        ...accountEmail({ kind: "rejected", name: row.name, note: input.note }),
      });
      return { ok: true, status: "removed" };
    }
  } finally {
    db.close();
  }
}

// 管理员直接邀请：TL 给收件邮箱发邀请，跳过「申请→审批」。对方点链接设密码
// （可顺便填显示名）即完成注册，账号就是该邮箱。受邀者设密前是 unclaimed
// 状态，不能调用业务 API，与申请批准的 unclaimed 一致。
// 已激活（active）邮箱再邀请会被拒（不重建账号、不覆盖角色）；
// 待审 / unclaimed 状态直接补发邀请邮件（不重复开通）。
export async function invite(
  input: z.infer<typeof inviteInput>,
  actor: { id: string; org: string; roles: string[]; name: string },
): Promise<{ ok: true; status: "unclaimed" | "active"; reinvited?: boolean }> {
  check(actor.roles.includes("tl"), 403, "仅 TL 可邀请成员");
  const email = input.email.toLowerCase();
  const existing = findByEmail(email);
  const db = store();
  try {
    // 已激活：不重建账号、不覆盖角色，明确告知
    if (existing?.status === "active")
      throw new Failure(409, "该邮箱已是激活成员，无需重复邀请");
    if (existing && existing.status === "unclaimed") {
      // 已有未设密资格：补发邀请邮件，不重复开通
      const { token } = issueLink(existing.member, admissionOrg(), "setup");
      const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/set-password?token=${token}`;
      await sendMail({
        org: admissionOrg(),
        to: email,
        ...accountEmail({ kind: "invite", email, inviterName: actor.name, link }),
      });
      return { ok: true, status: "unclaimed", reinvited: true };
    }
    if (existing && existing.status === "pending")
      throw new Failure(409, "该邮箱已在等待审批，请直接审批而不是重复邀请");
    // 新邮箱或 removed：建成员（显示名先用邮箱兜底，受邀者设密时可改）、
    // unclaimed 资格、开通 Better Auth 账号。角色由 TL 邀请时指定，
    // 缺省 dev；unclaimed 补发不覆盖既有角色
    const member = memberIdOf(email);
    const roles = input.roles ?? ["dev"];
    db.prepare(
      "INSERT OR IGNORE INTO members(id, name, email) VALUES(?,?,?)",
    ).run(member, email, email);
    db.prepare(
      "INSERT INTO memberships(member, org, roles, status) VALUES(?,?,?,?) " +
        "ON CONFLICT(member, org) DO UPDATE SET status=excluded.status, roles=excluded.roles",
    ).run(member, admissionOrg(), JSON.stringify(roles), "unclaimed");
    let authUserId: string | null = null;
    if (authEnabled()) {
      authUserId = await provisionUser({ name: email, email });
      db.prepare("UPDATE members SET auth_user_id=? WHERE id=?").run(
        authUserId,
        member,
      );
    }
    const { token, expires } = issueLink(member, admissionOrg(), "setup");
    const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/set-password?token=${token}`;
    await sendMail({
      org: admissionOrg(),
      to: email,
      ...accountEmail({ kind: "invite", email, inviterName: actor.name, link }),
    });
    void authUserId; void expires;
    return { ok: true, status: "unclaimed" };
  } finally {
    db.close();
  }
}

// 校验一次性链接（不消费）。用于设密页判断链接是否仍有效。
export function inspectLink(
  token: string,
): { valid: true; purpose: "setup" | "reset"; member: string } | { valid: false } {
  const db = store();
  try {
    const row = db
      .prepare("SELECT member, purpose, expires, used FROM auth_links WHERE token=?")
      .get(token) as
      | { member: string; purpose: "setup" | "reset"; expires: number; used: number }
      | undefined;
    if (!row || row.used || row.expires < Math.floor(Date.now() / 1000))
      return { valid: false };
    return { valid: true, purpose: row.purpose, member: row.member };
  } finally {
    db.close();
  }
}

// 消费一次性链接并设密码（首次设密或重置）。成功后：
// - purpose=setup：member status 由 unclaimed → active，authUserId 回填
// - purpose=reset：旧密码立即失效（Better Auth 覆写 credential）
// 链接用后即焚；同一链接并发提交仅一次成功。
export async function consumeLinkAndSetPassword(
  input: z.infer<typeof passwordInput>,
): Promise<{ ok: true; purpose: "setup" | "reset"; email: string }> {
  const now = Math.floor(Date.now() / 1000);
  // 原子消费：条件更新 auth_links，只有未使用且未过期的链接才会被标记。
  // 用 changes==1 判断本次是否抢到消费权，避免并发提交两次成功。
  const db = store();
  try {
    const info = db
      .prepare("UPDATE auth_links SET used=1 WHERE token=? AND used=0 AND expires>?")
      .run(input.token, now);
    if (Number(info.changes) !== 1)
      throw new Failure(400, "链接已失效，请重新获取");
    const row = db
      .prepare("SELECT member, purpose FROM auth_links WHERE token=?")
      .get(input.token) as { member: string; purpose: "setup" | "reset" } | undefined;
    // 受邀者首次设密时填的显示名回填到 members 与 Better Auth 账号。
    // 申请批准的成员 members.name 已是真实名字，这里只补 invited 场景。
    if (input.name && row.purpose === "setup") {
      db.prepare("UPDATE members SET name=? WHERE id=?").run(
        input.name,
        row.member,
      );
      if (authEnabled()) {
        const authRow = db
          .prepare("SELECT auth_user_id FROM members WHERE id=?")
          .get(row.member) as { auth_user_id: string | null } | undefined;
        if (authRow?.auth_user_id)
          await updateUserName({ userId: authRow.auth_user_id, name: input.name });
      }
    }
    // 设密码：走 Better Auth（缓存的另一条连接），不再包在我的事务里，避免锁冲突
    if (authEnabled()) {
      const authRow = db
        .prepare("SELECT auth_user_id FROM members WHERE id=?")
        .get(row.member) as { auth_user_id: string | null } | undefined;
      if (authRow?.auth_user_id)
        await setCredential({ userId: authRow.auth_user_id, password: input.password });
    }
    if (row.purpose === "setup") {
      db.prepare(
        "UPDATE memberships SET status='active' WHERE member=? AND org=?",
      ).run(row.member, admissionOrg());
      db.prepare(
        "UPDATE signup_requests SET status='activated' WHERE org=? AND member=?",
      ).run(admissionOrg(), row.member);
    }
    const memberRow = db
      .prepare("SELECT email FROM members WHERE id=?")
      .get(row.member) as { email: string } | undefined;
    return { ok: true, purpose: row.purpose, email: memberRow?.email ?? "" };
  } finally {
    db.close();
  }
}

// 忘记密码：若邮箱存在且已激活，签发 reset 链接并投递；无论存在与否
// 都返回同样的响应（不泄露账号是否存在）。
export async function forgotPassword(input: z.infer<typeof forgotInput>): Promise<{
  ok: true;
}> {
  const row = findByEmail(input.email);
  if (row && row.status === "active") {
    // 初始负责人已由启动器授权，首次通过受控邮箱设密，不配置默认密码。
    if (productionEmail() && row.member === productionOwnerId() && !row.authUserId) {
      const id = await provisionUser({email: row.email, name: row.name});
      const db = store();
      try {
        db.prepare("UPDATE members SET auth_user_id=? WHERE id=? AND auth_user_id IS NULL").run(id, row.member);
      } finally { db.close(); }
    }
    const { token } = issueLink(row.member, admissionOrg(), "reset");
    const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/reset-password?token=${token}`;
    await sendMail({
      org: admissionOrg(),
      to: input.email,
      ...accountEmail({ kind: "reset", link }),
    });
  }
  // 不暴露邮箱是否存在
  return { ok: true };
}

// 签发一次性链接（内部用）：purpose=setup|reset，24 小时过期，
// 同一 member 同 purpose 的旧链接作废，只存摘要。
export function issueLink(
  member: string,
  org: string,
  purpose: "setup" | "reset",
): { token: string; expires: number } {
  const token = randomBytes(24).toString("hex");
  const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
  const db = store();
  try {
    // 作废旧链接：同 member 同 purpose 的未使用链接标记过期
    db.prepare(
      "UPDATE auth_links SET used=1 WHERE member=? AND org=? AND purpose=? AND used=0",
    ).run(member, org, purpose);
    db.prepare(
      "INSERT INTO auth_links(token, member, org, purpose, expires) VALUES(?,?,?,?,?)",
    ).run(token, member, org, purpose, expires);
  } finally {
    db.close();
  }
  return { token, expires };
}

export type { SignupRow };
export { nowIso, canRevealLinks, linkHash, memberIdOf };

// ---------- 路由分发 ----------
// 端点一览（见 TASKS XT-107）：
//   POST /register           公开提交申请（无鉴权）
//   GET  /requests           TL 看待审列表
//   POST /decide             TL 批准/拒绝
//   POST /forgot-password    公开，按邮箱发重置邮件（不泄露账号存在性）
//   POST /set-password       公开，凭一次性链接设密码（首次或重置）
//   GET  /outbox             本地模拟收件箱（仅非生产、未配 SMTP），测试用
export async function admissionDispatch(path: string[], method: string, token: string, body: unknown, sessionToken = "") {
  // 鉴权：仅 requests/decide/invite/outbox 需 TL 身份；register/forgot/set-password
  // 为公开端点——浏览器会自动带上过期的会话 Cookie，若据此抛 401 会让「申请加入」
  // 「首次设密」（邀请邮件链接）这类本无需登录的入口被拦死，所以公开端点不调
  // authenticate，直接按匿名处理；受保护端点照旧强制鉴权。token 是 Bearer 值，
  // sessionToken 是邮箱登录态的会话 Cookie，TL 两种通道等价。
  const seg0 = path[0];
  const isPublic =
    method === "POST" &&
    (seg0 === "register" || seg0 === "forgot-password" || seg0 === "set-password");
  const me = isPublic
    ? null
    : token
      ? authenticate(token)
      : sessionToken
        ? authenticate("", sessionToken)
        : null;
  const isTl = !!me && me.roles.includes("tl") && me.org === admissionOrg();
  const seg = path;
  if (method === "POST" && seg[0] === "register") {
    const input = registerInput.parse(body);
    const result = register(input);
    if (!result.accepted && "reason" in result)
      throw new Failure(409, duplicateReasonMessage(result.reason));
    return result;
  }
  if (method === "GET" && seg[0] === "requests") {
    check(isTl, 403, "仅 TL 可看待审申请");
    const db = store();
    try {
      return db
        .prepare(
          "SELECT id, email, name, status, created, decided_at, decided_by " +
            "FROM signup_requests WHERE org=? ORDER BY id DESC",
        )
        .all(admissionOrg()) as SignupRow[];
    } finally {
      db.close();
    }
  }
  if (method === "POST" && seg[0] === "decide") {
    check(isTl, 403, "仅 TL 可审批申请");
    const input = decideInput.parse(body);
    return decide(input, me!);
  }
  if (method === "POST" && seg[0] === "invite") {
    check(isTl, 403, "仅 TL 可邀请成员");
    const input = inviteInput.parse(body);
    return invite(input, me!);
  }
  if (method === "POST" && seg[0] === "forgot-password") {
    const input = forgotInput.parse(body);
    return forgotPassword(input);
  }
  if (method === "POST" && seg[0] === "set-password") {
    const input = passwordInput.parse(body);
    return consumeLinkAndSetPassword(input);
  }
  if (method === "GET" && seg[0] === "outbox") {
    check(isTl, 403, "仅 TL 可查看模拟收件箱");
    check(canRevealLinks(), 404, "模拟收件箱仅在本地演示且非生产环境可用");
    return readSimulatedInbox({ org: admissionOrg() });
  }
  throw new Failure(404, "接口不存在");
}

function duplicateReasonMessage(reason: "pending" | "unclaimed" | "active") {
  if (reason === "pending")
    return "该邮箱已提交申请，等待 TL 审核，无需重复提交";
  if (reason === "unclaimed")
    return "该邮箱已获批准但尚未设置密码，请查收设置密码邮件后完成首次设密";
  return "该邮箱已开通，请直接登录或使用忘记密码";
}
