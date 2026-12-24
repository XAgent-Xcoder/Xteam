import type { CalendarFeed } from "../lib/calendar";
import { isRestDay, isWeekendDayIndex } from "../lib/workday";

export function dayMarker(day: number, calendar?: CalendarFeed) {
  if (isRestDay(day, calendar)) return isWeekendDayIndex(day) ? "周末" : "休";
  return isWeekendDayIndex(day) ? "班" : undefined;
}

export function CalendarCells({
  days,
  calendar,
}: {
  days: number[];
  calendar?: CalendarFeed;
}) {
  return days.map((day, i) => {
    const marker = dayMarker(day, calendar);
    return marker ? (
      <span
        key={day}
        aria-hidden="true"
        className="calendar-overlay"
        data-day={marker}
        style={{
          left: `${(i * 100) / days.length}%`,
          width: `${100 / days.length}%`,
        }}
      />
    ) : null;
  });
}
