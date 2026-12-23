import {
  Bot,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CloudOff,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon,
  RotateCcw,
  User,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  CI_LABEL,
  type CiState,
  isOpen,
  type LinkedPullRequest,
  PULL_REQUEST_STATE,
  pullRequestName,
  REVIEW_LABEL,
  STATUSES_ONLY,
  summarize,
} from "@/lib/pull-requests.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";

// What an issue's linked pull requests look like (ADR 0007 consequences): the
// full line on the issue page, one badge on cards and list rows, and the needs
// rework badge.

const RED = "bg-destructive/15 text-destructive";
const AMBER = "bg-amber-500/15 text-amber-700 dark:text-amber-300";
const GREEN = "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
const VIOLET = "bg-violet-500/15 text-violet-700 dark:text-violet-300";
const PLAIN = "bg-secondary text-secondary-foreground";

const CI: Record<CiState, { icon: LucideIcon; style: string }> = {
  failing: { icon: CircleAlert, style: RED },
  pending: { icon: CircleDot, style: AMBER },
  passing: { icon: CircleCheck, style: GREEN },
  none: { icon: CircleDashed, style: PLAIN },
};

const STATE: Record<
  NonNullable<LinkedPullRequest["state"]>,
  { icon: LucideIcon; style: string }
> = {
  draft: { icon: GitPullRequestDraft, style: PLAIN },
  open: { icon: GitPullRequest, style: GREEN },
  merged: { icon: GitMerge, style: VIOLET },
  closed: { icon: GitPullRequestClosed, style: RED },
};

function Pill(props: {
  icon?: LucideIcon;
  style: string;
  title?: string | undefined;
  children: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <span
      title={props.title}
      className={cn(
        "flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs whitespace-nowrap",
        props.style,
      )}
    >
      {Icon && <Icon className="size-3 shrink-0" aria-hidden />}
      {props.children}
    </span>
  );
}

/** Changes were requested since the issue's last done hand-back. */
export function ReworkBadge() {
  return (
    <Pill
      icon={RotateCcw}
      style={cn(AMBER, "font-medium")}
      title="Changes were requested on an open pull request since the last done hand-back"
    >
      Needs rework
    </Pill>
  );
}

/** How many pull requests an issue has, coloured by the worst CI of the open ones. */
export function PullRequestBadge({ pulls }: { pulls: LinkedPullRequest[] }) {
  if (pulls.length === 0) return null;
  const { count, ci, statusesOnly, notSynced, lines } = summarize(pulls);
  const said = [
    ci && CI_LABEL[ci],
    statusesOnly && "statuses only",
    notSynced && "not synced",
  ].filter(Boolean);
  return (
    <Pill
      icon={GitPullRequest}
      style={ci ? CI[ci].style : PLAIN}
      title={[...lines, ...(statusesOnly ? [STATUSES_ONLY] : [])].join("\n")}
    >
      {count} {count === 1 ? "PR" : "PRs"}
      {said.length > 0 && <span className="sr-only">, {said.join(", ")}</span>}
      {notSynced && <CloudOff className="size-3 shrink-0" aria-hidden />}
    </Pill>
  );
}

/** Who is behind it: the agent when a run tells, else the GitHub author. */
function Behind({ pull }: { pull: LinkedPullRequest }) {
  if (pull.agent) {
    return (
      <span className="flex items-center gap-1" title="The agent behind this pull request">
        <Bot className="size-3.5 shrink-0" aria-hidden />
        {pull.agent}
      </span>
    );
  }
  if (!pull.author) return null;
  return (
    <span
      className="flex items-center gap-1"
      title="Its GitHub author; no run tells which agent is behind it"
    >
      <User className="size-3.5 shrink-0" aria-hidden />
      {pull.author} on GitHub
    </span>
  );
}

/** One linked pull request with its state, reviews, CI and who is behind it. */
export function PullRequestItem({ pull, action }: { pull: LinkedPullRequest; action?: ReactNode }) {
  const name = pullRequestName(pull);
  const open = isOpen(pull);
  const { ci } = pull;
  const Icon = pull.state ? STATE[pull.state].icon : GitPullRequest;
  return (
    <li
      aria-label={name}
      className="flex flex-col gap-1 border-b border-border px-2 py-1.5 text-sm last:border-b-0"
    >
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <a href={pull.url} target="_blank" rel="noreferrer" className="truncate hover:underline">
          {name}
        </a>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{pull.title}</span>
        {action}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-6 text-xs text-muted-foreground">
        {pull.state ? (
          <Pill style={STATE[pull.state].style}>{PULL_REQUEST_STATE[pull.state]}</Pill>
        ) : (
          <span>Not seen on GitHub yet</span>
        )}
        {open &&
          (pull.reviewDecision ? (
            <Pill style={pull.reviewDecision === "approved" ? GREEN : AMBER}>
              {REVIEW_LABEL[pull.reviewDecision]}
            </Pill>
          ) : (
            <Pill style={PLAIN}>No review yet</Pill>
          ))}
        {open && ci && (
          <Pill
            icon={CI[ci.state].icon}
            style={CI[ci.state].style}
            title={ci.failing.length > 0 ? `Failing: ${ci.failing.join(", ")}` : undefined}
          >
            {CI_LABEL[ci.state]}
          </Pill>
        )}
        {open && ci?.statusesOnly && (
          <span title={STATUSES_ONLY} className="underline decoration-dotted underline-offset-2">
            statuses only
          </span>
        )}
        <Behind pull={pull} />
        {pull.notSyncedSince && (
          <span
            className="flex items-center gap-1 text-amber-700 dark:text-amber-300"
            title="Ashlog can't follow it now, so this is what GitHub last said. See GitHub connections in Settings."
          >
            <CloudOff className="size-3.5 shrink-0" aria-hidden />
            <span>
              not synced since{" "}
              <time dateTime={pull.notSyncedSince}>
                {new Date(pull.notSyncedSince).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>{" "}
              ({ago(pull.notSyncedSince, new Date())})
            </span>
          </span>
        )}
      </div>
      {open && ci && ci.failing.length > 0 && (
        <p className="truncate pl-6 text-xs text-destructive" title={ci.failing.join(", ")}>
          Failing: {ci.failing.join(", ")}
        </p>
      )}
    </li>
  );
}
