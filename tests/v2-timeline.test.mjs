import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TIMELINE_ZOOM_CONFIG,
  buildProjectColorMap,
  buildTimelineDays,
  buildTimelineGroups,
  buildMonthGrid,
  buildWeekWindow,
  computeReschedulePreview,
  computeTodayScrollLeft,
  countWeekendTasksInRange,
  formatIsoDay,
  formatMonthHeading,
  generateProjectColorToken,
  packTimelineLanes,
  parseIsoDay,
  partitionScheduledTasks,
  resolveBarDensity,
  resolveTaskProjectColor,
  resolveTaskStatusVisual,
  validateDateRange,
} from "../app/v2/timeline-model.ts";

test("T01 / T02：连续日期支持周末展示、跨年月份切换与今天 1/3 视口定位", () => {
  const baseDay = parseIsoDay("2026-12-18");
  assert.notEqual(baseDay, null);

  // T01：包含周六（12-19）、周日（12-20）与下周一（12-21）
  const days = buildTimelineDays(baseDay - 4, 14, baseDay, true);
  const labels = days.map((d) => `${d.iso}:${d.weekdayLabel}:${d.isWeekend}`);
  assert.ok(labels.includes("2026-12-19:周六:true"));
  assert.ok(labels.includes("2026-12-20:周日:true"));
  assert.ok(labels.includes("2026-12-21:周一:false"));

  // T02：后移七天两次，连续进入 2027 年 01 月
  const shiftedTwice = baseDay + 14;
  assert.equal(formatIsoDay(shiftedTwice), "2027-01-01");
  assert.equal(formatMonthHeading(shiftedTwice), "2027 年 01 月");

  // 今天置于约 1/3 视口处
  const scroll = computeTodayScrollLeft(days, baseDay, 68, 900);
  assert.equal(scroll, Math.max(0, 4 * 68 - 300));
});

test("T03 / A10：日周月列宽严格递减、纯周末/跨年/无日期未排期分流与泳道不重叠", () => {
  assert.ok(
    TIMELINE_ZOOM_CONFIG.day.colWidth > TIMELINE_ZOOM_CONFIG.week.colWidth &&
      TIMELINE_ZOOM_CONFIG.week.colWidth > TIMELINE_ZOOM_CONFIG.month.colWidth,
  );

  const tasks = [
    {
      id: 201,
      title: "跨年认证接口",
      status: 1,
      assignee: "chen",
      project: "服务端",
      requirement: 102,
      requirementTitle: "Google 登录",
      start: "2026-12-30",
      due: "2027-01-03",
    },
    {
      id: 202,
      title: "纯周末压测任务",
      status: 1,
      assignee: "lin",
      project: "移动端",
      requirement: 102,
      start: "2026-12-19",
      due: "2026-12-20",
    },
    {
      id: 203,
      title: "同成员重叠排期任务",
      status: 0,
      assignee: "lin",
      project: "移动端",
      days: 3,
      due: "2026-12-21",
    },
    {
      id: 204,
      title: "缺少日期的待排期任务",
      status: 0,
      assignee: "lin",
      project: "移动端",
      due: null,
    },
    {
      id: 205,
      title: "已撤回任务不入活跃排期",
      status: 4,
      assignee: "lin",
      due: "2026-12-20",
    },
  ];

  const { scheduled, unscheduled } = partitionScheduledTasks(tasks);
  assert.deepEqual(
    unscheduled.map((t) => t.id),
    [204],
  );
  assert.equal(scheduled.length, 3);

  const inferred = scheduled.find((s) => s.task.id === 203);
  assert.equal(inferred.inferredStart, true);
  // 2026-12-21（周一）倒推 T+3 个工作日跳过周末（12-19/12-20）-> 2026-12-16（周三）
  assert.equal(inferred.startIso, "2026-12-16");

  const winStart = parseIsoDay("2026-12-18");
  const visibleDays = buildTimelineDays(winStart, 20, winStart, true);

  // 周末计数准确
  assert.equal(countWeekendTasksInRange(scheduled, winStart, winStart + 19), 3);

  // 按成员分组时，lin 的两个重叠任务（12/19-12/20 与 12/19-12/21）必须分配到不同 lane，绝不互相覆盖
  const byMember = buildTimelineGroups({
    groupBy: "member",
    spans: scheduled,
    visibleDays,
    members: [
      { id: "lin", name: "林青" },
      { id: "chen", name: "陈宇" },
    ],
  });
  const linRow = byMember.find((g) => g.key === "member:lin");
  assert.equal(linRow.bars.length, 2);
  assert.notEqual(linRow.bars[0].lane, linRow.bars[1].lane);
  assert.equal(linRow.laneCount, 2);

  // 按需求分组时，R-102 聚合 201 与 202，未关联需求的 203 归入独立任务
  const byReq = buildTimelineGroups({
    groupBy: "requirement",
    spans: scheduled,
    visibleDays,
    members: [],
    requirements: [{ id: 102, title: "Google 登录", version: 2 }],
  });
  assert.equal(byReq.find((g) => g.key === "req:102").bars.length, 2);
  assert.equal(byReq.find((g) => g.key === "req:standalone").bars.length, 1);
});

test("T04 / T05 / G03：拖动改期预览不篡改原数据、区分 TL 直改与开发申请、拦截倒挂日期冲突", () => {
  const { scheduled } = partitionScheduledTasks([
    {
      id: 202,
      title: "登录页面与回跳",
      status: 1,
      assignee: "lin",
      start: "2026-12-16",
      due: "2026-12-19",
    },
  ]);
  const originalSpan = scheduled[0];
  const snapshotBefore = JSON.stringify(originalSpan);

  // T04：右移一天生成预览（12/16-12/19 -> 12/17-12/21，周日顺延），取消/未确认前原对象零修改
  const devPreview = computeReschedulePreview(originalSpan, 1, "move", {
    id: "lin",
    roles: ["dev"],
  });
  assert.equal(devPreview.originalStart, "2026-12-16");
  assert.equal(devPreview.originalDue, "2026-12-19");
  assert.equal(devPreview.proposedStart, "2026-12-17");
  assert.equal(devPreview.proposedDue, "2026-12-21");
  assert.equal(devPreview.permission, "request_dev");
  assert.equal(devPreview.valid, true);
  assert.equal(JSON.stringify(originalSpan), snapshotBefore);

  // TL 拖动同一任务走 direct_tl
  const tlPreview = computeReschedulePreview(originalSpan, 2, "resize-end", {
    id: "tl",
    roles: ["tl"],
  });
  assert.equal(tlPreview.permission, "direct_tl");
  assert.equal(tlPreview.proposedStart, "2026-12-16");
  assert.equal(tlPreview.proposedDue, "2026-12-21");

  // 其他非负责开发只读
  const otherPreview = computeReschedulePreview(originalSpan, 1, "move", {
    id: "chen",
    roles: ["dev"],
  });
  assert.equal(otherPreview.permission, "readonly");
  assert.equal(otherPreview.valid, false);

  // G03：结束日期早于开始日期被明确拦截
  const conflict = computeReschedulePreview(originalSpan, -5, "resize-end", {
    id: "tl",
    roles: ["tl"],
  });
  assert.equal(conflict.valid, false);
  assert.match(conflict.conflictError, /日期冲突/);
  assert.equal(validateDateRange("2026-12-20", "2026-12-18").valid, false);
});

test("日程表双通道视觉编码：无上限动态项目配色避开红橙黄绿状态区，T+0 窄条自动降密", () => {
  // 超过 8 个（测试 24 个项目）依然动态生成互不重复的配色，且全部位于安全冷色/珠宝色相区间 168°–328°
  const manyProjects = Array.from({ length: 24 }, (_, i) => ({
    id: `p-${i}`,
    name: `项目 ${i + 1}`,
  }));
  const manyMap = buildProjectColorMap(manyProjects, []);
  const accents = manyProjects.map((p) => manyMap.byKey.get(p.id).token.accent);
  assert.equal(new Set(accents).size, 24);
  for (let i = 0; i < 24; i++) {
    const token = generateProjectColorToken(i);
    const m = /^hsl\((\d+)\s/.exec(token.accent);
    assert.ok(m, `expected hsl accent: ${token.accent}`);
    const hue = Number(m[1]);
    assert.ok(hue >= 198 && hue <= 298, `hue ${hue} collided with status zone`);
  }

  // 三档条宽自适应（T+0 窄条走 medium/compact，不强塞文字胶囊）
  assert.equal(resolveBarDensity(168), "wide");
  assert.equal(resolveBarDensity(84), "medium");
  assert.equal(resolveBarDensity(34), "compact");

  const projects = [
    { id: "p-mobile", name: "移动端" },
    { id: "p-server", name: "服务端" },
    { id: "p-web", name: "Web 控制台" },
    { id: "p-ai", name: "AI 引擎" },
  ];
  const tasks = [
    { id: 1, title: "任务 A", status: 0, assignee: "lin", projectId: "p-mobile", project: "移动端", due: "2026-12-22" },
    { id: 2, title: "任务 B", status: 1, assignee: "chen", projectId: "p-server", project: "服务端", due: "2026-12-22" },
    { id: 3, title: "任务 C", status: 2, approved: false, assignee: "lin", project: "Web 控制台", due: "2026-12-22" },
    { id: 4, title: "任务 D", status: 2, approved: true, assignee: "chen", project: "AI 引擎", due: "2026-12-22" },
    { id: 5, title: "任务 E", status: 3, assignee: "lin", project: "未注册新项目", due: "2026-12-22" },
  ];

  const { byKey, legend } = buildProjectColorMap(projects, tasks);
  assert.equal(legend.length, 5);
  assert.equal(
    resolveTaskProjectColor({ ...tasks[0], projectId: undefined }, byKey).token.accent,
    resolveTaskProjectColor(tasks[0], byKey).token.accent,
  );

  // 任务状态区分与风险角标点
  const todayDay = parseIsoDay("2026-12-21");
  const todoV = resolveTaskStatusVisual(tasks[0], todayDay);
  const progV = resolveTaskStatusVisual(tasks[1], todayDay);
  const revV = resolveTaskStatusVisual(tasks[2], todayDay);
  const accV = resolveTaskStatusVisual(tasks[3], todayDay);
  const doneV = resolveTaskStatusVisual(tasks[4], todayDay);
  const blockedV = resolveTaskStatusVisual({ ...tasks[1], blockedReason: "等待接口" }, todayDay);
  const pendingV = resolveTaskStatusVisual({ ...tasks[1], pendingSchedule: { newDue: "2026-12-25" } }, todayDay);
  const overdueV = resolveTaskStatusVisual({ ...tasks[1], due: "2026-12-18" }, todayDay);
  const overdueAccV = resolveTaskStatusVisual({ ...tasks[3], due: "2026-12-18" }, todayDay);

  assert.equal(todoV.kind, "todo");
  assert.equal(progV.kind, "in_progress");
  assert.notEqual(todoV.surfaceClass, progV.surfaceClass);
  assert.equal(revV.label, "待初审");
  assert.equal(accV.label, "待验收");
  assert.equal(doneV.kind, "done");
  assert.equal(blockedV.riskDot, "blocked");
  assert.equal(pendingV.riskDot, "pending");
  // 逾期是风险属性，不覆盖当前工作流状态
  assert.equal(overdueV.kind, "in_progress");
  assert.equal(overdueV.label, "开发中");
  assert.equal(overdueV.riskDot, "overdue");
  assert.equal(overdueV.isOverdue, true);
  assert.equal(overdueV.surfaceClass, "is-status-overdue");
  assert.equal(overdueAccV.kind, "in_review");
  assert.equal(overdueAccV.label, "待验收");
  assert.equal(overdueAccV.pillClass, "is-pill-review");
  assert.equal(overdueAccV.riskDot, "overdue");
  assert.equal(revV.isOverdue, false);
  assert.equal(revV.riskDot, null);
});

test("周视图视窗：本周占 70%，前后各约 15%；月历网格从周一起排 42 格", () => {
  // 2026-12-25 是周五，所在周为 12-21（一）至 12-27（日）
  const fri = parseIsoDay("2026-12-25");
  const shown = buildWeekWindow(fri, true);
  assert.equal(formatIsoDay(shown.startDay), "2026-12-20");
  assert.equal(shown.totalDays, 10);
  assert.equal(
    buildTimelineDays(shown.startDay, shown.totalDays, fri, true).length,
    10,
  );
  // 同周任意一天得到相同视窗
  assert.deepEqual(buildWeekWindow(parseIsoDay("2026-12-21"), true), shown);
  assert.deepEqual(buildWeekWindow(parseIsoDay("2026-12-27"), true), shown);
  // 折叠周末：前一个工作日 + 本周 5 天 + 后一个工作日 = 7 列
  const hidden = buildWeekWindow(fri, false);
  assert.equal(formatIsoDay(hidden.startDay), "2026-12-18");
  assert.equal(
    buildTimelineDays(hidden.startDay, hidden.totalDays, fri, false).length,
    7,
  );
  // 跨年：2027-01-01 所在周从 2026-12-28 开始
  assert.equal(formatIsoDay(buildWeekWindow(parseIsoDay("2027-01-01"), true).startDay), "2026-12-27");

  const grid = buildMonthGrid(2026, 12);
  assert.equal(grid.length, 42);
  assert.equal(formatIsoDay(grid[0].dayIndex), "2026-11-30");
  assert.equal(grid[0].inMonth, false);
  assert.equal(grid[1].dayOfMonth, 1);
  assert.equal(grid[1].inMonth, true);
  assert.equal(formatIsoDay(grid[41].dayIndex), "2027-01-10");
});

test("派发日历用于时间轴倒推及拖动预览", () => {
  const { scheduled: [span] } = partitionScheduledTasks([
    { id: 1, title: "跨元旦", status: 0, assignee: "lin", due: "2027-01-04", days: 1 },
  ]);
  const actor = { id: "tl", roles: ["tl"] };
  assert.equal(span.startIso, "2026-12-31");
  const moved = computeReschedulePreview(span, 1, "move", actor);
  assert.equal(moved.proposedStart, "2027-01-04");
  assert.equal(moved.proposedDays, 1);
  assert.equal(computeReschedulePreview(span, 1, "resize-end", actor).proposedDays, 2);
});

test("日历更新同时影响排期起点、待批改期与折叠时的周末补班列", async () => {
  const { makeupDates } = await import("../lib/calendar.ts");
  const calendar = { 2028: { off: ["2028-04-17"], work: ["2028-04-15"] } };
  const keep=new Set(makeupDates(calendar).map(parseIsoDay));
  const start = parseIsoDay("2028-04-14");
  const visible=buildTimelineDays(start,5,start,false,keep);
  assert.deepEqual(visible.map(d=>d.iso),["2028-04-14","2028-04-15","2028-04-17","2028-04-18"]);
  const {scheduled}=partitionScheduledTasks([{
    id:1,title:"补班",status:0,assignee:"lin",calendar,days:1,due:"2028-04-15",
    pendingSchedule:{newDue:"2028-04-18"},
  }]);
  assert.equal(scheduled[0].startIso,"2028-04-14");
  assert.equal(formatIsoDay(scheduled[0].pendingStartDay),"2028-04-15");
  assert.equal(countWeekendTasksInRange(scheduled,start,start+4,keep),0);
});
