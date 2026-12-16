import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as org } from "../lib/org.ts";
import { store } from "../lib/store.ts";

// 每个用例独立临时目录并生成独立团队配置，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "notify-"));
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

test("派发与打回落 pending 待发行，批次幂等重放不重复通知", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const manage = (user, path, body) => org(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 批量派发两项分两人：同事务各落一条 assign 待发行
  const batch = post("aTl", ["batches"], {
    batch_key: "xt-notify-1",
    items: [
      itemSpec(),
      itemSpec({ title: "接口加固", project: "服务端", assignee: "a-chen" }),
    ],
  });
  const [first, second] = batch.tasks;
  let list = rows();
  assert.equal(list.length, 2);
  assert.deepEqual(
    list
      .sort((a, b) => a.id - b.id)
      .map((r) => [r.event_kind, r.recipient, r.status, r.channel]),
    [
      ["assign", "a-lin", "pending", "inbox"],
      ["assign", "a-chen", "pending", "inbox"],
    ],
  );
  const payload = list.find((r) => r.recipient === "a-lin").payload;
  assert.equal(payload.title, "登录");
  assert.equal(payload.batch_key, "xt-notify-1");
  assert.equal(payload.task, first.id);

  // 幂等：同 batch_key 重放返回既有产出，不新增待发行
  const replay = post("aTl", ["batches"], {
    batch_key: "xt-notify-1",
    items: [
      itemSpec(),
      itemSpec({ title: "接口加固", project: "服务端", assignee: "a-chen" }),
    ],
  });
  assert.equal(replay.replayed, true);
  assert.equal(rows().length, 2);

  // TL 打回（reject）：通知负责人返工
  post("aLin", ["tasks", String(first.id), "claim"], { version: 0, note: "开始" });
  post("aLin", ["tasks", String(first.id), "submit"], {
    version: 1,
    note: "交付",
    revision: "r1",
    tests: "t1",
  });
  post("aTl", ["tasks", String(first.id), "reject"], {
    version: 2,
    note: "验收不通过，请返工",
  });
  list = rows();
  const rejected = list.find((r) => r.event_kind === "reject");
  assert.ok(rejected);
  assert.equal(rejected.recipient, "a-lin");
  assert.equal(rejected.status, "pending");
  assert.equal(rejected.payload.note, "验收不通过，请返工");
  assert.equal(rejected.payload.task, first.id);

  // 独立审核不通过（fail）：同样通知负责人
  manage("aTl", ["members", "roles"], {
    org: "alpha",
    member: "a-tl",
    roles: ["tl", "admin", "review"],
  });
  post("aChen", ["tasks", String(second.id), "claim"], { version: 0, note: "开始" });
  post("aChen", ["tasks", String(second.id), "submit"], {
    version: 1,
    note: "交付",
    revision: "r2",
    tests: "t2",
  });
  post("aTl", ["tasks", String(second.id), "fail"], {
    version: 2,
    note: "初审不通过",
  });
  list = rows();
  assert.equal(list.length, 4);
  const failed = list.find((r) => r.event_kind === "fail");
  assert.ok(failed);
  assert.equal(failed.recipient, "a-chen");
  assert.equal(failed.payload.note, "初审不通过");
});

test("send 置 sent 且模拟收件箱可查，重复 send 按键去重不重复投", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  let list = rows();
  assert.equal(list.length, 1);

  // 发送：pending 置 sent 并带送达时间
  const sent = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(sent, { ok: true, total: 1, sent: 1, skipped: 0, failed: 0 });
  list = rows();
  assert.equal(list[0].status, "sent");
  assert.equal(list[0].attempts, 1);
  assert.ok(list[0].sent_at);

  // 模拟收件箱：成员可查本人已送达摘要，他人查不到
  const inbox = dispatch(["notifications", "inbox"], "GET", token.aLin, null);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].payload.title, "登录");
  assert.equal(inbox[0].payload.task, task.id);
  assert.equal(inbox[0].sent_at, list[0].sent_at);
  assert.equal(dispatch(["notifications", "inbox"], "GET", token.aChen, null).length, 0);

  // 再次给同一人派发同类事件：send 时同键已有 sent 记录，去重跳过
  post("aTl", ["tasks"], itemSpec({ assignee: "a-lin", title: "登录缓存" }));
  const again = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(again, { ok: true, total: 1, sent: 0, skipped: 1, failed: 0 });
  list = rows();
  const dup = list.find((r) => r.status === "skipped");
  assert.ok(dup);
  assert.ok(/去重/.test(dup.last_error));
  assert.equal(
    dispatch(["notifications", "inbox"], "GET", token.aLin, null).length,
    1,
  );
});

test("模拟渠道失败不回滚已派任务，failed 行可重试且 attempts 递增", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));

  // 模拟路由到未接入渠道：inbox 之外的渠道在模拟发送端必失败
  const db = store();
  db.prepare("UPDATE notifications SET channel='email' WHERE status='pending'").run();
  db.close();

  let summary = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(summary, { ok: true, total: 1, sent: 0, skipped: 0, failed: 1 });
  let list = rows();
  assert.equal(list[0].status, "failed");
  assert.equal(list[0].attempts, 1);
  assert.ok(/未接入/.test(list[0].last_error));

  // 失败不回滚已派任务：任务仍在，状态不受影响
  const detail = dispatch(["tasks", String(task.id)], "GET", token.aTl, null);
  assert.equal(detail.stage, "待办");

  // 重试：failed 行随下次 send 重新投递，attempts 递增
  summary = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(summary, { ok: true, total: 1, sent: 0, skipped: 0, failed: 1 });
  assert.equal(rows()[0].attempts, 2);

  // 渠道恢复后重试成功
  const db2 = store();
  db2.prepare("UPDATE notifications SET channel='inbox' WHERE status='failed'").run();
  db2.close();
  summary = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(summary, { ok: true, total: 1, sent: 1, skipped: 0, failed: 0 });
  list = rows();
  assert.equal(list[0].status, "sent");
  assert.equal(list[0].attempts, 3);
  assert.equal(list[0].last_error, null);
});

test("移除成员后不再投递内容，payload 不含令牌", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const manage = (user, path, body) => org(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 第一条正常送达；第二条在移除后发送
  post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  post("aTl", ["notifications", "send"], {});
  post("aTl", ["tasks"], itemSpec({ assignee: "a-lin", title: "登录缓存" }));

  // 移除成员后其待发行被跳过，不再接收任何内容
  manage("aTl", ["members", "remove"], { org: "alpha", member: "a-lin" });
  const summary = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(summary, { ok: true, total: 1, sent: 0, skipped: 1, failed: 0 });
  const list = rows();
  const skipped = list.find((r) => r.status === "skipped");
  assert.ok(skipped);
  assert.ok(/移出组织/.test(skipped.last_error));
  assert.equal(list.find((r) => r.status === "sent").recipient, "a-lin");
  assert.throws(() => dispatch(["tasks"], "GET", token.aLin, null), { status: 403 });

  // payload 只含任务摘要，不含任何令牌
  const dump = JSON.stringify(list);
  for (const secret of Object.values(token))
    assert.ok(!dump.includes(secret), "通知内容不得包含令牌");
  assert.ok(!dump.includes("token-"));
});

test("非 TL 不能发送与查询通知，跨组织互相隔离", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = (user) => dispatch(["notifications"], "GET", token[user], null);

  // 组织乙派发：甲 TL 查不到，甲 send 也不触碰乙的待发行
  post("bTl", ["batches"], {
    batch_key: "xt-notify-beta",
    items: [itemSpec({ project: "平台", assignee: "b-dev" })],
  });
  assert.equal(rows("aTl").length, 0);
  assert.equal(rows("bTl").length, 1);

  // 权限：仅 TL 可发送与查询全量通知；成员只能看本人收件箱
  assert.throws(
    () => post("aLin", ["notifications", "send"], {}),
    { status: 403 },
  );
  assert.throws(() => dispatch(["notifications"], "GET", token.aLin, null), {
    status: 403,
  });
  assert.deepEqual(
    dispatch(["notifications", "inbox"], "GET", token.aLin, null),
    [],
  );

  // 甲 send 不投递乙的行：乙的待发行保持 pending，随后乙自行发送成功
  const alpha = post("aTl", ["notifications", "send"], {});
  assert.equal(alpha.total, 0);
  assert.equal(rows("bTl")[0].status, "pending");
  const beta = post("bTl", ["notifications", "send"], {});
  assert.deepEqual(beta, { ok: true, total: 1, sent: 1, skipped: 0, failed: 0 });
  const inbox = dispatch(["notifications", "inbox"], "GET", token.bDev, null);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].payload.title, "登录");
});
