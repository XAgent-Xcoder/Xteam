import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as org } from "../lib/org.ts";

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "tl-dev-"));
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

const spec = (assignee, title = "登录") => ({
  title,
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  assignee,
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
});

// 断言抛出的 Failure 的 status 与 message 正则
function throws(fn, status, re) {
  try {
    fn();
  } catch (e) {
    assert.equal(e.status, status, `应为 ${status}，实际 ${e.status}：${e.message}`);
    assert.match(e.message, re);
    return;
  }
  assert.fail(`预期抛错但成功执行`);
}

test("TL 与 dev 是包含关系：可被派发、可领取/报进度/提交自己名下的任务", (t) => {
  const keys = sandbox(t);
  // 把任务直接派给 TL（演示 TL 角色为 tl+admin，不含 dev，但 TL 应可被派发）
  const task = dispatch(["tasks"], "POST", keys.tl, spec("tl"));
  assert.equal(task.spec.assignee, "tl");
  assert.equal(task.status, 0);

  // TL 领取派给自己的任务（version 0→1）
  dispatch(
    ["tasks", String(task.id), "claim"],
    "POST",
    keys.tl,
    { version: 0, note: "TL 本人领取" },
  );
  // 每步读回最新 version 再操作，不硬编码
  const read = () => dispatch(["tasks", String(task.id)], "GET", keys.tl, null);

  // TL 报进度（同状态不增版本）
  dispatch(
    ["tasks", String(task.id), "progress"],
    "POST",
    keys.tl,
    { version: read().version, note: "进行中", done: "已实现", next: "自测" },
  );
  // TL 提交交付（1→2）
  const submitted = dispatch(
    ["tasks", String(task.id), "submit"],
    "POST",
    keys.tl,
    { version: read().version, note: "完成", revision: "r1", tests: "通过" },
  );
  assert.equal(submitted.status, 2);
});

test("TL 反越权：不能领取、报进度或提交他人负责的任务", (t) => {
  const keys = sandbox(t);
  // 任务派给开发者 lin，TL 虽可开发但不应操作 lin 的任务
  const task = dispatch(["tasks"], "POST", keys.tl, spec("lin"));

  throws(
    () =>
      dispatch(["tasks", String(task.id), "claim"], "POST", keys.tl, {
        version: 0,
        note: "TL 越权领取",
      }),
    403,
    /TL 只能操作派发给自己本人的任务/,
  );
  // 让 lin 正常领取并推进到开发中，再试 TL 越权报进度/提交
  dispatch(["tasks", String(task.id), "claim"], "POST", keys.lin, {
    version: 0,
    note: "lin 领取",
  });
  throws(
    () =>
      dispatch(["tasks", String(task.id), "progress"], "POST", keys.tl, {
        version: 1,
        note: "TL 越权进度",
      }),
    403,
    /TL 只能操作派发给自己本人的任务/,
  );
  throws(
    () =>
      dispatch(["tasks", String(task.id), "submit"], "POST", keys.tl, {
        version: 1,
        note: "越权",
        revision: "r",
        tests: "t",
      }),
    403,
    /TL 只能操作派发给自己本人的任务/,
  );
});

test("工期与方案：TL 仅可对名下任务申请工期、提交方案，他人任务被拒", (t) => {
  const keys = sandbox(t);
  const mine = dispatch(["tasks"], "POST", keys.tl, spec("tl", "我的任务"));
  dispatch(["tasks", String(mine.id), "claim"], "POST", keys.tl, {
    version: 0,
    note: "领取",
  });
  // TL 对自己名下任务申请工期（dev||tl 且 assignee===me.id）
  const applied = dispatch(["tasks", String(mine.id), "schedule"], "POST", keys.tl, {
    version: 1,
    reason: "需要更多时间",
    days: 3,
  });
  assert.ok(applied.id);
  // TL 对自己名下任务提交技术方案
  dispatch(["tasks", String(mine.id), "design"], "POST", keys.tl, {
    version: 1,
    content: "方案正文",
  });

  // 他人任务：派给 lin，TL 不能申请工期/提交方案
  const theirs = dispatch(["tasks"], "POST", keys.tl, spec("lin", "他人任务"));
  dispatch(["tasks", String(theirs.id), "claim"], "POST", keys.lin, {
    version: 0,
    note: "lin 领取",
  });
  throws(
    () =>
      dispatch(["tasks", String(theirs.id), "schedule"], "POST", keys.tl, {
        version: 1,
        reason: "越权",
        days: 3,
      }),
    403,
    /仅任务负责人可申请调整工期/,
  );
  throws(
    () =>
      dispatch(["tasks", String(theirs.id), "design"], "POST", keys.tl, {
        version: 1,
        content: "越权方案",
      }),
    403,
    /仅任务负责人可提交技术方案/,
  );
});

test("纯 admin（不含 dev/tl）不能被派发为负责人", (t) => {
  const keys = sandbox(t);
  // 把 review 改成纯 admin：既非 dev 也非 tl，不应成为有效负责人
  org(["members", "roles"], "POST", keys.tl, {
    org: "demo",
    member: "review",
    roles: ["admin"],
  });
  throws(() => dispatch(["tasks"], "POST", keys.tl, spec("review")), 400, /负责人/);
});
