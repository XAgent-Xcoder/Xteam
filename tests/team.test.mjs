import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

test("组织隔离、身份配置缺失拒绝访问及迁移回退", async (t) => {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "org-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });

  // 部署缺少身份配置时拒绝访问
  assert.throws(() => dispatch(["tasks"], "GET", "任意凭据", null), {
    status: 401,
  });

  // 迁移前先在旧演示模式产生数据，保持旧数据路径独立
  await import("../init.mjs");
  const keys = JSON.parse(readFileSync(".local/keys.json"));
  const call = (token, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", token, body);
  const spec = (project, assignee) => ({
    title: "同名项目任务",
    goal: "验证组织隔离",
    acceptance: "跨组织不可读",
    project,
    assignee,
    priority: "P1",
    difficulty: "中等",
    days: 1,
    due: "2027-01-01",
  });
  const legacy = call(keys.tl, [], spec("移动端", "lin"));
  assert.equal(call(keys.lin).tasks.length, 1);

  // 开启团队模式：两个组织各自配置同名项目“移动端”
  const token = {
    aTl: "token-a-tl-0123456789abcdef",
    aDev: "token-a-dev-0123456789abcdef",
    bTl: "token-b-tl-0123456789abcdef",
    bDev: "token-b-dev-0123456789abcdef",
  };
  writeFileSync(
    ".local/team.json",
    JSON.stringify({
      orgs: [
        {
          id: "alpha",
          name: "组织甲",
          projects: [{ name: "移动端", owner: "a-dev" }],
        },
        {
          id: "beta",
          name: "组织乙",
          projects: [{ name: "移动端", owner: "b-dev" }],
        },
      ],
      members: [
        { id: "a-tl", name: "甲负责人", role: "tl", org: "alpha", token: token.aTl },
        { id: "a-dev", name: "甲开发", role: "dev", org: "alpha", token: token.aDev },
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl },
        { id: "b-dev", name: "乙开发", role: "dev", org: "beta", token: token.bDev },
      ],
    }),
  );

  // 团队模式与演示凭据互不通用
  assert.throws(() => call(keys.tl), { status: 401 });

  const a = (path = [], body) => call(token.aTl, path, body);
  const b = (path = [], body) => call(token.bTl, path, body);

  // 组织甲在自己组织的“移动端”派发，成员与项目只返回本组织
  const mine = a([], spec("移动端", "a-dev"));
  assert.equal(mine.spec.assignee, "a-dev");
  assert.equal(a().users.length, 2);
  assert.equal(a().projects.length, 1);
  // 未归属组织的旧演示数据在团队模式下不可见
  assert.equal(a().tasks.length, 1);
  assert.equal(b().tasks.length, 0);

  // 两个组织的同名项目互不可读
  const theirs = b([], spec("移动端", "b-dev"));
  assert.equal(theirs.spec.assignee, "b-dev");
  assert.equal(a().tasks.length, 1);
  assert.equal(b().tasks.length, 1);
  assert.throws(() => a([String(theirs.id)]), { status: 404 });
  assert.throws(
    () =>
      call(token.bDev, [String(mine.id), "claim"], {
        version: 0,
        note: "越权领取",
      }),
    { status: 404 },
  );

  // 负责人必须属于本组织
  assert.throws(() => a([], spec("移动端", "b-dev")), { status: 400 });

  // 身份配置损坏时拒绝访问
  writeFileSync(".local/team.json", "{损坏");
  assert.throws(() => call(token.aTl), { status: 500 });

  // 迁移回退：删除团队配置回到演示模式，旧演示数据独立保留
  unlinkSync(".local/team.json");
  assert.throws(() => call(token.aTl), { status: 401 });
  const back = call(keys.tl);
  const restored = back.tasks.find((row) => row.id === legacy.id);
  assert.ok(restored && restored.spec.project === "移动端");
  assert.equal(restored.version, 0);
  assert.equal(back.tasks.find((row) => row.id === mine.id).status, 0);
});
