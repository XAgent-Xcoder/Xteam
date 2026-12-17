// 通知渠道适配器（XT-304）：发送端（POST /notifications/send）按行上的 channel
// 选择适配器同步投递，成功置 sent，失败把可读原因写入 last_error 供重试；
// 通知失败不回滚已派任务。调用方只传摘要，不传令牌等敏感信息。
// dispatch() 是同步函数，适配器的 send 也必须同步返回结果：inbox 模拟收件箱
// 恒成功不联网；webhook 经 curl 同步投递（单条上限 5 秒）；email 经 Resend
// REST API 同步投递邮件（同款 curl，端点可覆盖）；其余渠道未接入，统一返回
// 模拟失败，便于验证失败重试与失败不回滚已派任务
import { execFileSync } from "node:child_process";

export type DeliveryResult = { error: string | null };

// 渠道适配器接口：send 同步投递 payload 给 recipient，成功返回 { error: null }，
// 失败返回不含地址与凭据的可读原因（落 last_error）；event 为事件类型
// （assign/reject/fail/daily_report…），供接收端区分通知含义；email 为按成员
// 解析出的收件邮箱（动态分发），缺省时由各渠道自身回退逻辑处理
export type Channel = {
  name: string;
  send(payload: unknown, recipient: string, event?: string, email?: string | null): DeliveryResult;
};

// 渠道路由（默认关闭）：新通知行缺省走 inbox 模拟收件箱；XTEAM_NOTIFY_CHANNEL
// =webhook 时改走 Webhook 渠道，=email 时改走 Resend 邮件渠道。其他取值一律按
// inbox，避免配置笔误导致通知丢失
export const CHANNEL_ENV = "XTEAM_NOTIFY_CHANNEL";
// Webhook 接收地址（仅 http/https）；未配置时该渠道投递失败并注明「未配置」
export const WEBHOOK_URL_ENV = "XTEAM_NOTIFY_WEBHOOK_URL";
// 同步投递的单条上限（curl --max-time 与子进程超时一致），不超过 5 秒
export const WEBHOOK_TIMEOUT_MS = 5000;

// Resend 邮件渠道（XT-304 预留的 email 渠道接入）：走 Resend REST API
// （POST /emails，Authorization: Bearer <API key>），与 webhook 同款同步 curl
// 投递，不引第三方依赖。SMTP 与 REST 共用同一把 API key，REST 更贴合本仓库
// 已有的外发模式，故选用 REST。收件人地址、发件人与 API 端点均经环境变量配置，
// 端点可覆盖以便在本地 mock 服务下验证逻辑（测试不触网、不烧真实 key）。
export const RESEND_API_KEY_ENV = "RESEND_API_KEY";
// 收件邮箱（必填）：演示成员暂无邮箱，先固定发到此地址，后续可改按成员邮箱
export const RESEND_EMAIL_TO_ENV = "XTEAM_NOTIFY_EMAIL_TO";
// 发件人（可选）：缺省用 Resend 内置测试地址，自定义域名后改为已验证地址
export const RESEND_EMAIL_FROM_ENV = "XTEAM_NOTIFY_EMAIL_FROM";
export const RESEND_DEFAULT_FROM = "onboarding@resend.dev";
// Resend API 端点（可选，缺省生产地址）；仅 http/https，覆盖用于本地 mock 测试
export const RESEND_API_ENDPOINT_ENV = "RESEND_API_ENDPOINT";
export const RESEND_DEFAULT_ENDPOINT = "https://api.resend.com/emails";
// 邮件同步投递单条上限，与 webhook 一致（curl --max-time 与子进程超时）
export const EMAIL_TIMEOUT_MS = 5000;
// 事件类型 → 邮件主题前缀（不含收件人标识，仅人可读分类）
const emailSubjectByEvent: Record<string, string> = {
  assign: "任务派发",
  batch_assign: "任务派发",
  reject: "任务打回返工",
  fail: "初审不通过",
  daily_report: "TL 日报",
};

export function defaultChannel(): string {
  switch (process.env[CHANNEL_ENV]) {
    case "webhook":
      return "webhook";
    case "email":
      return "email";
    default:
      return "inbox";
  }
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

// 底层 Resend 发送：给已校验的收件列表与成品邮件发出去，返回投递结果。
// 业务通知（deliverEmail）与准入邮件（mailer.ts 经 resendEnabled() 判断后）
// 共用这一个引擎，配置只有一套：RESEND_API_KEY 与发件人 XTEAM_NOTIFY_EMAIL_FROM
export function resendSend(args: {
  to: string[];
  subject: string;
  html: string;
}): DeliveryResult {
  const apiKey = process.env[RESEND_API_KEY_ENV]?.trim();
  if (!apiKey)
    return {
      error: `邮件渠道未配置：请设置 ${RESEND_API_KEY_ENV}（Resend API key）`,
    };
  const endpointRaw =
    process.env[RESEND_API_ENDPOINT_ENV]?.trim() ?? RESEND_DEFAULT_ENDPOINT;
  if (/[\x00-\x20\x7f]/.test(endpointRaw))
    return { error: "邮件渠道未配置：API 端点含空白或控制字符" };
  let endpoint: string;
  try {
    const url = new URL(endpointRaw);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return { error: "邮件渠道未配置：API 端点协议不是 http/https" };
    endpoint = url.href;
  } catch {
    return { error: "邮件渠道未配置：API 端点不是合法地址" };
  }
  const body = JSON.stringify({
    from:
      process.env[RESEND_EMAIL_FROM_ENV]?.trim() || RESEND_DEFAULT_FROM,
    to: args.to,
    subject: args.subject,
    html: args.html,
  });
  let response: string;
  try {
    // 首参 --disable 忽略本机 curlrc，与 webhook 渠道行为一致；write-out
    // 以换行分隔回读「响应体\n状态码」。不能用 NUL：execFileSync 会拒绝
    // 含空字节的参数（ERR_INVALID_ARG_VALUE），而状态码自身不含换行，
    // 取最后一行即状态码，响应体为前缀，两者都不可信、分开解析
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
        `Authorization: Bearer ${apiKey}`,
        "--header",
        "Expect:",
        "--max-time",
        String(EMAIL_TIMEOUT_MS / 1000),
        "--data-binary",
        body,
        endpoint,
      ],
      { encoding: "utf8", timeout: EMAIL_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    return { error: `邮件投递失败：${curlFailure(error)}` };
  }
  const lines = response.split("\n");
  const code = (lines.pop() ?? "").trim();
  const raw = lines.join("\n");
  if (code !== "200") return { error: resendHttpError(code, raw) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: resendHttpError("", raw) };
  }
  if (typeof parsed !== "object" || parsed === null || !("id" in parsed))
    return { error: resendHttpError("", raw) };
  return { error: null };
}

// Resend 是否已配置 API key：准入邮件（lib/mailer.ts）据此选择真实外发，
// 未配置时回落本地模拟收件箱，XT-107 的测试与演示行为不受影响
export function resendEnabled(): boolean {
  return !!process.env[RESEND_API_KEY_ENV]?.trim();
}

// 仅接受不含空白与控制字符的邮箱地址；解析收件人列表（逗号分隔），
// 缺省或含非法项按「未配置」处理，避免笔误把邮件发到错误地址
function emailAddresses(raw?: string | null): string[] | null {
  const source = (raw ?? process.env[RESEND_EMAIL_TO_ENV] ?? "").trim();
  if (!source || /[\x00-\x20\x7f]/.test(source)) return null;
  const list = source.split(",").map((item) => item.trim()).filter(Boolean);
  if (list.length === 0) return null;
  const re = /^[^\s@<>][^\s@<>]*@[\w-]+(?:\.[\w-]+)+$/;
  return list.every((addr) => re.test(addr) && addr.length <= 200)
    ? list
    : null;
}

// HTML 转义与正文渲染：payload 逐行输出「键：值」，嵌套容器序列化为 JSON 文本，
// 值先转义再拼入，防止摘要内容被当作标签注入
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch),
  );
}
function emailBody(payload: unknown): string {
  const safe = redact(payload);
  const rows = (safe && typeof safe === "object" ? Object.entries(safe as Record<string, unknown>) : [])
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => {
      const text =
        typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
      return `<tr><td style="padding:4px 8px;border:1px solid #ddd;white-space:nowrap">${escapeHtml(key)}</td><td style="padding:4px 8px;border:1px solid #ddd">${escapeHtml(text)}</td></tr>`;
    })
    .join("");
  return `<table style="border-collapse:collapse;font-size:14px">${rows}</table>`;
}

// Resend 返回体中的 message 字段（截断到 200 字），解析失败返回空串；
// 不回显端点、发件人或 API key，错误文本会落 last_error 并在 TL 台账展示
function resendMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed?.message === "string" && parsed.message.trim())
      return parsed.message.trim().slice(0, 200);
  } catch {
    // 非 JSON 响应体按无详情处理
  }
  return "";
}

// Resend HTTP 状态按语义归类；000/空状态是 curl 未能建连或无响应，
// 同样按连接失败归类而不是抛裸状态码
function resendHttpError(code: string, raw: string): string {
  const detail = resendMessage(raw);
  const suffix = detail ? `：${detail}` : "";
  switch (Number(code)) {
    case 401:
    case 403:
      return "Resend 凭据无效或无权发信，请核对 API key";
    case 422:
      return `Resend 校验发信参数失败${suffix}`;
    case 429:
      return "Resend 限流，请稍后重试";
    case 0:
      return "无法连接 Resend（连接被拒绝或不可达）";
    default:
      return /^\d+$/.test(code)
        ? `Resend 返回 HTTP ${code}${suffix}`
        : "邮件投递失败：接收端返回空响应";
  }
}

// 邮件同步投递（Resend REST）：POST { from, to, subject, html }，
// 仅 HTTP 200 且响应体是含 id 的对象才算送达；不跟随重定向，curl 连接
// 失败与超时沿用 curlFailure 归类，非 200 按 Resend 状态语义归类，
// 错误均不含端点、发件人与 API key，行置 failed 供下次 send 重试。
// email 为发送端按成员解析出的收件地址（动态分发），优先于
// XTEAM_NOTIFY_EMAIL_TO 的固定回退值；两者皆缺时明确报「未配置」
export function deliverEmail(
  recipient: string,
  payload: unknown,
  event?: string,
  email?: string | null,
): DeliveryResult {
  const apiKey = process.env[RESEND_API_KEY_ENV]?.trim();
  if (!apiKey)
    return {
      error: `邮件渠道未配置：请设置 ${RESEND_API_KEY_ENV}（Resend API key）`,
    };
  const to = emailAddresses(email) ?? emailAddresses();
  if (!to)
    return {
      error: `邮件渠道未配置：收件人 ${recipient} 无邮箱，且 ${RESEND_EMAIL_TO_ENV} 未设置`,
    };
  const title = (payload as { title?: unknown } | null)?.title;
  const subject = `${emailSubjectByEvent[event ?? ""] ?? "Xteam 通知"} · ${typeof title === "string" && title ? title : recipient}`;
  return resendSend({ to, subject, html: emailBody(payload) });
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
  [
    "email",
    {
      name: "email",
      send: (payload, recipient, event, email) =>
        deliverEmail(recipient, payload, event, email),
    },
  ],
]);

// 发送端入口：按行上的 channel 分派；未知渠道按未接入模拟失败；
// email 为按成员解析的收件地址，仅 email 渠道消费，其余渠道忽略
export function deliver(row: {
  recipient: string;
  channel: string;
  payload: unknown;
  event_kind?: string;
  email?: string | null;
}): DeliveryResult {
  const channel = channels.get(row.channel);
  if (!channel) return { error: `渠道 ${row.channel} 未接入，模拟发送失败` };
  return channel.send(row.payload, row.recipient, row.event_kind, row.email);
}
