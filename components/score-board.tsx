import Link from "next/link";

import { Card, EmptyPanel, MonoLabel } from "@/components/ui";
import { MONTH_NAMES, formatDayMonth, formatWeekdayShort, shiftMonth } from "@/lib/date";
import { bandFor } from "@/lib/score-rules";
import type { ScoreDayView } from "@/lib/score-service";

/**
 * The pieces both score boards share: a month switcher, the month's average,
 * and the per-day rows with the evidence behind each number. Server
 * components only; the month lives in the URL.
 */

/** The `?y=&m=` the month switcher links to, month 1-12. */
export function monthHref(basePath: string, year: number, month: number, extra?: Record<string, string>) {
  const params = new URLSearchParams({ y: String(year), m: String(month), ...extra });
  return `${basePath}?${params.toString()}`;
}

export function MonthSwitcher({
  basePath,
  year,
  month,
  extra,
}: {
  basePath: string;
  year: number;
  month: number;
  extra?: Record<string, string>;
}) {
  // shiftMonth works in a 0-11 month; the URL and the service use 1-12.
  const prev = shiftMonth(year, month - 1, -1);
  const next = shiftMonth(year, month - 1, 1);
  const link = "rounded-md border border-line px-2.5 py-1 text-sm text-ink no-underline hover:border-brand";
  return (
    <div className="flex items-center gap-3">
      <Link className={link} href={monthHref(basePath, prev.year, prev.month + 1, extra)} aria-label="Previous month">
        ‹
      </Link>
      <span className="min-w-36 text-center text-sm font-semibold">
        {MONTH_NAMES[month - 1]} {year}
      </span>
      <Link className={link} href={monthHref(basePath, next.year, next.month + 1, extra)} aria-label="Next month">
        ›
      </Link>
    </div>
  );
}

export function AverageCard({ label, average, scoredDays }: { label: string; average: number | null; scoredDays: number }) {
  return (
    <Card className="flex flex-wrap items-end justify-between gap-5 p-5.5">
      <span className="flex flex-col gap-2.5">
        <MonoLabel>{label}</MonoLabel>
        <span className="flex items-baseline gap-2">
          <span className="text-[52px] leading-none font-semibold tracking-[-0.03em]">
            {average === null ? "—" : average}
          </span>
          {average !== null && <span className="text-sm text-muted">average</span>}
        </span>
      </span>
      <span className="flex flex-col items-end gap-2">
        <span className="rounded-full bg-brand-tint px-3 py-[5px] text-[13px] text-brand-dark">
          {average === null ? "Nothing scored yet" : bandFor(average)}
        </span>
        <span className="text-xs text-muted">
          {scoredDays} scored {scoredDays === 1 ? "day" : "days"}
        </span>
      </span>
    </Card>
  );
}

const PARTS: { key: keyof ScoreDayView; label: string }[] = [
  { key: "checkinPts", label: "Check-in" },
  { key: "pickedPts", label: "Task id" },
  { key: "descriptionPts", label: "Description" },
  { key: "commitPts", label: "Commit" },
  { key: "commentPts", label: "Comment" },
  { key: "deliveryPts", label: "Delivery" },
];

const FLAG_LABEL: Record<string, string> = {
  half_day: "Half day",
  no_tasks: "No task picked",
};

export function ScoreDays({ days, showName = false }: { days: ScoreDayView[]; showName?: boolean }) {
  if (days.length === 0) {
    return (
      <EmptyPanel>
        No daily scores for this month yet. They appear after the next scoring run.
      </EmptyPanel>
    );
  }
  const ordered = [...days].sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : b.date.localeCompare(a.date)));
  return (
    <Card className="flex flex-col px-5.5 py-2">
      {ordered.map((day) => (
        <div key={`${day.userId}|${day.date}`} className="flex flex-col gap-2 border-b border-line py-3.5 last:border-b-0">
          <span className="flex flex-wrap items-baseline justify-between gap-3">
            <span className="flex items-baseline gap-2.5">
              <span className="font-mono text-[13px] font-semibold">
                {formatWeekdayShort(day.date)} {formatDayMonth(day.date)}
              </span>
              {showName && <span className="text-[13.5px] font-semibold">{day.name}</span>}
              <span className="text-xs text-muted">{day.attendance}</span>
            </span>
            {day.status === "SCORED" ? (
              <span className="flex items-baseline gap-2">
                <span className="text-xs text-muted">{day.band}</span>
                <span className="font-mono text-[17px] font-semibold">{day.total}</span>
              </span>
            ) : (
              <span className="text-xs text-muted">Not scored: {day.reason}</span>
            )}
          </span>

          {day.status === "SCORED" && (
            <>
              <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
                {PARTS.map((part) => (
                  <span key={part.key}>
                    {part.label} <span className="font-mono font-semibold">{String(day[part.key] ?? 0)}</span>
                  </span>
                ))}
              </span>
              {(day.pickedTasks.length > 0 || day.flags.length > 0) && (
                <span className="flex flex-wrap gap-1.5">
                  {day.pickedTasks.map((task) => (
                    <span key={task} className="rounded-md bg-line px-2 py-0.5 font-mono text-[11px]">
                      {task}
                    </span>
                  ))}
                  {day.flags.map((flag) => (
                    <span key={flag} className="rounded-md bg-brand-tint px-2 py-0.5 text-[11px] text-brand-dark">
                      {FLAG_LABEL[flag] ?? flag}
                    </span>
                  ))}
                </span>
              )}
            </>
          )}
        </div>
      ))}
    </Card>
  );
}
