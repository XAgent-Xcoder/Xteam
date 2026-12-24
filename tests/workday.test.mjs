import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addBusinessDays,
  chinaTodayIso,
  isWeekendIso,
  shiftBusinessDays,
} from "../lib/workday.ts";
import { dispatch } from "../lib/workflow.ts";

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "xteam-workday-"));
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

test("工作日计算：周五 T+1 为下周一，跳过周六与周日", () => {
  // 2026-12-18 为周五，12-19 周六，12-20 周日，12-21 周一
  assert.equal(isWeekendIso("2026-12-18"), false);
  assert.equal(isWeekendIso("2026-12-19"), true);
  assert.equal(isWeekendIso("2026-12-20"), true);
  assert.equal(isWeekendIso("2026-12-21"), false);

  assert.equal(addBusinessDays("2026-12-18", 0), "2026-12-18");
  assert.equal(addBusinessDays("2026-12-18", 1), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-18", 2), "2026-12-22");
  assert.equal(addBusinessDays("2026-12-18", 3), "2026-12-23");

  // 周四 T+1=周五，T+2=下周一，T+3=下周二
  assert.equal(addBusinessDays("2026-12-17", 1), "2026-12-18");
  assert.equal(addBusinessDays("2026-12-17", 2), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-17", 3), "2026-12-22");

  // 周六/周日派发：先顺延至下周一作为首个工作日，再加 N 个工作日
  assert.equal(addBusinessDays("2026-12-19", 0), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-19", 1), "2026-12-22");
  assert.equal(addBusinessDays("2026-12-20", 0), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-20", 1), "2026-12-22");

  // 跨年且跨周末：2026-12-31（周四）+ 2 个工作日 -> 2027-01-05（周二）
  assert.equal(addBusinessDays("2026-12-31", 2), "2027-01-05");
});

test("服务端派发省略 due 时按中国大陆日历自动计算，显式工作日保持原值", (t) => {
  const keys = sandbox(t);
  const call = (who, path, body) =>
    dispatch(path, body ? "POST" : "GET", keys[who], body);

  // 春节前周六补班也是工作日。
  t.mock.method(Date, "now", () => Date.parse("2026-02-13T04:00:00Z"));
  const t1 = call("tl", ["tasks"], {
    title: "自动工作日截止测试",
    goal: "验证省略 due 时跳过周末",
    acceptance: "due 为工作日",
    project: "移动端",
    assignee: "lin",
    priority: "P1",
    difficulty: "中等",
    days: 1,
  });
  const expected1 = "2026-02-14";
  assert.equal(t1.spec.due, expected1);
  assert.equal(t1.spec.calendar, "CN");

  // 批量派发省略 due：同样按工作日自动计算
  const batch = call("tl", ["batches"], {
    batch_key: "workday-batch-1",
    items: [
      {
        title: "批量工作日截止测试",
        goal: "批量省略 due 跳过周末",
        acceptance: "due 为工作日",
        project: "服务端",
        assignee: "chen",
        priority: "P1",
        difficulty: "复杂",
        days: 2,
      },
    ],
  });
  const expected2 = "2026-02-24";
  const batchTask = call("tl", ["tasks", String(batch.tasks[0].id)]);
  assert.equal(batchTask.spec.due, expected2);
  assert.equal(isWeekendIso(batchTask.spec.due), false);

  // TL 指定工作日保持原样
  const tExplicit = call("tl", ["tasks"], {
    title: "显式截止日测试",
    goal: "验证显式 due 不被覆盖",
    acceptance: "保持 2027-01-15",
    project: "移动端",
    assignee: "lin",
    priority: "P2",
    difficulty: "简单",
    days: 0,
    due: "2027-01-15",
  });
  assert.equal(tExplicit.spec.due, "2027-01-15");
});

test("中国工作日包含周末补班，春节期间顺延", () => {
  assert.equal(addBusinessDays("2026-02-13", 1), "2026-02-14");
  assert.equal(addBusinessDays("2026-02-14", 1), "2026-02-24");
  assert.equal(shiftBusinessDays("2026-02-24", -1), "2026-02-14");
});

test("次年未发布及离线时保留已同步年度", async (t) => {
  const keys = sandbox(t);
  const { syncCalendars } = await import("../lib/calendar-sync.ts");
  const off = ["2028-05-01", "2028-10-01", ...Array.from({ length: 18 },
    (_, i) => "2028-01-" + String(i + 1).padStart(2, "0"))];
  const days = off.map(date => ({ date, isOffDay: true }));
  days.push({ date: "2028-04-15", isOffDay: false });
  const load = async () => JSON.stringify({ year: 2028, papers: ["fixture"], days });
  assert.deepEqual((await syncCalendars(2028, load)).failed, [2029]);
  await syncCalendars(2028, async () => { throw Error("offline"); });
  const feed = dispatch(["settings", "calendar"], "GET", keys.tl).calendarFeed;
  assert.deepEqual(feed[2028], { off, work: ["2028-04-15"] });
  assert.deepEqual(dispatch(["tasks"], "GET", keys.tl).calendarFeed, feed);
});

test("验收中的任务截止日避开休息日，终验冻结结果", (t) => {
  const keys = sandbox(t);
  const call = (user, path, body) =>
    dispatch(path.split("/"), body ? "POST" : "GET", keys[user], body);
  const item = {
    title: "收货地址草稿恢复",
    project: "移动端",
    goal: "恢复",
    acceptance: "状态正确",
    difficulty: "中等",
    priority: "P1",
    days: 2,
    due: "2026-12-26",
  };
  const created = call("tl", "tasks", item);
  assert.equal(created.spec.calendar, "CN");
  assert.equal(created.spec.due, "2026-12-28");
  const url = "tasks/" + created.id;
  call("lin", url + "/claim", { version: 0, note: "领取" });
  call("lin", url + "/submit", {
    version: 1,
    note: "提交",
    revision: "v1",
    tests: "通过",
  });
  for (const user of ["review", "lin", "tl"]) {
    const task = call(user, url);
    assert.equal(task.spec.due, "2026-12-28");
    assert.equal(task.spec.requestedDue, item.due);
    assert.equal(task.version, 2);
  }
  call("review", url + "/pass", { version: 2, note: "初审通过" });
  assert.equal(call("tl", "tasks").tasks[0].spec.due, "2026-12-28");
  call("tl", url + "/accept", { version: 3, note: "验收通过" });
  const frozen = call("tl", url);
  assert.equal(frozen.spec.due, "2026-12-28");
  assert.equal(frozen.spec.calendar, "CN");
});

test("手填假日的批量预览、回读、TL 直接调期和审批均顺延，补班日保留", (t) => {
  const keys = sandbox(t);
  const call = (user, path, body) =>
    dispatch(path.split("/"), body ? "POST" : "GET", keys[user], body);
  const item = {
    title: "跨春节",
    project: "移动端",
    goal: "交付",
    acceptance: "可核对",
    difficulty: "简单",
    priority: "P1",
    days: 1,
    due: "2027-02-05",
  };
  const batch = { batch_key: "holiday-explicit", items: [item] };
  const preview = call("tl", "batches/preview", batch);
  assert.equal(preview.items[0].due, "2027-02-14");
  const url =
    "tasks/" +
    call("tl", "batches", { ...batch, preview: preview.preview }).tasks[0].id;
  assert.equal(call("lin", url).spec.due, "2027-02-14");
  assert.equal(
    call("tl", url + "/schedule/direct", {
      due: "2027-05-01",
      version: 0,
      reason: "延期",
    }).spec.due,
    "2027-05-06",
  );
  const request = call("lin", url + "/schedule", {
    due: "2027-10-01",
    version: 1,
    reason: "再调整",
  }).schedule_requests[0];
  assert.equal(request.new_due, "2027-10-08");
  const approved = call("tl", url + "/schedule/approve", {
    version: 1,
    request: request.id,
    note: "同意",
  });
  assert.equal(approved.spec.due, "2027-10-08");
  assert.equal(approved.spec.requestedDue, "2027-10-01");
});
