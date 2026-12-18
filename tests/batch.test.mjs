import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

// 每个用例独立临时目录并生成独立团队配置，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "batch-"));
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
    otherTl: "token-other-tl-0123456789abcdef",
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
        { id: "other-tl", name: "另一负责人", role: "tl", org: "alpha", token: token.otherTl },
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

test("两项分两人仅各自可见，同 batch_key 重复请求不重复建单", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;
  const detail = (id) => dispatch(["tasks", String(id)], "GET", token.aTl, null);

  // 引用需求版本的项：字段来自版本快照，缺省负责人解析项目默认人
  const r = post("aTl", ["requirements"], { goal: "登录后返回应用", project: "移动端" });
  const batch = post("aTl", ["batches"], {
    batch_key: "xt-batch-1",
    items: [
      itemSpec({ requirement: r.id, goal: "登录后返回应用" }),
      itemSpec({
        title: "接口加固",
        goal: "服务端接口加签",
        acceptance: "签名校验通过",
        project: "服务端",
        assignee: "a-chen",
      }),
    ],
  });
  assert.equal(batch.replayed, false);
  assert.equal(batch.tasks.length, 2);
  assert.equal(batch.tasks[0].assignee, "a-lin");
  assert.equal(batch.tasks[0].projectId, "alpha/移动端");
  assert.equal(batch.tasks[0].requirement, r.id);
  // 批次项覆盖了需求内容（补了 acceptance），按新逻辑落一个新版本（v2），任务引用 v2
  assert.equal(batch.tasks[0].requirementVersion, 2);
  assert.equal(batch.tasks[1].assignee, "a-chen");
  assert.equal(batch.tasks[1].projectId, "alpha/服务端");
  const [first, second] = batch.tasks;

  // 可见性：两项分给两人仅各自可见，TL 看全部
  assert.deepEqual(
    list("aLin").map((x) => x.id),
    [first.id],
  );
  assert.deepEqual(
    list("aChen").map((x) => x.id),
    [second.id],
  );
  assert.deepEqual(
    list("aTl").map((x) => x.id).sort((a, b) => a - b),
    [first.id, second.id].sort((a, b) => a - b),
  );

  // 创建事件 kind=batch_assign，detail 含 batch_key
  const history = detail(first.id).history;
  assert.ok(history.some((e) => e.kind === "batch_assign"));
  const created = history.find((e) => e.kind === "batch_assign");
  assert.equal(created.detail.batch_key, "xt-batch-1");
  assert.equal(created.detail.index, 1);
  assert.equal(created.detail.requirement, r.id);
  assert.equal(created.detail.requirementVersion, 2);

  // 幂等：重复同 batch_key 请求返回既有映射，不重复建单
  const replay = post("aTl", ["batches"], {
    batch_key: "xt-batch-1",
    items: [
      itemSpec({ requirement: r.id, goal: "登录后返回应用" }),
      itemSpec({
        title: "接口加固",
        goal: "服务端接口加签",
        acceptance: "签名校验通过",
        project: "服务端",
        assignee: "a-chen",
      }),
    ],
  });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.tasks, batch.tasks);
  assert.equal(list("aTl").length, 2);
});

test("无效负责人整批拒绝并返回出错项明细，无半批写入", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;

  // 第 1 项有效、第 2 项负责人无效：整批拒绝，返回出错项编号
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-batch-2",
        items: [
          itemSpec({ assignee: "a-lin" }),
          itemSpec({ project: "服务端", assignee: "a-who" }),
        ],
      }),
    (error) => error.status === 400 && /第 2 项/.test(error.message) && /负责人无效/.test(error.message),
  );
  assert.equal(list("aTl").length, 0);

  // 多项同时出错时逐项列出明细
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-batch-3",
        items: [
          itemSpec({ assignee: "a-who" }),
          itemSpec({ project: "不存在", assignee: "a-lin" }),
        ],
      }),
    (error) =>
      error.status === 400 &&
      /第 1 项/.test(error.message) &&
      /第 2 项/.test(error.message),
  );
  assert.equal(list("aTl").length, 0);

  // 非 TL 不能批量派发
  assert.throws(
    () => post("aLin", ["batches"], { batch_key: "xt-batch-4", items: [itemSpec()] }),
    { status: 403 },
  );
});

test("跨组织项目、负责人与需求引用均被拒", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const list = (user) => dispatch(["tasks"], "GET", token[user], null).tasks;

  // 组织乙的需求与项目对组织甲不可见
  const foreign = post("bTl", ["requirements"], { goal: "乙组织的需求", project: "平台" });
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-batch-5",
        items: [itemSpec({ requirement: foreign.id, goal: "乙组织的需求" })],
      }),
    (error) => error.status === 400 && /需求不存在或不可见/.test(error.message),
  );
  assert.throws(
    () => post("aTl", ["batches"], { batch_key: "xt-batch-6", items: [itemSpec({ project: "平台" })] }),
    (error) => error.status === 400 && /请选择有效项目/.test(error.message),
  );
  assert.throws(
    () =>
      post("aTl", ["batches"], {
        batch_key: "xt-batch-7",
        items: [itemSpec({ assignee: "b-dev" })],
      }),
    (error) => error.status === 400 && /负责人无效/.test(error.message),
  );
  assert.equal(list("aTl").length, 0);

  // 乙组织自己派发不受影响，甲看不到
  const ok = post("bTl", ["batches"], {
    batch_key: "xt-batch-beta",
    items: [itemSpec({ project: "平台", assignee: "b-dev" })],
  });
  assert.equal(ok.tasks[0].assignee, "b-dev");
  assert.equal(ok.tasks[0].projectId, "beta/平台");
  assert.equal(list("aTl").length, 0);
});

test("批内同项目缺省派发仍解析项目默认负责人", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const batch = post("aTl", ["batches"], {
    batch_key: "xt-batch-8",
    items: [itemSpec(), itemSpec({ title: "登录缓存" })],
  });
  assert.equal(batch.tasks.length, 2);
  for (const task of batch.tasks) {
    assert.equal(task.assignee, "a-lin");
    assert.equal(task.projectId, "alpha/移动端");
  }
});

test("仅原派发 TL 可撤回待办，保留历史，阻止旧请求及重复通知", (t) => {
  const keys = sandbox(t);
  const post = (who, path, body) => dispatch(path, "POST", keys[who], body);
  const list = (who) => dispatch(["tasks"], "GET", keys[who], null);
  const batch = { batch_key: "withdraw-1", items: [itemSpec(), itemSpec({ title: "保留" })] };
  const [a, b] = post("aTl", ["batches"], batch).tasks;
  const action = (who, id, kind, version = 0, note = "范围变更") =>
    post(who, ["tasks", String(id), kind], { version, note });
  for (const [who, status] of [["aLin", 403], ["otherTl", 403], ["bTl", 404]])
    assert.throws(() => action(who, a.id, "withdraw"), { status });
  assert.throws(() => action("aTl", a.id, "withdraw", 1), { status: 409 });
  assert.throws(() => action("aTl", a.id, "withdraw", 0, "  "), /./);
  post("aLin", ["tasks", String(a.id), "schedule"], {version: 0, reason: "审批", days: 2});
  const out = action("aTl", a.id, "withdraw");
  assert.equal(out.stage, "已撤回");
  assert.equal(out.version, 1);
  assert.equal(out.schedule_requests[0].status, "cancelled");
  assert.equal(out.history.at(-1).detail.note, "范围变更");
  assert.equal(out.history.at(-1).actor, "a-tl");
  assert.equal(post("aTl", ["batches"], batch).replayed, true);
  for (const who of ["aTl", "aLin"]) {
    assert.deepEqual(list(who).tasks.map(t => t.id), [b.id]);
    assert.deepEqual(list(who).withdrawn.map(t => t.id), [a.id]);
  }
  assert.equal(list("bTl").withdrawn.length, 0);
  assert.equal(list("aChen").withdrawn.length, 0);
  for (const [who, kind, v] of [["aTl","withdraw",0],["aTl","withdraw",1],["aLin","claim",0],["aLin","schedule",1]])
    assert.throws(() => action(who, a.id, kind, v), { status: 409 });
  assert.equal(dispatch(["tasks", String(a.id)], "GET", keys.aLin, null).history.filter(e => e.kind === "withdraw").length, 1);
  action("aLin", b.id, "claim");
  assert.throws(() => action("aTl", b.id, "withdraw", 1), { status: 409 });
  const notes = dispatch(["notifications"], "GET", keys.aTl, null).filter(n => n.task === a.id);
  assert.equal(notes.find(n => n.event_kind === "assign").status, "skipped");
});
