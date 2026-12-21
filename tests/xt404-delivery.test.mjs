import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

function sandbox(t) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "xt403-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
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

const baseReq = {
  title: "Google 登录与账号连接",
  goal: "支持 Google OAuth 登录后返回原页面",
  acceptance: "1. 授权成功回原页\n2. 取消后可重试",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 2,
  due: "2027-01-10",
};

function setup(t) {
  const keys = sandbox(t);
  const call = (user, method, path, data) =>
    dispatch(path.split("/"), method, keys[user], data);
  const tl = (path, data) => call("tl", data ? "POST" : "GET", path, data);
  const req = tl("requirements", baseReq);
  const url = "requirements/" + req.id;
  const publish = (deliverable, assignee = "lin") =>
    tl(url + "/publish", { deliverable, assignee });
  function submit(task) {
    const u = task.spec.assignee;
    const path = "tasks/" + task.id;
    call(u, "POST", path + "/claim", { version: task.version, note: "领取" });
    const row = call(u, "POST", path + "/submit", {
      version: task.version + 1,
      note: "验证",
      revision: "v1",
      evidence: "上游证据标记",
      tests: "ok",
    });
    const sub = row.submissions[0].id;
    const passed = tl(path + "/pass", {
      version: row.version,
      note: "通过",
      submission: sub,
    });
    return { version: passed.version, submission: sub, note: "整体验证通过" };
  }
  return { call, tl, req, url, publish, submit };
}

test("预览不写任务；预览后基线变化拒绝整批，确认重试仅一次", (t) => {
  const { tl, req, url } = setup(t);
  const body = {
    batch_key: "check",
    items: ["接口", "页面"].map((deliverable) => ({
      requirement: req.id,
      deliverable,
      project: "移动端",
    })),
  };
  const first = tl("batches/preview", body);
  assert.equal(tl("tasks").tasks.length, 0);
  assert.equal(tl(url).stage, "pending");
  tl(url + "/versions", { goal: "新增游客场景" });
  assert.throws(() => tl("batches", { ...body, preview: first.preview }), {
    status: 409,
  });
  assert.equal(tl("tasks").tasks.length, 0);
  const next = tl("batches/preview", body);
  const confirmed = { ...body, preview: next.preview };
  assert.equal(tl("batches", confirmed).tasks.length, 2);
  assert.equal(tl("batches", confirmed).replayed, true);
  assert.equal(tl("tasks").tasks.length, 2);
});

test("单项终验可合并，保留两条签字且已完成不可再派", (t) => {
  const { tl, publish, submit, url } = setup(t);
  const a = publish("登录");
  const data = submit(a);
  tl("tasks/" + a.id + "/accept", {
    ...data,
    complete_requirement: a.spec.requirementVersion,
  });
  const req = tl(url);
  assert.equal(req.stage, "completed");
  assert.equal(req.acceptance_record.actor, "tl");
  assert.equal(tl("tasks/" + a.id).submissions[0].status, "accepted");
  assert.throws(() => publish("下一项"), { status: 409 });
});

test("多项禁止合并并原子回滚，必须重新核对完整范围后独立签收", (t) => {
  const { tl, publish, submit, url } = setup(t);
  const a = publish("接口"),
    b = publish("联调", "chen");
  const first = submit(a);
  assert.throws(
    () =>
      tl("tasks/" + a.id + "/accept", {
        ...first,
        complete_requirement: a.spec.requirementVersion,
      }),
    { status: 409 },
  );
  assert.equal(tl("tasks/" + a.id).status, 2);
  tl("tasks/" + a.id + "/accept", first);
  const old = tl(url);
  const payload = {
    scope: old.delivery.scope,
    version: old.current,
    note: "回归成功",
  };
  assert.throws(() => tl(url + "/complete", payload), { status: 409 });
  tl("tasks/" + b.id + "/accept", submit(b));
  assert.throws(() => tl(url + "/complete", payload), { status: 409 });
  assert.equal(tl(url).stage, "dispatched");
  assert.equal(
    tl(url + "/complete", { ...payload, scope: tl(url).delivery.scope }).stage,
    "completed",
  );
});

test("跨人依赖仅展示满足状态和协调人，拒绝反向环", (t) => {
  const { tl, call, publish, submit } = setup(t);
  const a = publish("前置保密项"),
    b = publish("客户端", "chen");
  tl("tasks/" + b.id + "/dependencies", { upstream: a.id, version: 0 });
  assert.throws(
    () => tl("tasks/" + a.id + "/dependencies", { upstream: b.id, version: 0 }),
    { status: 409 },
  );
  const resume = () => call("chen", "GET", "tasks/resume/" + b.id);
  assert.deepEqual(resume().dependencies, [
    { satisfied: false, coordinator: "tl" },
  ]);
  assert.ok(!JSON.stringify(resume()).includes("前置保密项"));
  assert.throws(() => call("chen", "GET", "tasks/" + a.id), { status: 404 });
  tl("tasks/" + a.id + "/accept", submit(a));
  assert.equal(resume().dependencies[0].satisfied, true);
  const downstream = call("chen", "GET", "tasks/" + b.id);
  assert.equal(downstream.version, 1);
  assert.deepEqual(downstream.dependencies, [
    { satisfied: true, coordinator: "tl" },
  ]);
  assert.ok(JSON.stringify(tl("tasks/" + a.id)).includes("上游证据标记"));
  for (const response of [
    downstream,
    resume(),
    call("chen", "GET", "requirements/" + a.spec.requirement),
  ]) {
    assert.doesNotMatch(JSON.stringify(response), /上游证据标记|前置保密项/);
  }
});

test("TL 直调排期检查版本、身份和未决申请，开发申请不立即生效", (t) => {
  const { tl, call, publish } = setup(t);
  const a = publish("客户端");
  const path = "tasks/" + a.id + "/schedule";
  const change = { version: 0, due: "2027-01-12", reason: "联调" };
  assert.throws(() => call("lin", "POST", path + "/direct", change), {
    status: 403,
  });
  const row = tl(path + "/direct", change);
  assert.equal(row.spec.due, change.due);
  assert.throws(() => tl(path + "/direct", change), { status: 409 });
  const next = { ...change, version: 1, due: "2027-01-13" };
  const pending = call("lin", "POST", path, next);
  assert.equal(pending.spec.due, change.due);
  assert.throws(() => tl(path + "/direct", next), { status: 409 });
});

test("执行基线落后时需明确沿用，记录保留实际版本", (t) => {
  const { tl, url, publish, submit } = setup(t);
  const task = publish("登录");
  tl(url + "/versions", { goal: "增加新入口" });
  tl("tasks/" + task.id + "/accept", submit(task));
  const req = tl(url);
  const data = {
    version: req.current,
    scope: req.delivery.scope,
    note: "新入口已核对，本次沿用原范围",
  };
  assert.throws(() => tl(url + "/complete", data), { status: 409 });
  tl(url + "/complete", { ...data, accept_baselines: true });
  assert.equal(
    JSON.parse(tl(url).acceptance_record.scope)[0].baseline,
    task.spec.requirementVersion,
  );
});
