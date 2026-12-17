import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as org } from "../lib/org.ts";
import { store } from "../lib/store.ts";

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "org-lifecycle-"));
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

test("兼任 TL 的交付人不能自审或最终验收，多角色权限边界", async (t) => {
  const keys = sandbox(t);
  const act = (user, path, body) => dispatch(path, "POST", keys[user], body);
  const manage = (user, path, body) => org(path, "POST", keys[user], body);

  // 演示 TL 同时承担成员管理（admin），给林青追加 tl 与 review 形成多角色
  assert.deepEqual(
    manage("tl", ["members", "roles"], {
      org: "demo",
      member: "lin",
      roles: ["dev", "tl", "review"],
    }),
    { ok: true, org: "demo", member: "lin" },
  );

  // 多角色成员可以派发并交付本人任务
  const task = act("lin", ["tasks"], spec("lin"));
  const step = (user, kind, version, extra = {}) =>
    act(user, ["tasks", String(task.id), kind], { version, note: "说明", ...extra });
  step("lin", "claim", 0);
  step("lin", "progress", 1);
  step("lin", "submit", 2, { revision: "v1", tests: "回归通过" });

  // 兼任 TL 与审核的交付人：pass/fail（独立审核）与 accept/reject（最终验收）全部被拒
  for (const kind of ["pass", "fail", "accept", "reject"])
    assert.throws(() => step("lin", kind, 3), { status: 403 });

  // 无 tl 角色不能派发；既非 TL 也非 admin 不能管理成员
  // （lin 已被升为 tl，按「TL 与 admin 均可管理成员」的新规则放行，
  //  负向断言改用纯 dev 的 chen）
  assert.throws(() => act("chen", ["tasks"], spec("chen")), { status: 403 });
  assert.throws(
    () =>
      manage("chen", ["members", "roles"], {
        org: "demo",
        member: "review",
        roles: ["dev"],
      }),
    { status: 403 },
  );

  // 边界之外流程不受影响：独立审核与 TL 分别完成
  step("review", "pass", 3);
  assert.equal(step("tl", "accept", 4).stage, "已完成");
});

test("已移除成员凭据立即失效，邀请加入后再次移除同样失效", async (t) => {
  const keys = sandbox(t);
  const get = (token, path = ["tasks"]) => dispatch(path, "GET", token, null);
  const manage = (token, path, body) => org(path, "POST", token, body);

  // 移除后现有演示凭据立即失效
  assert.deepEqual(
    manage(keys.tl, ["members", "remove"], { org: "demo", member: "chen" }),
    { ok: true, org: "demo", member: "chen" },
  );
  assert.throws(() => get(keys.chen), { status: 403 });

  // 邀请加入：本地模式凭邀请令牌接受，返回一次性个人凭据
  const invited = manage(keys.tl, ["invitations"], {
    org: "demo",
    email: "xue@g.dev",
    name: "小雪",
    roles: ["dev"],
  });
  assert.equal(invited.org, "demo");
  const joined = org(["invitations", "accept"], "POST", "", {
    token: invited.invitation,
  });
  assert.equal(joined.member, "xue");
  assert.ok(joined.token);
  const board = get(joined.token);
  assert.equal(board.me.id, "xue");
  assert.equal(board.me.role, "dev");

  // 再次移除：新凭据同样立即失效
  manage(keys.tl, ["members", "remove"], { org: "demo", member: "xue" });
  assert.throws(() => get(joined.token), { status: 403 });
});

test("纯 TL（无 admin）可管理成员：邀请、改角色、移除", async (t) => {
  const keys = sandbox(t);
  const get = (token, path = ["tasks"]) => dispatch(path, "GET", token, null);
  const manage = (user, path, body) => org(path, "POST", keys[user], body);

  // 演示模式的 TL 角色是 ["tl","admin"]，先把林青升成「只有 tl 没有 admin」
  assert.deepEqual(
    manage("tl", ["members", "roles"], {
      org: "demo",
      member: "lin",
      roles: ["tl"],
    }),
    { ok: true, org: "demo", member: "lin" },
  );

  // 纯 TL 改角色：放行（旧的 requireAdmin 规则下这里会 403）
  assert.deepEqual(
    manage("lin", ["members", "roles"], {
      org: "demo",
      member: "chen",
      roles: ["dev", "review"],
    }),
    { ok: true, org: "demo", member: "chen" },
  );

  // 纯 TL 发邀请：返回含邀请令牌的对象
  const invited = manage("lin", ["invitations"], {
    org: "demo",
    email: "fresh-tl-invite@x.com",
    name: "新人",
    roles: ["dev"],
  });
  assert.equal(invited.ok, true);
  assert.equal(invited.org, "demo");
  assert.equal(invited.email, "fresh-tl-invite@x.com");
  assert.ok(
    typeof invited.invitation === "string" && invited.invitation.length >= 16,
  );

  // 纯 TL 移除成员：既有行为，凭据立即失效
  assert.deepEqual(
    manage("lin", ["members", "remove"], { org: "demo", member: "review" }),
    { ok: true, org: "demo", member: "review" },
  );
  assert.throws(() => get(keys.review), { status: 403 });

  // 反例：既非 tl 也非 admin 的 chen 仍不能管理成员
  assert.throws(
    () =>
      manage("chen", ["members", "roles"], {
        org: "demo",
        member: "lin",
        roles: ["dev"],
      }),
    { status: 403 },
  );
});

test("建组织、邀请、跨组织隔离与过期邀请", async (t) => {
  const keys = sandbox(t);
  const get = (token, path = []) => dispatch(["tasks", ...path], "GET", token, null);
  const post = (token, path, body) => dispatch(path, "POST", token, body);
  const manage = (token, path, body) => org(path, "POST", token, body);
  const invite = (email, roles, extra = {}) =>
    manage(keys.tl, ["invitations"], {
      org: "gamma",
      email,
      name: email,
      roles,
      ...extra,
    });

  // 建组织：创建者成为管理员，组织编号唯一
  assert.deepEqual(
    manage(keys.tl, ["orgs"], {
      name: "伽马组织",
      id: "gamma",
      roles: ["admin", "tl"],
      projects: [{ name: "移动端", owner: "tl" }],
    }),
    { ok: true, org: "gamma", name: "伽马组织", roles: ["admin", "tl"] },
  );
  assert.throws(
    () => manage(keys.tl, ["orgs"], { name: "重复组织", id: "gamma" }),
    { status: 409 },
  );
  assert.throws(() => org(["orgs", "nope"], "GET", keys.tl, null), {
    status: 404,
  });

  // 接受邀请加入：新成员凭一次性凭据只看到本组织
  const firstInvitation = invite("dev1@g.dev", ["dev"], {
    expires_in: 3600,
  }).invitation;
  const dev1 = manage("", ["invitations", "accept"], {
    token: firstInvitation,
  });
  assert.equal(dev1.member, "dev1");
  assert.deepEqual(get(dev1.token).tasks, []);
  assert.equal(get(dev1.token).projects.length, 1);

  // 管理员兼 TL 兼开发加入同一组织后派发，任务归属 gamma
  const owner = manage("", ["invitations", "accept"], {
    token: invite("owner@g.dev", ["admin", "tl", "dev"], {
      expires_in: 3600,
    }).invitation,
  });
  const task = post(owner.token, ["tasks"], spec("dev1"));
  assert.equal(get(dev1.token, [String(task.id)]).spec.assignee, "dev1");
  assert.equal(get(owner.token).tasks.length, 1);

  // 邀请已被使用后不能重复接受，未知邀请返回 404
  assert.throws(
    () => manage("", ["invitations", "accept"], { token: firstInvitation }),
    { status: 409 },
  );
  assert.throws(
    () => manage("", ["invitations", "accept"], { token: "unknown".padEnd(24, "0") }),
    { status: 404 },
  );

  // 过期邀请被拒：把有效期改成过去
  const stale = invite("dev2@g.dev", ["dev"], { expires_in: 60 });
  store()
    .prepare("UPDATE invitations SET expires=? WHERE token=?")
    .run(Math.floor(Date.now() / 1000) - 1, stale.invitation);
  assert.throws(
    () => manage("", ["invitations", "accept"], { token: stale.invitation }),
    { status: 403 },
  );

  // 第二个组织看不到第一个组织的任务，跨组织读写与成员管理被拒
  manage(keys.tl, ["orgs"], {
    name: "德尔塔组织",
    id: "delta",
    roles: ["admin", "tl"],
    projects: [{ name: "移动端", owner: "tl" }],
  });
  const boss = manage("", ["invitations", "accept"], {
    token: invite("boss@d.dev", ["admin", "dev"], {
      expires_in: 3600,
      org: "delta",
    }).invitation,
  });
  assert.deepEqual(get(boss.token).tasks, []);
  assert.throws(() => get(boss.token, [String(task.id)]), { status: 404 });
  assert.throws(
    () =>
      org(["tasks", String(task.id), "claim"], "POST", boss.token, {
        version: 0,
        note: "越权领取",
      }),
    { status: 404 },
  );
  assert.throws(
    () =>
      manage(boss.token, ["members", "remove"], {
        org: "gamma",
        member: "dev1",
      }),
    { status: 403 },
  );
  assert.throws(
    () =>
      manage(boss.token, ["invitations"], {
        org: "gamma",
        email: "intruder@g.dev",
        name: "闯入者",
        roles: ["dev"],
      }),
    { status: 403 },
  );

  // gamma 管理员移除成员后，其凭据立即失效
  manage(keys.tl, ["members", "roles"], {
    org: "gamma",
    member: "dev1",
    roles: ["dev"],
  });
  manage(keys.tl, ["members", "remove"], { org: "gamma", member: "dev1" });
  assert.throws(() => get(dev1.token), { status: 403 });
});

test("Supabase 模式：已验证用户建组织、邀请与登录账号绑定", async (t) => {
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_ANON_KEY = "anon-key";
  process.env.SUPABASE_JWT_SECRET = "test-jwt-secret-0123456789";
  t.after(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_JWT_SECRET;
  });
  sandbox(t);
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const access = (email) => {
    const head = enc({ alg: "HS256", typ: "JWT" }),
      body = enc({
        sub: email,
        email,
        exp: Math.floor(Date.now() / 1000) + 3600,
        jti: "sess-" + email,
        iss: "https://test.supabase.co/auth/v1",
      });
    return `${head}.${body}.${
      createHmac("sha256", process.env.SUPABASE_JWT_SECRET)
        .update(`${head}.${body}`)
        .digest("base64url")
    }`;
  };
  const get = (token, path = ["tasks"]) => dispatch(path, "GET", token, null);
  const manage = (token, path, body) => org(path, "POST", token, body);

  // 已验证但未加入组织的用户可直接建组织并成为管理员
  const alice = access("alice@x.dev");
  assert.deepEqual(
    manage(alice, ["orgs"], {
      name: "云组织",
      id: "cloud",
      projects: [{ name: "云端", owner: "alice" }],
    }),
    { ok: true, org: "cloud", name: "云组织", roles: ["admin"] },
  );
  assert.equal(get(alice).me.id, "alice");

  // 邀请必须由管理员生成，接受时必须绑定一致的已验证会话
  const invite = manage(alice, ["invitations"], {
    org: "cloud",
    email: "bob@x.dev",
    name: "乙",
    roles: ["dev"],
  });
  assert.throws(
    () => manage("", ["invitations", "accept"], { token: invite.invitation }),
    { status: 401 },
  );
  assert.throws(
    () =>
      manage(access("carol@x.dev"), ["invitations", "accept"], {
        token: invite.invitation,
      }),
    { status: 403 },
  );
  const bob = manage(access("bob@x.dev"), ["invitations", "accept"], {
    token: invite.invitation,
  });
  assert.equal(bob.member, "bob");
  assert.equal(get(access("bob@x.dev")).me.role, "dev");

  // 移除后已验证会话立即失去访问权
  manage(alice, ["members", "remove"], { org: "cloud", member: "bob" });
  assert.throws(() => get(access("bob@x.dev")), { status: 403 });
});
