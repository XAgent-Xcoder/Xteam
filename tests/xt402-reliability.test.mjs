import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as orgDispatch } from "../lib/org.ts";
import { store } from "../lib/store.ts";
import { channelActionBridge } from "../lib/channels/bridge.ts";
import { getChannelPlugin } from "../lib/channels/registry.ts";
import { flushAutoNotifications } from "../lib/notify.ts";

const ROOT = resolve(import.meta.dirname, "..");
const TEAM_PY = join(ROOT, "skills/xteam/scripts/team.py");

function sandbox(t) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "xt402-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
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

const baseSpec = {
  title: "登录页面与回跳",
  goal: "Google 登录后回原页面",
  acceptance: "1. 成功回跳\n2. 取消后可重试",
  project: "移动端",
  assignee: "lin",
  priority: "P1",
  difficulty: "中等",
  days: 2,
  due: "2027-01-05",
};

test("S07 / A06 / S12：同任务版本撤回替换申请后旧批准被拒（覆盖工期、方案、转接与旧客户端无 request 拦截）", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const task = call("tl", "POST", ["tasks"], baseSpec);
  const tid = String(task.id);
  const claimed = call("lin", "POST", ["tasks", tid, "claim"], {
    version: 0,
    note: "本人领取",
  });
  assert.equal(claimed.version, 1);

  // 1. 工期申请同版本替换（全程 task.version === 1）
  const s1 = call("lin", "POST", ["tasks", tid, "schedule"], {
    version: 1,
    reason: "等环境顺延一天",
    due: "2027-01-06",
  });
  const req1 = s1.schedule_requests.at(-1).id;
  assert.equal(s1.pending_targets.schedule_request, req1);

  // S12：旧客户端不传 request 字段执行 approve/reject 必须 400 拒绝危险写入
  assert.throws(
    () => call("tl", "POST", ["tasks", tid, "schedule", "approve"], { version: 1 }),
    (e) => e.status === 400 && /request/.test(e.message),
  );

  // 撤回 #1 并提交 #2（不同截止日 2027-01-09，任务 version 仍为 1）
  call("lin", "POST", ["tasks", tid, "schedule", "cancel"], {
    version: 1,
    request: req1,
  });
  const s2 = call("lin", "POST", ["tasks", tid, "schedule"], {
    version: 1,
    reason: "联调顺延四天",
    due: "2027-01-09",
  });
  const req2 = s2.schedule_requests.at(-1).id;
  assert.notEqual(req1, req2);
  assert.equal(s2.version, 1);

  // TL 仍在旧上下文批准已撤回的 req1 -> 必须 409 报错指明原申请已撤回且另有新待审申请，排期绝不变更
  assert.throws(
    () =>
      call("tl", "POST", ["tasks", tid, "schedule", "approve"], {
        version: 1,
        request: req1,
        note: "批准第一条",
      }),
    (e) =>
      e.status === 409 &&
      new RegExp(`#${req1}`).test(e.message) &&
      new RegExp(`#${req2}`).test(e.message),
  );
  const afterStaleSch = call("tl", "GET", ["tasks", tid]);
  assert.equal(afterStaleSch.spec.due, "2027-01-05");
  assert.equal(afterStaleSch.version, 1);
  assert.equal(
    afterStaleSch.schedule_requests.find((r) => r.id === req2).status,
    "pending",
  );

  // 明确指向当前待审的 req2 批准后才生效
  const approvedSch = call("tl", "POST", ["tasks", tid, "schedule", "approve"], {
    version: 1,
    request: req2,
    note: "核对后同意延至09日",
  });
  assert.equal(approvedSch.spec.due, "2027-01-11"); // 9 日是周六，顺延至周一
  assert.equal(approvedSch.version, 2);

  // 2. 技术方案评审同版本替换（全程 task.version === 2）
  const d1 = call("lin", "POST", ["tasks", tid, "design"], {
    version: 2,
    content: "方案 v1",
  });
  const des1 = d1.design_reviews.at(-1).id;
  assert.throws(
    () => call("tl", "POST", ["tasks", tid, "design", "approve"], { version: 2 }),
    { status: 400 },
  );
  call("tl", "POST", ["tasks", tid, "design", "reject"], {
    version: 2,
    request: des1,
    note: "需补充异常流",
  });
  const d2 = call("lin", "POST", ["tasks", tid, "design"], {
    version: 2,
    content: "方案 v2",
  });
  const des2 = d2.design_reviews.at(-1).id;

  // 旧会话针对 des1 发 approve -> 409，绝不静默批准 des2
  assert.throws(
    () =>
      call("tl", "POST", ["tasks", tid, "design", "approve"], {
        version: 2,
        request: des1,
      }),
    { status: 409 },
  );
  assert.equal(
    call("tl", "GET", ["tasks", tid]).design_reviews.find((r) => r.id === des2).status,
    "pending",
  );
  const okDes = call("tl", "POST", ["tasks", tid, "design", "approve"], {
    version: 2,
    request: des2,
  });
  assert.equal(okDes.design_reviews.find((r) => r.id === des2).status, "approved");

  // 3. 任务转接同版本替换 + 外部通知回调桥 requestId 绑定（全程 task.version === 2）
  const tr1 = call("lin", "POST", ["tasks", tid, "transfer"], {
    version: 2,
    to_assignee: "chen",
    reason: "转陈宇",
  });
  const trId1 = tr1.transfer_requests.at(-1).id;
  assert.throws(
    () => call("tl", "POST", ["tasks", tid, "transfer", "approve"], { version: 2 }),
    { status: 400 },
  );
  call("lin", "POST", ["tasks", tid, "transfer", "cancel"], {
    version: 2,
    request: trId1,
  });
  const tr2 = call("lin", "POST", ["tasks", tid, "transfer"], {
    version: 2,
    to_assignee: "tl",
    reason: "改转TL",
  });
  const trId2 = tr2.transfer_requests.at(-1).id;

  // API 旧批准拦截
  assert.throws(
    () =>
      call("tl", "POST", ["tasks", tid, "transfer", "approve"], {
        version: 2,
        request: trId1,
      }),
    { status: 409 },
  );
  // 外部渠道回调桥：缺 requestId 或传旧 trId1 均不得批准 trId2
  const legacyCb = channelActionBridge.decideTransfer("demo", "tl", task.id, "approve");
  assert.equal(legacyCb.ok, false);
  const staleCb = channelActionBridge.decideTransfer(
    "demo",
    "tl",
    task.id,
    "approve",
    trId1,
  );
  assert.equal(staleCb.ok, false);
  assert.equal(call("tl", "GET", ["tasks", tid]).spec.assignee, "lin");

  // 携带最新 trId2 的渠道回调或 API 才批准生效
  const validCb = channelActionBridge.decideTransfer(
    "demo",
    "tl",
    task.id,
    "approve",
    trId2,
  );
  assert.equal(validCb.ok, true);
  assert.equal(call("tl", "GET", ["tasks", tid]).spec.assignee, "tl");
});

test("S06 / A05：普通进度省略 blocked 时保留开放阻塞，显式解除才关闭，且不重解释迁移前旧记录", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const task = call("tl", "POST", ["tasks"], baseSpec);
  const tid = String(task.id);
  call("lin", "POST", ["tasks", tid, "claim"], { version: 0, note: "开始" });

  // 1. 首次上报阻塞
  const p1 = call("lin", "POST", ["tasks", tid, "progress"], {
    version: 1,
    blocked: "测试环境尚未开通",
  });
  assert.equal(p1.active_blocked?.blocked, "测试环境尚未开通");

  // 2. 第二次仅上报已完成事项（省略 blocked）-> 本条记录 blocked 为 null，但任务开放阻塞必须保留！
  const p2 = call("lin", "POST", ["tasks", tid, "progress"], {
    version: 2,
    done: "登录页面写好了",
  });
  assert.equal(p2.latest_progress.done, "登录页面写好了");
  assert.equal(p2.latest_progress.blocked, null);
  assert.equal(p2.active_blocked?.blocked, "测试环境尚未开通");

  // 日报与任务详情一致：仍作为阻塞任务列出
  const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const repWhileBlocked = call("tl", "POST", ["reports", "daily"], {
    date: todayCn,
  });
  assert.ok(
    repWhileBlocked.blocked.some(
      (b) => b.task === task.id && b.blocked === "测试环境尚未开通",
    ),
  );

  // 3. 显式解除阻塞（unblock: true 或 blocked: null）后关闭，历史完整保留
  const p3 = call("lin", "POST", ["tasks", tid, "progress"], {
    version: 3,
    unblock: true,
    note: "测试环境已就绪",
  });
  assert.equal(p3.active_blocked, null);
  assert.equal(p3.progress_reports.length, 3);
  assert.equal(p3.progress_reports[0].blocked, "测试环境尚未开通");

  const repAfterUnblock = call("tl", "POST", ["reports", "daily"], {
    date: todayCn,
  });
  assert.ok(!repAfterUnblock.blocked.some((b) => b.task === task.id));

  // 4. 迁移前历史旧记录（blocked_mode 为 NULL）不重解释：旧库中 blocked=NULL 的跟进记录仍代表当时已无阻塞
  const legacyTask = call("tl", "POST", ["tasks"], {
    ...baseSpec,
    title: "迁移前旧任务",
  });
  call("lin", "POST", ["tasks", String(legacyTask.id), "claim"], {
    version: 0,
    note: "开始",
  });
  const db = store();
  db.prepare(
    "INSERT INTO progress_reports(task,reporter,blocked,blocked_mode,created) VALUES(?,?,?,NULL,'2026-12-15 02:00:00')",
  ).run(legacyTask.id, "lin", "旧阻塞");
  db.prepare(
    "INSERT INTO progress_reports(task,reporter,note,blocked,blocked_mode,created) VALUES(?,?,?,NULL,NULL,'2026-12-15 03:00:00')",
  ).run(legacyTask.id, "lin", "旧端空阻塞解除");
  db.close();

  const legacyView = call("tl", "GET", ["tasks", String(legacyTask.id)]);
  assert.equal(legacyView.active_blocked, null);
});

test("A03 / ADR-007：TL兼开发、管理员兼开发均不可代领他人任务，提交人转接后不可自审，服务端返回准确 allowed_actions", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  // 初始化成员表后赋予 tl=["tl","dev"]、chen=["admin","dev"]
  call("tl", "GET", ["projects"]);
  orgDispatch(["members", "roles"], "POST", keys.tl, {
    org: "demo",
    member: "tl",
    roles: ["admin", "tl", "dev"],
  });
  orgDispatch(["members", "roles"], "POST", keys.tl, {
    org: "demo",
    member: "chen",
    roles: ["admin", "dev"],
  });

  const task = call("tl", "POST", ["tasks"], baseSpec); // assignee = lin
  const tid = String(task.id);

  // tl+dev 与 admin+dev 均可见该任务，但 allowed_actions 不含 claim，直接调用 claim 被 403 拒绝
  const tlView0 = call("tl", "GET", ["tasks", tid]);
  assert.ok(!tlView0.allowed_actions.includes("claim"));
  assert.ok(tlView0.allowed_actions.includes("withdraw"));
  assert.throws(
    () => call("tl", "POST", ["tasks", tid, "claim"], { version: 0, note: "TL兼dev代领" }),
    { status: 403 },
  );
  assert.throws(
    () =>
      call("chen", "POST", ["tasks", tid, "claim"], {
        version: 0,
        note: "admin兼dev代领",
      }),
    { status: 403 },
  );

  // 本人 lin 可见 claim 且领取成功；领取后 tl+dev 与 admin+dev 也不能代报进度或代提交付
  const linView0 = call("lin", "GET", ["tasks", tid]);
  assert.ok(linView0.allowed_actions.includes("claim"));
  call("lin", "POST", ["tasks", tid, "claim"], { version: 0, note: "本人领取" });
  assert.throws(
    () =>
      call("tl", "POST", ["tasks", tid, "progress"], {
        version: 1,
        done: "越权代报",
      }),
    { status: 403 },
  );
  assert.throws(
    () =>
      call("chen", "POST", ["tasks", tid, "submit"], {
        version: 1,
        note: "越权代交",
        revision: "r0",
        tests: "ok",
      }),
    { status: 403 },
  );

  // 提交人转接后自审拦截：lin 提交第 1 轮 -> TL 将任务转接给 chen -> 给 lin 授予 review+tl 角色 -> lin 仍不可审核自己提交的轮次
  const sub = call("lin", "POST", ["tasks", tid, "submit"], {
    version: 1,
    note: "本人提交",
    revision: "rev-1",
    tests: "全过",
  });
  const subId = sub.submissions[0].id;
  call("tl", "POST", ["tasks", tid, "transfer"], {
    version: 2,
    to_assignee: "chen",
    reason: "后续交接陈宇",
  });
  orgDispatch(["members", "roles"], "POST", keys.tl, {
    org: "demo",
    member: "lin",
    roles: ["dev", "review", "tl"],
  });

  const linAfterTr = call("lin", "GET", ["tasks", tid]);
  assert.ok(!linAfterTr.allowed_actions.includes("pass"));
  assert.ok(!linAfterTr.allowed_actions.includes("accept"));
  assert.throws(
    () =>
      call("lin", "POST", ["tasks", tid, "pass"], {
        version: 3,
        note: "转接后自审",
        submission: subId,
      }),
    { status: 403 },
  );

  // 其他合格审核者（review / tl）可正常初审与终验
  call("review", "POST", ["tasks", tid, "pass"], {
    version: 3,
    note: "独立审核通过",
    submission: subId,
  });
  const done = call("tl", "POST", ["tasks", tid, "accept"], {
    version: 4,
    note: "终验通过",
    submission: subId,
  });
  assert.equal(done.status, 3);
});

test("A12：归档含已认领或已验收任务的需求时保留证据与历史日报，同时移出当前活跃列表", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const req = call("tl", "POST", ["requirements"], baseSpec);
  const task = call("tl", "POST", ["requirements", String(req.id), "publish"], {});
  const tid = String(task.id);
  call("lin", "POST", ["tasks", tid, "claim"], { version: 0, note: "领取" });
  call("lin", "POST", ["tasks", tid, "submit"], {
    version: 1,
    note: "交付",
    revision: "rev-ok",
    tests: "pass",
  });
  call("review", "POST", ["tasks", tid, "pass"], { version: 2, note: "初审通过" });
  call("tl", "POST", ["tasks", tid, "accept"], { version: 3, note: "终验通过" });

  const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const repBefore = call("tl", "POST", ["reports", "daily"], { date: todayCn });
  const eventsBefore = repBefore.status_changes.total;
  assert.ok(eventsBefore >= 5);

  // 未传 confirm 时返回 409 二次确认
  assert.throws(
    () => call("tl", "DELETE", ["requirements", String(req.id)]),
    { status: 409 },
  );

  // 二次确认后转为软归档：不物理删除任务、提交与历史事件
  const archived = call("tl", "DELETE", ["requirements", String(req.id)], {
    confirm: true,
    reason: "迭代结项归档",
  });
  assert.equal(archived.ok, true);
  assert.equal(archived.archived, true);
  assert.deepEqual(archived.archived_tasks, [task.id]);

  // 活跃任务列表与默认需求列表不再混入已归档对象
  const board = call("tl", "GET", ["tasks"]);
  assert.ok(!board.tasks.some((x) => x.id === task.id));
  assert.ok(board.archived.some((x) => x.id === task.id));
  const reqList = call("tl", "GET", ["requirements"]);
  assert.ok(!reqList.some((r) => r.id === req.id));

  // 单条需求与任务详情仍可按权限只读回查完整证据，且禁止继续写入
  const reqDetail = call("tl", "GET", ["requirements", String(req.id)]);
  assert.equal(reqDetail.stage, "archived");
  const taskDetail = call("tl", "GET", ["tasks", tid]);
  assert.equal(taskDetail.archived, true);
  assert.equal(taskDetail.submissions.length, 1);
  assert.equal(taskDetail.submissions[0].status, "accepted");

  // 历史日报仍完整保留当日状态变化与归属审计，后续日期不计入未完成风险
  const repSameDay = call("tl", "POST", ["reports", "daily"], { date: todayCn });
  assert.ok(repSameDay.status_changes.total >= eventsBefore);
  const tomorrowCn = new Date(Date.now() + 32 * 3600_000).toISOString().slice(0, 10);
  const repNextDay = call("tl", "POST", ["reports", "daily"], { date: tomorrowCn });
  assert.ok(!repNextDay.stale.some((s) => s.task === task.id));
  assert.ok(!repNextDay.overdue.some((o) => o.task === task.id));
});

test("team.py 客户端契约：审批强制要求 --request，progress 支持 --unblock 且缺省不塞空 blocked", () => {
  // 缺少 --request 时在本地直接拒绝发出危险请求
  for (const [domain, action] of [
    ["schedule", "approve"],
    ["schedule", "reject"],
    ["design", "approve"],
    ["design", "reject"],
    ["transfer", "approve"],
    ["transfer", "reject"],
  ]) {
    const res = spawnSync(
      "python3",
      [TEAM_PY, domain, action, "1", "0"],
      {
        env: { ...process.env, XTEAM_TOKEN: "dummy" },
        encoding: "utf8",
      },
    );
    assert.notEqual(res.status, 0, `${domain} ${action} 缺 --request 应报错`);
    assert.match(res.stderr, /--request/);
  }

  // --blocked 与 --unblock 互斥校验
  const conflict = spawnSync(
    "python3",
    [TEAM_PY, "progress", "1", "1", "--blocked", "等环境", "--unblock"],
    {
      env: { ...process.env, XTEAM_TOKEN: "dummy" },
      encoding: "utf8",
    },
  );
  assert.notEqual(conflict.status, 0);
});
