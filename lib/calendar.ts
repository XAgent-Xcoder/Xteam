// 年度公告尚未拉取时的离线数据，仅列出相对双休有变化的日期。
export type YearRules = { off: string[]; work: string[] };
export type CalendarFeed = Record<string, YearRules>;

function dates(year: number, list: string) {
  return list.split(" ").map(md => `${year}-${md.slice(0, 2)}-${md.slice(2)}`);
}

const fallback: CalendarFeed = {
  2026: {
    off: dates(2026, "0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007"),
    work: dates(2026, "0104 0214 0228 0509 0920 1010"),
  },
  2027: {
    off: dates(2027, "0101 0205 0208 0209 0210 0211 0212 0405 0503 0504 0505 0609 0915 1001 1004 1005 1006 1007"),
    work: dates(2027, "0131 0214 0508 0926 1009"),
  },
};

export function makeupDates(feed?: CalendarFeed) {
  return Object.values({ ...fallback, ...feed }).flatMap(rules => rules.work);
}

export function calendarRestDay(iso: string, weekend: boolean, feed?: CalendarFeed) {
  const year = iso.slice(0, 4);
  const rules = feed?.[year] ?? fallback[year];
  if (!rules) return weekend;
  return weekend ? !rules.work.includes(iso) : rules.off.includes(iso);
}
