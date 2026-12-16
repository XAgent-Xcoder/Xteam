import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as orgDispatch } from "../lib/org.ts";

// XT-206 逐轮交付与验收：提交绑定轮次与证据、初审/TL 打回各计一次、
// 迟到审核 409、重提需重新初审、禁止自审、旧任务无 submissions 只读兼容
const spec = {
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 2,
  due: "2027-01-01",
};

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "submission-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  // 独立演示凭据，避免同进程内多个用例依赖 init.mjs 的单次执行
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

test("逐轮提交关联版本与证据、初审与 TL 打回各计一次、迟到审核 409、重提需重新初审", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  const roles = (member, list) =>
    orgDispatch(["members", "roles"], "POST", keys.tl, {
      org: "demo",
      member,
      roles: list,
    });

  const task = call("tl", [], { ...spec, assignee: "lin" });
  const act = (user, kind, version, extra = {}) =>
    call(user, [String(task.id), kind], { version, note: "说明", ...extra });

  act("lin", "claim", 0);
  act("lin", "submit", 1, {
    revision: "v1",
    tests: "回归通过",
    evidence: "diff:abc123 附验收对照",
  });
  let detail = call("tl", [String(task.id)]);
  // 第 1 轮提交落库：轮次、提交人、代码版本、测试与证据可查
  assert.equal(detail.submissions.length, 1);
  const first = detail.submissions[0];
  assert.equal(first.round, 1);
  assert.equal(first.actor, "lin");
  assert.equal(first.revision, "v1");
  assert.equal(first.tests, "回归通过");
  assert.match(first.evidence, /diff:abc123/);
  assert.equal(first.status, "submitted");
  assert.equal(first.reviewer, null);

  // 初审通过并绑定提交；同一轮重复初审被拒（同一次只计一次）
  act("review", "pass", 2);
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions[0].status, "passed");
  assert.equal(detail.submissions[0].reviewer, "review");
  assert.ok(detail.submissions[0].reviewed_at);
  assert.throws(() => act("review", "pass", 3), { status: 409 });
  assert.throws(() => act("review", "fail", 3), { status: 409 });

  // TL 打回计一次；初审打回（fail）也各自计一次
  assert.equal(act("tl", "reject", 3).returns, 1);
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions[0].status, "rejected");

  // 第 2 轮提交后，对旧轮的迟到 pass/fail 一律 409
  act("lin", "submit", 4, { revision: "v2", tests: "补充取消路径回归" });
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions.length, 2);
  assert.equal(detail.submissions[1].round, 2);
  assert.equal(detail.submissions[1].status, "submitted");
  const stale = detail.submissions[0];
  assert.throws(
    () => act("review", "pass", 5, { submission: stale.id }),
    { status: 409 },
  );
  assert.throws(
    () => act("review", "fail", 5, { submission: stale.id }),
    { status: 409 },
  );

  // 重提后必须重新初审：approved 归零，TL 直接验收被拒
  assert.throws(() => act("tl", "accept", 5), { status: 409 });
  // 不存在的提交编号 404，他人任务的提交编号同样不可指向
  assert.throws(() => act("review", "pass", 5, { submission: 99999 }), {
    status: 404,
  });
  assert.equal(act("review", "fail", 5).returns, 2);
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions[1].status, "failed");

  // 第 3 轮通过初审后 TL 验收：提交状态 accepted，记录最终验收人
  act("lin", "submit", 6, { revision: "v3", tests: "全部回归通过" });
  act("review", "pass", 7);
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions[2].status, "passed");
  const done = act("tl", "accept", 8);
  assert.equal(done.stage, "已完成");
  detail = call("tl", [String(task.id)]);
  assert.equal(detail.submissions[2].status, "accepted");
  assert.equal(detail.submissions[2].acceptor, "tl");
  assert.ok(detail.submissions[2].accepted_at);
  // 已验收的提交再被审核或再验收一律 409
  assert.throws(() => act("tl", "accept", 9), { status: 409 });

  // 禁止自审（提交人 ≠ 初审人/最终验收人）：
  // 组合一：交付人兼任审核与 TL，对本人提交的 pass/fail/reject/accept 全部被拒
  roles("lin", ["dev", "review", "tl"]);
  const task2 = call("tl", [], { ...spec, assignee: "lin", title: "登录缓存" });
  const act2 = (user, kind, version, extra = {}) =>
    call(user, [String(task2.id), kind], { version, note: "说明", ...extra });
  act2("lin", "claim", 0);
  act2("lin", "submit", 1, { revision: "c1", tests: "回归通过" });
  for (const kind of ["pass", "fail", "reject", "accept"])
    assert.throws(() => act2("lin", kind, 2), { status: 403 });
  // 组合二：初审与最终验收可由同一人完成（TL 为当前最终把关人）；
  // 独立性只剩“不能审本人交付”，改由开发者验证无初审权
  roles("review", ["review", "tl"]);
  act2("review", "pass", 2);
  assert.equal(act2("review", "accept", 3).stage, "已完成");
  // 开发者不能初审：换一条新任务，由普通 dev 提交后尝试 pass
  const task3 = call("tl", [], { ...spec, assignee: "chen", title: "开发者越权" });
  const act3 = (user, kind, version, extra = {}) =>
    call(user, [String(task3.id), kind], { version, note: "说明", ...extra });
  act3("chen", "claim", 0);
  act3("chen", "submit", 1, { revision: "c2", tests: "回归通过" });
  assert.throws(() => act3("chen", "pass", 2), { status: 403 });
  assert.throws(() => act3("chen", "fail", 2), { status: 403 });
  void task2;
  roles("review", ["review"]);
  roles("lin", ["dev"]);
});

test("旧任务无提交记录：历史只读展示、验收行为不变，重提后衔接逐轮记录", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  // 先触发一次请求建库，再直接构造 XT-206 之前的旧任务：验收中、已过初审、只有旧事件无 submissions
  call("tl");
  const db = new DatabaseSync(".local/workflow.db");
  const legacySpec = JSON.stringify({ ...spec, assignee: "lin", projectId: "demo/移动端" });
  const legacyId = Number(
    db
      .prepare(
        "INSERT INTO tasks(spec,status,version,returns,approved) VALUES(?,2,9,1,1)",
      )
      .run(legacySpec).lastInsertRowid,
  );
  const addEvent = (kind, actor, data) =>
    db
      .prepare("INSERT INTO events(task,actor,kind,detail) VALUES(?,?,?,?)")
      .run(legacyId, actor, kind, JSON.stringify(data));
  addEvent("assign", "tl", { note: "派发需求" });
  addEvent("submit", "lin", { note: "交付", revision: "v0", tests: "回归通过" });
  addEvent("pass", "review", { note: "初审通过" });
  db.close();

  const detail = call("tl", [String(legacyId)]);
  assert.equal(detail.stage, "验收中");
  assert.deepEqual(detail.submissions, []);
  assert.deepEqual(
    detail.history.map((e) => e.kind),
    ["assign", "submit", "pass"],
  );

  // TL 直接验收旧任务：行为不变，不要求提交绑定
  const done = call("tl", [String(legacyId), "accept"], {
    version: 9,
    note: "确认旧任务",
  });
  assert.equal(done.stage, "已完成");
  assert.deepEqual(call("tl", [String(legacyId)]).submissions, []);

  // 处于开发中的旧任务重提后进入逐轮模型：新提交落 submissions，审核正常绑定
  const db2 = new DatabaseSync(".local/workflow.db");
  const legacy2 = Number(
    db2
      .prepare(
        "INSERT INTO tasks(spec,status,version,returns,approved) VALUES(?,1,3,0,0)",
      )
      .run(JSON.stringify({ ...spec, assignee: "lin", title: "旧任务衔接" }))
      .lastInsertRowid,
  );
  db2.close();
  call("lin", [String(legacy2), "submit"], {
    version: 3,
    note: "旧任务继续交付",
    revision: "v1",
    tests: "回归通过",
    evidence: "diff:def456",
  });
  let detail2 = call("tl", [String(legacy2)]);
  assert.equal(detail2.submissions.length, 1);
  assert.equal(detail2.submissions[0].round, 1);
  assert.equal(detail2.submissions[0].revision, "v1");
  call("review", [String(legacy2), "pass"], { version: 4, note: "初审通过" });
  detail2 = call("tl", [String(legacy2)]);
  assert.equal(detail2.submissions[0].status, "passed");
  assert.equal(detail2.submissions[0].reviewer, "review");
});
