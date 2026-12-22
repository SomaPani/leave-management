import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { AverageCard, MonthSwitcher, ScoreDays, monthHref } from "@/components/score-board";
import { Avatar, EmptyPanel } from "@/components/ui";
import { todayIso } from "@/lib/attendance";
import { initialsFor } from "@/lib/domain";
import { requirePageActor } from "@/lib/page-guards";
import { type ScoreDayView, averageFor, listOrgScoreDays } from "@/lib/score-service";

/**
 * Admin: every member's daily scores for a month, one person at a time.
 *
 * Scoped to the admin's own organization by the service. The month lives in
 * `?y=&m=` and the selected person in `?u=`; the person is only ever matched
 * against the rows the service already returned, so an id from another
 * organization finds nothing.
 */

function parseMonth(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export default async function ScoresPage({
  searchParams,
}: {
  searchParams: Promise<{ u?: string; y?: string; m?: string }>;
}) {
  const actor = await requirePageActor();
  const params = await searchParams;
  const today = todayIso();
  const year = parseMonth(params.y, Number(today.slice(0, 4)), 2000, 2100);
  const month = parseMonth(params.m, Number(today.slice(5, 7)), 1, 12);

  const board = await listOrgScoreDays(actor, year, month);

  const people = new Map<string, string>();
  for (const day of board.days) people.set(day.userId, day.name);
  const roster = [...people.entries()]
    .map(([id, name]) => ({ id, name, average: averageFor(board.days, id) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const selected = roster.find((p) => p.id === params.u) ?? null;
  const shown: ScoreDayView[] = selected ? board.days.filter((d) => d.userId === selected.id) : [];

  return (
    <>
      <PageHeader
        title="Employee score board"
        subtitle="Daily scores, computed from Slack and Jira."
        meta="ADMIN VIEW"
      />

      <div className="flex max-w-[940px] flex-col gap-5">
        <MonthSwitcher basePath="/scores" year={year} month={month} extra={selected ? { u: selected.id } : undefined} />

        {roster.length === 0 ? (
          <EmptyPanel>
            No daily scores for this month yet. They appear after the next scoring run.
          </EmptyPanel>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
            <div className="flex flex-col gap-2">
              {roster.map((person) => {
                const active = selected?.id === person.id;
                return (
                  <Link
                    key={person.id}
                    href={active ? monthHref("/scores", year, month) : monthHref("/scores", year, month, { u: person.id })}
                    className={`flex items-center gap-3 rounded-[10px] border px-3.5 py-3 text-left no-underline transition-colors ${
                      active ? "border-brand bg-brand-tint" : "border-line bg-surface hover:border-brand"
                    }`}
                  >
                    <Avatar initials={initialsFor(person.name)} size={32} />
                    <span className="flex-1 text-sm font-semibold text-ink">{person.name}</span>
                    <span className="font-mono text-[17px] font-semibold tracking-[-0.02em] text-ink">
                      {person.average ?? "—"}
                    </span>
                  </Link>
                );
              })}
            </div>

            {selected ? (
              <div className="flex min-w-0 flex-col gap-5">
                <AverageCard
                  label={selected.name.toUpperCase()}
                  average={selected.average}
                  scoredDays={shown.filter((d) => d.status === "SCORED").length}
                />
                <ScoreDays days={shown} />
              </div>
            ) : (
              <div className="flex min-w-0 flex-col gap-5">
                <AverageCard
                  label="ORGANIZATION AVERAGE"
                  average={board.average}
                  scoredDays={board.days.filter((d) => d.status === "SCORED").length}
                />
                <EmptyPanel className="py-12">Click an employee to see their days.</EmptyPanel>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
