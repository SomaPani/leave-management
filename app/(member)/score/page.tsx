import { PageHeader } from "@/components/page-header";
import { Card, EmptyPanel, MonoLabel } from "@/components/ui";
import { BASE_POINTS, SCORE_SECTIONS } from "@/lib/score-rules";

export default function ScorePage() {
  return (
    <>
      <PageHeader
        title="My score board"
        subtitle="Your daily score at Stacx24."
        meta="MEMBER VIEW"
      />

      <div className="flex max-w-[940px] flex-col gap-5">
        <EmptyPanel>
          Daily scores will appear here once the data source is connected.
        </EmptyPanel>

        <Card className="flex flex-col gap-5 p-5.5">
          <div className="flex flex-col gap-1">
            <MonoLabel>HOW IT&apos;S SCORED</MonoLabel>
            <span className="text-[13px] text-muted">
              Each day is scored out of {BASE_POINTS}, plus a bonus.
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
