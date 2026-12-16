// TL 日报定时入口自检（XT-305）：请求方法/路径/请求体与 Bearer 头、缺凭据
// 不发请求、非 2xx 与不可达的退出码、可选环境变量映射与缺省不落发送记录。
// 运行方式：node --test tests/daily-report.test.mjs（无需启动 Xteam 服务）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../scripts/daily-report.mjs", import.meta.url),
);
const report = {
  org: "alpha",
  date: "2026-12-14",
  tz_offset: 480,
  status_changes: { total: 0, by_kind: [], by_recipient: [], items: [] },
  blocked: [],
  due_soon: [],
  overdue: [],
  stale: [],
  pending: {
    counts: { submissions: 0, schedule_requests: 0, design_reviews: 0 },
    submissions: [],
    schedule_requests: [],
    design_reviews: [],
  },
};

// 清掉宿主终端可能设置的 XTEAM_* 变量，每个用例的环境完全由用例决定
function cleanEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("XTEAM_")),
  );
}

// 异步 spawn：同进程内的测试服务器依赖事件循环，不能用阻塞的 spawnSync
function runScript(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...cleanEnv(), ...env },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

// 记录请求并按 respond 回应的本地模拟服务；respond 可在用例中途替换
function startServer(respond) {
  const requests = [];
  const state = { respond };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const request = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: raw ? JSON.parse(raw) : null,
      };
      requests.push(request);
      state.respond(res, request);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        port: server.address().port,
        requests,
        respond: (fn) => {
          state.respond = fn;
        },
      }),
    );
  });
}

function reply(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

function stopServer(server) {
  server.close();
  server.closeAllConnections();
}

test("经 HTTP 调用 POST /api/reports/daily，携带 Bearer 凭据并输出日报 JSON", async () => {
  const { server, port, requests } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    const r = await runScript({
      XTEAM_TOKEN: "test-token",
      // 末尾斜杠不应拼出双斜杠路径
      XTEAM_BASE_URL: `http://127.0.0.1:${port}/`,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), report);
    assert.equal(r.stderr, "");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/api/reports/daily");
    assert.equal(requests[0].headers.authorization, "Bearer test-token");
    assert.match(requests[0].headers["content-type"], /^application\/json/);
    // 未配置任何可选项：请求体为空对象，缺省值全部交由服务端决定
    assert.deepEqual(requests[0].body, {});
    assert.ok(!r.stdout.includes("test-token"));
  } finally {
    stopServer(server);
  }
});

test("可选环境变量映射到 date/tz_offset/send/recipient", async () => {
  const { server, port, requests } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    const r = await runScript({
      XTEAM_TOKEN: "test-token",
      XTEAM_BASE_URL: `http://localhost:${port}`,
      XTEAM_REPORT_DATE: "2026-12-14",
      XTEAM_REPORT_TZ_OFFSET: "-300",
      XTEAM_REPORT_RECIPIENT: "a-lin",
      XTEAM_REPORT_SEND: "1",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(requests[0].url, "/api/reports/daily");
    assert.deepEqual(requests[0].body, {
      date: "2026-12-14",
      tz_offset: -300,
      send: true,
      recipient: "a-lin",
    });
  } finally {
    stopServer(server);
  }
});

test("XTEAM_REPORT_SEND 未设或为 0 时不请求落发送记录", async () => {
  const { server, port, requests } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    const base = {
      XTEAM_TOKEN: "test-token",
      XTEAM_BASE_URL: `http://127.0.0.1:${port}`,
    };
    const unset = await runScript({ ...base, XTEAM_REPORT_DATE: "2026-12-14" });
    assert.equal(unset.status, 0, unset.stderr);
    assert.deepEqual(requests[0].body, { date: "2026-12-14" });
    assert.ok(!("send" in requests[0].body));

    const zero = await runScript({ ...base, XTEAM_REPORT_SEND: "0" });
    assert.equal(zero.status, 0, zero.stderr);
    assert.deepEqual(requests[1].body, {});
    assert.ok(!("send" in requests[1].body));

    // 只指定接收人不等于发送：send 仍缺席，由服务端缺省为不落记录
    const recipientOnly = await runScript({
      ...base,
      XTEAM_REPORT_RECIPIENT: "a-lin",
    });
    assert.equal(recipientOnly.status, 0, recipientOnly.stderr);
    assert.deepEqual(requests[2].body, { recipient: "a-lin" });

    assert.ok(
      !JSON.stringify(requests.map((x) => x.body)).includes('"send":true'),
    );
  } finally {
    stopServer(server);
  }
});

test("缺少 XTEAM_TOKEN 时退出码 2 且未发出请求", async () => {
  const { server, port, requests } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    for (const token of [undefined, "", "   "]) {
      const env = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
      if (token !== undefined) env.XTEAM_TOKEN = token;
      const r = await runScript(env);
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /XTEAM_TOKEN/);
      assert.equal(r.stdout, "");
    }
    assert.equal(requests.length, 0);
  } finally {
    stopServer(server);
  }
});

test("服务端非 2xx 时退出码 1 并输出状态码与错误信息", async () => {
  const { server, port, requests, respond } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    const base = {
      XTEAM_TOKEN: "test-token",
      XTEAM_BASE_URL: `http://127.0.0.1:${port}`,
    };
    respond((res) =>
      reply(res, 500, { error: "服务异常，请检查本地初始化和服务日志" }),
    );
    const serverError = await runScript(base);
    assert.equal(serverError.status, 1, serverError.stderr);
    assert.match(serverError.stderr, /HTTP 500/);
    assert.match(serverError.stderr, /服务异常/);
    assert.equal(serverError.stdout, "");

    // 权限拒绝同样是非 2xx：退出码 1 并带出服务端原因
    respond((res) => reply(res, 403, { error: "仅 TL 可生成日报" }));
    const forbidden = await runScript(base);
    assert.equal(forbidden.status, 1, forbidden.stderr);
    assert.match(forbidden.stderr, /HTTP 403/);
    assert.match(forbidden.stderr, /仅 TL/);
    assert.equal(forbidden.stdout, "");

    // 非 JSON 错误体（如反向代理的 502 页面）同样报告状态码与原文
    respond((res) => {
      res.statusCode = 502;
      res.setHeader("content-type", "text/html");
      res.end("<html>Bad Gateway</html>");
    });
    const gateway = await runScript(base);
    assert.equal(gateway.status, 1, gateway.stderr);
    assert.match(gateway.stderr, /HTTP 502/);
    assert.match(gateway.stderr, /Bad Gateway/);
    assert.equal(gateway.stdout, "");
    assert.equal(requests.length, 3);
  } finally {
    stopServer(server);
  }
});

test("本地配置错误退出码 2 且未发出请求", async () => {
  const { server, port, requests } = await startServer((res) =>
    reply(res, 200, report),
  );
  try {
    const base = {
      XTEAM_TOKEN: "test-token",
      XTEAM_BASE_URL: `http://127.0.0.1:${port}`,
    };
    const badSettings = [
      [{ XTEAM_REPORT_SEND: "yes" }, /XTEAM_REPORT_SEND/],
      [{ XTEAM_REPORT_SEND: "true" }, /XTEAM_REPORT_SEND/],
      [{ XTEAM_REPORT_TZ_OFFSET: "UTC+8" }, /XTEAM_REPORT_TZ_OFFSET/],
      [{ XTEAM_REPORT_TZ_OFFSET: "480.5" }, /XTEAM_REPORT_TZ_OFFSET/],
      [{ XTEAM_TIMEOUT: "0" }, /XTEAM_TIMEOUT/],
    ];
    for (const [extra, pattern] of badSettings) {
      const r = await runScript({ ...base, ...extra });
      assert.equal(r.status, 2, JSON.stringify(extra));
      assert.match(r.stderr, pattern);
    }
    // 地址错误：非 http(s) 协议、内嵌凭据、明文 http 远程地址均拒绝
    const badUrls = [
      ["ftp://team.example.internal", /XTEAM_BASE_URL/],
      ["team.example.internal", /XTEAM_BASE_URL/],
      ["http://user:pass@127.0.0.1:3100", /用户名或密码/],
      ["http://198.51.100.7:3100", /明文/],
      ["http://team.example.internal", /明文/],
    ];
    for (const [url, pattern] of badUrls) {
      const r = await runScript({ ...base, XTEAM_BASE_URL: url });
      assert.equal(r.status, 2, url);
      assert.match(r.stderr, pattern);
    }
    assert.equal(requests.length, 0);
  } finally {
    stopServer(server);
  }
});

test("服务不可达或超时时退出码 1，不自动重试", async () => {
  const closed = await startServer((res) => reply(res, 200, report));
  const port = closed.port;
  await new Promise((resolve) => closed.server.close(resolve));
  closed.server.closeAllConnections();
  const refused = await runScript({
    XTEAM_TOKEN: "test-token",
    XTEAM_BASE_URL: `http://127.0.0.1:${port}`,
  });
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /未送达/);
  assert.match(refused.stderr, /XTEAM_BASE_URL/);
  assert.equal(refused.stdout, "");

  const hanging = await startServer(() => {}); // 挂起不响应，模拟超时
  try {
    const r = await runScript({
      XTEAM_TOKEN: "test-token",
      XTEAM_BASE_URL: `http://127.0.0.1:${hanging.port}`,
      XTEAM_TIMEOUT: "0.5",
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /超时/);
    assert.equal(r.stdout, "");
    assert.equal(hanging.requests.length, 1); // 超时后不自动重发
  } finally {
    stopServer(hanging.server);
  }
});
