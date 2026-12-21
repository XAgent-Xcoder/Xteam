// 独立可插拔子模块：Telegram 通知与交互桥（基于开源框架 grammY）
// 完全独立于 Xteam 核心表与业务代码，通过 NotifyChannelPlugin 接口挂载。
//
// 环境变量：
// - TELEGRAM_BOT_TOKEN：Bot Token（来自 @BotFather）
// - TELEGRAM_CHAT_ID：可选，全局兜底群组/频道 Chat ID
// - TELEGRAM_WEBHOOK_SECRET：可选，Telegram Webhook 校验密钥（X-Telegram-Bot-Api-Secret-Token）
// - TELEGRAM_API_ROOT：可选，覆盖 Telegram Bot API 根地址（默认 https://api.telegram.org，便于本地 mock 测试）
import { execFileSync } from "node:child_process";
import { Api, InlineKeyboard } from "grammy";
import type {
  ChannelActionBridge,
  ChannelDeliveryResult,
  ChannelSendContext,
  NotifyChannelPlugin,
} from "../../lib/channels/types.ts";

export const TELEGRAM_BOT_TOKEN_ENV = "TELEGRAM_BOT_TOKEN";
export const TELEGRAM_CHAT_ID_ENV = "TELEGRAM_CHAT_ID";
export const TELEGRAM_WEBHOOK_SECRET_ENV = "TELEGRAM_WEBHOOK_SECRET";
export const TELEGRAM_API_ROOT_ENV = "TELEGRAM_API_ROOT";
export const TELEGRAM_TIMEOUT_MS = 5000;

const secretKey =
  /token|secret|passw(or)?d|authorization|api[_-]?key|cookie|credential/i;

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => sanitize(v) ?? null);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (secretKey.test(k)) continue;
      const safe = sanitize(v);
      if (safe !== undefined) out[k] = safe;
    }
    return out;
  }
  return value;
}

const eventLabels: Record<string, string> = {
  assign: "任务派发",
  batch_assign: "批量派发",
  claim: "任务已领取",
  progress_blocked: "任务阻塞告警",
  submit: "任务已提交验收",
  pass: "初审通过",
  fail: "初审不通过",
  reject: "任务打回返工",
  accept: "任务验收通过",
  transfer: "任务已转接",
  transfer_request: "任务转接待审批",
  transfer_reject: "任务转接被驳回",
  requirement_deleted: "需求已删除",
  daily_report: "TL 日报",
};

function resolveApiRoot(): string | null {
  const raw = process.env[TELEGRAM_API_ROOT_ENV]?.trim();
  if (!raw) return "https://api.telegram.org";
  if (/[\x00-\x20\x7f]/.test(raw)) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:"
      ? u.href.replace(/\/+$/, "")
      : null;
  } catch {
    return null;
  }
}

export function formatTelegramMessage(ctx: ChannelSendContext): string {
  const label = eventLabels[ctx.event ?? ""] ?? "Xteam 通知";
  const safe = sanitize(ctx.payload);
  const lines = [`【Xteam · ${label}】`, `接收人：${ctx.recipient}`];
  if (safe && typeof safe === "object" && !Array.isArray(safe)) {
    const obj = safe as Record<string, unknown>;
    const order = [
      ["task", "任务编号"],
      ["requirement", "需求编号"],
      ["title", "标题"],
      ["project", "项目"],
      ["actor", "操作人"],
      ["from_assignee", "原开发"],
      ["to_assignee", "新开发"],
      ["blocked", "阻塞原因"],
      ["reason", "原因"],
      ["note", "说明"],
      ["due", "截止日期"],
      ["date", "日期"],
    ];
    const shown = new Set<string>();
    for (const [key, zh] of order) {
      const val = obj[key];
      if (val !== undefined && val !== null && val !== "") {
        shown.add(key);
        lines.push(`${zh}：${typeof val === "string" ? val : JSON.stringify(val)}`);
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      if (shown.has(key) || val === undefined || val === null || val === "") continue;
      const text = typeof val === "string" ? val : JSON.stringify(val);
      lines.push(`${key}：${text.slice(0, 300)}`);
    }
  }
  return lines.join("\n").slice(0, 3900);
}

// 为支持即时操作的通知附带内联交互按钮（仅私聊定向通知附带按钮，群消息保持只读防误点）
function buildInlineKeyboard(ctx: ChannelSendContext): InlineKeyboard | undefined {
  if (ctx.addressScope !== "member") return undefined;
  const payload = ctx.payload as { task?: unknown } | null;
  const taskId = typeof payload?.task === "number" ? payload.task : null;
  if (!taskId) return undefined;
  if (ctx.event === "assign" || ctx.event === "batch_assign") {
    return new InlineKeyboard().text("🚀 领取任务", `tk:claim:${taskId}`);
  }
  if (ctx.event === "transfer_request") {
    const reqId =
      typeof (payload as { request?: unknown } | null)?.request === "number"
        ? ((payload as { request: number }).request)
        : null;
    if (!reqId) return undefined;
    return new InlineKeyboard()
      .text("✅ 批准转接", `tr:approve:${taskId}:${reqId}`)
      .text("❌ 驳回转接", `tr:reject:${taskId}:${reqId}`);
  }
  return undefined;
}

function getApi(): { api: Api; token: string } | { error: string } {
  const token = process.env[TELEGRAM_BOT_TOKEN_ENV]?.trim();
  if (!token)
    return { error: `Telegram 渠道未配置：请设置 ${TELEGRAM_BOT_TOKEN_ENV}` };
  const apiRoot = resolveApiRoot();
  if (!apiRoot)
    return { error: `Telegram 渠道未配置：${TELEGRAM_API_ROOT_ENV} 不是合法地址` };
  return { api: new Api(token, { apiRoot }), token };
}

async function sendAsync(ctx: ChannelSendContext): Promise<ChannelDeliveryResult> {
  const target = ctx.address?.trim() || "";
  if (!target)
    return {
      error: "Telegram 未绑定接收地址：请私聊 Bot 发送 /start 获取 Chat ID 并绑定，或由 TL 配置群组 ID",
    };
  const conn = getApi();
  if ("error" in conn) return { error: conn.error };
  try {
    const text = formatTelegramMessage(ctx);
    const keyboard = buildInlineKeyboard(ctx);
    await conn.api.sendMessage(
      target,
      text,
      keyboard ? { reply_markup: keyboard } : undefined,
    );
    return { error: null };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      error: `Telegram 投递失败：${msg.replaceAll(conn.token, "***").slice(0, 200) || "未知错误"}`,
    };
  }
}

function sendSync(ctx: ChannelSendContext): ChannelDeliveryResult {
  const token = process.env[TELEGRAM_BOT_TOKEN_ENV]?.trim();
  if (!token)
    return { error: `Telegram 渠道未配置：请设置 ${TELEGRAM_BOT_TOKEN_ENV}` };
  const target = ctx.address?.trim() || "";
  if (!target)
    return {
      error: "Telegram 未绑定接收地址：请私聊 Bot 发送 /start 获取 Chat ID 并绑定，或由 TL 配置群组 ID",
    };
  const apiRoot = resolveApiRoot();
  if (!apiRoot)
    return { error: `Telegram 渠道未配置：${TELEGRAM_API_ROOT_ENV} 不是合法地址` };
  const keyboard = buildInlineKeyboard(ctx);
  const body = JSON.stringify({
    chat_id: target,
    text: formatTelegramMessage(ctx),
    ...(keyboard ? { reply_markup: keyboard } : {}),
  });
  let response: string;
  try {
    response = execFileSync(
      "curl",
      [
        "--disable",
        "--silent",
        "--show-error",
        "--write-out",
        "\n%{http_code}",
        "--request",
        "POST",
        "--header",
        "Content-Type: application/json",
        "--header",
        "Expect:",
        "--max-time",
        String(TELEGRAM_TIMEOUT_MS / 1000),
        "--data-binary",
        body,
        `${apiRoot}/bot${token}/sendMessage`,
      ],
      {
        encoding: "utf8",
        timeout: TELEGRAM_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch {
    return { error: "Telegram 投递失败：请求超时或连接异常" };
  }
  const lines = response.split("\n");
  const code = (lines.pop() ?? "").trim();
  const raw = lines.join("\n");
  if (code !== "200")
    return { error: `Telegram 投递失败：返回 HTTP ${code || "未知状态"}` };
  try {
    const parsed = JSON.parse(raw) as { ok?: boolean; description?: string };
    return parsed?.ok
      ? { error: null }
      : { error: `Telegram 投递失败：${(parsed?.description ?? "未知错误").slice(0, 200)}` };
  } catch {
    return { error: "Telegram 投递失败：响应解析失败" };
  }
}

// 交互式 Webhook 处理：支持 /start（自助获取个人/群组 Chat ID）、/tasks（查本人任务）、
// 以及内联按钮回调（领取任务、批准/驳回转接申请）。所有权限均通过 bridge 走服务端校验。
type TgUpdate = {
  message?: {
    chat?: { id?: number; type?: string; title?: string };
    from?: { id?: number; username?: string };
    text?: string;
  };
  callback_query?: {
    id?: string;
    from?: { id?: number };
    message?: { chat?: { id?: number }; message_id?: number };
    data?: string;
  };
};

async function handleWebhook(
  req: Request,
  bridge: ChannelActionBridge,
): Promise<Response> {
  if (req.method !== "POST")
    return Response.json({ error: "仅支持 POST" }, { status: 405 });
  const expectedSecret = process.env[TELEGRAM_WEBHOOK_SECRET_ENV]?.trim();
  if (expectedSecret) {
    const got = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (got !== expectedSecret)
      return Response.json({ error: "Webhook Secret 校验失败" }, { status: 401 });
  }
  const conn = getApi();
  if ("error" in conn)
    return Response.json({ error: conn.error }, { status: 503 });

  const update = (await req.json().catch(() => null)) as TgUpdate | null;
  if (!update || typeof update !== "object")
    return Response.json({ ok: true });

  // 1. 文本指令：/start、/tasks
  const msg = update.message;
  if (msg?.chat?.id && typeof msg.text === "string") {
    const chatId = String(msg.chat.id);
    const cmd = msg.text.trim().split(/\s+/)[0].replace(/@\w+$/, "").toLowerCase();
    if (cmd === "/start" || cmd === "/id") {
      const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";
      const reply = isGroup
        ? `当前群组 Chat ID：${chatId}\n\n请由 TL/管理员在 Xteam「组织设置 → 外部通知渠道 → Telegram」填入此 ID 作为组织默认通知群。`
        : `你的个人 Telegram Chat ID：${chatId}\n\n请在 Xteam「组织设置 → 外部通知渠道 → Telegram」绑定此 ID，绑定后即可私聊接收任务通知、使用 /tasks 查看任务并点击按钮快捷操作。`;
      await conn.api.sendMessage(chatId, reply).catch(() => {});
      return Response.json({ ok: true, handled: cmd, chatId });
    }
    if (cmd === "/tasks") {
      const bound = bridge.findMemberByAddress("telegram", chatId);
      if (!bound) {
        await conn.api
          .sendMessage(
            chatId,
            `当前 Chat ID（${chatId}）尚未绑定 Xteam 账号，请先在 Xteam 网页端绑定后再查询。`,
          )
          .catch(() => {});
        return Response.json({ ok: true, handled: "/tasks", bound: false });
      }
      const list = bridge.listTasksForMember(bound.org, bound.member);
      const body =
        list.length === 0
          ? "当前暂无待办或进行中的任务。"
          : list
              .slice(0, 15)
              .map((t) => `#${t.id} [${t.stage}] ${t.title}（截止 ${t.due}）`)
              .join("\n");
      await conn.api
        .sendMessage(chatId, `你的任务清单（共 ${list.length} 项）：\n${body}`)
        .catch(() => {});
      return Response.json({ ok: true, handled: "/tasks", count: list.length });
    }
    return Response.json({ ok: true });
  }

  // 2. 内联按钮回调：tk:claim:<id> / tr:approve:<id> / tr:reject:<id>
  const cb = update.callback_query;
  if (cb?.id && cb.from?.id && typeof cb.data === "string") {
    const actorChatId = String(cb.from.id);
    const bound = bridge.findMemberByAddress("telegram", actorChatId);
    let feedback = "当前 Telegram 账号尚未在 Xteam 绑定，无法执行操作";
    if (bound) {
      const parts = cb.data.split(":");
      const taskId = Number(parts[2]);
      if (Number.isSafeInteger(taskId) && taskId > 0) {
        if (parts[0] === "tk" && parts[1] === "claim") {
          feedback = bridge.claimTask(bound.org, bound.member, taskId).message;
        } else if (
          parts[0] === "tr" &&
          (parts[1] === "approve" || parts[1] === "reject")
        ) {
          const requestId = parts.length >= 4 ? Number(parts[3]) : undefined;
          feedback = bridge.decideTransfer(
            bound.org,
            bound.member,
            taskId,
            parts[1],
            requestId,
          ).message;
        } else {
          feedback = "不支持的操作指令";
        }
      } else {
        feedback = "任务编号无效";
      }
    }
    await conn.api
      .answerCallbackQuery(cb.id, { text: feedback.slice(0, 180), show_alert: true })
      .catch(() => {});
    if (cb.message?.chat?.id) {
      await conn.api
        .sendMessage(String(cb.message.chat.id), `操作回执：${feedback}`)
        .catch(() => {});
    }
    return Response.json({ ok: true, handled: cb.data, feedback });
  }

  return Response.json({ ok: true });
}

export const telegramChannelPlugin: NotifyChannelPlugin = {
  name: "telegram",
  label: "Telegram",
  memberPlaceholder: "个人 Chat ID（私聊 Bot 发送 /start 获取）",
  orgPlaceholder: "群组 Chat ID（如 -1001234567890，拉 Bot 进群发 /start）",
  helpText:
    "私聊 Bot 发送 /start 获取个人 Chat ID（私聊定点通知且支持快捷按钮）；未绑定个人 ID 时自动回退组织群组。",
  enabled: () => !!process.env[TELEGRAM_BOT_TOKEN_ENV]?.trim(),
  fallbackAddress: () => process.env[TELEGRAM_CHAT_ID_ENV]?.trim() || null,
  sendAsync,
  sendSync,
  handleWebhook,
};
