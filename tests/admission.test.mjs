import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// XT-107 邮箱准入：申请 → TL 审批 → 一次性链接设密 → 忘记密码。
// 这些用例不需要 HTTP 服务，直接调 lib/admission 与 lib/mailer 的业务函数；
// 每个用例独立临时目录与独立 Better Auth 密钥，互不污染。
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "admission-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  const keys = Object.fromEntries(
    ["tl", "lin", "chen", "review"].map((id) => [id, randomBytes(32).toString("hex")]),
  );
  writeFileSync(".local/keys.json", JSON.stringify(keys), { mode: 0o600 });
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
  process.env.XTEAM_EMAIL_AUTH = "1";
  return { keys, dir };
}

// 每个用例必须重置 Better Auth 单例，否则会用上一个临时目录的连接
async function resetAuth() {
  const m = await import("../lib/betterauth.ts");
  m._resetAuthForTest();
}

const TL = { id: "tl", org: "demo", roles: ["tl", "admin"] };

test("申请 → 审批 → 首次设密 → 激活；重复申请与链接一次性都被拦住", async (t) => {
  sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");

  assert.deepEqual(a.register({ name: "甲", email: "A@X.com" }), {
    accepted: true,
    status: "pending",
  });
  // 邮箱规范化：大小写不同视为同一账号
  const dup = a.register({ name: "甲", email: "a@x.com" });
  assert.equal(dup.accepted, false);
  assert.equal(dup.reason, "pending");
  // 待审成员不具业务权限以外的状态、也看不到成员
  assert.equal(a.findByEmail("a@x.com")?.status, "pending");

  const decided = await a.decide({ email: "a@x.com", approve: true }, TL);
  assert.deepEqual(decided, { ok: true, status: "unclaimed" });
  assert.equal(a.findByEmail("a@x.com")?.status, "unclaimed");

  // 审批后设密邮件落本地模拟收件箱，正文含一次性链接
  const inbox = mail.readSimulatedInbox({ org: "demo" });
  const setup = inbox.find((m) => m.subject.includes("设置"));
  assert.ok(setup, "应发出设置密码邮件");
  const token = setup.body.match(/token=([a-f0-9]+)/)?.[1];
  assert.ok(token, "邮件正文应含 token");

  assert.deepEqual(
    await a.consumeLinkAndSetPassword({ token, password: "Passw0rd!2026" }),
    { ok: true, purpose: "setup", email: "a@x.com" },
  );
  assert.equal(a.findByEmail("a@x.com")?.status, "active");

  // 链接用后即焚：同一链接再设密 400
  await assert.rejects(
    () => a.consumeLinkAndSetPassword({ token, password: "Another123" }),
    (e) => e.status === 400,
  );

  // 已激活邮箱重复申请被拒
  const active = a.register({ name: "甲", email: "a@x.com" });
  assert.equal(active.accepted, false);
  assert.equal(active.reason, "active");
});

test("拒绝后标 removed 可重新申请；忘记密码不泄露账号是否存在", async (t) => {
  sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");

  a.register({ name: "乙", email: "b@x.com" });
  const rejected = await a.decide({ email: "b@x.com", approve: false }, TL);
  assert.deepEqual(rejected, { ok: true, status: "removed" });
  assert.equal(a.findByEmail("b@x.com")?.status, "removed");

  // 被拒后可重新申请，状态回到 pending
  assert.equal(a.register({ name: "乙", email: "b@x.com" }).accepted, true);
  assert.equal(a.findByEmail("b@x.com")?.status, "pending");

  // 未激活成员的忘记密码不签发链接；不存在邮箱也不泄露
  const before = mail.readSimulatedInbox({ org: "demo" }).length;
  assert.deepEqual(await a.forgotPassword({ email: "b@x.com" }), { ok: true });
  assert.deepEqual(await a.forgotPassword({ email: "nobody@x.com" }), { ok: true });
  assert.equal(
    mail.readSimulatedInbox({ org: "demo" }).length,
    before,
    "未激活或不存在邮箱不应发信",
  );
});

test("重置密码：需已激活；成功后新链接生效、旧链接失效、旧密码不可用", async (t) => {
  sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");
  const ba = await import("../lib/betterauth.ts");

  // 开通并首次设密
  a.register({ name: "丙", email: "c@x.com" });
  await a.decide({ email: "c@x.com", approve: true }, TL);
  const setup = mail.readSimulatedInbox({ org: "demo" }).find((m) => m.subject.includes("设置"));
  const setupToken = setup.body.match(/token=([a-f0-9]+)/)?.[1];
  await a.consumeLinkAndSetPassword({ token: setupToken, password: "OldPass!2026" });

  // 激活后忘记密码应发重置邮件
  await a.forgotPassword({ email: "c@x.com" });
  const reset = mail
    .readSimulatedInbox({ org: "demo" })
    .find((m) => m.subject.includes("重置"));
  assert.ok(reset, "激活成员忘记密码应发重置邮件");
  const resetToken = reset.body.match(/token=([a-f0-9]+)/)?.[1];

  // 重置为新密码
  assert.equal(
    (await a.consumeLinkAndSetPassword({ token: resetToken, password: "NewPass!2026" })).purpose,
    "reset",
  );
  // 旧密码不再可用、新密码可用（经 Better Auth 校验凭据）
  assert.equal(await ba.verifyCredential({ email: "c@x.com", password: "OldPass!2026" }), null);
  assert.ok(await ba.verifyCredential({ email: "c@x.com", password: "NewPass!2026" }));
});

test("权限与并发：非 TL 不能审批；链接只能成功消费一次", async (t) => {
  sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");

  a.register({ name: "丁", email: "d@x.com" });
  await assert.rejects(
    () => a.decide({ email: "d@x.com", approve: true }, { id: "lin", org: "demo", roles: ["dev"] }),
    (e) => e.status === 403,
  );

  await a.decide({ email: "d@x.com", approve: true }, TL);
  const setup = mail.readSimulatedInbox({ org: "demo" }).find((m) => m.subject.includes("设置"));
  const token = setup.body.match(/token=([a-f0-9]+)/)?.[1];

  // 同一链接并发提交：恰好一个成功，另一个 400
  const results = await Promise.allSettled([
    a.consumeLinkAndSetPassword({ token, password: "First!2026x" }),
    a.consumeLinkAndSetPassword({ token, password: "Second!2026x" }),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled").length;
  const failed = results.filter((r) => r.status === "rejected").length;
  assert.equal(ok, 1, "并发消费应只有一次成功");
  assert.equal(failed, 1);
});
test("待审邮件定位单次申请，仅 TL 可处理，过期申请不能误批", async (t) => {
  const { keys } = sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");
  const email = "applicant@example.org";
  const saved = process.env.XTEAM_TL_EMAIL;
  process.env.XTEAM_TL_EMAIL = "lead@example.org";
  t.after(() => {
    if (saved === undefined) delete process.env.XTEAM_TL_EMAIL;
    else process.env.XTEAM_TL_EMAIL = saved;
  });
  a.register({ name: "测试申请", email });
  const [item] = mail.readSimulatedInbox({ org: "demo" });
  assert.equal(item.recipient, "lead@example.org");
  const link = item.body.match(/#\/admission\/(\d+)\?at=(\S+)/);
  assert.ok(link);
  const requestedAt = decodeURIComponent(link[2]);
  const [entry] = await a.admissionDispatch(["requests"], "GET", keys.tl, null);
  assert.equal(entry.id, Number(link[1]));
  assert.equal(entry.created, requestedAt);
  assert.equal(entry.status, "pending");
  const decide = (key, stamp) => a.admissionDispatch(["decide"], "POST", key, {
    email, approve: false, requestedAt: stamp,
  });
  await assert.rejects(decide(keys.lin, requestedAt), {status:403});
  await assert.rejects(decide(keys.tl, "expired"), {status:409});
  assert.equal((await decide(keys.tl, requestedAt)).status, "removed");
  await assert.rejects(decide(keys.tl, requestedAt), {status:404});
});

test("公开端点容忍失效会话 Cookie：匿名申请不 401，受保护端点仍被拒", async (t) => {
  const { keys } = sandbox(t);
  await resetAuth();
  const a = await import("../lib/admission.ts");
  // 浏览器残留的过期会话 Cookie 不能让公开端点变 401（否则「没账号才能申请、
  // 申请却要登录」死循环）；受保护端点照旧拒绝失效会话
  const stale = "stale-session-0000";
  assert.deepEqual(
    await a.admissionDispatch(["register"], "POST", "", { name: "匿名甲", email: "anon@x.com" }, stale),
    { accepted: true, status: "pending" },
  );
  assert.deepEqual(
    await a.admissionDispatch(["forgot-password"], "POST", "", { email: "anon@x.com" }, stale),
    { ok: true },
  );
  // 反例：失效会话不能当 TL 看待审列表，401
  await assert.rejects(
    () => a.admissionDispatch(["requests"], "GET", "", null, stale),
    { status: 401 },
  );
  // 对照组：完全匿名（无令牌、无会话）是 403 不是 401，证明受保护端点没被放开
  await assert.rejects(
    () => a.admissionDispatch(["requests"], "GET", "", null),
    { status: 403 },
  );
});
