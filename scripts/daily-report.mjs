// TL 日报定时入口（XT-305）：经 HTTP 调用运行中的 Xteam 服务
// POST /api/reports/daily。不直接加载 lib，权限、参数与状态校验全部由服务端
// 完成，与网页和 Skill 走同一条路径。
//
// 本脚本每次只执行一次，不常驻，也不注册或安装 cron/launchd；需要定时由外部
// 调度器调用 pnpm report:daily（或本脚本）。缺省不落发送记录（不外发），仅
// XTEAM_REPORT_SEND=1 时才请求 send=true。
//
// 环境变量：
//   XTEAM_BASE_URL          服务地址，缺省 http://127.0.0.1:3100。与 team.py
//                           一致：明文 http 只允许本机回环地址，远程须用 HTTPS；
//                           不走环境或系统代理，凭据只发给该地址
//   XTEAM_TOKEN             TL 凭据，必填；缺失即退出码 2，不回落演示密钥
//   XTEAM_REPORT_DATE       报告日 YYYY-MM-DD，可选；缺省由服务端取组织时区昨日
//   XTEAM_REPORT_TZ_OFFSET  组织时区分钟偏移，可选（480 为 UTC+8，-300 为 UTC-5）；
//                           缺省用服务端默认
//   XTEAM_REPORT_SEND       仅设为 1 时请求 send=true 落一条发送记录（幂等键
//                           report:{org}:{date}:{recipient}），缺省或 0 不落
//   XTEAM_REPORT_RECIPIENT  发送记录接收人，可选；缺省由服务端取 TL 本人
//   XTEAM_TIMEOUT           请求超时秒数，可选，缺省 30
//
// 退出码：0 成功，stdout 输出日报 JSON；1 请求已发出但失败（非 2xx、不可达或
// 超时），stderr 输出错误；2 本地配置错误，未发出任何请求。
import http from "node:http";
import https from "node:https";

const DEFAULT_BASE = "http://127.0.0.1:3100";
const DEFAULT_TIMEOUT = 30;
const REQUEST_PATH = "/api/reports/daily";
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

class ConfigError extends Error {}

function configError(message) {
  throw new ConfigError(message);
}

// 空白值视同未设置，避免调度器环境里 export XTEAM_REPORT_DATE= 误传空串
function setting(env, name) {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function resolveBase(env) {
  const raw = setting(env, "XTEAM_BASE_URL") ?? DEFAULT_BASE;
  let parsed = null;
  try {
    parsed = new URL(raw);
  } catch {}
  if (!parsed || !["http:", "https:"].includes(parsed.protocol))
    configError("XTEAM_BASE_URL 必须是完整的 http(s)://主机[:端口] 地址");
  if (parsed.username || parsed.password)
    configError("XTEAM_BASE_URL 不得内嵌用户名或密码");
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (parsed.protocol === "http:" && !LOCAL_HOSTS.has(host))
    configError(
      `拒绝向明文 http 远程地址发送凭据（${raw}）。远程接入请改用可信 HTTPS 地址；` +
        "本机演示地址（127.0.0.1、localhost、::1）不受限制",
    );
  return raw.replace(/\/+$/, "");
}

// 只携带实际设置的选项，未设置的字段保持缺席，缺省值全部交由服务端决定
function buildBody(env) {
  const body = {};
  const date = setting(env, "XTEAM_REPORT_DATE");
  if (date) body.date = date;
  const offset = setting(env, "XTEAM_REPORT_TZ_OFFSET");
  if (offset !== undefined) {
    const minutes = Number(offset);
    if (!Number.isInteger(minutes))
      configError(
        "XTEAM_REPORT_TZ_OFFSET 必须为整数分钟偏移，如 480（UTC+8）、-300（UTC-5）",
      );
    body.tz_offset = minutes;
  }
  const send = setting(env, "XTEAM_REPORT_SEND");
  if (send !== undefined && send !== "0" && send !== "1")
    configError("XTEAM_REPORT_SEND 只接受 1（落发送记录）或 0/留空（不落）");
  if (send === "1") body.send = true;
  const recipient = setting(env, "XTEAM_REPORT_RECIPIENT");
  if (recipient) body.recipient = recipient;
  return body;
}

function resolveTimeout(env) {
  const raw = setting(env, "XTEAM_TIMEOUT");
  if (raw === undefined) return DEFAULT_TIMEOUT;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0)
    configError("XTEAM_TIMEOUT 必须为正数秒数");
  return seconds;
}

// 单次请求不复用连接：响应后即关闭，脚本不因 keep-alive 等待而延迟退出
function post(url, headers, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const req = transport.request(
      url,
      { method: "POST", headers, timeout: timeoutMs, agent: false },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode, raw }));
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error(`请求超时（${timeoutMs / 1000} 秒内未完成）`)),
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function main(env) {
  const token = setting(env, "XTEAM_TOKEN");
  if (!token)
    configError(
      "请先在环境变量 XTEAM_TOKEN 配置 TL 凭据（本脚本不读取演示密钥）",
    );
  const base = resolveBase(env);
  const body = buildBody(env);
  const timeout = resolveTimeout(env);
  const payload = JSON.stringify(body);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: "Bearer " + token,
    "Content-Length": Buffer.byteLength(payload),
  };
  let response;
  try {
    response = await post(
      new URL(base + REQUEST_PATH),
      headers,
      payload,
      timeout * 1000,
    );
  } catch (error) {
    console.error(
      `请求未送达（${error.message}）：请检查 XTEAM_BASE_URL 与服务是否运行`,
    );
    return 1;
  }
  let data = null;
  try {
    data = JSON.parse(response.raw);
  } catch {}
  if (response.status < 200 || response.status >= 300) {
    const detail = data?.error ?? response.raw.trim().slice(0, 500);
    console.error(`日报请求失败：HTTP ${response.status} ${detail}`);
    return 1;
  }
  if (!data || typeof data !== "object") {
    console.error("日报请求失败：服务返回了无法解析的内容");
    return 1;
  }
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  return 0;
}

main(process.env).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    if (error instanceof ConfigError) {
      console.error(`配置错误：${error.message}`);
      process.exitCode = 2;
    } else {
      console.error(error);
      process.exitCode = 1;
    }
  },
);
