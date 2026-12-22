import { PageHeader } from "@/components/page-header";
import { AverageCard, MonthSwitcher, ScoreDays } from "@/components/score-board";
import { Card, MonoLabel } from "@/components/ui";
import { todayIso } from "@/lib/attendance";
import { requirePageActor } from "@/lib/page-guards";
import { BASE_POINTS, SCORE_SECTIONS } from "@/lib/score-rules";
import { listOwnScoreDays } from "@/lib/score-service";

/**
 * Member: my own daily scores for a month.
 *
 * The read takes the person from the session and no id from the URL, so there
 * is no way to ask for a colleague's score. The month lives in `?y=&m=`.
 */

function parseMonth(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export default async function ScorePage({
  searchParams,
}: {
  searchParams: Promise<{ y?: string; m?: string }>;
}) {
  const actor = await requirePageActor();
  const params = await searchParams;
  const today = todayIso();
  const year = parseMonth(params.y, Number(today.slice(0, 4)), 2000, 2100);
  const month = parseMonth(params.m, Number(today.slice(5, 7)), 1, 12);

  const board = await listOwnScoreDays(actor, year, month);
  const scoredDays = board.days.filter((d) => d.status === "SCORED").length;

  return (
    <>
      <PageHeader
        title="My score board"
        subtitle="Your daily score at Stacx24."
        meta="MEMBER VIEW"
      />

      <div className="flex max-w-[940px] flex-col gap-5">
        <MonthSwitcher basePath="/score" year={year} month={month} />
        <AverageCard label="MONTH AVERAGE" average={board.average} scoredDays={scoredDays} />
        <ScoreDays days={board.days} />

        <Card className="flex flex-col gap-5 p-5.5">
          <div className="flex flex-col gap-1">
            <MonoLabel>HOW IT&apos;S SCORED</MonoLabel>
            <span className="text-[13px] text-muted">
              Each day is scored out of {BASE_POINTS}, plus a bonus. A day that could not be
              measured is shown as not scored, never as zero.
            </span>
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            {SCORE_SECTIONS.map((section) => (
              <div key={section.name} className="flex flex-col gap-2.5">
                <span className="flex items-baseline justify-between gap-2.5">
                  <span className="text-[15px] font-semibold">{section.name}</span>
                  <span className="font-mono text-[15px] font-semibold">
                    {section.kind === "bonus" ? `+${section.points}` : section.points}
                  </span>
                </span>
                <span className="text-xs leading-relaxed text-muted">
                  {section.summary}
                </span>
                {section.parts.length > 0 && (
                  <div className="flex flex-col">
                    {section.parts.map((part) => (
                      <span
                        key={part.label}
                        className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0"
                      >
                        <span className="text-[13px] text-ink-2">{part.label}</span>
                        <span className="font-mono text-[13px] font-semibold">
                          {part.value}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
