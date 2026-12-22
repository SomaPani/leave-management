/**
 * How a day's score is made up. Shown on the score board so people can see what
 * counts before the daily-score API is connected. Keep it in step with that API.
 */

/* ------------------------------------------------------------- the maths -- */

/** Points per check. The only place these numbers are written. */
export const CHECKIN_PTS = 10;
export const PICKED_PTS = 5;
export const DESCRIPTION_PTS = 10;
export const COMMIT_PTS = 5;
export const COMMENT_PTS = 10;
export const DELIVERY_PTS = 60;
export const COORDINATION_PTS = 10;

/** Share of the delivery points a task earns, by where it stands in Jira. */
export const DELIVERY_DONE = 1;
export const DELIVERY_IN_REVIEW = 0.5;
export const DELIVERY_IN_REVIEW_WITH_COMMIT = 1;
export const DELIVERY_IN_PROGRESS = 0.25;

/** Anything shorter is treated as not written at all. */
export const MIN_DESCRIPTION_CHARS = 30;
export const MIN_COMMENT_CHARS = 20;

/** Bands a total falls in, highest first. */
const BANDS: { min: number; label: string }[] = [
  { min: 90, label: "Excellent" },
  { min: 75, label: "Strong" },
  { min: 60, label: "Steady" },
  { min: 40, label: "Needs attention" },
  { min: 0, label: "At risk" },
];

export function bandFor(total: number): string {
  return (BANDS.find((band) => total >= band.min) ?? BANDS[BANDS.length - 1]).label;
}

export type ScoreSection = {
  name: string;
  points: number;
  /** "of 100" for the two base sections, "bonus" for the extra on top. */
  kind: "base" | "bonus";
  summary: string;
  parts: { label: string; value: string }[];
};

export const SCORE_SECTIONS: ScoreSection[] = [
  {
    name: "Process",
    points: CHECKIN_PTS + PICKED_PTS + DESCRIPTION_PTS + COMMIT_PTS + COMMENT_PTS,
    kind: "base",
    summary: "Whether the day's working habits were followed.",
    parts: [
      { label: "Check-in", value: String(CHECKIN_PTS) },
      { label: "Task id", value: String(PICKED_PTS) },
      { label: "Description", value: String(DESCRIPTION_PTS) },
      { label: "Commit", value: String(COMMIT_PTS) },
      { label: "Comment", value: String(COMMENT_PTS) },
    ],
  },
  {
    name: "Delivery",
    points: DELIVERY_PTS,
    kind: "base",
    summary: "Counted for each task, by where it stands.",
    parts: [
      { label: "Done", value: "100%" },
      { label: "In review", value: "50% (100% with a commit id)" },
      { label: "In progress", value: "25%" },
    ],
  },
  {
    name: "Coordination",
    points: COORDINATION_PTS,
    kind: "bonus",
    summary:
      "You and your pair both posted in your coordination channel that day. Added on top of the 100.",
    parts: [],
  },
];

/** The two base sections add up to the 100 a day is scored out of. */
export const BASE_POINTS = SCORE_SECTIONS.filter((s) => s.kind === "base").reduce(
  (sum, s) => sum + s.points,
  0,
);
