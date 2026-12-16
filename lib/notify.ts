// 通知渠道适配器（XT-304）：发送端（POST /notifications/send）按行上的 channel
// 选择适配器同步投递，成功置 sent，失败把可读原因写入 last_error 供重试；
// 通知失败不回滚已派任务。调用方只传摘要，不传令牌等敏感信息。
// dispatch() 是同步函数，适配器的 send 也必须同步返回结果：inbox 模拟收件箱
// 恒成功不联网；webhook 经 curl 同步投递（单条上限 5 秒）；其余渠道未接入，
// 统一返回模拟失败，便于验证失败重试与失败不回滚已派任务
import { execFileSync } from "node:child_process";

export type DeliveryResult = { error: string | null };

// 渠道适配器接口：send 同步投递 payload 给 recipient，成功返回 { error: null }，
// 失败返回不含地址与凭据的可读原因（落 last_error）；event 为事件类型
// （assign/reject/fail/daily_report…），供接收端区分通知含义
export type Channel = {
  name: string;
  send(payload: unknown, recipient: string, event?: string): DeliveryResult;
};

// 渠道路由（默认关闭）：新通知行缺省走 inbox 模拟收件箱；XTEAM_NOTIFY_CHANNEL
// =webhook 时改走 Webhook 渠道。其他取值一律按 inbox，避免配置笔误导致通知丢失
export const CHANNEL_ENV = "XTEAM_NOTIFY_CHANNEL";
// Webhook 接收地址（仅 http/https）；未配置时该渠道投递失败并注明「未配置」
export const WEBHOOK_URL_ENV = "XTEAM_NOTIFY_WEBHOOK_URL";
// 同步投递的单条上限（curl --max-time 与子进程超时一致），不超过 5 秒
export const WEBHOOK_TIMEOUT_MS = 5000;

export function defaultChannel(): string {
  return process.env[CHANNEL_ENV] === "webhook" ? "webhook" : "inbox";
}

// 外发前剔除敏感键名（含嵌套对象与数组）：摘要里本不应出现这些字段，这里
// 作为最后一道防线，避免未来事件误带凭据外发；不改动已落库的 payload。
// 剔除后只剩空壳的容器一并去掉，返回 undefined 表示整项不外发
const secretKey =
  /token|secret|passw(or)?d|authorization|api[_-]?key|cookie|credential/i;
export function redact(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item) => redact(item) ?? null);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) {
      if (secretKey.test(key)) continue;
      const safe = redact(item);
      if (safe !== undefined) out[key] = safe;
    }
    return Object.keys(out).length === 0 && Object.keys(source).length > 0
      ? undefined
      : out;
  }
  return value;
}

// 仅接受不含控制字符的 http/https 地址；缺失或不合法按「未配置」处理
function webhookUrl(): string | null {
  const raw = process.env[WEBHOOK_URL_ENV]?.trim();
  if (!raw || /[\x00-\x20\x7f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// curl 失败原因只按退出码/信号归类，不拼接 stderr、命令行或地址
// （地址与请求体可能含凭据或摘要，不得进入 last_error 与日志）
function curlFailure(error: unknown): string {
  const e = (error ?? {}) as {
    status?: number | null;
    signal?: string | null;
    code?: string | null;
  };
  const limit = WEBHOOK_TIMEOUT_MS / 1000;
  // 子进程超时由 Node 发送 SIGTERM 终止 curl，与 curl 自身的 28 同义
  if (e.signal === "SIGTERM") return `超时（上限 ${limit} 秒）`;
  if (e.signal) return `被信号 ${e.signal} 终止`;
  switch (e.code ?? e.status) {
    case "ENOENT":
      return "curl 不可用，请安装 curl 后重试";
    case "E2BIG":
      return "通知内容超过命令行长度上限";
    case 6:
      return "域名解析失败";
    case 7:
      return "无法连接接收端（连接被拒绝或不可达）";
    case 28:
      return `超时（上限 ${limit} 秒）`;
    case 35:
    case 60:
      return "TLS 握手或证书校验失败";
    case 52:
      return "接收端返回空响应";
    case 56:
      return "连接中断或接收数据失败";
    default:
      return `curl 退出码 ${e.status ?? "未知"}`;
  }
}

// Webhook 同步投递：JSON POST { event, recipient, payload }，仅 2xx 视为送达，
// 不跟随重定向（避免摘要被转发到第三方）；连接失败、超时、TLS 失败与非 2xx
// 均返回不含地址的原因，行置 failed 供下次 send 重试。首参 --disable 忽略
// 本机 curlrc，否则其中的 location 等配置会改写上述行为
export function deliverWebhook(
  recipient: string,
  payload: unknown,
  event?: string,
): DeliveryResult {
  const url = webhookUrl();
  if (!url)
    return {
      error: `Webhook 渠道未配置：请设置 ${WEBHOOK_URL_ENV}（http/https 地址）`,
    };
  const body = JSON.stringify({
    event: event ?? null,
    recipient,
    payload: redact(payload) ?? null,
  });
  let code: string;
  try {
    code = execFileSync(
      "curl",
      [
        "--disable",
        "--silent",
        "--show-error",
        "--output",
        process.platform === "win32" ? "NUL" : "/dev/null",
        "--write-out",
        "%{http_code}",
        "--request",
        "POST",
        "--header",
        "Content-Type: application/json",
        "--header",
        "Expect:",
        "--max-time",
        String(WEBHOOK_TIMEOUT_MS / 1000),
        "--data-binary",
        body,
        url,
      ],
      {
        encoding: "utf8",
        timeout: WEBHOOK_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();
  } catch (error) {
    return { error: `Webhook 投递失败：${curlFailure(error)}` };
  }
  if (/^2\d\d$/.test(code)) return { error: null };
  return {
    error: `Webhook 投递失败：接收端返回 HTTP ${code || "未知状态"}`,
  };
}

// 渠道注册表：新增渠道在此登记即可被发送端按 channel 选用
const channels = new Map<string, Channel>([
  ["inbox", { name: "inbox", send: () => ({ error: null }) }],
  [
    "webhook",
    {
      name: "webhook",
      send: (payload, recipient, event) =>
        deliverWebhook(recipient, payload, event),
    },
  ],
]);

// 发送端入口：按行上的 channel 分派；未知渠道按未接入模拟失败
export function deliver(row: {
  recipient: string;
  channel: string;
  payload: unknown;
  event_kind?: string;
}): DeliveryResult {
  const channel = channels.get(row.channel);
  if (!channel) return { error: `渠道 ${row.channel} 未接入，模拟发送失败` };
  return channel.send(row.payload, row.recipient, row.event_kind);
}
