// Draws the v1 progress bars shown in the README, one row per phase of
// docs/v1-plan.md. A phase's bar is closed sub-issues / all sub-issues of its
// epic, found among the map's (#1) sub-issues by its "Phase N:" title. A phase
// with no epic yet shows "Tickets not created" and the estimated dates below.
//
// Run by .github/workflows/readme-progress.yml, which pushes the two SVGs to
// the readme-progress branch. Locally: node scripts/readme-progress.ts <out-dir>
// (set GITHUB_TOKEN to avoid the unauthenticated rate limit).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repo = process.env.GITHUB_REPOSITORY ?? "EmilSoleymani/ashlog";
const mapIssue = 1;

// Estimates for phases whose tickets are not written yet, from the pace so far
// (phase 1 merged Dec 7-8, phase 2 two-thirds merged by Dec 9), with Dec 25 to
// Jan 1 off (vacation, little or no work). Update them when the pace changes;
// they are ignored once the phase's epic exists.
type Phase = { number: number; name: string; issue?: number; start?: string; end?: string };
const phases: Phase[] = [
  { number: 0, name: "Skeleton", issue: 49 },
  { number: 1, name: "Core model" },
  { number: 2, name: "Agent workflow" },
  { number: 3, name: "MCP" },
  { number: 4, name: "Web UI", start: "Dec 11", end: "Dec 23" },
  { number: 5, name: "GitHub", start: "Dec 21", end: "Jan 10" },
  { number: 6, name: "Release prep", start: "Jan 11", end: "Jan 24" },
  { number: 7, name: "Migration", start: "Jan 25", end: "Feb 14" },
];

type Issue = {
  number: number;
  title: string;
  state: string;
  sub_issues_summary?: { total: number; completed: number };
};

async function get<T>(path: string): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers });
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

type Row = { label: string; name: string; done?: number; total?: number; note?: string };

async function rows(): Promise<Row[]> {
  const epics = new Map<number, Issue>();
  for (const issue of await get<Issue[]>(`issues/${mapIssue}/sub_issues?per_page=100`)) {
    const match = /^Phase (\d+):/.exec(issue.title);
    if (match) epics.set(Number(match[1]), issue);
  }
  const out: Row[] = [];
  for (const phase of phases) {
    const row: Row = { label: `Phase ${phase.number}`, name: phase.name };
    const epic = phase.issue ? await get<Issue>(`issues/${phase.issue}`) : epics.get(phase.number);
    const summary = epic?.sub_issues_summary;
    if (epic && summary && summary.total > 0) {
      row.done = summary.completed;
      row.total = summary.total;
    } else if (epic && phase.issue) {
      // An issue with no sub-issues (the skeleton) counts as one ticket.
      row.done = epic.state === "closed" ? 1 : 0;
      row.total = 1;
    } else {
      row.note = `Tickets not created · expected ${phase.start} – ${phase.end} (estimate)`;
    }
    out.push(row);
  }
  return out;
}

const themes = {
  light: { text: "#1d1516", muted: "#5f5c63", track: "#e4dfe4", fill: "#e3b008", full: "#2da44e" },
  dark: { text: "#ece8ec", muted: "#bdb8bd", track: "#3c3a40", fill: "#f5c518", full: "#3fb950" },
};

function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function svg(data: Row[], theme: (typeof themes)["light"], updated: string): string {
  const rowHeight = 32;
  const barX = 230;
  const barWidth = 380;
  const width = 820;
  const height = data.length * rowHeight + 34;
  const parts = data.map((row, i) => {
    const y = i * rowHeight + 22;
    const label = `<text x="0" y="${y}" fill="${theme.muted}">${xml(row.label)}</text><text x="80" y="${y}" fill="${theme.text}" font-weight="600">${xml(row.name)}</text>`;
    if (row.total === undefined || row.done === undefined) {
      return `${label}<text x="${barX}" y="${y}" fill="${theme.muted}" font-style="italic">${xml(row.note ?? "")}</text>`;
    }
    const share = row.done / row.total;
    const fill = share === 1 ? theme.full : theme.fill;
    const status = share === 1 ? "done" : `${Math.floor(share * 100)}%`;
    return `${label}<rect x="${barX}" y="${y - 12}" width="${barWidth}" height="14" rx="3" fill="${theme.track}"/><rect x="${barX}" y="${y - 12}" width="${Math.round(barWidth * share)}" height="14" rx="3" fill="${fill}"/><text x="${barX + barWidth + 16}" y="${y}" fill="${theme.text}">${row.done} / ${row.total} tickets · ${status}</text>`;
  });
  const footer = `<text x="0" y="${height - 6}" fill="${theme.muted}" font-size="12">Updated ${xml(updated)} UTC · bars count closed sub-issues of each phase epic · dates are estimates</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="14">${parts.join("")}${footer}</svg>\n`;
}

const outDir = process.argv[2] ?? "readme-progress";
const data = await rows();
const updated = new Date().toISOString().slice(0, 16).replace("T", " ");
mkdirSync(outDir, { recursive: true });
for (const [name, theme] of Object.entries(themes)) {
  writeFileSync(join(outDir, `progress-${name}.svg`), svg(data, theme, updated));
}
for (const row of data) {
  console.log(`${row.label} ${row.name}: ${row.note ?? `${row.done}/${row.total}`}`);
}
