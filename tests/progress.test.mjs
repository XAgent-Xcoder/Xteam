import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { store } from "../lib/store.ts";

// XT-204 结构化进度：结构化字段落库与读取、note-only 兼容旧客户端、
// 无上报或最近一条早于 3 天前标记未更新、阻塞→解除保留历史、
// progress 携带 days/due/status 被拒且不改工期与主状态、非 assignee 上报被拒
const spec = {
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-04",
};

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "progress-test-"));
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

test("结构化进度：字段落库读取、note 兼容、阻塞解除保留历史、禁改工期与状态、非 assignee 被拒", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  const task = call("tl", [], { ...spec, assignee: "lin" });
  const id = String(task.id);
  const detail = () => call("tl", [id]);

  // 验收 1：无任何上报显示未更新
  let d = detail();
  assert.equal(d.progress_reports.length, 0);
  assert.equal(d.latest_progress, null);
  assert.equal(d.progress_updated, false);

  // 非 assignee 上报被拒：其他开发者不可见（404），TL 可见但无开发角色（403）
  assert.throws(
    () => call("chen", [id, "progress"], { version: 0, note: "代报" }),
    { status: 404 },
  );
  assert.throws(
    () => call("tl", [id, "progress"], { version: 0, note: "代报" }),
    { status: 403 },
  );

  // 待办状态不能上报进度
  assert.throws(
    () => call("lin", [id, "progress"], { version: 0, note: "尚未领取" }),
    { status: 409 },
  );

  call("lin", [id, "claim"], { version: 0, note: "开始开发" });

  // 验收 3：progress 携带 days/due/status 被拒（提示走 schedule/动作接口），
  // 且任务 spec、主状态、版本号均无任何变更
  for (const extra of [{ days: 2 }, { due: "2027-02-01" }, { status: 2 }]) {
    assert.throws(
      () =>
        call("lin", [id, "progress"], { version: 1, note: "顺便改", ...extra }),
      (e) => e.status === 400 && e.message.includes("schedule"),
    );
  }
  d = detail();
  assert.equal(d.version, 1);
  assert.equal(d.status, 1);
  assert.equal(d.spec.days, spec.days);
  assert.equal(d.spec.due, spec.due);
  assert.equal(d.progress_reports.length, 0);

  // 空上报（无 note 也无结构化字段）被拒
  assert.throws(() => call("lin", [id, "progress"], { version: 1 }), {
    status: 400,
  });

  // 结构化上报：全部字段落库并可读取，不改 spec 与主状态
  d = call("lin", [id, "progress"], {
    version: 1,
    note: "整体推进",
    done: "登录接口联调完成",
    next: "取消态重试",
    blocked: "等待第三方沙箱",
    eta: "2027-01-03",
    risk: "沙箱限流",
  });
  assert.equal(d.version, 2);
  assert.equal(d.status, 1);
  assert.equal(d.spec.days, spec.days);
  assert.equal(d.spec.due, spec.due);
  assert.equal(d.progress_updated, true);
  assert.equal(d.progress_reports.length, 1);
  assert.equal(d.latest_progress.reporter, "lin");
  assert.equal(d.latest_progress.note, "整体推进");
  assert.equal(d.latest_progress.done, "登录接口联调完成");
  assert.equal(d.latest_progress.next, "取消态重试");
  assert.equal(d.latest_progress.blocked, "等待第三方沙箱");
  assert.equal(d.latest_progress.eta, "2027-01-03");
  assert.equal(d.latest_progress.risk, "沙箱限流");
  assert.equal(d.latest_progress.submission, null);
  assert.ok(d.latest_progress.created);

  // note-only 兼容旧客户端：本条上报未填结构化字段（latest_progress.blocked=null），
  // 但按 S06 开放阻塞 active_blocked 继续保留，直到显式解除
  d = call("lin", [id, "progress"], { version: 2, note: "仅备注" });
  assert.equal(d.version, 3);
  assert.equal(d.progress_reports.length, 2);
  assert.equal(d.latest_progress.note, "仅备注");
  assert.equal(d.latest_progress.done, null);
  assert.equal(d.latest_progress.blocked, null);
  assert.equal(d.active_blocked?.blocked, "等待第三方沙箱");

  // 验收 2：显式解除阻塞（unblock: true 或 blocked: null），旧记录不删、历史完整保留
  d = call("lin", [id, "progress"], {
    version: 3,
    note: "沙箱恢复，阻塞解除",
    unblock: true,
  });
  assert.equal(d.version, 4);
  assert.equal(d.progress_reports.length, 3);
  assert.equal(d.latest_progress.blocked, null);
  assert.equal(d.active_blocked, null);
  assert.equal(d.progress_reports[0].blocked, "等待第三方沙箱");
  assert.equal(d.progress_reports[0].note, "整体推进");
  assert.equal(d.progress_updated, true);

  // 可选关联提交轮次：交付被打回后，进度可关联被驳回的那一轮
  d = call("lin", [id, "submit"], {
    version: 4,
    note: "首轮交付",
    revision: "demo-1",
    tests: "回归通过",
  });
  const subId = d.submissions[0].id;
  call("review", [id, "fail"], { version: 5, note: "取消态未覆盖" });
  assert.throws(
    () =>
      call("lin", [id, "progress"], {
        version: 6,
        note: "关联错误轮次",
        submission: 999,
      }),
    { status: 400 },
  );
  d = call("lin", [id, "progress"], {
    version: 6,
    note: "补取消态用例",
    submission: subId,
  });
  assert.equal(d.latest_progress.submission, subId);
  assert.equal(d.status, 1);
  assert.equal(d.progress_reports.length, 4);
});

test("未更新判定：最近一条早于 3 天前标记未更新，最新记录与历史可区分", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  // 当天有上报：视为已更新
  const task = call("tl", [], { ...spec, assignee: "lin" });
  const id = String(task.id);
  call("lin", [id, "claim"], { version: 0, note: "开始开发" });
  call("lin", [id, "progress"], { version: 1, note: "今天更新" });
  let d = call("tl", [id]);
  assert.equal(d.progress_updated, true);
  assert.equal(d.latest_progress.note, "今天更新");

  // 直接写入一条远早于 3 天窗口的旧记录到另一任务，等价于"最近一条在 N 天前"
  const old = call("tl", [], { ...spec, assignee: "lin", title: "旧进度" });
  call("lin", [String(old.id), "claim"], { version: 0, note: "开始开发" });
  const db = store();
  db.prepare(
    "INSERT INTO progress_reports(task,submission,reporter,note,done,next,blocked,eta,risk,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
  ).run(old.id, null, "lin", "很久前更新", "联调脚本", null, "环境故障", null, null, "2020-01-01 08:00:00");
  db.close();
  d = call("tl", [String(old.id)]);
  assert.equal(d.progress_reports.length, 1);
  assert.equal(d.latest_progress.blocked, "环境故障");
  assert.equal(d.progress_updated, false);
});
