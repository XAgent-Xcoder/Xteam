import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

// XT-203 工期申请：开发者提交理由及新估时，TL 审批；
// 未审批/驳回保留原日期、审批后前后值可追溯、重复审批与旧版本审批 409、
// 撤回后可重新申请、非负责人申请与非 TL 审批被拒、新估时超上限被拒
const spec = {
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
};

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "schedule-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  const keys = Object.fromEntries(
    ["tl", "lin", "chen", "review"].map((id) => [
      id,
      randomBytes(32).toString("hex"),
    ]),
  );
  writeFileSync(".local/keys.json", JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

test("申请审批状态机：未审批/驳回保留原日期，审批后前后值可追溯，重复与旧版本审批 409，撤回后可重新申请", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  const task = call("tl", [], { ...spec, assignee: "lin" });
  assert.equal(task.spec.requestedDue, "2027-01-01");
  assert.equal(task.spec.due, "2027-01-04");
  const apply = (user, version, extra = {}) =>
    call(user, [String(task.id), "schedule"], {
      version,
      reason: "接口联调超出预估",
      ...extra,
    });
  const verdict = (user, action, version, extra = {}) =>
    call(user, [String(task.id), "schedule", action], { version, ...extra });
  const detail = () => call("tl", [String(task.id)]);

  // 非 assignee 提交被拒：其他开发者不可见（404），TL 可见但不是负责人（403）
  assert.throws(() => apply("chen", 0), { status: 404 });
  assert.throws(() => apply("tl", 0), { status: 403 });

  // 新估时超上限（演示默认 3 天）被拒；只有理由、缺新估时与截止日也被拒
  assert.throws(() => apply("lin", 0, { days: 4 }), { status: 400 });
  assert.throws(() => apply("lin", 0), { status: 400 });

  // 提交申请：pending 落库，任务 spec 与 version 均不变（未审批保留原日期）
  let d = apply("lin", 0, { days: 2 });
  assert.equal(d.version, 0);
  assert.equal(d.spec.days, 1);
  assert.equal(d.spec.due, "2027-01-04");
  assert.equal(d.schedule_requests.length, 1);
  const first = d.schedule_requests[0];
  assert.equal(first.status, "pending");
  assert.equal(first.actor, "lin");
  assert.equal(first.new_days, 2);
  assert.equal(first.new_due, null);
  assert.deepEqual(first.before, { days: 1, due: "2027-01-04" });
  assert.equal(first.after, null);

  // 同一任务重复 pending 申请 409
  assert.throws(() => apply("lin", 0, { days: 3 }), { status: 409 });

  // 非 TL 审批被拒：负责人本人与不可见的审核者都被拒
  assert.throws(() => verdict("lin", "approve", 0, { request: first.id }), { status: 403 });
  assert.throws(() => verdict("review", "approve", 0, { request: first.id }), { status: 404 });

  // 驳回：保留原日期、version 不变，审批人与时间落库；驳回后可重新申请
  d = verdict("tl", "reject", 0, { request: first.id, note: "理由不充分" });
  assert.equal(d.version, 0);
  assert.equal(d.spec.days, 1);
  assert.equal(d.spec.due, "2027-01-04");
  assert.equal(d.schedule_requests[0].status, "rejected");
  assert.equal(d.schedule_requests[0].reviewer, "tl");
  assert.ok(d.schedule_requests[0].reviewed_at);
  d = apply("lin", 0, { due: "2027-01-05" });
  const secondId = d.schedule_requests[1].id;

  // 申请人撤回：保留原日期，撤回后可重新申请
  d = verdict("lin", "cancel", 0, { request: secondId });
  assert.equal(d.schedule_requests[1].status, "cancelled");
  assert.equal(d.spec.due, "2027-01-04");
  d = apply("lin", 0, { days: 3, due: "2027-01-06" });
  const thirdId = d.schedule_requests[2].id;
  assert.equal(d.schedule_requests[2].status, "pending");

  // 旧版本不能覆盖新申请：任务被推进后，携带旧版本号的审批请求按 DB 最新状态 409
  call("lin", [String(task.id), "claim"], { version: 0, note: "开始开发" });
  assert.throws(() => verdict("tl", "approve", 0, { request: thirdId }), { status: 409 });

  // 审批通过：spec 写入新值并 version+1，前后值与审批人可追溯
  d = verdict("tl", "approve", 1, { request: thirdId });
  assert.equal(d.version, 2);
  assert.equal(d.spec.days, 3);
  assert.equal(d.spec.due, "2027-01-06");
  const approved = d.schedule_requests[2];
  assert.equal(approved.status, "approved");
  assert.deepEqual(approved.before, { days: 1, due: "2027-01-04" });
  assert.deepEqual(approved.after, { days: 3, due: "2027-01-06" });
  assert.equal(approved.reviewer, "tl");
  assert.ok(approved.reviewed_at);
  const ev = d.history.find((e) => e.kind === "schedule");
  assert.ok(ev);
  assert.deepEqual(ev.detail.before, { days: 1, due: "2027-01-04" });
  assert.deepEqual(ev.detail.after, { days: 3, due: "2027-01-06" });

  // 已处理的申请不能再次审批：指定已处理申请返回 409
  assert.throws(() => verdict("tl", "approve", 2, { request: thirdId }), { status: 409 });
});

test("只申请新截止日：审批后天数保留原值，非申请人撤回被拒", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  const task = call("tl", [], { ...spec, assignee: "lin", days: 2 });
  const apply = (extra) =>
    call("lin", [String(task.id), "schedule"], {
      version: 0,
      reason: "联调窗口顺延",
      ...extra,
    });
  const verdict = (user, action, version, extra = {}) =>
    call(user, [String(task.id), "schedule", action], { version, ...extra });

  const applied = apply({ due: "2027-02-01" });
  const reqId = applied.schedule_requests[0].id;

  // 撤回仅限申请人：TL 可见该任务但撤回被拒
  assert.throws(() => verdict("tl", "cancel", 0, { request: reqId }), { status: 403 });

  // 审批通过：只改 due，days 保留原值，after 快照如实记录
  const d = verdict("tl", "approve", 0, { request: reqId });
  assert.equal(d.version, 1);
  assert.equal(d.spec.days, 2);
  assert.equal(d.spec.due, "2027-02-01");
  assert.deepEqual(d.schedule_requests[0].after, {
    days: 2,
    due: "2027-02-01",
  });
});
