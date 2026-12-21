// XT-207 Skill 远程接入自检：明文拒绝、回环豁免、超时回读与批次幂等键。
// 运行方式：node --test tests/skill-remote.test.mjs（无需启动 Xteam 服务）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../skills/xteam/scripts/team.py', import.meta.url));

// 异步 spawn：同进程内的测试服务器依赖事件循环，不能用阻塞的 spawnSync
function runCli(args, env = {}, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [script, ...args], {
      env: { ...process.env, XTEAM_TOKEN: 'test-token', ...env },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

function startServer(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function stopServer(server) {
  server.close();
  server.closeAllConnections();
}

// 记录每个请求的方法、路径、Content-Type 与 JSON 正文；responder 返回 undefined 时挂起不响应
async function recordingServer(responder) {
  const requests = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ method: req.method, url: req.url, type: req.headers['content-type'], body });
      const result = responder(req, body);
      if (result === undefined) return;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(result));
    });
  });
  return { server, port, requests };
}

const jsonType = 'application/json';

test('明文 http 远程地址拒绝发送凭据', async () => {
  const byIp = await runCli(['list'], { XTEAM_BASE_URL: 'http://198.51.100.7:3100' });
  assert.notEqual(byIp.status, 0);
  assert.match(byIp.stderr, /明文/);
  assert.match(byIp.stderr, /凭据/);
  const byName = await runCli(['list'], { XTEAM_BASE_URL: 'http://team.example.internal' });
  assert.match(byName.stderr, /明文/);
  const bad = await runCli(['list'], { XTEAM_BASE_URL: 'ftp://team.example.internal' });
  assert.match(bad.stderr, /XTEAM_BASE_URL/);
});

test('本机回环地址豁免并携带 Bearer 凭据', async () => {
  let auth = null;
  const { server, port } = await startServer((req, res) => {
    auth = req.headers.authorization;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ tasks: [], me: { id: 1, role: 'dev' } }));
  });
  try {
    for (const host of ['localhost', '127.0.0.1']) {
      const r = await runCli(['list'], { XTEAM_BASE_URL: `http://${host}:${port}` });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).me.role, 'dev');
    }
    assert.equal(auth, 'Bearer test-token');
  } finally {
    stopServer(server);
  }
});

test('https 地址直接使用，不走明文拦截', async () => {
  const { server, port } = await startServer((req, res) => res.end('{}'));
  try {
    const r = await runCli(['list'], { XTEAM_BASE_URL: `https://127.0.0.1:${port}` });
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /明文/);
  } finally {
    stopServer(server);
  }
});

test('写操作超时先回读，不自动重发', async () => {
  const posts = [];
  const { server, port } = await startServer((req, res) => {
    if (req.method === 'POST') {
      posts.push(req.url);
      return; // 挂起不响应，模拟超时
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 7, version: 3, status: 1, history: [] }));
  });
  try {
    const r = await runCli(['claim', '7', '2', '确认领取'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' });
    assert.equal(r.status, 3, `stderr: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.unconfirmed, true);
    assert.equal(out.readback.id, 7);
    assert.equal(out.expected_version, 3);
    assert.deepEqual(posts, ['/api/tasks/7/claim']);
  } finally {
    stopServer(server);
  }
});

test('requirements version 使用复数 /versions 路径（回归：曾误用 /version 导致 404）', async () => {
  const paths = [];
  let bodies = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      paths.push(req.url);
      bodies.push(raw ? JSON.parse(raw) : null);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 9, version: 2, spec: { title: 't' } }));
    });
  });
  try {
    const r = await runCli(['requirements', 'version', '9'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}` },
      JSON.stringify({ title: 't' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(paths[0], '/api/requirements/9/versions', '必须打到复数 /versions');
    assert.deepEqual(bodies[0], { title: 't' });
  } finally {
    stopServer(server);
  }
});

test('requirements publish 仍打到单数 /publish 且透传 deliverable', async () => {
  const paths = [];
  const bodies = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      paths.push(req.url);
      bodies.push(raw ? JSON.parse(raw) : null);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 5, spec: {} }));
    });
  });
  try {
    const r = await runCli(['requirements', 'publish', '9', '--deliverable', 'Android'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}` }, JSON.stringify({ project: '移动端' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(paths[0], '/api/requirements/9/publish');
    assert.equal(bodies[0].deliverable, 'Android');
    assert.equal(bodies[0].project, '移动端');
  } finally {
    stopServer(server);
  }
});

test('batches 命令参数组装与 batch_key 传递', async () => {
  const bodies = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(raw);
      bodies.push(parsed);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ batch_key: parsed.batch_key, replayed: false, tasks: [1, 2] }));
    });
  });
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    const fixed = await runCli(['batches', 'create', '--batch-key', 'k-fix-1'], base,
      JSON.stringify({ items: [{ title: '登录' }] }));
    assert.equal(fixed.status, 0, fixed.stderr);
    assert.equal(JSON.parse(fixed.stdout).batch_key, 'k-fix-1');
    assert.equal(bodies[0].batch_key, 'k-fix-1');
    assert.equal(bodies[0].items.length, 1);

    const auto = await runCli(['batches', 'create'], base,
      JSON.stringify({ items: [{ title: '加固' }, { requirement: 3 }] }));
    assert.equal(auto.status, 0, auto.stderr);
    const out = JSON.parse(auto.stdout);
    assert.match(out.batch_key, /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
    assert.match(auto.stderr, new RegExp(`batch_key=${out.batch_key}`));
    assert.equal(bodies[1].items.length, 2);

    const noItems = await runCli(['batches', 'create'], base,
      JSON.stringify({ goal: '缺 items' }));
    assert.notEqual(noItems.status, 0);
    assert.match(noItems.stderr, /items/);
  } finally {
    stopServer(server);
  }
});

test('create 超时后用同一 request_key 幂等重放，避免重复建单', async () => {
  let count = 0;
  const keys = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      count += 1;
      keys.push(JSON.parse(raw).request_key);
      if (count === 1) return; // 首次挂起，模拟超时
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 7 }));
    });
  });
  try {
    const r = await runCli(['create'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' },
      JSON.stringify({ title: '登录', goal: 'g', acceptance: 'a', project: '移动端', assignee: 'lin', priority: 'P1', difficulty: '中等', days: 1, due: '2027-01-01' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).id, 7);
    assert.equal(keys.length, 2);
    assert.ok(keys[0], '应自动生成 request_key');
    assert.equal(keys[0], keys[1], '重放须复用同一 request_key');
    assert.match(r.stderr, /幂等重放/);
  } finally {
    stopServer(server);
  }
});

test('assign 携带自动生成的 request_key 且重放复用同键', async () => {
  let count = 0;
  const keys = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      count += 1;
      keys.push(JSON.parse(raw).request_key);
      if (count === 1) return;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 3 }));
    });
  });
  try {
    const r = await runCli(['assign', '5'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' },
      JSON.stringify({ title: '登录', goal: 'g', acceptance: 'a', project: '移动端', assignee: 'lin', priority: 'P1', difficulty: '中等', days: 1, due: '2027-01-01' }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(keys.length, 2);
    assert.ok(keys[0]);
    assert.equal(keys[0], keys[1]);
  } finally {
    stopServer(server);
  }
});

test('batches 超时后用同一 batch_key 幂等重放', async () => {
  let count = 0;
  const keys = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      count += 1;
      keys.push(JSON.parse(raw).batch_key);
      if (count === 1) return; // 首次挂起，模拟超时
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ batch_key: keys[0], replayed: true, tasks: [9] }));
    });
  });
  try {
    const r = await runCli(['batches', 'create', '--batch-key', 'k-retry'],
      { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' },
      JSON.stringify({ items: [{ title: '登录' }] }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).replayed, true);
    assert.deepEqual(keys, ['k-retry', 'k-retry']);
    assert.match(r.stderr, /幂等重放/);
  } finally {
    stopServer(server);
  }
});

test('progress 结构化字段上报且未提供时行为不变', async () => {
  const bodies = [];
  const { server, port } = await startServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ id: 5, version: 4, latest_progress: {} }));
    });
  });
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    // 结构化上报：不带 note，请求体只含提供的字段，note 不塞入
    const structured = await runCli(['progress', '5', '3', '--done', '已完成 A1',
      '--blocked', '等待测试账号', '--next', '验证取消'], base);
    assert.equal(structured.status, 0, structured.stderr);
    assert.deepEqual(bodies[0], { version: 3, done: '已完成 A1',
      blocked: '等待测试账号', next: '验证取消' });
    assert.ok(!('note' in bodies[0]));

    // 仅结构化无 note：请求体不含 note 键，交由服务端校验内容齐全
    const onlyStructured = await runCli(
      ['progress', '5', '3', '--eta', '2027-01-05', '--risk', '可能延期'], base);
    assert.equal(onlyStructured.status, 0, onlyStructured.stderr);
    assert.deepEqual(bodies[1], { version: 3, eta: '2027-01-05', risk: '可能延期' });

    // 结构化与 note 可组合
    const mixed = await runCli(
      ['progress', '5', '3', '备注', '--done', '完成联调'], base);
    assert.equal(mixed.status, 0, mixed.stderr);
    assert.deepEqual(bodies[2], { version: 3, note: '备注', done: '完成联调' });

    // 向后兼容：仅 note 的旧用法请求体与之前完全一致
    const legacy = await runCli(['progress', '5', '3', '常规备注'], base);
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.deepEqual(bodies[3], { version: 3, note: '常规备注' });
  } finally {
    stopServer(server);
  }
});

test('schedule 命令的方法、路径与请求体，可选字段缺省不发送', async () => {
  const view = () => ({ id: 12, version: 3, status: 1, spec: { days: 2 },
    schedule_requests: [{ id: 5, status: 'pending' }], history: [] });
  const { server, port, requests } = await recordingServer(view);
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    const both = await runCli(['schedule', 'apply', '12', '3', '联调环境排队',
      '--days', '3', '--due', '2027-01-08'], base);
    assert.equal(both.status, 0, both.stderr);
    assert.deepEqual(requests[0], { method: 'POST', url: '/api/tasks/12/schedule', type: jsonType,
      body: { version: 3, reason: '联调环境排队', days: 3, due: '2027-01-08' } });
    assert.equal(JSON.parse(both.stdout).schedule_requests[0].status, 'pending');

    // 只改截止日：days 缺省则不进入请求体，由服务端保留原估时
    const dueOnly = await runCli(['schedule', 'apply', '12', '3', '只改截止日',
      '--due', '2027-01-09'], base);
    assert.equal(dueOnly.status, 0, dueOnly.stderr);
    assert.deepEqual(requests[1].body, { version: 3, reason: '只改截止日', due: '2027-01-09' });
    assert.ok(!('days' in requests[1].body));

    // days 与 due 都缺省时在客户端报错，不发请求
    const missing = await runCli(['schedule', 'apply', '12', '3', '缺少目标值'], base);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /--days.*--due/);
    assert.equal(requests.length, 2);

    const approve = await runCli(['schedule', 'approve', '12', '3', '同意延期', '--request', '5'], base);
    assert.equal(approve.status, 0, approve.stderr);
    assert.deepEqual(requests[2], { method: 'POST', url: '/api/tasks/12/schedule/approve',
      type: jsonType, body: { version: 3, request: 5, note: '同意延期' } });

    const reject = await runCli(['schedule', 'reject', '12', '3', '--request', '5'], base);
    assert.equal(reject.status, 0, reject.stderr);
    assert.deepEqual(requests[3], { method: 'POST', url: '/api/tasks/12/schedule/reject',
      type: jsonType, body: { version: 3, request: 5 } });
    assert.ok(!('note' in requests[3].body));

    const cancel = await runCli(['schedule', 'cancel', '12', '3'], base);
    assert.equal(cancel.status, 0, cancel.stderr);
    assert.deepEqual(requests[4], { method: 'POST', url: '/api/tasks/12/schedule/cancel',
      type: jsonType, body: { version: 3 } });

    // list 只读：GET 任务并只输出 id、version 与 schedule_requests
    const list = await runCli(['schedule', 'list', '12'], base);
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual([requests[5].method, requests[5].url], ['GET', '/api/tasks/12']);
    assert.deepEqual(JSON.parse(list.stdout),
      { id: 12, version: 3, schedule_requests: [{ id: 5, status: 'pending' }] });
  } finally {
    stopServer(server);
  }
});

test('design 命令的方法、路径与请求体，可选字段缺省不发送', async () => {
  const view = () => ({ id: 12, version: 3, status: 1, spec: {},
    design_reviews: [{ id: 2, status: 'pending', stale: false }], history: [] });
  const { server, port, requests } = await recordingServer(view);
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    const full = await runCli(['design', 'submit', '12', '3', '方案：复用登录态',
      '--requirement-version', '2', '--attachment', 'att-7'], base);
    assert.equal(full.status, 0, full.stderr);
    assert.deepEqual(requests[0], { method: 'POST', url: '/api/tasks/12/design', type: jsonType,
      body: { version: 3, content: '方案：复用登录态', requirement_version: 2, attachment: 'att-7' } });
    assert.equal(JSON.parse(full.stdout).design_reviews[0].status, 'pending');

    const plain = await runCli(['design', 'submit', '12', '3', '未关联需求的方案'], base);
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(requests[1].body, { version: 3, content: '未关联需求的方案' });
    assert.ok(!('requirement_version' in requests[1].body));
    assert.ok(!('attachment' in requests[1].body));

    const approve = await runCli(['design', 'approve', '12', '3', '按此方案执行', '--request', '2'], base);
    assert.equal(approve.status, 0, approve.stderr);
    assert.deepEqual(requests[2], { method: 'POST', url: '/api/tasks/12/design/approve',
      type: jsonType, body: { version: 3, request: 2, note: '按此方案执行' } });

    const reject = await runCli(['design', 'reject', '12', '3', '--request', '2'], base);
    assert.equal(reject.status, 0, reject.stderr);
    assert.deepEqual(requests[3], { method: 'POST', url: '/api/tasks/12/design/reject',
      type: jsonType, body: { version: 3, request: 2 } });

    const list = await runCli(['design', 'list', '12'], base);
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual([requests[4].method, requests[4].url], ['GET', '/api/tasks/12']);
    assert.deepEqual(JSON.parse(list.stdout),
      { id: 12, version: 3, design_reviews: [{ id: 2, status: 'pending', stale: false }] });
  } finally {
    stopServer(server);
  }
});

test('list 遇到旧服务端缺少对应字段时报错，不输出空记录', async () => {
  const { server, port, requests } = await recordingServer(() => ({ id: 1, version: 0, history: [] }));
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    const schedule = await runCli(['schedule', 'list', '1'], base);
    assert.notEqual(schedule.status, 0);
    assert.match(schedule.stderr, /schedule_requests/);
    assert.equal(schedule.stdout, '');
    const design = await runCli(['design', 'list', '1'], base);
    assert.notEqual(design.status, 0);
    assert.match(design.stderr, /design_reviews/);
    assert.deepEqual(requests.map((r) => [r.method, r.url]),
      [['GET', '/api/tasks/1'], ['GET', '/api/tasks/1']]);
  } finally {
    stopServer(server);
  }
});

test('工期与方案动作超时回读：仅 schedule approve 带 expected_version', async () => {
  const { server, port, requests } = await recordingServer((req) => {
    if (req.method === 'POST') return; // 挂起不响应，模拟超时
    return { id: 12, version: 3, status: 1, history: [], schedule_requests: [], design_reviews: [] };
  });
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' };
    const approve = await runCli(['schedule', 'approve', '12', '3', '同意', '--request', '5'], base);
    assert.equal(approve.status, 3, approve.stderr);
    const out = JSON.parse(approve.stdout);
    assert.equal(out.unconfirmed, true);
    assert.equal(out.action, 'schedule approve');
    assert.equal(out.expected_version, 4);
    assert.equal(out.readback.id, 12);
    assert.match(out.hint, /schedule_requests/);
    assert.match(approve.stderr, /结果未确认/);

    // 方案提交不改 version：回执不提供 expected_version，提示按 design_reviews 核对
    const submit = await runCli(['design', 'submit', '12', '3', '方案正文'], base);
    assert.equal(submit.status, 3, submit.stderr);
    const design = JSON.parse(submit.stdout);
    assert.equal(design.action, 'design submit');
    assert.ok(!('expected_version' in design));
    assert.match(design.hint, /version 不变.*design_reviews/);
    assert.deepEqual(requests.map((r) => [r.method, r.url]), [
      ['POST', '/api/tasks/12/schedule/approve'], ['GET', '/api/tasks/12'],
      ['POST', '/api/tasks/12/design'], ['GET', '/api/tasks/12']]);
  } finally {
    stopServer(server);
  }
});

test('report daily：可选字段缺省不发送，不带 --send 按读取处理', async () => {
  const { server, port, requests } = await recordingServer((req, body) => ({
    org: 'demo', date: body.date ?? '2026-12-15', tz_offset: body.tz_offset ?? 480,
    window: {}, status_changes: {}, blocked: [], due_soon: [], overdue: [], stale: [],
    pending: { counts: { submissions: 0, schedule_requests: 0, design_reviews: 0 } } }));
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}` };
    const plain = await runCli(['report', 'daily'], base);
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(requests[0], { method: 'POST', url: '/api/reports/daily', type: jsonType, body: {} });
    assert.equal(JSON.parse(plain.stdout).date, '2026-12-15');

    const west = await runCli(['report', 'daily', '--date', '2027-01-04', '--tz-offset', '-300'], base);
    assert.equal(west.status, 0, west.stderr);
    assert.deepEqual(requests[1].body, { date: '2027-01-04', tz_offset: -300 });
    assert.ok(!('send' in requests[1].body));
    assert.equal(JSON.parse(west.stdout).tz_offset, -300);

    // 读取失败只报不可达，不触发回读与 unconfirmed
    await stopServer(server);
    const dropped = await runCli(['report', 'daily'], base);
    assert.notEqual(dropped.status, 0);
    assert.notEqual(dropped.status, 3);
    assert.match(dropped.stderr, /读取操作可安全重试/);
  } finally {
    stopServer(server);
  }
});

test('report daily --send 按写操作超时回读 notifications，--recipient 不单独生效', async () => {
  const { server, port, requests } = await recordingServer((req) => {
    if (req.method === 'POST') return; // 挂起不响应，模拟超时
    return [{ id: 9, event_kind: 'daily_report', recipient: 'lin', payload: { date: '2027-01-04' } }];
  });
  try {
    const base = { XTEAM_BASE_URL: `http://127.0.0.1:${port}`, XTEAM_TIMEOUT: '1' };
    const sent = await runCli(['report', 'daily', '--send', '--date', '2027-01-04',
      '--tz-offset', '0', '--recipient', 'lin'], base);
    assert.equal(sent.status, 3, sent.stderr);
    assert.deepEqual(requests[0], { method: 'POST', url: '/api/reports/daily', type: jsonType,
      body: { date: '2027-01-04', tz_offset: 0, recipient: 'lin', send: true } });
    assert.deepEqual([requests[1].method, requests[1].url], ['GET', '/api/notifications']);
    const out = JSON.parse(sent.stdout);
    assert.equal(out.unconfirmed, true);
    assert.equal(out.action, 'report daily');
    assert.equal(out.readback[0].event_kind, 'daily_report');
    assert.match(out.hint, /daily_report.*幂等/);
    assert.ok(!('expected_version' in out));

    const orphan = await runCli(['report', 'daily', '--recipient', 'lin'], base);
    assert.notEqual(orphan.status, 0);
    assert.match(orphan.stderr, /--recipient.*--send/);
    assert.equal(requests.length, 2);
  } finally {
    stopServer(server);
  }
});

test('缺少凭据与 stdin 非对象时报错', async () => {
  const noToken = await runCli(['list'], { XTEAM_TOKEN: '', TEAM_TOKEN: '' });
  assert.notEqual(noToken.status, 0);
  assert.match(noToken.stderr, /XTEAM_TOKEN/);
  const badBody = await runCli(['draft'], {}, 'null');
  assert.notEqual(badBody.status, 0);
  assert.match(badBody.stderr, /JSON 对象/);
});
