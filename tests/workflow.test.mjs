import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

test("定向派发、权限隔离、返工、版本隔离及验收", async (t) => {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "team-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  await import("../init.mjs");
  const keys = JSON.parse(readFileSync(".local/keys.json"));
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  const spec = {
    title: "登录",
    goal: "登录后返回应用",
    acceptance: "成功后显示账号",
    project: "移动端",
    assignee: "lin",
    priority: "P1",
    difficulty: "中等",
    days: 2,
    due: "2027-01-01",
  };
  assert.throws(() => call("invalid"), { status: 401 });
  assert.throws(() => call("lin", [], spec), { status: 403 });
  const draft = (user, path = [], data) =>
    dispatch(["drafts", ...path], data ? "POST" : "GET", keys[user], data);
  assert.throws(() => draft("lin", [], { goal: "禁止" }), { status: 403 });
  const d = draft("tl", [], { goal: spec.goal, project: spec.project });
  assert.equal(call("lin").tasks.length, 0);
  assert.equal(draft("tl").length, 1);
  const publish = [String(d.id), "assign"];
  assert.throws(() => draft("chen", publish, spec), { status: 403 });
  assert.throws(() => draft("tl", publish, { ...spec, assignee: "review" }), {
    status: 400,
  });
  const { assignee, ...defaults } = spec;
  const task = draft("tl", publish, defaults);
  assert.equal(task.spec.assignee, "lin");
  assert.equal(draft("tl").length, 0);
  assert.throws(() => draft("tl", publish, defaults), { status: 409 });
  assert.equal(draft("tl", [String(d.id)]).task, task.id);
  const act = (user, kind, version, extra = {}) =>
    call(user, [String(task.id), kind], { version, note: "说明", ...extra });
  assert.equal(call("chen").tasks.length, 0);
  assert.throws(() => act("chen", "claim", 0), { status: 404 });
  act("lin", "claim", 0);
  assert.throws(() => act("lin", "claim", 0), { status: 409 });
  act("lin", "progress", 1);
  assert.throws(() => act("lin", "submit", 2), { status: 400 });
  const evidence = { revision: "v1", tests: "回归通过" };
  act("lin", "submit", 2, evidence);
  assert.throws(() => act("lin", "pass", 3), { status: 403 });
  assert.throws(() => act("tl", "accept", 3), { status: 409 });
  act("review", "pass", 3);
  assert.equal(act("tl", "reject", 4).returns, 1);
  act("lin", "submit", 5, { ...evidence, revision: "v2" });
  assert.throws(() => act("tl", "accept", 6), { status: 409 });
  assert.equal(act("review", "fail", 6).returns, 2);
  act("lin", "submit", 7, { ...evidence, revision: "v3" });
  act("review", "pass", 8);
  const done = act("tl", "accept", 9);
  assert.equal(done.stage, "已完成");
  assert.equal(done.history.length, 11);
  assert.throws(() => act("lin", "progress", 10), { status: 409 });
});
