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

test('缺少凭据与 stdin 非对象时报错', async () => {
  const noToken = await runCli(['list'], { XTEAM_TOKEN: '', TEAM_TOKEN: '' });
  assert.notEqual(noToken.status, 0);
  assert.match(noToken.stderr, /XTEAM_TOKEN/);
  const badBody = await runCli(['draft'], {}, 'null');
  assert.notEqual(badBody.status, 0);
  assert.match(badBody.stderr, /JSON 对象/);
});
