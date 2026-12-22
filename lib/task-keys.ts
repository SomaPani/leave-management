/**
 * Jira issue keys in free text.
 *
 * Stand-ups are prose, and anything shaped like `ABC-123` would otherwise be
 * sent to Jira. The project-prefix allow-list is what keeps phrases such as
 * `ST-11` or `ORG-404` from being treated as tasks, so pass it whenever it is
 * configured. An empty list accepts any project-shaped key and leaves Jira to
 * answer "not found" for the ones that are not real.
 *
 * Tolerant on purpose: people type `HIR - 72`, `hir-72`, or paste a link.
 */

// A letter, then letters or digits, a dash with optional spaces, then digits;
// the lookarounds stop it matching inside a longer word or number.
const KEY = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})\s?-\s?(\d{1,6})(?![A-Za-z0-9])/g;

export function extractTaskKeys(text: string, allowedPrefixes: readonly string[]): string[] {
  const allowed = new Set(allowedPrefixes.map((p) => p.trim().toUpperCase()).filter(Boolean));
  const keys: string[] = [];
  for (const match of text.matchAll(KEY)) {
    const project = match[1].toUpperCase();
    if (allowed.size > 0 && !allowed.has(project)) continue;
    const key = `${project}-${Number(match[2])}`;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}
