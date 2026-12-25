import {runtimeMode} from "./runtime.ts";
// 通知渠道适配器（XT-304）：发送端（POST /notifications/send）按行上的 channel
// 选择适配器同步投递，成功置 sent，失败把可读原因写入 last_error 供重试；
// 通知失败不回滚已派任务。调用方只传摘要，不传令牌等敏感信息。
// dispatch() 是同步函数，适配器的 send 也必须同步返回结果：inbox 模拟收件箱
// 恒成功不联网；webhook 经 curl 同步投递（单条上限 5 秒）；email 经 Resend
// REST API 同步投递邮件（同款 curl，端点可覆盖）；其余渠道未接入，统一返回
// 模拟失败，便于验证失败重试与失败不回滚已派任务
import { execFileSync } from "node:child_process";
import { membership } from "./identity.ts";
import { store, type Notification } from "./store.ts";
import {
  enabledChannelPlugins,
  getChannelPlugin,
} from "./channels/registry.ts";

export type DeliveryResult = { error: string | null };

// 渠道适配器接口：send 同步投递 payload 给 recipient，成功返回 { error: null }，
// 失败返回不含地址与凭据的可读原因（落 last_error）；event 为事件类型
// （assign/reject/fail/daily_report…），供接收端区分通知含义；email 为按成员
// 解析出的收件邮箱（动态分发），缺省时由各渠道自身回退逻辑处理
export type Channel = {
  name: string;
  send(
    payload: unknown,
    recipient: string,
    event?: string,
    email?: string | null,
  ): DeliveryResult;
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
  claim: "任务已领取",
  progress_blocked: "任务阻塞告警",
  submit: "任务已提交验收",
  pass: "初审通过",
  reject: "任务打回返工",
  fail: "初审不通过",
  accept: "任务验收通过",
  transfer: "任务已转接",
  transfer_request: "任务转接待审批",
  transfer_reject: "任务转接被驳回",
  move_project: "任务已移动项目",
  requirement_deleted: "需求已删除",
  daily_report: "TL 日报",
};

export function defaultChannel(): string {
  const list = activeChannels();
  return list[0] ?? "inbox";
}

// 解析当前生效的通知渠道列表（支持多渠道同时落库与投递）：
// 1. 显式设置 XTEAM_NOTIFY_CHANNEL（支持逗号分隔，如 "email,telegram"）时严格按配置走；
// 2. 未设置时，自动检测已配置的真实外发通道（Resend 邮件 + 所有已启用的外部插件）；
// 3. 均未配置时回落到 ["inbox"]，保持单机演示与既有测试行为不变。
export function activeChannels(): string[] {
  if(runtimeMode()==="demo")return ["inbox"];
  const raw = process.env[CHANNEL_ENV]?.trim();
  if (raw) {
    const builtin = new Set(["inbox", "webhook", "email"]);
    const picked = raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => builtin.has(s) || !!getChannelPlugin(s));
    return picked.length > 0 ? [...new Set(picked)] : ["inbox"];
  }
  const auto: string[] = [];
  if (resendEnabled()) auto.push("email");
  for (const plugin of enabledChannelPlugins()) auto.push(plugin.name);
  return auto.length > 0 ? auto : ["inbox"];
}

// 通用外部渠道目标地址解析（平台无关）：
// 优先级：成员个人绑定（私聊） > 组织默认绑定（群组/频道） > 插件环境变量兜底
export function resolvePluginAddress(
  db: ReturnType<typeof store>,
  org: string,
  recipient: string,
  channelName: string,
): { address: string | null; scope: "member" | "org" | "env" | null } {
  const memberRow = db
    .prepare(
      "SELECT address FROM channel_bindings WHERE org=? AND scope='member' AND target_id=? AND channel=?",
    )
    .get(org, recipient, channelName) as { address: string } | undefined;
  if (memberRow?.address?.trim())
    return { address: memberRow.address.trim(), scope: "member" };
  const orgRow = db
    .prepare(
      "SELECT address FROM channel_bindings WHERE org=? AND scope='org' AND target_id=? AND channel=?",
    )
    .get(org, org, channelName) as { address: string } | undefined;
  if (orgRow?.address?.trim())
    return { address: orgRow.address.trim(), scope: "org" };
  const fallback = getChannelPlugin(channelName)?.fallbackAddress?.() ?? null;
  if (fallback) return { address: fallback, scope: "env" };
  return { address: null, scope: null };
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

// 发送端入口（同步）：内置渠道优先，其次查找已注册的外部插件
export function deliver(row: {
  org?: string;
  recipient: string;
  channel: string;
  payload: unknown;
  event_kind?: string;
  email?: string | null;
  address?: string | null;
  addressScope?: "member" | "org" | "env" | null;
}): DeliveryResult {
  const channel = channels.get(row.channel);
  if (channel)
    return channel.send(row.payload, row.recipient, row.event_kind, row.email);
  const plugin = getChannelPlugin(row.channel);
  if (plugin?.sendSync) {
    return plugin.sendSync({
      org: row.org ?? "",
      recipient: row.recipient,
      event: row.event_kind,
      payload: row.payload,
      address: row.address ?? null,
      addressScope: row.addressScope ?? null,
    });
  }
  return { error: `渠道 ${row.channel} 未接入，模拟发送失败` };
}

// 异步外发（不阻塞 Node.js 事件循环，供 flushAutoNotifications 使用）：
// 内置 email/webhook 走原生 fetch，外部可插拔子模块委托给 plugin.sendAsync
async function deliverAsync(row: {
  org: string;
  recipient: string;
  channel: string;
  payload: unknown;
  event_kind?: string;
  email?: string | null;
  address?: string | null;
  addressScope?: "member" | "org" | "env" | null;
}): Promise<DeliveryResult> {
  const plugin = getChannelPlugin(row.channel);
  if (plugin) {
    return plugin.sendAsync({
      org: row.org,
      recipient: row.recipient,
      event: row.event_kind,
      payload: row.payload,
      address: row.address ?? null,
      addressScope: row.addressScope ?? null,
    });
  }
  if (row.channel === "webhook") {
    const url = webhookUrl();
    if (!url)
      return {
        error: `Webhook 渠道未配置：请设置 ${WEBHOOK_URL_ENV}（http/https 地址）`,
      };
    const body = JSON.stringify({
      event: row.event_kind ?? null,
      recipient: row.recipient,
      payload: redact(row.payload) ?? null,
    });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      return res.status >= 200 && res.status < 300
        ? { error: null }
        : { error: `Webhook 投递失败：接收端返回 HTTP ${res.status}` };
    } catch {
      return { error: `Webhook 投递失败：请求超时或连接异常` };
    }
  }
  if (row.channel === "email") {
    const apiKey = process.env[RESEND_API_KEY_ENV]?.trim();
    if (!apiKey)
      return {
        error: `邮件渠道未配置：请设置 ${RESEND_API_KEY_ENV}（Resend API key）`,
      };
    const to = emailAddresses(row.email) ?? emailAddresses();
    if (!to)
      return {
        error: `邮件渠道未配置：收件人 ${row.recipient} 无邮箱，且 ${RESEND_EMAIL_TO_ENV} 未设置`,
      };
    const endpointRaw =
      process.env[RESEND_API_ENDPOINT_ENV]?.trim() ?? RESEND_DEFAULT_ENDPOINT;
    if (/[\x00-\x20\x7f]/.test(endpointRaw))
      return { error: "邮件渠道未配置：API 端点含空白或控制字符" };
    let endpoint: string;
    try {
      const u = new URL(endpointRaw);
      if (u.protocol !== "http:" && u.protocol !== "https:")
        return { error: "邮件渠道未配置：API 端点协议不是 http/https" };
      endpoint = u.href;
    } catch {
      return { error: "邮件渠道未配置：API 端点不是合法地址" };
    }
    const title = (row.payload as { title?: unknown } | null)?.title;
    const subject = `${emailSubjectByEvent[row.event_kind ?? ""] ?? "Xteam 通知"} · ${typeof title === "string" && title ? title : row.recipient}`;
    const body = JSON.stringify({
      from:
        process.env[RESEND_EMAIL_FROM_ENV]?.trim() || RESEND_DEFAULT_FROM,
      to,
      subject,
      html: emailBody(row.payload),
    });
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
      });
      const raw = await res.text();
      if (res.status !== 200)
        return { error: resendHttpError(String(res.status), raw) };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { error: resendHttpError("", raw) };
      }
      if (typeof parsed !== "object" || parsed === null || !("id" in parsed))
        return { error: resendHttpError("", raw) };
      return { error: null };
    } catch {
      return { error: `邮件投递失败：请求超时或连接异常` };
    }
  }
  return deliver(row);
}

// 事务提交后的自动外发：自动推送所有 pending 的非 inbox 渠道（email/webhook 及所有外部插件），
// 不触碰 inbox（保留给演示收件箱与既有测试手动 /notifications/send 验证）；
// 先原子抢占状态为 sending 防止并发重复发信，再经非阻塞异步投递；
// 失败记录 failed + last_error，不抛异常、不影响业务响应。
// 设置 XTEAM_NOTIFY_AUTO_SEND=0 可关闭自动推送。
export async function flushAutoNotifications(org?: string): Promise<void> {
  if (runtimeMode()==="demo" || process.env.XTEAM_NOTIFY_AUTO_SEND === "0") return;
  const db = store();
  let pending: Notification[] = [];
  try {
    pending = (
      org
        ? db
            .prepare(
              "SELECT * FROM notifications WHERE org=? AND status='pending' AND channel<>'inbox' ORDER BY id LIMIT 50",
            )
            .all(org)
        : db
            .prepare(
              "SELECT * FROM notifications WHERE status='pending' AND channel<>'inbox' ORDER BY id LIMIT 50",
            )
            .all()
    ) as Notification[];
    if (pending.length === 0) return;
  } finally {
    db.close();
  }

  for (const row of pending) {
    const db2 = store();
    let memberEmail: string | null = null;
    let resolvedAddress: string | null = null;
    let resolvedScope: "member" | "org" | "env" | null = null;
    let skipReason: string | null = null;
    let claimed = false;
    try {
      // 原子抢占：仅把仍为 pending 的行置为 sending，避免并发请求重复外发
      const res = db2
        .prepare(
          "UPDATE notifications SET status='sending' WHERE id=? AND status='pending'",
        )
        .run(row.id);
      if (!res.changes) continue;
      claimed = true;
      const ms = membership(db2, row.recipient, row.org);
      if (!ms || ms.status !== "active") {
        skipReason = "收件人已移出组织或非 active，跳过投递";
      } else if (row.channel === "email") {
        const mRow = db2
          .prepare("SELECT email FROM members WHERE id=?")
          .get(row.recipient) as { email: string | null } | undefined;
        memberEmail = mRow?.email?.trim() || null;
        if (!memberEmail) {
          skipReason = "收件人成员无邮箱，跳过投递（补全邮箱后重试）";
        }
      } else if (getChannelPlugin(row.channel)) {
        const resolved = resolvePluginAddress(
          db2,
          row.org,
          row.recipient,
          row.channel,
        );
        resolvedAddress = resolved.address;
        resolvedScope = resolved.scope;
      }
      if (skipReason) {
        db2
          .prepare(
            "UPDATE notifications SET status='skipped', last_error=? WHERE id=?",
          )
          .run(skipReason, row.id);
        continue;
      }
      db2
        .prepare("UPDATE notifications SET attempts=attempts+1 WHERE id=?")
        .run(row.id);
    } finally {
      db2.close();
    }
    if (!claimed) continue;

    let payloadObj: unknown;
    try {
      payloadObj = JSON.parse(row.payload);
    } catch {
      payloadObj = row.payload;
    }
    const result = await deliverAsync({
      org: row.org,
      recipient: row.recipient,
      channel: row.channel,
      payload: payloadObj,
      event_kind: row.event_kind,
      email: memberEmail,
      address: resolvedAddress,
      addressScope: resolvedScope,
    });
    const db3 = store();
    try {
      if (result.error)
        db3
          .prepare(
            "UPDATE notifications SET status='failed', last_error=? WHERE id=?",
          )
          .run(result.error, row.id);
      else
        db3
          .prepare(
            "UPDATE notifications SET status='sent', sent_at=CURRENT_TIMESTAMP, last_error=NULL WHERE id=?",
          )
          .run(row.id);
    } finally {
      db3.close();
    }
  }
}
