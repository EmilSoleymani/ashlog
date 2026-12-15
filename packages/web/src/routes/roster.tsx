import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { type RosterEntry, rosterQuery, working } from "@/lib/queries.ts";
import { ago, duration } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";

type State = NonNullable<RosterEntry["state"]>;

const STATES: Record<State, { label: string; className: string }> = {
  working: {
    label: "Working",
    className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  idle: { label: "Idle", className: "bg-secondary text-secondary-foreground" },
  stale: {
    label: "Stale",
    className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  dead: { label: "Dead", className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" },
};

/** The time now, ticking every 15 seconds so relative times stay true. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function StateBadge({ entry }: { entry: RosterEntry }) {
  if (!entry.state) {
    return (
      <span className="text-xs text-muted-foreground">{entry.run ? "Ended" : "Never ran"}</span>
    );
  }
  const { label, className } = STATES[entry.state];
  return (
    <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", className)}>{label}</span>
  );
}

/** The issue a run holds, linked to its board, with how long it has been held. */
function HeldIssue({ issue, now }: { issue: NonNullable<RosterEntry["heldIssue"]>; now: Date }) {
  // An issue key is its board's key, a dash, then its number.
  const board = issue.key.slice(0, issue.key.lastIndexOf("-"));
  return (
    <div className="flex min-w-0 flex-col">
      <Link
        to="/b/$key/list"
        params={{ key: board }}
        search={{ issue: issue.key }}
        className="truncate hover:underline"
      >
        <span className="font-mono text-xs text-muted-foreground">{issue.key}</span> {issue.title}
      </Link>
      <span className="text-xs text-muted-foreground">
        for {duration(issue.claimedAt, now)} · {issue.modelTier} tier
      </span>
    </div>
  );
}

function Row({ entry, now }: { entry: RosterEntry; now: Date }) {
  const { run } = entry;
  const muted = <span className="text-muted-foreground">-</span>;
  return (
    <tr className="border-b last:border-0">
      <td className="py-2 pr-4 font-medium">{entry.agent}</td>
      <td className="py-2 pr-4">
        <StateBadge entry={entry} />
      </td>
      <td className="py-2 pr-4">{run?.harness ?? muted}</td>
      <td className="py-2 pr-4">{run?.model ?? muted}</td>
      <td className="py-2 pr-4">
        {run ? (
          <a
            href={run.sessionLink}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-muted-foreground"
          >
            Session
          </a>
        ) : (
          muted
        )}
      </td>
      <td className="py-2 pr-4 whitespace-nowrap">
        {run ? (
          <time dateTime={run.lastHeartbeatAt} title={run.lastHeartbeatAt}>
            {ago(run.lastHeartbeatAt, now)}
          </time>
        ) : (
          muted
        )}
      </td>
      <td className="max-w-xs py-2">
        {entry.heldIssue ? <HeldIssue issue={entry.heldIssue} now={now} /> : muted}
      </td>
    </tr>
  );
}

/** Every agent on every board: one entry per live run, its state and the issue it holds. */
export function Roster() {
  const roster = useQuery(rosterQuery);
  const now = useNow();
  const agents = roster.data ?? [];
  return (
    <section className="flex flex-col gap-4">
      <header className="flex items-baseline gap-3">
        <h1 className="text-xl font-semibold">Roster</h1>
        {roster.data && (
          <span className="text-sm text-muted-foreground">{working(agents).length} working</span>
        )}
      </header>
      {roster.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the roster: {roster.error.message}
        </p>
      )}
      {roster.data && agents.length === 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium">No agents yet</p>
          <p className="text-sm text-muted-foreground">
            An agent shows here once it has an agent token. Each run it starts gets its own entry.
          </p>
        </div>
      )}
      {agents.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Agent</th>
              <th className="py-2 pr-4 font-medium">State</th>
              <th className="py-2 pr-4 font-medium">Harness</th>
              <th className="py-2 pr-4 font-medium">Model</th>
              <th className="py-2 pr-4 font-medium">Run</th>
              <th className="py-2 pr-4 font-medium">Last heartbeat</th>
              <th className="py-2 font-medium">Holds</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((entry) => (
              <Row key={`${entry.agent}-${entry.run?.id ?? "none"}`} entry={entry} now={now} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
