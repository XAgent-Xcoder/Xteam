/**
 * Xteam 2.0 连续时间轴纯数据与交互计算引擎（零 DOM 依赖，可独立单测）。
 * 覆盖验收项：T01–T05、A10、G01、G03（跨周跨年连续日期、周末展示与折叠计数、
 * 日/周/月缩放保位、未排期分流、按成员/项目/需求分组、泳道不重叠排布、拖动改期预览与取消不变性）。
 */

import type { CalendarFeed } from "../../lib/calendar.ts";
import { isRestDay, subtractBusinessDayIndex } from "../../lib/workday.ts";

export type TimelineZoom = "day" | "week" | "month";
export type TimelineGroupBy = "member" | "project" | "requirement";
export type RescheduleDragMode = "move" | "resize-start" | "resize-end";

export interface TimelineActor {
  id: string;
  roles: string[];
}

export interface TimelineMember {
  id: string;
  name: string;
  roles?: string[];
}

export interface TimelineProject {
  id: string;
  name: string;
}

export interface TimelineRequirementRef {
  id: number;
  title: string;
  version?: number;
}

export interface PendingScheduleInfo {
  requestId?: number;
  newDays?: number | null;
  newDue?: string | null;
  reason?: string;
}

export interface TimelineTaskInput {
  version?: number;
  id: number;
  title: string;
  status: number; // 0=待办, 1=开发中, 2=验收中, 3=已完成, 4=已撤回
  approved?: number | boolean;
  assignee: string;
  project?: string;
  projectId?: string;
  requirement?: number;
  requirementTitle?: string;
  requirementVersion?: number;
  /** 2.0 计划开始日（YYYY-MM-DD）；缺省时若有 days 与 due 则按推算区间展示 */
  start?: string | null;
  /** 承诺截止日（YYYY-MM-DD） */
  due?: string | null;
  /** 预计投入天数（T+N）；仅在无显式 start 时辅助推算起始日并标记 inferredStart */
  days?: number | null;
  calendar?: CalendarFeed;
  blockedReason?: string | null;
  pendingSchedule?: PendingScheduleInfo | null;
}

export interface TimelineDayCell {
  dayIndex: number;
  iso: string;
  year: number;
  month: number;
  dayOfMonth: number;
  weekday: number; // 0=周日 .. 6=周六
  weekdayLabel: string; // 周一 .. 周日
  isWeekend: boolean;
  isToday: boolean;
}

export interface ResolvedTaskSpan {
  task: TimelineTaskInput;
  startDay: number;
  endDay: number;
  startIso: string;
  endIso: string;
  inferredStart: boolean;
  pointOnly: boolean;
  pendingStartDay?: number;
  pendingEndDay?: number;
}

export interface PackedTimelineBar extends ResolvedTaskSpan {
  lane: number;
  visibleStartCol: number; // 0-based index into visible days array
  visibleSpanCols: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

export interface TimelineRowGroup {
  key: string;
  label: string;
  subtitle?: string;
  avatarText: string;
  bars: PackedTimelineBar[];
  laneCount: number;
}

export interface DateConflictCheck {
  valid: boolean;
  error?: string;
}

export interface ReschedulePreview {
  version?: number;
  taskId: number;
  title: string;
  mode: RescheduleDragMode;
  deltaDays: number;
  originalStart: string;
  originalDue: string;
  proposedStart: string;
  proposedDue: string;
  proposedDays: number;
  valid: boolean;
  conflictError?: string;
  /** direct_tl=TL直接确认调整；request_dev=负责人发起改期申请；readonly=无权限仅查看 */
  permission: "direct_tl" | "request_dev" | "readonly";
  permissionHint: string;
}

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export interface ProjectColorToken {
  id: string;
  accent: string;
  bg: string;
  bgSoft: string;
  border: string;
  fg: string;
}

export interface ProjectColorAssignment {
  key: string;
  name: string;
  index: number;
  token: ProjectColorToken;
}

export type TaskStatusVisualKind =
  | "todo"
  | "in_progress"
  | "in_review"
  | "done"
  | "blocked"
  | "pending_schedule";

export type TaskBarDensity = "wide" | "medium" | "compact";

export interface TaskStatusVisual {
  kind: TaskStatusVisualKind;
  label: string;
  icon: string;
  surfaceClass: string;
  pillClass: string;
  riskDot: "blocked" | "overdue" | "pending" | null;
  isOverdue: boolean;
}

const GOLDEN_RATIO = 0.6180339887498949;
/**
 * 安全项目色相区间（198°–298°，晴蓝→钴蓝→靛蓝→紫罗兰→丁香紫）：
 * 与所有状态信号色保持 ≥55° 安全间隔，彻底杜绝相似色：
 * - 距正绿（142°，已完成）≥ 56°（不含任何青绿/绿色）
 * - 距正红（0°/360°，阻塞）≥ 62°（不含任何红/粉/玫红）
 * - 距橙/黄（21°–48°，逾期/待改期/验收中）≥ 150°（不含任何橙/黄/琥珀）
 */
const SAFE_HUE_START = 198;
const SAFE_HUE_SPAN = 100;
const SAFE_HUE_OFFSET = 0.08;

const COLOR_TIERS = [
  { accentS: 68, accentL: 48, bgS: 78, bgL: 92, borderS: 62, borderL: 80, fgS: 54 }, // 1–8：柔和粉彩主体
  { accentS: 52, accentL: 44, bgS: 54, bgL: 94, borderS: 44, borderL: 82, fgS: 44 }, // 9–16：清透冷色主体
  { accentS: 34, accentL: 46, bgS: 30, bgL: 91, borderS: 28, borderL: 78, fgS: 34 }, // 17+：莫兰迪灰调主体
] as const;

/**
 * 动态无限项目配色生成器：
 * 项目颜色占据任务条主体大面积底色与边框；按黄金比例在安全冷色带内连续采样，
 * 并随项目数量自动切换饱和度/明度阶梯，支持任意数量项目且绝不与状态色相似。
 */
export function generateProjectColorToken(index: number): ProjectColorToken {
  const safeIdx = Math.max(0, Math.floor(index));
  const hue = Math.round(
    SAFE_HUE_START +
      (((safeIdx * GOLDEN_RATIO + SAFE_HUE_OFFSET) % 1) * SAFE_HUE_SPAN),
  );
  const tier = COLOR_TIERS[Math.floor(safeIdx / 8) % COLOR_TIERS.length];
  return {
    id: `h${hue}-t${Math.floor(safeIdx / 8)}`,
    accent: `hsl(${hue} ${tier.accentS}% ${tier.accentL}%)`,
    bg: `hsl(${hue} ${tier.bgS}% ${tier.bgL}%)`,
    bgSoft: `hsl(${hue} ${tier.bgS}% ${tier.bgL}%)`,
    border: `hsl(${hue} ${tier.borderS}% ${tier.borderL}%)`,
    fg: `hsl(${hue} ${tier.fgS}% 23%)`,
  };
}

const UNASSIGNED_PROJECT_TOKEN: ProjectColorToken = {
  id: "slate",
  accent: "hsl(215 16% 47%)",
  bg: "hsl(215 24% 95%)",
  bgSoft: "#ffffff",
  border: "hsl(215 20% 82%)",
  fg: "hsl(215 26% 26%)",
};

/** 按任务条实际像素宽度决定展示密度，避免 T+0 窄条挤占标题 */
export function resolveBarDensity(widthPx: number): TaskBarDensity {
  if (widthPx >= 150) return "wide";
  if (widthPx >= 70) return "medium";
  return "compact";
}

/**
 * 为当前视图中的所有项目动态分配稳定且互不重复的配色。
 * 优先按 projects 顺序分配，未在 projects 列表中的项目按出现顺序补分配，无数量上限。
 */
export function buildProjectColorMap(
  projects: TimelineProject[] = [],
  tasks: TimelineTaskInput[] = [],
): {
  byKey: Map<string, ProjectColorAssignment>;
  legend: ProjectColorAssignment[];
} {
  const byKey = new Map<string, ProjectColorAssignment>();
  const legend: ProjectColorAssignment[] = [];
  let cursor = 0;

  const register = (key: string, name: string, alias?: string) => {
    const existing = byKey.get(key) ?? (alias ? byKey.get(alias) : undefined);
    if (existing) {
      if (!byKey.has(key)) byKey.set(key, existing);
      if (alias && !byKey.has(alias)) byKey.set(alias, existing);
      return existing;
    }
    const idx = cursor++;
    const assignment: ProjectColorAssignment = {
      key,
      name,
      index: idx,
      token: generateProjectColorToken(idx),
    };
    byKey.set(key, assignment);
    if (alias && alias !== key) byKey.set(alias, assignment);
    legend.push(assignment);
    return assignment;
  };

  for (const p of projects) {
    register(p.id, p.name, p.name);
  }
  for (const t of tasks) {
    if (t.status === 4) continue;
    const rawKey = t.projectId || t.project;
    if (!rawKey) continue;
    const name = t.project || t.projectId || "未归属项目";
    register(rawKey, name, t.project);
  }

  return { byKey, legend };
}

/** 解析单个任务对应的项目配色（未归属项目回落中性灰蓝） */
export function resolveTaskProjectColor(
  task: TimelineTaskInput,
  byKey: Map<string, ProjectColorAssignment>,
): ProjectColorAssignment {
  if (task.projectId && byKey.has(task.projectId)) {
    return byKey.get(task.projectId)!;
  }
  if (task.project && byKey.has(task.project)) {
    return byKey.get(task.project)!;
  }
  return {
    key: "__unassigned__",
    name: task.project || "未归属项目",
    index: -1,
    token: UNASSIGNED_PROJECT_TOKEN,
  };
}

/**
 * 解析任务状态的视觉通道（全实线、无虚线、与项目冷色盘零重叠）：
 * - 标签/图标/药丸始终反映工作流状态：待办(○) → 开发中(●) → 待初审/待验收(◐/◕) → 已完成(✓)，以及阻塞(⚠)/待改期(◷)
 * - 逾期不是状态而是风险属性：以 isOverdue、风险圆点与橙色状态图标叠加在当前状态上，不覆盖状态标签
 * - 左侧始终保留项目色条
 */
export function resolveTaskStatusVisual(
  task: TimelineTaskInput,
  todayDay: number,
): TaskStatusVisual {
  const dueDay = parseIsoDay(task.due);
  const isOverdue = task.status < 3 && dueDay !== null && dueDay < todayDay;
  const flowSurface = (statusSurface: string) =>
    isOverdue ? "is-status-overdue" : statusSurface;

  if (task.status === 3) {
    return {
      kind: "done",
      label: "已完成",
      icon: "✓",
      surfaceClass: "is-status-done",
      pillClass: "is-pill-done",
      riskDot: null,
      isOverdue: false,
    };
  }
  if (task.blockedReason) {
    return {
      kind: "blocked",
      label: "阻塞",
      icon: "⚠",
      surfaceClass: "is-status-blocked",
      pillClass: "is-pill-blocked",
      riskDot: "blocked",
      isOverdue,
    };
  }
  if (task.pendingSchedule) {
    return {
      kind: "pending_schedule",
      label: "待改期",
      icon: "◷",
      surfaceClass: "is-status-pending",
      pillClass: "is-pill-pending",
      riskDot: "pending",
      isOverdue,
    };
  }
  if (task.status === 2) {
    return {
      kind: "in_review",
      label: task.approved ? "待验收" : "待初审",
      icon: task.approved ? "◕" : "◐",
      surfaceClass: flowSurface("is-status-review"),
      pillClass: "is-pill-review",
      riskDot: isOverdue ? "overdue" : null,
      isOverdue,
    };
  }
  if (task.status === 1) {
    return {
      kind: "in_progress",
      label: "开发中",
      icon: "●",
      surfaceClass: flowSurface("is-status-progress"),
      pillClass: "is-pill-progress",
      riskDot: isOverdue ? "overdue" : null,
      isOverdue,
    };
  }
  return {
    kind: "todo",
    label: "待办",
    icon: "○",
    surfaceClass: flowSurface("is-status-todo"),
    pillClass: "is-pill-todo",
    riskDot: isOverdue ? "overdue" : null,
    isOverdue,
  };
}

/** T03：日、周、月每日列宽依次严格减小（周视图 84px，让 T+0 单列能清晰展示标题） */
export const TIMELINE_ZOOM_CONFIG: Record<
  TimelineZoom,
  {
    colWidth: number;
    compactColWidth: number;
    defaultBefore: number;
    defaultAfter: number;
    stepDays: number;
  }
> = {
  day: {
    colWidth: 108,
    compactColWidth: 84,
    defaultBefore: 10,
    defaultAfter: 20,
    stepDays: 7,
  },
  week: {
    colWidth: 84,
    compactColWidth: 68,
    defaultBefore: 14,
    defaultAfter: 28,
    stepDays: 7,
  },
  month: {
    colWidth: 34,
    compactColWidth: 28,
    defaultBefore: 30,
    defaultAfter: 60,
    stepDays: 30,
  },
};

/** 解析 YYYY-MM-DD 为 UTC 整日序号（1970-01-01 = 0），非法日期返回 null */
export function parseIsoDay(iso?: string | null): number | null {
  if (!iso || typeof iso !== "string") return null;
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(utc / MS_PER_DAY);
}

/** 将 UTC 整日序号格式化为 YYYY-MM-DD */
export function formatIsoDay(dayIndex: number): string {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 格式化顶部月份标题（T02：跨年正确显示如 "2027 年 01 月"） */
export function formatMonthHeading(dayIndex: number): string {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y} 年 ${m} 月`;
}

/** G03：校验起止日期合法性（结束日期早于开始日期返回冲突提示） */
export function validateDateRange(
  startIso: string,
  dueIso: string,
): DateConflictCheck {
  const s = parseIsoDay(startIso);
  const e = parseIsoDay(dueIso);
  if (s === null || e === null) {
    return {
      valid: false,
      error: "请输入有效的计划开始与截止日期（YYYY-MM-DD）",
    };
  }
  if (e < s) {
    return {
      valid: false,
      error: `日期冲突：截止日期（${dueIso}）不能早于开始日期（${startIso}）`,
    };
  }
  return { valid: true };
}

/** 生成连续日期序列，包含周六与周日，可选隐藏周末并统计隐藏区间内的周末任务数 */
export function buildTimelineDays(
  startDay: number,
  totalDays: number,
  todayDay: number,
  showWeekends = true,
  workWeekends: Set<number> = new Set(),
): TimelineDayCell[] {
  const cells: TimelineDayCell[] = [];
  for (let i = 0; i < totalDays; i++) {
    const dayIndex = startDay + i;
    const d = new Date(dayIndex * MS_PER_DAY);
    const weekday = d.getUTCDay();
    const isWeekend = weekday === 0 || weekday === 6;
    if (!showWeekends && isWeekend && !workWeekends.has(dayIndex)) continue;
    cells.push({
      dayIndex,
      iso: formatIsoDay(dayIndex),
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      dayOfMonth: d.getUTCDate(),
      weekday,
      weekdayLabel: WEEKDAY_NAMES[weekday],
      isWeekend,
      isToday: dayIndex === todayDay,
    });
  }
  return cells;
}

/** 进入或点击“今天”时，将今天置于可视宽度约 1/3 处（docs/v2/README.md §05.C） */
export function computeTodayScrollLeft(
  days: TimelineDayCell[],
  todayDay: number,
  colWidth: number,
  viewportTrackWidth: number,
): number {
  if (!days.length) return 0;
  let idx = days.findIndex((c) => c.dayIndex >= todayDay);
  if (idx < 0) idx = days.length - 1;
  const targetOffset =
    idx * colWidth - Math.round(Math.max(viewportTrackWidth, colWidth) / 3);
  return Math.max(0, targetOffset);
}

/** 缩放切换（日/周/月）或向左扩展历史日期时，计算新 scrollLeft 以保持视口锚点日期不跳动 */
export function preserveAnchorScrollLeft(
  days: TimelineDayCell[],
  anchorDay: number,
  newColWidth: number,
  anchorViewportOffsetPx: number,
): number {
  if (!days.length) return 0;
  let idx = days.findIndex((c) => c.dayIndex >= anchorDay);
  if (idx < 0) idx = days.length - 1;
  return Math.max(0, Math.round(idx * newColWidth - anchorViewportOffsetPx));
}

/** 所在周的周一（UTC 整日序号） */
export function weekStartDay(dayIndex: number): number {
  const weekday = new Date(dayIndex * MS_PER_DAY).getUTCDay();
  return dayIndex - ((weekday + 6) % 7);
}

/**
 * 周视图视窗：本周（周一至周日）约占看板 70%，前后各留约 15%。
 * 展开周末时本周为 7 列，前后各补 1–2 天凑成 10 列；
 * 折叠周末时本周为 5 列，前后各补 1 个工作日凑成 7 列（左侧需跨过被折叠的周末）。
 */
export function buildWeekWindow(
  focusDay: number,
  showWeekends: boolean,
): { startDay: number; totalDays: number } {
  const before = showWeekends ? 1 : 3;
  const after = showWeekends ? 2 : 1;
  const startDay = weekStartDay(focusDay) - before;
  return { startDay, totalDays: before + 7 + after };
}

/** 日历弹窗的月网格：从当月 1 日所在周的周一起共 42 格，inMonth 标记是否属于当前月 */
export function buildMonthGrid(
  year: number,
  month: number,
): Array<{ dayIndex: number; dayOfMonth: number; inMonth: boolean }> {
  const first = parseIsoDay(`${year}-${String(month).padStart(2, "0")}-01`)!;
  const start = weekStartDay(first);
  return Array.from({ length: 42 }, (_, i) => {
    const dayIndex = start + i;
    const inMonth =
      new Date(dayIndex * MS_PER_DAY).getUTCMonth() === month - 1;
    return { dayIndex, dayOfMonth: new Date(dayIndex * MS_PER_DAY).getUTCDate(), inMonth };
  });
}

/**
 * 解析任务的计划时间跨度，并将缺少有效日期的任务分流进 unscheduled（A10）。
 * - 同时有 start 与 due（且 start <= due）：精确区间，inferredStart=false
 * - 仅有 due 且有 days（days >= 0）：按 due - max(days-1, 0) 推算展示区间，inferredStart=true
 * - 仅有 due 无 days：单日截止点，pointOnly=true
 * - 无有效 due（且无有效 start）或 status===4（已撤回）：撤回不进活跃排期，缺日期进 unscheduled
 */
export function partitionScheduledTasks(tasks: TimelineTaskInput[]): {
  scheduled: ResolvedTaskSpan[];
  unscheduled: TimelineTaskInput[];
} {
  const scheduled: ResolvedTaskSpan[] = [];
  const unscheduled: TimelineTaskInput[] = [];

  for (const task of tasks) {
    if (task.status === 4) continue; // 已撤回归档任务不计入活跃时间轴
    const dueDay = parseIsoDay(task.due);
    const explicitStartDay = parseIsoDay(task.start);

    if (dueDay === null && explicitStartDay === null) {
      unscheduled.push(task);
      continue;
    }

    let startDay: number;
    let endDay: number;
    let inferredStart = false;
    let pointOnly = false;

    if (explicitStartDay !== null && dueDay !== null) {
      if (dueDay < explicitStartDay) {
        // 脏数据兜底归入未排期核对，不静默颠倒起止日
        unscheduled.push(task);
        continue;
      }
      startDay = explicitStartDay;
      endDay = dueDay;
    } else if (dueDay !== null) {
      if (
        typeof task.days === "number" &&
        Number.isFinite(task.days) &&
        task.days > 0
      ) {
        // 按工作日倒推起点（使用派发时的日历）：T+1=前1个工作日，T+2=前2个工作日，T+3=前3个工作日
        startDay = subtractBusinessDayIndex(dueDay, Math.round(task.days), task.calendar);
        endDay = dueDay;
        inferredStart = true;
      } else {
        startDay = dueDay;
        endDay = dueDay;
        pointOnly = true;
      }
    } else {
      startDay = explicitStartDay!;
      endDay = explicitStartDay!;
      pointOnly = true;
    }

    let pendingStartDay: number | undefined;
    let pendingEndDay: number | undefined;
    if (task.pendingSchedule) {
      const pDue = parseIsoDay(task.pendingSchedule.newDue) ?? endDay;
      const pDays = task.pendingSchedule.newDays ?? task.days ?? 0;
      pendingEndDay = pDue;
      pendingStartDay =
        explicitStartDay !== null && task.pendingSchedule.newDays == null
          ? Math.min(explicitStartDay, pDue)
          : subtractBusinessDayIndex(pDue, Math.round(pDays), task.calendar);
    }

    scheduled.push({
      task,
      startDay,
      endDay,
      startIso: formatIsoDay(startDay),
      endIso: formatIsoDay(endDay),
      inferredStart,
      pointOnly,
      pendingStartDay,
      pendingEndDay,
    });
  }

  return { scheduled, unscheduled };
}

/** 统计当前窗口内在周末（周六/周日）有排期覆盖的任务数量（周末折叠时仍显示数量标识） */
export function countWeekendTasksInRange(
  spans: ResolvedTaskSpan[],
  rangeStartDay: number,
  rangeEndDay: number,
  workWeekends: Set<number> = new Set(),
): number {
  let count = 0;
  for (const s of spans) {
    const b = Math.max(s.startDay, rangeStartDay);
    const e = Math.min(s.endDay, rangeEndDay);
    if (e < b) continue;
    for (let d = b; d <= e; d++) {
      const wd = new Date(d * MS_PER_DAY).getUTCDay();
      if ((wd === 0 || wd === 6) && !workWeekends.has(d)) {
        count++;
        break;
      }
    }
  }
  return count;
}

/**
 * 将一行内的任务跨度映射到当前可见列并分配不重叠泳道（T03：任务条不相互覆盖）。
 * 即便隐藏周末，纯周末任务若落在隐藏缝隙也会被折叠排除，展开周末后即可精确定位（A10）。
 */
export function packTimelineLanes(
  spans: ResolvedTaskSpan[],
  visibleDays: TimelineDayCell[],
): { bars: PackedTimelineBar[]; laneCount: number } {
  if (!visibleDays.length || !spans.length) {
    return { bars: [], laneCount: 1 };
  }
  const firstVisible = visibleDays[0].dayIndex;
  const lastVisible = visibleDays[visibleDays.length - 1].dayIndex;

  const candidates: Array<{
    span: ResolvedTaskSpan;
    startCol: number;
    endCol: number;
    clippedStart: boolean;
    clippedEnd: boolean;
  }> = [];

  for (const span of spans) {
    if (span.endDay < firstVisible || span.startDay > lastVisible) continue;
    // 在可见列（可能跳过了周末）中找覆盖的第一列与最后一列
    let startCol = -1;
    let endCol = -1;
    for (let i = 0; i < visibleDays.length; i++) {
      const d = visibleDays[i].dayIndex;
      if (d >= span.startDay && d <= span.endDay) {
        if (startCol < 0) startCol = i;
        endCol = i;
      }
    }
    if (startCol < 0 || endCol < startCol) continue;
    candidates.push({
      span,
      startCol,
      endCol,
      clippedStart: span.startDay < firstVisible,
      clippedEnd: span.endDay > lastVisible,
    });
  }

  candidates.sort(
    (a, b) =>
      a.startCol - b.startCol ||
      b.endCol - a.endCol ||
      a.span.task.id - b.span.task.id,
  );

  const laneLastCol: number[] = [];
  const bars: PackedTimelineBar[] = candidates.map((c) => {
    let laneIdx = laneLastCol.findIndex((lastCol) => lastCol < c.startCol);
    if (laneIdx < 0) {
      laneIdx = laneLastCol.length;
      laneLastCol.push(c.endCol);
    } else {
      laneLastCol[laneIdx] = c.endCol;
    }
    return {
      ...c.span,
      lane: laneIdx + 1,
      visibleStartCol: c.startCol,
      visibleSpanCols: c.endCol - c.startCol + 1,
      clippedStart: c.clippedStart,
      clippedEnd: c.clippedEnd,
    };
  });

  return { bars, laneCount: Math.max(1, laneLastCol.length) };
}

/** 按成员、按项目或按需求分组并排布泳道（T03） */
export function buildTimelineGroups(params: {
  groupBy: TimelineGroupBy;
  spans: ResolvedTaskSpan[];
  visibleDays: TimelineDayCell[];
  members: TimelineMember[];
  projects?: TimelineProject[];
  requirements?: TimelineRequirementRef[];
}): TimelineRowGroup[] {
  const {
    groupBy,
    spans,
    visibleDays,
    members,
    projects = [],
    requirements = [],
  } = params;

  if (groupBy === "member") {
    const knownIds = new Set(members.map((m) => m.id));
    const extraMembers: TimelineMember[] = [];
    for (const s of spans) {
      if (!knownIds.has(s.task.assignee)) {
        knownIds.add(s.task.assignee);
        extraMembers.push({ id: s.task.assignee, name: s.task.assignee });
      }
    }
    return [...members, ...extraMembers].map((m) => {
      const memberSpans = spans.filter((s) => s.task.assignee === m.id);
      const packed = packTimelineLanes(memberSpans, visibleDays);
      return {
        key: `member:${m.id}`,
        label: m.name,
        avatarText: (m.name || m.id).slice(-1),
        bars: packed.bars,
        laneCount: packed.laneCount,
      };
    });
  }

  if (groupBy === "project") {
    const map = new Map<string, { label: string; list: ResolvedTaskSpan[] }>();
    for (const p of projects) {
      map.set(p.id, { label: p.name, list: [] });
    }
    for (const s of spans) {
      const key = s.task.projectId || s.task.project || "未归属项目";
      const foundByName = projects.find(
        (p) => p.id === key || p.name === s.task.project,
      );
      const bucketKey = foundByName ? foundByName.id : key;
      if (!map.has(bucketKey)) {
        map.set(bucketKey, { label: s.task.project || bucketKey, list: [] });
      }
      map.get(bucketKey)!.list.push(s);
    }
    return Array.from(map.entries()).map(([k, v]) => {
      const packed = packTimelineLanes(v.list, visibleDays);
      return {
        key: `project:${k}`,
        label: v.label,
        avatarText: v.label.slice(0, 1),
        bars: packed.bars,
        laneCount: packed.laneCount,
      };
    });
  }

  // groupBy === "requirement"（对接 XT-404 需求分组；独立缺陷/技术任务单列）
  const reqMap = new Map<
    number,
    { label: string; subtitle?: string; list: ResolvedTaskSpan[] }
  >();
  for (const r of requirements) {
    reqMap.set(r.id, {
      label: r.title,
      subtitle: r.version ? `R-${r.id} · v${r.version}` : `R-${r.id}`,
      list: [],
    });
  }
  const standalone: ResolvedTaskSpan[] = [];
  for (const s of spans) {
    if (typeof s.task.requirement === "number") {
      if (!reqMap.has(s.task.requirement)) {
        reqMap.set(s.task.requirement, {
          label: s.task.requirementTitle || `需求 #${s.task.requirement}`,
          subtitle: s.task.requirementVersion
            ? `R-${s.task.requirement} · v${s.task.requirementVersion}`
            : `R-${s.task.requirement}`,
          list: [],
        });
      }
      reqMap.get(s.task.requirement)!.list.push(s);
    } else {
      standalone.push(s);
    }
  }
  const rows: TimelineRowGroup[] = Array.from(reqMap.entries()).map(
    ([rid, info]) => {
      const packed = packTimelineLanes(info.list, visibleDays);
      return {
        key: `req:${rid}`,
        label: info.label,
        subtitle: info.subtitle,
        avatarText: "R",
        bars: packed.bars,
        laneCount: packed.laneCount,
      };
    },
  );
  if (standalone.length > 0 || rows.length === 0) {
    const packed = packTimelineLanes(standalone, visibleDays);
    rows.push({
      key: "req:standalone",
      label: "独立任务",
      subtitle: "未关联需求",
      avatarText: "T",
      bars: packed.bars,
      laneCount: packed.laneCount,
    });
  }
  return rows;
}

/**
 * T04 / T05 / G03：计算拖动或表单改期预览（纯函数，绝不修改入参 span 或 task）。
 * - TL -> direct_tl（确认后直接调整排期）
 * - 本人负责人（非 TL） -> request_dev（确认后生成改期申请，批准前原日期不变）
 * - 其他角色或已完成任务 -> readonly
 */
export function computeReschedulePreview(
  span: ResolvedTaskSpan,
  deltaDays: number,
  mode: RescheduleDragMode,
  actor: TimelineActor,
): ReschedulePreview {
  let newEndDay =
    mode === "resize-start" ? span.endDay : span.endDay + deltaDays;
  // 向左拖到休息日时取前一个工作日，避免键盘左移又弹回原日期。
  if (mode !== "resize-start") {
    while (isRestDay(newEndDay, span.task.calendar)) newEndDay += deltaDays < 0 ? -1 : 1;
  }
  let newStartDay =
    mode === "resize-end" ? span.startDay : span.startDay + deltaDays;
  if (mode === "move" && span.pointOnly) newStartDay = newEndDay;
  // 移动时保留 T+N，缩放时按工作日重新计数。
  let proposedDays = span.task.days ?? 0;
  if (mode === "move" && span.inferredStart) {
    newStartDay = subtractBusinessDayIndex(newEndDay, proposedDays, span.task.calendar);
  } else if (mode !== "move" || span.task.days == null) {
    proposedDays = 0;
    for (let day = newStartDay; day < newEndDay; day++) {
      if (!isRestDay(day, span.task.calendar)) proposedDays++;
    }
    if (span.inferredStart && newStartDay <= newEndDay) {
      newStartDay = subtractBusinessDayIndex(newEndDay, proposedDays, span.task.calendar);
    }
  }

  const proposedStart = formatIsoDay(newStartDay);
  const proposedDue = formatIsoDay(newEndDay);
  const check = validateDateRange(proposedStart, proposedDue);

  const isDone = span.task.status >= 2;
  const isTl = actor.roles.includes("tl");
  const isAssigneeDev =
    span.task.assignee === actor.id &&
    (actor.roles.includes("dev") || actor.roles.includes("tl"));

  let permission: ReschedulePreview["permission"] = "readonly";
  let permissionHint = "当前身份无权修改该任务排期（只读预览）";

  if (span.task.pendingSchedule) {
    permissionHint = "已有待审批申请，请先处理";
  } else if (isDone) {
    permission = "readonly";
    permissionHint = "仅待办或开发中任务可调期";
  } else if (isTl) {
    permission = "direct_tl";
    permissionHint = "TL 确认后将更新计划排期并记录变更事件";
  } else if (isAssigneeDev) {
    permission = "request_dev";
    permissionHint = "提交改期申请后等待 TL 审批，批准前原承诺日期保持有效";
  }

  return {
    version: span.task.version,
    taskId: span.task.id,
    title: span.task.title,
    mode,
    deltaDays,
    originalStart: span.startIso,
    originalDue: span.endIso,
    proposedStart,
    proposedDue,
    proposedDays,
    valid: check.valid && permission !== "readonly",
    conflictError: check.error,
    permission,
    permissionHint,
  };
}
