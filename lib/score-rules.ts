/**
 * How a day's score is made up. Shown on the score board so people can see what
 * counts before the daily-score API is connected. Keep it in step with that API.
 */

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
    points: 40,
    kind: "base",
    summary: "Whether the day's working habits were followed.",
    parts: [
      { label: "Check-in", value: "10" },
      { label: "Task id", value: "5" },
      { label: "Description", value: "10" },
      { label: "Commit", value: "5" },
      { label: "Comment", value: "10" },
    ],
  },
  {
    name: "Delivery",
    points: 60,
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
    points: 10,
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
