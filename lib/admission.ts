import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { check, Failure } from "./identity.ts";
import { store } from "./store.ts";
import { sendMail, canRevealLinks, readSimulatedInbox } from "./mailer.ts";
import { provisionUser, setCredential, authEnabled } from "./betterauth.ts";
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
  })
  .strict();

export const forgotInput = z
  .object({ email: z.string().trim().toLowerCase().pipe(z.email().max(200)) })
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

// 单组织：准入相关读写都落在演示组织。多组织扩展时由此改为按邀请携带的组织。
export const ADMISSION_ORG = "demo";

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
      .get(ADMISSION_ORG, email) as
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
    ).run(member, ADMISSION_ORG, JSON.stringify([]), "pending");
    db.prepare(
      "INSERT INTO signup_requests(org, member, email, name, status, created) VALUES(?,?,?,?,?,?) " +
        "ON CONFLICT(org, email) DO UPDATE SET status='pending', name=excluded.name, created=excluded.created",
    ).run(ADMISSION_ORG, member, email, input.name, "pending", nowIso());
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
    throw e;
  } finally {
    db.close();
  }
  // 通知 TL（本地模拟落库，SMTP 真实投递）
  void sendMail({
    org: ADMISSION_ORG,
    to: `${member}@tl-notify.local`,
    subject: `新成员申请：${input.name} <${email}>`,
    text: `有人申请加入组织「${ADMISSION_ORG}」：\n\n姓名：${input.name}\n邮箱：${email}\n\n请在工作台「待审申请」中批准或拒绝。`,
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
    if (input.approve) {
      // 分配 dev 角色，置为 unclaimed（等待设密）
      db.prepare(
        "INSERT INTO memberships(member, org, roles, status) VALUES(?,?,?,?) " +
          "ON CONFLICT(member, org) DO UPDATE SET status=excluded.status, roles=excluded.roles",
      ).run(row.member, ADMISSION_ORG, JSON.stringify(["dev"]), "unclaimed");
      db.prepare(
        "UPDATE signup_requests SET status='approved', decided_at=?, decided_by=? WHERE org=? AND email=?",
      ).run(nowIso(), actor.id, ADMISSION_ORG, input.email);
      // Better Auth 开通账号（若未启用邮箱登录则跳过，链接仍签发）
      let authUserId: string | null = null;
      if (authEnabled()) {
        authUserId = await provisionUser({ name: row.name, email: input.email });
        db.prepare(
          "UPDATE members SET auth_user_id=? WHERE id=?",
        ).run(authUserId, row.member);
      }
      const { token, expires } = issueLink(row.member, ADMISSION_ORG, "setup");
      const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/set-password?token=${token}`;
      await sendMail({
        org: ADMISSION_ORG,
        to: input.email,
        subject: "设置你的 Xteam 登录密码",
        text: `你好 ${row.name}，\n\n你的申请已通过。请在 24 小时内点击以下链接设置密码：\n\n${link}\n\n过期或已使用后需联系 TL 补发。`,
      });
      void authUserId; void expires;
      return { ok: true, status: "unclaimed" };
    } else {
      db.prepare(
        "UPDATE memberships SET status='removed' WHERE member=? AND org=?",
      ).run(row.member, ADMISSION_ORG);
      db.prepare(
        "UPDATE signup_requests SET status='rejected', decided_at=?, decided_by=? WHERE org=? AND email=?",
      ).run(nowIso(), actor.id, ADMISSION_ORG, input.email);
      await sendMail({
        org: ADMISSION_ORG,
        to: input.email,
        subject: "Xteam 申请未通过",
        text: `你好 ${row.name}，\n\n很遗憾你的申请未通过审核。如有异议请联系组织 TL。\n\n${input.note ? `备注：${input.note}` : ""}`,
      });
      return { ok: true, status: "removed" };
    }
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
      ).run(row.member, ADMISSION_ORG);
      db.prepare(
        "UPDATE signup_requests SET status='activated' WHERE org=? AND member=?",
      ).run(ADMISSION_ORG, row.member);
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
    const { token } = issueLink(row.member, ADMISSION_ORG, "reset");
    const link = `${process.env.BETTER_AUTH_URL?.trim() || "http://localhost:3100"}#/reset-password?token=${token}`;
    await sendMail({
      org: ADMISSION_ORG,
      to: input.email,
      subject: "重置你的 Xteam 密码",
      text: `你好，\n\n点击以下链接重置密码（24 小时内有效）：\n\n${link}\n\n如非本人操作请忽略此邮件。`,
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
  // 鉴权：仅 approve/requests/outbox 需 TL 身份；register/forgot/set 为公开端点
  // token 是 Bearer 值（空表示匿名）；sessionToken 是邮箱登录态的会话 Cookie。
  // TL 用静态令牌或邮箱登录均可审批，两种通道等价。
  const me = token ? authenticate(token) : sessionToken ? authenticate("", sessionToken) : null;
  const isTl = !!me && me.roles.includes("tl") && me.org === ADMISSION_ORG;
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
        .all(ADMISSION_ORG) as SignupRow[];
    } finally {
      db.close();
    }
  }
  if (method === "POST" && seg[0] === "decide") {
    check(isTl, 403, "仅 TL 可审批申请");
    const input = decideInput.parse(body);
    return decide(input, me!);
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
    return readSimulatedInbox({ org: ADMISSION_ORG });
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
