import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { flushAutoNotifications } from "../lib/notify.ts";
import { getChannelPlugin } from "../lib/channels/registry.ts";
import { channelActionBridge } from "../lib/channels/bridge.ts";

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "xteam-tg-plugin-"));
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

const taskSpec = (project, assignee) => ({
  title: "接入外部通知",
  goal: "支持可插拔 TG 子模块",
  acceptance: "通知与快捷交互通过",
  project,
  assignee,
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-02-10",
});

test("通用外部渠道绑定权限：成员绑自己、TL/admin 绑组织默认、未知渠道 400", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const info = call("lin", "GET", ["channels"]);
  assert.ok(info.channels.some((c) => c.name === "telegram"));

  // 普通成员可绑自己
  const b1 = call("lin", "POST", ["channels", "bindings"], {
    scope: "member",
    channel: "telegram",
    address: "10001",
  });
  assert.equal(b1.address, "10001");

  // 普通成员无权绑组织默认或代他人绑
  assert.throws(
    () =>
      call("lin", "POST", ["channels", "bindings"], {
        scope: "org",
        channel: "telegram",
        address: "-100888",
      }),
    { status: 403 },
  );
  assert.throws(
    () =>
      call("lin", "POST", ["channels", "bindings"], {
        scope: "member",
        member: "chen",
        channel: "telegram",
        address: "10002",
      }),
    { status: 403 },
  );

  // 未知渠道 400
  assert.throws(
    () =>
      call("tl", "POST", ["channels", "bindings"], {
        scope: "org",
        channel: "unknown-chat",
        address: "123",
      }),
    { status: 400 },
  );

  // TL 绑定组织默认群组 & 解绑
  const b2 = call("tl", "POST", ["channels", "bindings"], {
    scope: "org",
    channel: "telegram",
    address: "-100888",
  });
  assert.equal(b2.address, "-100888");
  const b3 = call("tl", "POST", ["channels", "bindings"], {
    scope: "org",
    channel: "telegram",
    address: null,
  });
  assert.equal(b3.address, null);
});

test("Telegram 子模块：私聊优先带交互按钮、未绑回退群组、Webhook 支持 /start /tasks 与快捷领取/审批", async (t) => {
  const keys = sandbox(t);
  const calls = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      calls.push({ url: req.url, body: JSON.parse(raw || "{}") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          result: { message_id: calls.length, date: 1, chat: { id: 1 } },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const prevEnv = {
    XTEAM_NOTIFY_CHANNEL: process.env.XTEAM_NOTIFY_CHANNEL,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_API_ROOT: process.env.TELEGRAM_API_ROOT,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
  };
  process.env.XTEAM_NOTIFY_CHANNEL = "telegram";
  process.env.TELEGRAM_BOT_TOKEN = "999999:TEST_BOT_TOKEN";
  process.env.TELEGRAM_API_ROOT = `http://127.0.0.1:${port}`;
  process.env.TELEGRAM_WEBHOOK_SECRET = "my-secret-token";

  t.after(() => {
    server.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  // 绑定：组织默认群 -100777；lin 绑私聊 2001；tl 绑私聊 1001；chen 不绑（走群兜底）
  call("tl", "POST", ["channels", "bindings"], {
    scope: "org",
    channel: "telegram",
    address: "-100777",
  });
  call("lin", "POST", ["channels", "bindings"], {
    scope: "member",
    channel: "telegram",
    address: "2001",
  });
  call("tl", "POST", ["channels", "bindings"], {
    scope: "member",
    channel: "telegram",
    address: "1001",
  });

  // 派发两个任务：lin（私聊+按钮）、chen（群兜底无按钮）
  const tLin = call("tl", "POST", ["tasks"], taskSpec("移动端", "lin"));
  call("tl", "POST", ["tasks"], taskSpec("服务端", "chen"));

  await flushAutoNotifications("demo");

  assert.equal(calls.length, 2);
  // lin 私聊收到，带「领取任务」按钮
  assert.equal(calls[0].body.chat_id, "2001");
  assert.equal(
    calls[0].body.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data,
    `tk:claim:${tLin.id}`,
  );
  // chen 回退发群，不带按钮
  assert.equal(calls[1].body.chat_id, "-100777");
  assert.equal(calls[1].body.reply_markup, undefined);

  // 测试 Webhook 交互
  const plugin = getChannelPlugin("telegram");
  assert.ok(plugin?.handleWebhook);
  const sendHook = (payload, secret = "my-secret-token") =>
    plugin.handleWebhook(
      new Request("http://127.0.0.1/api/channels/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}),
        },
        body: JSON.stringify(payload),
      }),
      channelActionBridge,
    );

  // 1) Secret 错误返回 401
  const badRes = await sendHook({}, "wrong-secret");
  assert.equal(badRes.status, 401);

  // 2) /start 在群里自动回复群 Chat ID
  const startRes = await sendHook({
    message: { chat: { id: -100777, type: "supergroup" }, text: "/start" },
  });
  assert.equal(startRes.status, 200);
  assert.match(calls[calls.length - 1].body.text, /-100777/);

  // 3) lin 发 /tasks 查本人任务
  const listRes = await sendHook({
    message: { chat: { id: 2001, type: "private" }, text: "/tasks" },
  });
  assert.equal(listRes.status, 200);
  assert.match(calls[calls.length - 1].body.text, new RegExp(`#${tLin.id}`));

  // 4) lin 点击「领取任务」按钮 → 状态推进为开发中
  const claimRes = await sendHook({
    callback_query: {
      id: "cb-1",
      from: { id: 2001 },
      message: { chat: { id: 2001 }, message_id: 1 },
      data: `tk:claim:${tLin.id}`,
    },
  });
  assert.equal(claimRes.status, 200);
  const afterClaim = call("tl", "GET", ["tasks", String(tLin.id)]);
  assert.equal(afterClaim.status, 1);

  // 5) lin 发起转接给 chen → tl 收到带批准/驳回按钮（绑定申请编号）的私聊通知
  const trApplied = call("lin", "POST", ["tasks", String(tLin.id), "transfer"], {
    version: afterClaim.version,
    to_assignee: "chen",
    reason: "交接测试",
  });
  const trReqId = trApplied.transfer_requests.at(-1).id;
  calls.length = 0;
  await flushAutoNotifications("demo");
  const trMsg = calls.find((c) => c.body.chat_id === "1001" && /转接待审批/.test(c.body.text));
  assert.ok(trMsg);
  assert.equal(
    trMsg.body.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data,
    `tr:approve:${tLin.id}:${trReqId}`,
  );

  // 6) lin 伪造点击批准按钮 → 服务端拒绝，执行人不变
  await sendHook({
    callback_query: {
      id: "cb-2",
      from: { id: 2001 },
      message: { chat: { id: 2001 }, message_id: 2 },
      data: `tr:approve:${tLin.id}:${trReqId}`,
    },
  });
  assert.equal(call("tl", "GET", ["tasks", String(tLin.id)]).spec.assignee, "lin");

  // 7) tl 点击批准按钮 → 转接生效，执行人变为 chen
  await sendHook({
    callback_query: {
      id: "cb-3",
      from: { id: 1001 },
      message: { chat: { id: 1001 }, message_id: 3 },
      data: `tr:approve:${tLin.id}:${trReqId}`,
    },
  });
  assert.equal(call("tl", "GET", ["tasks", String(tLin.id)]).spec.assignee, "chen");
});
