import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

test("看板聚合与可见列表一致，越权读取与操作在服务端被拒", async (t) => {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "board-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  await import("../init.mjs");
  const keys = JSON.parse(readFileSync(".local/keys.json"));
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  const draft = (user, path = [], data) =>
    dispatch(["drafts", ...path], data ? "POST" : "GET", keys[user], data);
  const spec = {
    title: "看板任务",
    goal: "看板聚合验证",
    acceptance: "聚合数与列表一致",
    project: "移动端",
    priority: "P1",
    difficulty: "中等",
    days: 1,
    due: "2027-01-01",
  };
  assert.throws(() => call("invalid"), { status: 401 });
  assert.throws(() => draft("chen", [], { goal: "越权草稿", project: "移动端" }), { status: 403 });
  assert.throws(() => call("review", [], { ...spec, assignee: "lin" }), {
    status: 403,
  });
  // TL 派发 3 项：两项走项目默认负责人，一项显式指派 chen
  const publish = async (extra = {}) => {
    const d = draft("tl", [], { goal: spec.goal, project: spec.project });
    return draft("tl", [String(d.id), "assign"], { ...spec, ...extra });
  };
  const first = await publish();
  await publish();
  const chenTask = await publish({ assignee: "chen", title: "chen 的任务" });
  const act = (user, id, kind, version, extra = {}) =>
    call(user, [String(id), kind], { version, note: "说明", ...extra });
  act("lin", first.id, "claim", 0);
  act("lin", first.id, "progress", 1);
  act("lin", first.id, "submit", 2, { revision: "v1", tests: "回归通过" });
  const columnCounts = (tasks) =>
    [0, 1, 2, 3].map((s) => tasks.filter((x) => x.status === s).length);
  const pendingOf = (tasks) =>
    tasks.filter((x) => x.status === 2).length;
  // TL 可见全部：列计数之和等于列表长度，逐列与过滤结果相等
  const tl = call("tl");
  assert.equal(tl.tasks.length, 3);
  const tlColumns = columnCounts(tl.tasks);
  assert.equal(
    tlColumns.reduce((a, b) => a + b, 0),
    tl.tasks.length,
  );
  tlColumns.forEach((n, s) =>
    assert.equal(n, tl.tasks.filter((x) => x.status === s).length),
  );
  // 团队负载：按成员聚合后之和同样等于可见列表，待审角标与验收列一致
  const byMember = Object.fromEntries(
    tl.users.map((u) => [
      u.id,
      tl.tasks.filter((x) => x.spec.assignee === u.id),
    ]),
  );
  assert.equal(byMember.lin.length, 2);
  assert.equal(byMember.chen.length, 1);
  assert.equal(
    Object.values(byMember).reduce((a, list) => a + list.length, 0),
    tl.tasks.length,
  );
  assert.equal(pendingOf(tl.tasks), 1);
  assert.equal(
    Object.values(byMember).reduce((a, list) => a + pendingOf(list), 0),
    1,
  );
  // 开发者服务端只回本人任务：聚合基于返回列表自然一致
  const lin = call("lin");
  assert.equal(lin.tasks.length, 2);
  assert.ok(lin.tasks.every((x) => x.spec.assignee === lin.me.id));
  assert.ok(!lin.tasks.some((x) => x.id === chenTask.id));
  assert.equal(
    columnCounts(lin.tasks).reduce((a, b) => a + b, 0),
    lin.tasks.length,
  );
  const chen = call("chen");
  assert.equal(chen.tasks.length, 1);
  assert.equal(chen.tasks[0].id, chenTask.id);
  // 仅审角色只回验收中任务
  const rev = call("review");
  assert.equal(rev.tasks.length, 1);
  assert.ok(rev.tasks.every((x) => x.status === 2));
  // 越权：跨人读取详情、跨人操作、越权派发均在服务端被拒
  assert.throws(() => call("chen", [String(first.id)]), { status: 404 });
  assert.throws(
    () => act("chen", first.id, "claim", 0),
    { status: 404 },
  );
  assert.throws(() => call("chen", [], { ...spec, assignee: "chen" }), {
    status: 403,
  });
  assert.throws(
    () => act("chen", chenTask.id, "submit", 0, { revision: "x", tests: "y" }),
    { status: 409 },
  );
});
