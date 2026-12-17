import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { dispatch } from "../lib/workflow.ts";
import { authMode, clientConfig, handleAuth, revokeSession } from "../lib/auth.ts";

test("Supabase 会话取人、过期拒绝、退出失效、未加入组织及模式回落", async (t) => {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "auth-test-"));
  process.chdir(dir);
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-0123456789";
  t.after(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_JWT_SECRET;
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const sign = (claims, secret = process.env.SUPABASE_JWT_SECRET) => {
    const head = enc({ alg: "HS256", typ: "JWT" });
    const body = enc(claims);
    const sig = createHmac("sha256", secret)
      .update(`${head}.${body}`)
      .digest("base64url");
    return `${head}.${body}.${sig}`;
  };
  const now = () => Math.floor(Date.now() / 1000);
  const access = (over = {}, secret) =>
    sign(
      {
        sub: "user-a",
        email: "alice@x.dev",
        exp: now() + 3600,
        jti: "sess-a",
        iss: "https://test.supabase.co/auth/v1",
        ...over,
      },
      secret,
    );

  // 环境变量齐备即启用 Supabase 模式，anon key 可下发客户端
  assert.equal(authMode(), "supabase");
  assert.deepEqual(clientConfig(), {
    mode: "supabase",
    url: "https://test.supabase.co",
    anonKey: "anon-key",
  });

  await import("../init.mjs");

  // Supabase 模式下尚未提供 team.json：已验证用户也明确视为未加入组织
  assert.throws(() => dispatch(["tasks"], "GET", access(), null), {
    status: 403,
  });

  // 成员表按邮箱映射已验证会话（大小写不敏感）
  writeFileSync(
    ".local/team.json",
    JSON.stringify({
      orgs: [
        {
          id: "alpha",
          name: "组织甲",
          projects: [{ name: "移动端", owner: "alice" }],
        },
      ],
      members: [
        {
          id: "alice",
          name: "甲负责人",
          role: "tl",
          org: "alpha",
          token: "token-alice-0123456789",
          email: "Alice@X.dev",
        },
        {
          id: "bob",
          name: "乙开发",
          role: "dev",
          org: "alpha",
          token: "token-bob-0123456789",
          email: "bob@x.dev",
        },
      ],
    }),
  );

  // 有效会话从服务端取人，返回本人组织数据
  const board = dispatch(["tasks"], "GET", access(), null);
  assert.equal(board.me.id, "alice");
  assert.equal(board.me.role, "tl");
  assert.equal(board.users.length, 2);
  assert.equal(board.projects.length, 1);

  // 无效签名、错误签发方、过期或格式错误的会话一律 401
  assert.throws(() => dispatch(["tasks"], "GET", access({}, "wrong-secret"), null), {
    status: 401,
  });
  assert.throws(
    () =>
      dispatch(
        ["tasks"],
        "GET",
        access({ iss: "https://evil.supabase.co/auth/v1" }),
        null,
      ),
    { status: 401 },
  );
  assert.throws(() => dispatch(["tasks"], "GET", access({ exp: now() - 10 }), null), {
    status: 401,
  });
  assert.throws(() => dispatch(["tasks"], "GET", "不是令牌", null), {
    status: 401,
  });

  // 无邮箱或邮箱未匹配成员：明确的未加入组织响应，不是崩溃
  assert.throws(
    () => dispatch(["tasks"], "GET", access({ email: undefined }), null),
    { status: 403 },
  );
  assert.throws(
    () =>
      dispatch(
        ["tasks"],
        "GET",
        access({ sub: "user-x", email: "stranger@x.dev" }),
        null,
      ),
    { status: 403 },
  );

  // 另一账号登录后独立解析身份，各自只看本组织数据，无前一账号缓存
  const bobToken = access({ sub: "user-b", email: "bob@x.dev", jti: "sess-b" });
  const bobBoard = dispatch(["tasks"], "GET", bobToken, null);
  assert.equal(bobBoard.me.id, "bob");
  assert.equal(bobBoard.me.role, "dev");
  assert.equal(bobBoard.tasks.length, 0);

  // 服务端撤销会话后旧凭据不能再读任务，另一账号不受影响
  assert.equal(revokeSession(access()), true);
  assert.throws(() => dispatch(["tasks"], "GET", access(), null), {
    status: 401,
  });
  assert.equal(dispatch(["tasks"], "GET", bobToken, null).me.id, "bob");

  // 配置与退出接口
  const config = await handleAuth(
    ["auth", "config"],
    new Request("https://x/api/auth/config"),
  );
  assert.deepEqual(await config.json(), {
    mode: "supabase",
    url: "https://test.supabase.co",
    anonKey: "anon-key",
  });
  const out = await handleAuth(
    ["auth", "logout"],
    new Request("https://x/api/auth/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + bobToken },
    }),
  );
  assert.equal(out.status, 200);
  assert.throws(() => dispatch(["tasks"], "GET", bobToken, null), {
    status: 401,
  });
  await assert.rejects(
    () =>
      handleAuth(
        ["auth", "unknown"],
        new Request("https://x/api/auth/unknown"),
      ),
    { status: 404 },
  );

  // 未配置环境变量时回落本地演示身份，现有凭据继续可用
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_JWT_SECRET;
  unlinkSync(".local/team.json");
  assert.equal(authMode(), "local");
  const keys = JSON.parse(readFileSync(".local/keys.json"));
  assert.equal(dispatch(["tasks"], "GET", keys.tl, null).me.id, "tl");
});
