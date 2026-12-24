import { store } from "./store.ts";
import { chinaTodayIso, parseIsoDate, isWeekendIso } from "./workday.ts";
import type { YearRules } from "./calendar.ts";

type Entry = { date: string; isOffDay: boolean };
const sources = [
  "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master",
  "https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master",
];

async function download(url: string) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!res.ok || !res.body) throw Error("HTTP " + res.status);
  const chunks: Buffer[] = [];
  let length = 0;
  const reader = res.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    length += chunk.length;
    if (length > 512000) {
      await reader.cancel();
      throw Error("日历文件过大");
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString();
}

function validateYear(year: number, entries: Entry[]): YearRules {
  const seen = new Set<string>();
  const rules: YearRules = { off: [], work: [] };
  for (const { date, isOffDay } of entries) {
    if (
      typeof date !== "string" ||
      date.length !== 10 ||
      !date.startsWith(year + "-") ||
      parseIsoDate(date) === null ||
      typeof isOffDay !== "boolean" ||
      seen.has(date) ||
      (!isOffDay && !isWeekendIso(date))
    )
      throw Error("日历记录无效");
    seen.add(date);
    (isOffDay ? rules.off : rules.work).push(date);
  }
  if (
    rules.off.length < 20 || seen.size > 55 ||
    !rules.work.length || rules.work.length > 12 ||
    ["01-01", "05-01", "10-01"].some(md => !rules.off.includes(year + "-" + md))
  ) throw Error("年度日历不完整");
  return rules;
}

async function loadYear(year: number, load: typeof download) {
  for (const source of sources) {
    try {
      const data = JSON.parse(await load(`${source}/${year}.json`));
      if (data.year !== year || !Array.isArray(data.papers) || !data.papers.length) continue;
      return validateYear(year, data.days);
    } catch {
      // 当年有效数据不能被未发布的次年文件、网络错误或不完整的响应覆盖。
    }
  }
}

export async function syncCalendars(
  year = Number(chinaTodayIso().slice(0, 4)),
  load = download,
) {
  const years = [year, year + 1];
  const results = await Promise.all(years.map(y => loadYear(y, load)));
  const failed = years.filter((_, i) => !results[i]);
  if (failed.length === years.length) return { failed };
  const db = store();
  try {
    db.exec("BEGIN IMMEDIATE");
    const save = db.prepare(`INSERT INTO holiday_years(code,year,rules,updated) VALUES('CN',?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(code,year) DO UPDATE SET rules=excluded.rules,updated=excluded.updated`);
    results.forEach((rules, i) => {
      if (rules) save.run(years[i], JSON.stringify(rules));
    });
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return { failed };
}
