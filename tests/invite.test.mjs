import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "invite-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  writeFileSync(
    ".local/keys.json",
    JSON.stringify(Object.fromEntries(["tl","lin","chen","review"].map((id) => [id, randomBytes(32).toString("hex")]))),
    { mode: 0o600 },
  );
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex");
  process.env.XTEAM_EMAIL_AUTH = "1";
}
async function resetAuth() {
  const m = await import("../lib/betterauth.ts");
  m._resetAuthForTest();
}
const TL = { id: "tl", org: "demo", roles: ["tl", "admin"], name: "团队负责人" };

test("邀请 → 受邀者设密（含显示名）→ 激活 → 邮箱密码登录；账号即收件邮箱", async (t) => {
  sandbox(t);
  await resetAuth();
  const ad = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");
  const ba = await import("../lib/betterauth.ts");

  const inv = await ad.invite({ email: "Invitee@X.com" }, TL);
  assert.deepEqual(inv, { ok: true, status: "unclaimed" });
  assert.equal(ad.findByEmail("invitee@x.com")?.status, "unclaimed");

  const inbox = mail.readSimulatedInbox({ org: "demo" });
  const inviteMail = inbox.find((m) => m.subject.includes("邀请"));
  assert.ok(inviteMail, "应发出邀请邮件");
  assert.match(inviteMail.subject, /邀请/);
  const token = inviteMail.body.split("token=")[1].split("\n")[0].trim();

  const r = await ad.consumeLinkAndSetPassword({ token, password: "Passw0rd!2026", name: "受邀者甲" });
  assert.equal(r.purpose, "setup");
  assert.equal(ad.findByEmail("invitee@x.com")?.status, "active");
  assert.equal(ad.findByEmail("invitee@x.com")?.name, "受邀者甲");

  const uid = await ba.verifyCredential({ email: "invitee@x.com", password: "Passw0rd!2026" });
  assert.ok(uid, "受邀者邮箱+密码应能登录");
  const authUser = await ba.emailOf(uid);
  assert.equal(authUser, "invitee@x.com", "Better Auth 用户邮箱即收件邮箱");
});

test("受邀者设密不填显示名：默认用邮箱，仍可激活登录", async (t) => {
  sandbox(t);
  await resetAuth();
  const ad = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");
  const ba = await import("../lib/betterauth.ts");

  await ad.invite({ email: "noname@x.com" }, TL);
  const inbox = mail.readSimulatedInbox({ org: "demo" });
  const token = inbox.find((m) => m.subject.includes("邀请")).body.split("token=")[1].split("\n")[0].trim();
  await ad.consumeLinkAndSetPassword({ token, password: "Passw0rd!2026" });
  assert.equal(ad.findByEmail("noname@x.com")?.status, "active");
  assert.equal(ad.findByEmail("noname@x.com")?.name, "noname@x.com");
  assert.ok(await ba.verifyCredential({ email: "noname@x.com", password: "Passw0rd!2026" }));
});

test("邀请的边界：active 拒绝、pending 拒绝、unclaimed 补发、非 TL 无权", async (t) => {
  sandbox(t);
  await resetAuth();
  const ad = await import("../lib/admission.ts");
  const mail = await import("../lib/mailer.ts");

  // 非 TL 邀请被拒
  await assert.rejects(
    () => ad.invite({ email: "x@y.com" }, { id: "lin", org: "demo", roles: ["dev"], name: "林" }),
    (e) => e.status === 403,
  );

  // active 再邀请 409
  await ad.invite({ email: "a@x.com" }, TL);
  const inbox = mail.readSimulatedInbox({ org: "demo" });
  const ta = inbox.find((m) => m.subject.includes("邀请")).body.split("token=")[1].split("\n")[0].trim();
  await ad.consumeLinkAndSetPassword({ token: ta, password: "Passw0rd!2026" });
  await assert.rejects(
    () => ad.invite({ email: "a@x.com" }, TL),
    (e) => e.status === 409 && e.message.includes("激活"),
  );

  // pending 再邀请 409（先注册申请）
  ad.register({ name: "乙", email: "b@x.com" });
  await assert.rejects(
    () => ad.invite({ email: "b@x.com" }, TL),
    (e) => e.status === 409 && e.message.includes("审批"),
  );

  // unclaimed 再邀请：补发，reinvited，状态不变
  await ad.invite({ email: "c@x.com" }, TL);
  const rein = await ad.invite({ email: "c@x.com" }, TL);
  assert.equal(rein.reinvited, true);
  assert.equal(ad.findByEmail("c@x.com")?.status, "unclaimed");
});
