import { calendarRestDay, type CalendarFeed } from "./calendar.ts";

/**
 * 工作日（按中国大陆日历跳过休息日）日期计算工具。
 * 前后端共用，零外部依赖，所有日期按 YYYY-MM-DD 的 UTC 整日运算，避免本地时区偏移。
 *
 * 无节假日和补班时的示例：
 * - T+0 = 1 个工作日（当天开始当天验收；若当天是周末则顺延至下周一）
 * - T+1 = 2 个工作日（当天 + 1 个工作日，如周五 T+1 -> 下周一）
 * - T+2 = 3 个工作日（如周五 T+2 -> 下周二）
 * - T+3 = 4 个工作日（如周五 T+3 -> 下周三）
 */

const MS_PER_DAY = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 将 YYYY-MM-DD 解析为 UTC 整日序号（1970-01-01 = 0）；非法日期返回 null */
export function parseIsoDate(iso?: string | null): number | null {
  if (!iso || typeof iso !== "string") return null;
  const m = ISO_RE.exec(iso.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const utc = Date.UTC(y, mo - 1, d);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return Math.floor(utc / MS_PER_DAY);
}

/** 将 UTC 整日序号格式化为 YYYY-MM-DD */
export function formatIsoDate(dayIndex: number): string {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

/** 判断 UTC 整日序号是否为休息日（周六=6、周日=0） */
export function isWeekendDayIndex(dayIndex: number): boolean {
  const wd = new Date(dayIndex * MS_PER_DAY).getUTCDay();
  return wd === 0 || wd === 6;
}

/** 判断 YYYY-MM-DD 是否为休息日（周六或周日） */
export function isWeekendIso(iso: string): boolean {
  const idx = parseIsoDate(iso);
  return idx !== null && isWeekendDayIndex(idx);
}

/** 获取指定时间在中国时区（UTC+8）下的 YYYY-MM-DD 日期 */
export function chinaTodayIso(nowMs: number = Date.now()): string {
  const cn = new Date(nowMs + 8 * 3600_000);
  const y = cn.getUTCFullYear();
  const mo = String(cn.getUTCMonth() + 1).padStart(2, "0");
  const d = String(cn.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

export function isRestDay(index: number, calendar?: CalendarFeed) {
  const weekend = isWeekendDayIndex(index);
  return calendarRestDay(formatIsoDate(index), weekend, calendar);
}

/** 先沿偏移方向找到工作日，再移动指定工作日数。 */
export function shiftBusinessDayIndex(
  baseDayIndex: number,
  offset: number,
  calendar?: CalendarFeed,
): number {
  const n = Math.trunc(Number.isFinite(offset) ? offset : 0);
  let cur = baseDayIndex;
  if (n >= 0) {
    while (isRestDay(cur, calendar)) cur += 1;
    let remaining = n;
    while (remaining > 0) {
      cur += 1;
      if (!isRestDay(cur, calendar)) remaining -= 1;
    }
    return cur;
  }
  while (isRestDay(cur, calendar)) cur -= 1;
  let remaining = -n;
  while (remaining > 0) {
    cur -= 1;
    if (!isRestDay(cur, calendar)) remaining -= 1;
  }
  return cur;
}

/**
 * 从基准日期 baseIso 起加 N 个工作日（T+N），按中国大陆日历跳过休息日。
 * 例：周五 T+0=周五，T+1=周一，T+2=周二，T+3=周三。
 */
export function addBusinessDays(
  baseIso: string,
  days: number,
  calendar?: CalendarFeed,
): string {
  const start = parseIsoDate(baseIso);
  if (start === null) return baseIso;
  const n = Math.max(0, Math.floor(Number.isFinite(days) ? days : 0));
  return formatIsoDate(shiftBusinessDayIndex(start, n, calendar));
}

/**
 * 从基准日期 baseIso 起按工作日偏移（支持正负偏移），按中国大陆日历计算。
 */
export function shiftBusinessDays(
  baseIso: string,
  offset: number,
  calendar?: CalendarFeed,
): string {
  const start = parseIsoDate(baseIso);
  if (start === null) return baseIso;
  return formatIsoDate(shiftBusinessDayIndex(start, offset, calendar));
}

/**
 * 已知截止日 dueDayIndex 与预计工期 T+N（days >= 0），按工作日倒推起始整日序号。
 * 例：due=周一, days=1 (T+1) -> start=上周五；due=周三, days=3 (T+3) -> start=上周五。
 */
export function subtractBusinessDayIndex(
  dueDayIndex: number,
  days: number,
  calendar?: CalendarFeed,
): number {
  const n = Math.max(0, Math.floor(Number.isFinite(days) ? days : 0));
  if (n === 0) return dueDayIndex;
  let cur = dueDayIndex;
  let remaining = n;
  while (remaining > 0) {
    cur -= 1;
    if (!isRestDay(cur, calendar)) remaining -= 1;
  }
  return cur;
}
