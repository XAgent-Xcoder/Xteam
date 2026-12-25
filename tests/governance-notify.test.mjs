import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { flushAutoNotifications } from "../lib/notify.ts";
import { store } from "../lib/store.ts";

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "xteam-gov-mail-"));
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

const taskSpec = (project, assignee = "lin") => ({
  title: "支付回调改造",
  goal: "支持多币种回调",
  acceptance: "回调验签通过",
  project,
  assignee,
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-02-01",
});

test("项目新建、修改与删除：仅 TL/admin 可操作，存在未完成任务拒绝删除", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  assert.throws(
    () => call("lin", "POST", ["projects", "create"], { name: "支付中心" }),
    { status: 403 },
  );

  const created = call("tl", "POST", ["projects", "create"], {
    name: "支付中心",
    owner: "lin",
    info: "初始背景",
  });
  assert.equal(created.ok, true);
  assert.equal(created.project.name, "支付中心");
  assert.equal(created.project.owner, "lin");

  // 派发一个任务到该项目，未完成时删除项目返回 409
  const task = call("tl", "POST", ["tasks"], taskSpec("支付中心", "lin"));
  assert.throws(
    () => call("tl", "POST", ["projects", "delete"], { id: created.project.id }),
    { status: 409 },
  );

  // 完成任务后允许删除项目
  call("lin", "POST", ["tasks", String(task.id), "claim"], {
    version: 0,
    note: "开始",
  });
  call("lin", "POST", ["tasks", String(task.id), "submit"], {
    version: 1,
    note: "提交",
    revision: "rev-1",
    tests: "pass",
  });
  call("review", "POST", ["tasks", String(task.id), "pass"], {
    version: 2,
    note: "通过",
  });
  call("tl", "POST", ["tasks", String(task.id), "accept"], {
    version: 3,
    note: "验收",
  });

  assert.throws(
    () => call("lin", "POST", ["projects", "delete"], { id: created.project.id }),
    { status: 403 },
  );

  const del = call("tl", "POST", ["projects", "delete"], {
    id: created.project.id,
  });
  assert.equal(del.ok, true);
  const oldTask = call("tl", "GET", ["tasks", String(task.id)]);
  assert.equal(oldTask.spec.project, "支付中心");
});

test("旧项目直接删除或改名后删除均不从迁移锚点恢复", (t) => {
  const keys = sandbox(t);
  const call = (method, path, body = null) =>
    dispatch(path, method, keys.tl, body);
  const { me } = call("GET", ["tasks"]);
  const anchors = ["旧项目", "待改名", "应保留"].map((name) => ({ name, owner: "lin" }));
  const db = store();
  try {
    db.prepare("UPDATE organizations SET projects=? WHERE id=?").run(
      JSON.stringify(anchors),
      me.org,
    );
  } finally {
    db.close();
  }
  const projects = () => call("GET", ["projects"]);
  const direct = projects().find((p) => p.name === "旧项目");
  const renamed = projects().find((p) => p.name === "待改名");
  assert.equal(call("POST", ["projects", "delete"], { id: direct.id }).ok, true);
  assert.ok(!projects().some((p) => p.id === direct.id));
  call("POST", ["projects"], { id: renamed.id, name: "新项目名" });
  assert.equal(projects().find((p) => p.id === renamed.id).name, "新项目名");
  assert.equal(call("POST", ["projects", "delete"], { id: renamed.id }).ok, true);
  assert.ok(!projects().some((p) => p.id === renamed.id));
  assert.ok(projects().some((p) => p.name === "应保留"));
});

test("需求删除：未派发/未认领直接删；已认领需二次确认并通知开发", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  // 1) 未派发需求：dev 不可见 404，TL 直接删
  const r1 = call("tl", "POST", ["requirements"], {
    goal: "未派发需求",
    project: "移动端",
  });
  assert.throws(
    () => call("lin", "DELETE", ["requirements", String(r1.id)]),
    { status: 404 },
  );
  assert.equal(call("tl", "DELETE", ["requirements", String(r1.id)]).ok, true);

  // 2) 已派发但未认领（待办）：dev 无权 403，TL 直接删
  const r2 = call("tl", "POST", ["requirements"], {
    title: "未认领需求",
    goal: "待认领",
    acceptance: "ok",
    project: "移动端",
    assignee: "lin",
    priority: "P1",
    difficulty: "简单",
    days: 1,
    due: "2027-02-01",
  });
  const t2 = call("tl", "POST", ["requirements", String(r2.id), "publish"], {});
  assert.throws(
    () => call("lin", "DELETE", ["requirements", String(r2.id)]),
    { status: 403 },
  );
  const d2 = call("tl", "DELETE", ["requirements", String(r2.id)]);
  assert.equal(d2.ok, true);
  assert.deepEqual(d2.deleted_tasks, [t2.id]);
  assert.deepEqual(d2.notified, []);

  // 3) 已派发且开发已认领：不带 confirm 409，带 confirm:true 删除并通知开发
  const r3 = call("tl", "POST", ["requirements"], {
    title: "开发中需求",
    goal: "已被认领",
    acceptance: "ok",
    project: "移动端",
    assignee: "lin",
    priority: "P1",
    difficulty: "中等",
    days: 1,
    due: "2027-02-01",
  });
  const t3 = call("tl", "POST", ["requirements", String(r3.id), "publish"], {});
  call("lin", "POST", ["tasks", String(t3.id), "claim"], {
    version: 0,
    note: "已认领",
  });

  assert.throws(
    () => call("tl", "DELETE", ["requirements", String(r3.id)]),
    { status: 409 },
  );
  const d3 = call("tl", "DELETE", ["requirements", String(r3.id)], {
    confirm: true,
    reason: "业务取消",
  });
  assert.equal(d3.ok, true);
  assert.equal(d3.archived, true);
  assert.deepEqual(d3.archived_tasks, [t3.id]);
  assert.deepEqual(d3.notified, ["lin"]);

  const notifs = call("tl", "GET", ["notifications"]);
  assert.ok(
    notifs.some(
      (n) => n.event_kind === "requirement_deleted" && n.recipient === "lin",
    ),
  );
});

test("任务转接：开发发起需 TL 审批，TL 发起直接生效，通知双方", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const task = call("tl", "POST", ["tasks"], taskSpec("移动端", "lin"));

  // 非当前开发 chen 不可发起转接
  assert.throws(
    () =>
      call("chen", "POST", ["tasks", String(task.id), "transfer"], {
        version: 0,
        to_assignee: "chen",
        reason: "越权",
      }),
    { status: 404 },
  );

  // 当前开发 lin 申请转接给 chen → 需审批
  const applied = call("lin", "POST", ["tasks", String(task.id), "transfer"], {
    version: 0,
    to_assignee: "chen",
    reason: "请假交接",
  });
  assert.equal(applied.direct, false);
  assert.equal(applied.spec.assignee, "lin");
  assert.equal(applied.version, 0);
  assert.equal(applied.transfer_requests[0].status, "pending");

  // 重复申请 409；申请人撤回后可重新申请
  assert.throws(
    () =>
      call("lin", "POST", ["tasks", String(task.id), "transfer"], {
        version: 0,
        to_assignee: "chen",
        reason: "重复",
      }),
    { status: 409 },
  );
  call("lin", "POST", ["tasks", String(task.id), "transfer", "cancel"], {
    version: 0,
  });
  const reapplied = call("lin", "POST", ["tasks", String(task.id), "transfer"], {
    version: 0,
    to_assignee: "chen",
    reason: "重新申请交接",
  });
  const trReqId = reapplied.transfer_requests.at(-1).id;

  // TL 批准转接 → 任务 assignee 变为 chen，version+1
  const approved = call(
    "tl",
    "POST",
    ["tasks", String(task.id), "transfer", "approve"],
    { version: 0, request: trReqId, note: "同意交接" },
  );
  assert.equal(approved.spec.assignee, "chen");
  assert.equal(approved.version, 1);

  // TL 直接转回给 lin → 无需审批立即生效
  const direct = call("tl", "POST", ["tasks", String(task.id), "transfer"], {
    version: 1,
    to_assignee: "lin",
    reason: "排期调整",
  });
  assert.equal(direct.direct, true);
  assert.equal(direct.spec.assignee, "lin");
  assert.equal(direct.version, 2);

  const n2 = call("tl", "GET", ["notifications"]);
  assert.ok(
    n2.some((n) => n.event_kind === "transfer_request" && n.recipient === "tl"),
  );
  assert.ok(
    n2.some((n) => n.event_kind === "transfer" && n.recipient === "chen"),
  );
  assert.ok(
    n2.some((n) => n.event_kind === "transfer" && n.recipient === "lin"),
  );
});

test("任务移动项目：仅 TL 可直接移动，校验版本、状态与目标项目，通知新项目负责人", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const task = call("tl", "POST", ["tasks"], taskSpec("移动端", "lin"));
  const server = call("tl", "POST", ["projects", "create"], {
    name: "数据分析中心",
    owner: "chen",
  }).project;
  const movePath = ["tasks", String(task.id), "move"];

  // 开发者不能移动项目；审核看不到未提交的任务，按不可见返回 404
  assert.throws(
    () => call("lin", "POST", movePath, { version: 0, project: "数据分析中心" }),
    { status: 403 },
  );
  assert.throws(
    () => call("review", "POST", movePath, { version: 0, project: "数据分析中心" }),
    { status: 404 },
  );
  // 版本过期、同项目、不存在的目标项目
  assert.throws(
    () => call("tl", "POST", movePath, { version: 3, project: "数据分析中心" }),
    { status: 409 },
  );
  assert.throws(
    () => call("tl", "POST", movePath, { version: 0, project: "移动端" }),
    { status: 400 },
  );
  assert.throws(
    () => call("tl", "POST", movePath, { version: 0, project: "不存在的项目" }),
    { status: 404 },
  );
  // allowed_actions：TL 有 move，开发者没有
  const actionsOf = (user) =>
    call(user, "GET", ["tasks"]).tasks.find((x) => x.id === task.id)
      .allowed_actions;
  assert.ok(actionsOf("tl").includes("move"));
  assert.ok(!actionsOf("lin").includes("move"));

  // TL 按名称移动：立即生效，version+1，负责人不变，记录事件
  const moved = call("tl", "POST", movePath, {
    version: 0,
    project: "数据分析中心",
    reason: "归属调整",
  });
  assert.equal(moved.version, 1);
  assert.equal(moved.spec.project, "数据分析中心");
  assert.equal(moved.spec.projectId, server.id);
  assert.equal(moved.spec.assignee, "lin");
  const ev = moved.history.find((e) => e.kind === "move_project");
  assert.equal(ev.detail.to_project, server.id);
  assert.equal(ev.detail.reason, "归属调整");

  // 通知原项目负责人 lin 与新项目负责人 chen，各一条；操作者 TL 不收
  const notifs = call("tl", "GET", ["notifications"]);
  const movedNotifs = notifs.filter((n) => n.event_kind === "move_project");
  assert.deepEqual(movedNotifs.map((n) => n.recipient).sort(), ["chen", "lin"]);

  // 已完成任务不可移动
  call("lin", "POST", ["tasks", String(task.id), "claim"], {
    version: 1,
    note: "开始",
  });
  call("lin", "POST", ["tasks", String(task.id), "submit"], {
    version: 2,
    note: "提交",
    revision: "rev-1",
    tests: "pass",
  });
  call("review", "POST", ["tasks", String(task.id), "pass"], {
    version: 3,
    note: "初审通过",
  });
  call("tl", "POST", ["tasks", String(task.id), "accept"], {
    version: 4,
    note: "验收通过",
  });
  assert.throws(
    () => call("tl", "POST", movePath, { version: 5, project: "移动端" }),
    { status: 409 },
  );
});

test("状态变更自动邮件投递：派发通知开发，领取/阻塞/提交通知 TL，普通进度不打扰", async (t) => {
  const keys = sandbox(t);
  const sentEmails = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      sentEmails.push(JSON.parse(raw || "{}"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: `mail_${sentEmails.length}` }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const prevEnv = {
    XTEAM_NOTIFY_CHANNEL: process.env.XTEAM_NOTIFY_CHANNEL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_API_ENDPOINT: process.env.RESEND_API_ENDPOINT,
  };
  process.env.XTEAM_NOTIFY_CHANNEL = "email";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_API_ENDPOINT = `http://127.0.0.1:${port}/emails`;

  t.after(() => {
    server.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  // 先触发一次请求确保 demo 成员落库，再为 tl 与 lin 设置邮箱
  call("tl", "GET", ["projects"]);
  const db = store();
  try {
    db.prepare("UPDATE members SET email=? WHERE id=?").run("tl@example.com", "tl");
    db.prepare("UPDATE members SET email=? WHERE id=?").run("lin@example.com", "lin");
  } finally {
    db.close();
  }

  // 1) 派发给 lin → 应发邮件给 lin@example.com
  const task = call("tl", "POST", ["tasks"], taskSpec("移动端", "lin"));
  // 2) lin 领取 → 应发邮件给 tl@example.com
  call("lin", "POST", ["tasks", String(task.id), "claim"], {
    version: 0,
    note: "已领取",
  });
  // 3) 普通进度（无 blocked）→ 不发邮件
  call("lin", "POST", ["tasks", String(task.id), "progress"], {
    version: 1,
    done: "完成接口",
  });
  // 4) 阻塞进度 → 应发邮件给 tl@example.com
  call("lin", "POST", ["tasks", String(task.id), "progress"], {
    version: 2,
    blocked: "等待外部密钥",
  });
  // 5) 提交交付 → 应发邮件给 tl@example.com
  call("lin", "POST", ["tasks", String(task.id), "submit"], {
    version: 3,
    note: "请审核",
    revision: "abc123",
    tests: "全绿",
  });

  await flushAutoNotifications("demo");

  assert.equal(sentEmails.length, 4);
  assert.deepEqual(sentEmails[0].to, ["lin@example.com"]);
  assert.match(sentEmails[0].subject, /任务派发/);
  assert.deepEqual(sentEmails[1].to, ["tl@example.com"]);
  assert.match(sentEmails[1].subject, /任务已领取/);
  assert.deepEqual(sentEmails[2].to, ["tl@example.com"]);
  assert.match(sentEmails[2].subject, /任务阻塞告警/);
  assert.deepEqual(sentEmails[3].to, ["tl@example.com"]);
  assert.match(sentEmails[3].subject, /任务已提交验收/);

  const notifs = call("tl", "GET", ["notifications"]);
  assert.ok(notifs.every((n) => n.status === "sent"));
});
