import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

// 验收修复 · 业务正确性（XT 验收反馈）：
// ① 同一需求同版本重复派发拒绝（publish 409、批内重复整批 400），不再创建多个任务；
// ② batch_key 幂等比对请求内容摘要：同 key 同内容 replayed:true，
//    同 key 不同内容 409 并列出差异要点，不返回旧产出
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "acceptance-fixes-"));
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
  const token = {
    aTl: "token-a-tl-0123456789abcdef",
    aLin: "token-a-lin-0123456789abcdef",
    aChen: "token-a-chen-0123456789abcdef",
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
          projects: [
            { name: "移动端", owner: "a-lin" },
            { name: "服务端", owner: "a-chen" },
          ],
        },
        { id: "beta", name: "组织乙", projects: [{ name: "平台", owner: "b-dev" }] },
      ],
      members: [
        { id: "a-tl", name: "甲负责人", role: "tl", org: "alpha", token: token.aTl },
        { id: "a-lin", name: "甲移动", role: "dev", org: "alpha", token: token.aLin },
        { id: "a-chen", name: "甲服务", role: "dev", org: "alpha", token: token.aChen },
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl },
        { id: "b-dev", name: "乙开发", role: "dev", org: "beta", token: token.bDev },
      ],
    }),
  );
  return token;
}

const itemSpec = (over = {}) => ({
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "登录成功后回跳",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
  ...over,
});

test("同一需求同版本重复派发：第二次 409 且任务数不变，报错指明既有任务", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;

  const req = post("aTl", ["requirements"], itemSpec({ goal: "登录后返回应用" }));
  const first = post("aTl", ["requirements", String(req.id), "publish"], {
    assignee: "a-lin",
  });
  assert.equal(first.spec.requirement, req.id);
  assert.equal(first.spec.requirementVersion, 1);

  // 相同需求相同版本连续派发第二次：409，提示既有任务编号与变更途径
  assert.throws(
    () =>
      post("aTl", ["requirements", String(req.id), "publish"], {
        assignee: "a-chen",
        title: "换个人再做一遍",
      }),
    (error) =>
      error.status === 409 &&
      error.message.includes(`需求 #${req.id} 版本 1 已派发为任务 ${first.id}`) &&
      error.message.includes("请勿重复派发") &&
      error.message.includes("编辑需求产生新版本"),
  );
  assert.equal(list("aTl").length, 1);

  // TL 编辑需求产生新版本后可再次派发：新版本不受旧版本防重复影响
  post("aTl", ["requirements", String(req.id), "versions"], {
    goal: "登录后回跳原页面并保留会话",
  });
  const second = post("aTl", ["requirements", String(req.id), "publish"], {
    assignee: "a-chen",
  });
  assert.equal(second.spec.requirementVersion, 2);
  assert.equal(list("aTl").length, 2);
});

test("批次内两项引用同一需求同版本：整批 400 汇总报错，无任何任务写入", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;

  const req = post("aTl", ["requirements"], itemSpec({ goal: "登录后返回应用" }));
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-fix-dup-in-batch",
        items: [
          itemSpec({ requirement: req.id, assignee: "a-lin" }),
          itemSpec({ requirement: req.id, assignee: "a-chen", title: "同一需求再来一份" }),
        ],
      }),
    (error) =>
      error.status === 400 &&
      error.message.includes("整批拒绝") &&
      error.message.includes("第 2 项") &&
      error.message.includes(`需求 #${req.id} 版本 1`) &&
      error.message.includes("重复引用"),
  );
  assert.equal(list("aTl").length, 0);
});

test("batch_key 幂等比对请求内容：同内容 replayed:true，不同内容 409 带差异要点且不返回旧产出", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;

  const items = [itemSpec()];
  const batch = post("aTl", ["batches"], { batch_key: "xt-fix-key-1", items });
  assert.equal(batch.replayed, false);
  assert.equal(batch.tasks.length, 1);

  // 相同内容（键顺序不同也视为一致，归一化比对）重放：返回既有产出
  const replay = post("aTl", ["batches"], {
    items: [{ ...items[0] }],
    batch_key: "xt-fix-key-1",
  });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.tasks, batch.tasks);
  assert.equal(list("aTl").length, 1);

  // 同 key 条目数不同：409，差异要点注明条目数，不返回旧产出
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-fix-key-1",
        items: [items[0], itemSpec({ title: "第二项", project: "服务端", assignee: "a-chen" })],
      }),
    (error) =>
      error.status === 409 &&
      error.message.includes("batch_key 已被不同内容使用") &&
      error.message.includes("条目数不同（库内 1 项，本次 2 项）"),
  );

  // 同 key 条目数相同但内容不同：409，注明第 N 项内容不同
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-fix-key-1",
        items: [itemSpec({ title: "登录改造" })],
      }),
    (error) =>
      error.status === 409 &&
      error.message.includes("batch_key 已被不同内容使用") &&
      error.message.includes("第 1 项内容不同"),
  );
  // 冲突重放不建单：任务数不变
  assert.equal(list("aTl").length, 1);

  // 换新 batch_key 可正常派发
  const fresh = post("aTl", ["batches"], {
    batch_key: "xt-fix-key-2",
    items: [itemSpec({ title: "新批次" })],
  });
  assert.equal(fresh.replayed, false);
  assert.equal(list("aTl").length, 2);
});
