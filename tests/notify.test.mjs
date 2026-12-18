import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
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
        { id: "a-tl", name: "甲负责人", role: "tl", org: "alpha", token: token.aTl, email: "atl@example.com" },
        { id: "a-lin", name: "甲移动", role: "dev", org: "alpha", token: token.aLin, email: "alin@example.com" },
        { id: "a-chen", name: "甲服务", role: "dev", org: "alpha", token: token.aChen, email: "achen@example.com" },
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl, email: "btl@example.com" },
        // b-dev 故意无邮箱，用于验证 email 渠道动态分发时按成员邮箱缺失而跳过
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

// 本地模拟 Webhook 接收端（仅监听 127.0.0.1，测试不外发网络）：投递是同步
// 阻塞调用，同线程的 http 服务无法在阻塞期间响应，因此接收端跑在独立 Worker
// 线程。按路径分流：/ok 返回 204、/fail 返回 500、/hang 收下请求后不响应
// （触发投递超时）。每个请求在响应前先追加写入日志文件，主线程同步读取
// 即可确定地拿到已到达的请求
async function hook(t) {
  const log = join(process.cwd(), "webhook-requests.log");
  writeFileSync(log, "");
  const worker = new Worker(
    `
    (async () => {
      const { createServer } = await import("node:http");
      const { appendFileSync } = await import("node:fs");
      const { parentPort } = await import("node:worker_threads");
      const server = createServer((req, res) => {
        let raw = "";
        req.setEncoding("utf8");
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
          try {
            appendFileSync(
              ${JSON.stringify(log)},
              JSON.stringify({
                method: req.method,
                url: req.url,
                type: req.headers["content-type"],
                curlrc: req.headers["x-curlrc"] ?? null,
                raw,
              }) + "\\n",
            );
          } catch {}
          if (req.url.startsWith("/hang")) return;
          if (req.url.startsWith("/redirect"))
            return res.writeHead(302, { location: "/ok" }).end();
          res.writeHead(req.url.startsWith("/fail") ? 500 : 204).end();
        });
      });
      server.listen(0, "127.0.0.1", () =>
        parentPort.postMessage(server.address().port),
      );
    })();
    `,
    { eval: true },
  );
  const port = await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  t.after(async () => {
    await worker.terminate();
  });
  const seen = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { seen, base: `http://127.0.0.1:${port}` };
}

// 设置渠道环境变量（值为 undefined 表示不设置），用例结束恢复原值
function channelEnv(t, vars) {
  const before = Object.fromEntries(
    Object.keys(vars).map((key) => [key, process.env[key]]),
  );
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
}

// 取一个刚关闭的本机端口，用于模拟连接被拒绝
async function closedPort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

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
  // 2 条派发（assign）+ 2 条打回（reject/fail）发给开发，另加 2 条领取（claim）+ 2 条提交（submit）通知 TL
  assert.equal(
    list.filter((r) => ["assign", "reject", "fail"].includes(r.event_kind)).length,
    4,
  );
  assert.equal(
    list.filter((r) => ["claim", "submit"].includes(r.event_kind) && r.recipient === "a-tl").length,
    4,
  );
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

  // 同一人再次被派发另一任务：属于新事件，必须送达，不得被当作重复跳过
  const second = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin", title: "登录缓存" }));
  const again = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(again, { ok: true, total: 1, sent: 1, skipped: 0, failed: 0 });
  assert.deepEqual(
    dispatch(["notifications", "inbox"], "GET", token.aLin, null).map((n) => n.payload.task),
    [second.id, task.id],
  );

  // 同一任务的同一事件被重复落行（兜底场景）：send 时已有送达记录，去重跳过
  const db = store();
  const first = db.prepare("SELECT * FROM notifications WHERE id=?").get(list[0].id);
  db.prepare(
    "INSERT INTO notifications(org,task,event_kind,recipient,channel,payload) VALUES(?,?,?,?,?,?)",
  ).run(first.org, first.task, first.event_kind, first.recipient, first.channel, first.payload);
  const replay = post("aTl", ["notifications", "send"], {});
  assert.deepEqual(replay, { ok: true, total: 1, sent: 0, skipped: 1, failed: 0 });
  list = rows();
  const dup = list.find((r) => r.status === "skipped");
  assert.ok(dup);
  assert.ok(/去重/.test(dup.last_error));
  assert.equal(
    dispatch(["notifications", "inbox"], "GET", token.aLin, null).length,
    2,
  );
});

test("模拟渠道失败不回滚已派任务，failed 行可重试且 attempts 递增", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));

  // 模拟路由到未接入渠道：inbox/webhook/email 之外的渠道在模拟发送端必失败
  const db = store();
  db.prepare("UPDATE notifications SET channel='sms' WHERE status='pending'").run();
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

test("Webhook 默认关闭：inbox 行为不变且不联网，开启后同步投递 JSON POST 置 sent", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await hook(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 默认：未配置渠道与地址，待发行仍走 inbox 模拟收件箱
  post("aTl", ["tasks"], itemSpec({ assignee: "a-chen", title: "收件箱任务" }));
  assert.equal(rows()[0].channel, "inbox");

  // 开启 Webhook：派发通知与日报发送的新行都按配置路由到 webhook
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "webhook",
    XTEAM_NOTIFY_WEBHOOK_URL: `${base}/ok`,
  });
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  post("aTl", ["reports", "daily"], { date: "2027-01-01", send: true });
  const webhookRows = rows().filter((r) => r.channel === "webhook");
  assert.deepEqual(
    webhookRows.map((r) => r.event_kind).sort(),
    ["assign", "daily_report"],
  );
  // 模拟摘要里混入敏感键（落库内容不动），外发时必须被剔除
  const target = rows().find((r) => r.task === task.id);
  const db = store();
  db.prepare("UPDATE notifications SET payload=? WHERE id=?").run(
    JSON.stringify({
      ...target.payload,
      token: "leak-me-token",
      auth: { password: "leak-me-pass" },
    }),
    target.id,
  );
  db.close();

  // 按渠道过滤只投 webhook 行：inbox 行保持 pending 不受影响
  assert.deepEqual(post("aTl", ["notifications", "send"], { channel: "webhook" }), {
    ok: true,
    total: 2,
    sent: 2,
    skipped: 0,
    failed: 0,
  });
  const list = rows();
  const assign = list.find((r) => r.task === task.id);
  assert.equal(assign.status, "sent");
  assert.equal(assign.attempts, 1);
  assert.equal(assign.last_error, null);
  assert.ok(assign.sent_at);
  assert.equal(list.find((r) => r.event_kind === "daily_report").status, "sent");
  assert.equal(list.find((r) => r.channel === "inbox").status, "pending");

  // 投递内容：JSON POST，只含事件、收件人与摘要（敏感键已剔除），不含令牌
  assert.equal(seen().length, 2);
  const sent = seen().find((r) => JSON.parse(r.raw).event === "assign");
  assert.ok(sent);
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "/ok");
  assert.match(sent.type, /^application\/json/);
  const body = JSON.parse(sent.raw);
  assert.deepEqual(Object.keys(body).sort(), ["event", "payload", "recipient"]);
  assert.equal(body.recipient, "a-lin");
  assert.deepEqual(body.payload, {
    task: task.id,
    title: "登录",
    project: "移动端",
    assignee: "a-lin",
  });
  const dump = JSON.stringify(seen());
  for (const secret of Object.values(token))
    assert.ok(!dump.includes(secret), "通知内容不得包含令牌");
  assert.ok(!dump.includes("token-"));
  assert.ok(!dump.includes("leak-me"));

  // 不带渠道过滤时补投 inbox 行：模拟收件箱行为不变，仍不发起网络请求
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true,
    total: 1,
    sent: 1,
    skipped: 0,
    failed: 0,
  });
  assert.equal(seen().length, 2);

  // 越权：成员不能触发 Webhook 投递
  assert.throws(
    () => post("aLin", ["notifications", "send"], { channel: "webhook" }),
    { status: 403 },
  );
});

test("Webhook 未配置地址时明确失败且不回滚任务，重试不误判成功，配置后重试送达", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await hook(t);
  channelEnv(t, { XTEAM_NOTIFY_CHANNEL: "webhook", XTEAM_NOTIFY_WEBHOOK_URL: undefined });
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 未配置地址：置 failed 并注明「未配置」与所需环境变量，不发起网络请求
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true,
    total: 1,
    sent: 0,
    skipped: 0,
    failed: 1,
  });
  let row = rows()[0];
  assert.equal(row.channel, "webhook");
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.equal(row.sent_at, null);
  assert.match(row.last_error, /未配置/);
  assert.ok(row.last_error.includes("XTEAM_NOTIFY_WEBHOOK_URL"));
  // 失败不回滚已派任务
  assert.equal(
    dispatch(["tasks", String(task.id)], "GET", token.aTl, null).stage,
    "待办",
  );

  // 重试反例：仍未配置时重试不会误判送达，只累加 attempts
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 2);
  assert.equal(seen().length, 0);

  // 非 http/https 地址按未配置处理，不尝试投递
  process.env.XTEAM_NOTIFY_WEBHOOK_URL = "file:///dev/null";
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 3);
  assert.match(row.last_error, /未配置/);
  assert.equal(seen().length, 0);

  // 配置后重试送达，清除错误
  process.env.XTEAM_NOTIFY_WEBHOOK_URL = `${base}/ok`;
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true,
    total: 1,
    sent: 1,
    skipped: 0,
    failed: 0,
  });
  row = rows()[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 4);
  assert.equal(row.last_error, null);
  assert.equal(seen().length, 1);
});

test("Webhook 连接拒绝、超时与非 2xx 置 failed 可重试，错误信息不泄露地址", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await hook(t);
  const port = await closedPort();
  // 地址带敏感串：失败原因不得回显地址或其中的凭据
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "webhook",
    XTEAM_NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${port}/hook?token=secret-path-value`,
  });
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);
  const noLeak = (row) => {
    assert.ok(!row.last_error.includes("secret-path-value"));
    assert.ok(!/https?:\/\//.test(row.last_error));
  };

  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));

  // 连接被拒绝
  post("aTl", ["notifications", "send"], {});
  let row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.match(row.last_error, /连接/);
  noLeak(row);
  assert.equal(
    dispatch(["tasks", String(task.id)], "GET", token.aTl, null).stage,
    "待办",
  );

  // 接收端不响应：在 5 秒上限内返回超时失败，不长时间阻塞
  process.env.XTEAM_NOTIFY_WEBHOOK_URL = `${base}/hang?token=secret-path-value`;
  const started = Date.now();
  post("aTl", ["notifications", "send"], {});
  assert.ok(Date.now() - started < 15000, "超时投递不得长时间阻塞");
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 2);
  assert.match(row.last_error, /超时/);
  noLeak(row);

  // 非 2xx：失败并带状态码
  process.env.XTEAM_NOTIFY_WEBHOOK_URL = `${base}/fail`;
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 3);
  assert.match(row.last_error, /HTTP 500/);

  // 接收端恢复后重试送达（连接被拒绝那次未到达接收端）
  process.env.XTEAM_NOTIFY_WEBHOOK_URL = `${base}/ok`;
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true,
    total: 1,
    sent: 1,
    skipped: 0,
    failed: 0,
  });
  row = rows()[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 4);
  assert.equal(row.last_error, null);
  assert.deepEqual(seen().map((r) => r.url), ["/hang?token=secret-path-value", "/fail", "/ok"]);
});

test("Webhook 不读取本机 curlrc：带 location 与自定义头的配置不改变投递行为", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await hook(t);
  // 本机 curlrc 若被读取，投递会跟随重定向并带上其中的自定义头
  const home = process.cwd();
  writeFileSync(join(home, ".curlrc"), 'location\nheader = "X-Curlrc: loaded"\n');
  channelEnv(t, {
    HOME: home,
    CURL_HOME: home,
    XTEAM_NOTIFY_CHANNEL: "webhook",
    XTEAM_NOTIFY_WEBHOOK_URL: `${base}/redirect`,
  });
  dispatch(["tasks"], "POST", token.aTl, itemSpec({ assignee: "a-lin" }));
  dispatch(["notifications", "send"], "POST", token.aTl, {});

  // 302 不跟随：按非 2xx 记失败，接收端只收到一次请求且没有 curlrc 的自定义头
  const row = dispatch(["notifications"], "GET", token.aTl, null)[0];
  assert.equal(row.status, "failed");
  assert.match(row.last_error, /HTTP 302/);
  const requests = seen();
  assert.deepEqual(requests.map((r) => r.url), ["/redirect"]);
  assert.equal(requests[0].curlrc, null);
});

// 本地模拟 Resend 接收端（仅监听 127.0.0.1，测试不外发、不烧真实 key）：与
// Webhook 同款同步 curl 投递，同线程 http 服务无法在阻塞期间响应，故接收端
// 跑在独立 Worker。按路径分流：/emails 返回 200 且响应体是含 id 的对象（送达
// 判定）；/unauth 401、/bad 422、/fail 500、/hang 收下请求不响应（触发超时）、
// /nonjson 200 但响应体非含 id 的 JSON（不得视为送达）。每个请求在响应前先
// 追加写入日志，主线程同步读取即可确定地拿到已到达的请求
async function emailHook(t) {
  const log = join(process.cwd(), "email-requests.log");
  writeFileSync(log, "");
  const worker = new Worker(
    `
    (async () => {
      const { createServer } = await import("node:http");
      const { appendFileSync } = await import("node:fs");
      const { parentPort } = await import("node:worker_threads");
      const server = createServer((req, res) => {
        let raw = "";
        req.setEncoding("utf8");
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", () => {
          try {
            appendFileSync(
              ${JSON.stringify(log)},
              JSON.stringify({
                method: req.method,
                url: req.url,
                auth: req.headers["authorization"] ?? null,
                raw,
              }) + "\\n",
            );
          } catch {}
          if (req.url.startsWith("/hang")) return;
          if (req.url.startsWith("/unauth"))
            return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ message: "invalid api key" }));
          if (req.url.startsWith("/bad"))
            return res.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ message: "from address not verified" }));
          if (req.url.startsWith("/nonjson"))
            return res.writeHead(200, { "content-type": "text/plain" }).end("ok");
          if (req.url.startsWith("/fail"))
            return res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: "internal" }));
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "mock-email-id" }));
        });
      });
      server.listen(0, "127.0.0.1", () =>
        parentPort.postMessage(server.address().port),
      );
    })();
    `,
    { eval: true },
  );
  const port = await new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  t.after(async () => {
    await worker.terminate();
  });
  const seen = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return { seen, base: `http://127.0.0.1:${port}` };
}

test("Resend 邮件渠道默认关闭：inbox 行为不变，开启后同步投递置 sent", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await emailHook(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 默认：未配置 Resend，待发行仍走 inbox 模拟收件箱
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: undefined,
    RESEND_API_KEY: undefined,
    RESEND_API_ENDPOINT: undefined,
    XTEAM_NOTIFY_EMAIL_TO: undefined,
  });
  post("aTl", ["tasks"], itemSpec({ assignee: "a-chen", title: "收件箱任务" }));
  assert.equal(rows()[0].channel, "inbox");

  // 开启邮件渠道：派发通知与日报发送的新行都路由到 email。
  // 收件人按成员真实邮箱动态分发；固定 XTEAM_NOTIFY_EMAIL_TO 仅作兜底
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "email",
    RESEND_API_KEY: "re_mock_test_key",
    RESEND_API_ENDPOINT: `${base}/emails`,
    XTEAM_NOTIFY_EMAIL_TO: "example@qq.com",
  });
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  post("aTl", ["reports", "daily"], { date: "2027-01-01", send: true });
  const emailRows = rows().filter((r) => r.channel === "email");
  assert.deepEqual(emailRows.map((r) => r.event_kind).sort(), ["assign", "daily_report"]);

  // 摘要里混入敏感键（落库内容不动），外发时必须被剔除
  const target = rows().find((r) => r.task === task.id);
  const db = store();
  db.prepare("UPDATE notifications SET payload=? WHERE id=?").run(
    JSON.stringify({ ...target.payload, token: "leak-me-token", auth: { password: "leak-me-pass" } }),
    target.id,
  );
  db.close();

  // 按渠道过滤只投 email 行：inbox 行保持 pending 不受影响
  assert.deepEqual(post("aTl", ["notifications", "send"], { channel: "email" }), {
    ok: true, total: 2, sent: 2, skipped: 0, failed: 0,
  });
  const list = rows();
  const assign = list.find((r) => r.task === task.id);
  assert.equal(assign.status, "sent");
  assert.equal(assign.attempts, 1);
  assert.equal(assign.last_error, null);
  assert.ok(assign.sent_at);
  assert.equal(list.find((r) => r.event_kind === "daily_report").status, "sent");
  assert.equal(list.find((r) => r.channel === "inbox").status, "pending");

  // 投递内容：JSON POST 到 /emails，Authorization 为 Bearer mock key，
  // 收件人为成员真实邮箱（动态分发，assign → a-lin 的 alin@example.com），
  // 敏感键已剔除，不含任何令牌
  assert.equal(seen().length, 2);
  const sent = seen().find((r) => JSON.parse(r.raw).to.join(",") === "alin@example.com");
  assert.ok(sent, "assign 通知应发到成员 a-lin 自己的邮箱");
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "/emails");
  assert.equal(sent.auth, "Bearer re_mock_test_key");
  const body = JSON.parse(sent.raw);
  assert.deepEqual(body.to, ["alin@example.com"]);
  assert.match(body.subject, /登录/);
  assert.ok(typeof body.html === "string" && body.html.includes("登录"));
  const dump = JSON.stringify(seen());
  for (const secret of Object.values(token))
    assert.ok(!dump.includes(secret), "通知内容不得包含令牌");
  assert.ok(!dump.includes("token-"));
  assert.ok(!dump.includes("leak-me"));

  // 不带渠道过滤时补投 inbox 行：模拟收件箱行为不变，仍不发起网络请求
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true, total: 1, sent: 1, skipped: 0, failed: 0,
  });
  assert.equal(seen().length, 2);

  // 越权：成员不能触发邮件投递
  assert.throws(() => post("aLin", ["notifications", "send"], { channel: "email" }), { status: 403 });
});

test("Resend 凭据无效、参数校验与非 2xx 置 failed 可重试，错误信息不泄露地址", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await emailHook(t);
  const port = await closedPort();
  // 端点先指向已关闭端口（避免缺省生产地址被触网），后续按用例改写；
  // 敏感串只出现在端点上，用于校验错误信息不泄露地址
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "email",
    RESEND_API_KEY: "re_mock_test_key",
    RESEND_API_ENDPOINT: `http://127.0.0.1:${port}?token=secret-path-value`,
    XTEAM_NOTIFY_EMAIL_TO: "example@qq.com",
  });
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);
  const noLeak = (row) => {
    assert.ok(!row.last_error.includes("secret-path-value"));
    assert.ok(!/https?:\/\//.test(row.last_error));
    assert.ok(!row.last_error.includes("re_mock_test_key"));
  };
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));

  // 连接被拒绝（指向已关闭端口）
  post("aTl", ["notifications", "send"], {});
  let row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.match(row.last_error, /连接|无法连接|不可达/);
  noLeak(row);
  assert.equal(dispatch(["tasks", String(task.id)], "GET", token.aTl, null).stage, "待办");

  // 凭据无效（401），端点携带敏感串，错误信息不得回显
  process.env.RESEND_API_ENDPOINT = `${base}/unauth?token=secret-path-value`;
  process.env.RESEND_API_ENDPOINT = `${base}/unauth?token=secret-path-value`;
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 2);
  assert.match(row.last_error, /凭据|无权/);
  noLeak(row);

  // 参数校验失败（422）
  process.env.RESEND_API_ENDPOINT = `${base}/bad`;
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 3);
  assert.match(row.last_error, /校验发信参数/);

  // 接收端 5xx（500）
  process.env.RESEND_API_ENDPOINT = `${base}/fail`;
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 4);
  assert.match(row.last_error, /HTTP 500/);

  // 恢复后重试送达，清除错误（此前 4 次均未真正到达接收端）
  process.env.RESEND_API_ENDPOINT = `${base}/emails`;
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true, total: 1, sent: 1, skipped: 0, failed: 0,
  });
  row = rows()[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 5);
  assert.equal(row.last_error, null);
  assert.equal(seen().length, 4);
});

test("Resend 动态分发：按成员邮箱投递、无邮箱成员跳过、未配置 key 失败可重试", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await emailHook(t);
  // 端点指向 mock 的未配置分支路径：缺 key/收件人时不触网，
  // 也保证不落到缺省生产地址；固定 XTEAM_NOTIFY_EMAIL_TO 设为非法值，
  // 验证动态分发不依赖兜底、无邮箱成员确实被跳过而非误投
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "email",
    RESEND_API_KEY: undefined,
    RESEND_API_ENDPOINT: `${base}/emails`,
    XTEAM_NOTIFY_EMAIL_TO: "not-an-email",
  });
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);

  // 派发给有邮箱的成员 a-lin（alin@example.com）：未配置 key 时置 failed，
  // 注明「未配置」与所需环境变量，不发起网络请求
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true, total: 1, sent: 0, skipped: 0, failed: 1,
  });
  let row = rows()[0];
  assert.equal(row.channel, "email");
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.equal(row.sent_at, null);
  assert.match(row.last_error, /未配置/);
  assert.ok(row.last_error.includes("RESEND_API_KEY"));
  assert.equal(seen().length, 0);
  assert.equal(dispatch(["tasks", String(task.id)], "GET", token.aTl, null).stage, "待办");

  // 重试反例：仍缺 key，只累加 attempts，不误判送达
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 2);
  assert.equal(seen().length, 0);

  // 补 key 后重试：a-lin 有邮箱，按成员邮箱动态投递到 mock 并送达
  process.env.RESEND_API_KEY = "re_mock_test_key";
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true, total: 1, sent: 1, skipped: 0, failed: 0,
  });
  row = rows()[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 3);
  assert.equal(row.last_error, null);
  assert.equal(seen().length, 1);
  assert.deepEqual(JSON.parse(seen()[0].raw).to, ["alin@example.com"]);

  // 动态分发优先于兜底：用组织乙的 bTl 派发给无邮箱的成员 b-dev，
  // 补 key 后仍跳过（不投到 XTEAM_NOTIFY_EMAIL_TO 的非法/兜底地址），
  // 跳过不触网、不计入 attempts；跨组织隔离，须用 bTl 查询
  post("bTl", ["tasks"], itemSpec({ assignee: "b-dev", project: "平台" }));
  assert.deepEqual(post("bTl", ["notifications", "send"], { channel: "email" }), {
    ok: true, total: 1, sent: 0, skipped: 1, failed: 0,
  });
  const bRows = dispatch(["notifications"], "GET", token.bTl, null);
  const bRow = bRows.find((r) => r.recipient === "b-dev");
  assert.equal(bRow.status, "skipped");
  assert.match(bRow.last_error, /无邮箱/);
  assert.equal(seen().length, 1);

  // 直接调用 deliverEmail：显式传邮箱优先，缺邮箱时回落兜底，兜底也缺才报未配置
  const { deliverEmail } = await import("../lib/notify.ts");
  assert.deepEqual(
    deliverEmail("x", { title: "t" }, "assign", "x@example.com"),
    { error: null },
  );
  assert.match(deliverEmail("x", { title: "t" }, "assign").error, /未配置/);
});

test("Resend 200 但响应体非含 id 的 JSON 不视为送达，非 http/https 端点按未配置", async (t) => {
  const token = sandbox(t);
  const { seen, base } = await emailHook(t);
  channelEnv(t, {
    XTEAM_NOTIFY_CHANNEL: "email",
    RESEND_API_KEY: "re_mock_test_key",
    RESEND_API_ENDPOINT: `${base}/nonjson`,
    XTEAM_NOTIFY_EMAIL_TO: "example@qq.com",
  });
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);
  const task = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));

  // 200 但无 id：不得置 sent，按失败记录并计入 attempts
  post("aTl", ["notifications", "send"], {});
  let row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.ok(row.last_error);
  assert.equal(seen().length, 1);

  // 非 http/https 端点：按未配置处理，不尝试投递
  process.env.RESEND_API_ENDPOINT = "file:///dev/null";
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 2);
  assert.equal(seen().length, 1);

  // 端点含空白或控制字符：按未配置处理
  process.env.RESEND_API_ENDPOINT = `${base}/emails bad`;
  post("aTl", ["notifications", "send"], {});
  row = rows()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 3);
  assert.equal(seen().length, 1);

  // 合法端点后重试送达
  process.env.RESEND_API_ENDPOINT = `${base}/emails`;
  assert.deepEqual(post("aTl", ["notifications", "send"], {}), {
    ok: true, total: 1, sent: 1, skipped: 0, failed: 0,
  });
  row = rows()[0];
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 4);
  assert.equal(seen().length, 2);
});
