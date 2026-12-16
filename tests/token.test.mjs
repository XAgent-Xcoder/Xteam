import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as org } from "../lib/org.ts";
import { handleTokens } from "../lib/auth.ts";
import { store } from "../lib/store.ts";

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "personal-tokens-"));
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

const spec = (assignee) => ({
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  assignee,
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
});

test("演示模式签发→使用→服务端重查角色→撤销后失效", async (t) => {
  const keys = sandbox(t);
  const manage = (user, path, body) => org(path, "POST", keys[user], body);

  // 无效凭据不能签发；未知接口 404
  assert.throws(
    () => handleTokens(["tokens"], "POST", "bogus".padEnd(32, "0"), {}),
    { status: 401 },
  );
  assert.throws(() => handleTokens(["tokens", "nope"], "POST", keys.tl, {}), {
    status: 404,
  });

  // 演示模式成员凭现有凭据签发，明文一次性返回，用途标记记录
  const issued = handleTokens(["tokens"], "POST", keys.lin, {
    purpose: "agent",
  });
  assert.match(issued.token, /^xt_[0-9a-f]{48}$/);
  assert.equal(issued.purpose, "agent");
  assert.equal(issued.org, "demo");
  assert.ok(issued.expires > Math.floor(Date.now() / 1000));
  assert.ok(!("roles" in issued), "签发响应不含角色字段");

  // 令牌读看板：身份为本人，角色来自服务端 membership
  const board = dispatch(["tasks"], "GET", issued.token, null);
  assert.equal(board.me.id, "lin");
  assert.deepEqual(board.me.roles, ["dev"]);

  // 每次调用重查当前角色：服务端变更后令牌视角同步，无需换令牌
  manage("tl", ["members", "roles"], {
    org: "demo",
    member: "lin",
    roles: ["dev", "tl"],
  });
  assert.deepEqual(
    dispatch(["tasks"], "GET", issued.token, null).me.roles,
    ["dev", "tl"],
  );
  manage("tl", ["members", "roles"], {
    org: "demo",
    member: "lin",
    roles: ["dev"],
  });

  // 令牌可写本人任务：TL 派发后用令牌领取
  const task = dispatch(["tasks"], "POST", keys.tl, spec("lin"));
  const claimed = dispatch(
    ["tasks", String(task.id), "claim"],
    "POST",
    issued.token,
    { version: 0, note: "令牌领取" },
  );
  assert.equal(claimed.status, 1);

  // 列表只含掩码与元数据，用途标记可查
  const listed = handleTokens(["tokens"], "GET", keys.lin, null);
  assert.equal(listed.tokens.length, 1);
  assert.equal(listed.tokens[0].purpose, "agent");
  assert.equal(listed.tokens[0].prefix, issued.token.slice(0, 9));
  assert.equal(listed.tokens[0].revoked, 0);

  // 撤销：只有本人可撤销自己的令牌，撤销后读写全部失效
  assert.deepEqual(
    handleTokens(["tokens", "revoke"], "POST", keys.lin, { id: issued.id }),
    { ok: true, id: issued.id },
  );
  assert.throws(() => dispatch(["tasks"], "GET", issued.token, null), {
    status: 401,
  });
  assert.throws(
    () =>
      dispatch(["tasks", String(task.id), "progress"], "POST", issued.token, {
        version: 1,
        note: "撤销后上报",
      }),
    { status: 401 },
  );
  const other = handleTokens(["tokens"], "POST", keys.chen, {});
  assert.throws(
    () => handleTokens(["tokens", "revoke"], "POST", keys.lin, { id: other.id }),
    { status: 404 },
  );
});

test("过期令牌失效；明文不落库、不进列表、不进日志", async (t) => {
  const keys = sandbox(t);
  const logs = [];
  const original = console.error;
  console.error = (...parts) => logs.push(parts.map(String).join(" "));
  let plaintext;
  try {
    plaintext = handleTokens(["tokens"], "POST", keys.lin, {
      purpose: "cli",
      expires_in: 60,
    }).token;
    const digest = createHash("sha256").update(plaintext).digest("hex");

    // 列表不含明文也不含摘要，只含前缀掩码
    const listed = handleTokens(["tokens"], "GET", keys.lin, null);
    const text = JSON.stringify(listed);
    assert.ok(!text.includes(plaintext), "列表不得包含令牌明文");
    assert.ok(!text.includes(digest), "列表不得包含令牌摘要");
    assert.ok(text.includes(plaintext.slice(0, 9)), "列表包含掩码前缀");

    // 库中只存摘要：全表无明文，摘要为 64 位十六进制
    const rows = store().prepare("SELECT * FROM personal_tokens").all();
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(plaintext), "库中不得存明文");
    assert.equal(rows[0].hash, digest);
    assert.equal(rows[0].purpose, "cli");
  } finally {
    console.error = original;
  }

  // 过期后失效：把有效期改成过去，鉴权失败的整个过程日志不含明文
  store()
    .prepare("UPDATE personal_tokens SET expires=?")
    .run(Math.floor(Date.now() / 1000) - 1);
  assert.throws(() => dispatch(["tasks"], "GET", plaintext, null), {
    status: 401,
  });
  assert.ok(!logs.join("").includes(plaintext), "日志不得包含令牌明文");
});

test("令牌不能指定角色或提权；移除成员后其令牌全部失效", async (t) => {
  const keys = sandbox(t);
  const manage = (user, path, body) => org(path, "POST", keys[user], body);

  // 签发请求携带 roles 被拒（strict 校验，未知字段拒绝）
  assert.throws(
    () =>
      handleTokens(["tokens"], "POST", keys.chen, {
        purpose: "cli",
        roles: ["admin", "tl"],
      }),
    { name: "ZodError" },
  );
  const issued = handleTokens(["tokens"], "POST", keys.chen, {
    purpose: "agent",
  });
  const tok = issued.token;

  // 令牌不含角色声明：dev 令牌调用成员管理与派发被服务端拒绝
  assert.throws(
    () =>
      org(["members", "roles"], "POST", tok, {
        org: "demo",
        member: "chen",
        roles: ["admin", "tl", "dev", "review"],
      }),
    { status: 403 },
  );
  assert.throws(
    () =>
      org(["members", "remove"], "POST", tok, {
        org: "demo",
        member: "lin",
      }),
    { status: 403 },
  );
  assert.throws(() => dispatch(["tasks"], "POST", tok, spec("lin")), {
    status: 403,
  });

  // 角色只来自服务端 membership：TL 调整后令牌同步，令牌自身无法提升
  manage("tl", ["members", "roles"], {
    org: "demo",
    member: "chen",
    roles: ["dev", "tl"],
  });
  assert.deepEqual(
    dispatch(["tasks"], "GET", tok, null).me.roles,
    ["dev", "tl"],
  );
  manage("tl", ["members", "roles"], {
    org: "demo",
    member: "chen",
    roles: ["dev"],
  });

  // 移除成员后其全部令牌立即失效
  manage("tl", ["members", "remove"], { org: "demo", member: "chen" });
  assert.throws(() => dispatch(["tasks"], "GET", tok, null), { status: 403 });
  assert.throws(
    () => dispatch(["tasks"], "POST", tok, spec("chen")),
    { status: 403 },
  );
});
