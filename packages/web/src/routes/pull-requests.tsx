import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { GitPullRequest } from "lucide-react";
import { useState } from "react";
import { FieldError } from "@/components/issue-edit.tsx";
import { IssuePicker } from "@/components/issue-links.tsx";
import { buttonClass } from "@/components/settings-ui.tsx";
import { api, ok } from "@/lib/api.ts";
import { type InFlightPullRequest, type Issue, pullRequestsInFlightQuery } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";

/** "Link to issue": pick an issue, and the pull request is linked to it by hand (#202). */
function LinkToIssue({ pull }: { pull: InFlightPullRequest }) {
  const [picking, setPicking] = useState(false);
  const queryClient = useQueryClient();
  const link = useMutation({
    mutationFn: async (key: string) =>
      ok<Issue>(
        await api.issues[":ref"]["pull-requests"].$post({
          param: { ref: key },
          json: { url: pull.url },
        }),
      ),
    // The pull request leaves Unlinked for its agent's group, and the issue gains a link.
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const close = () => {
    link.reset();
    setPicking(false);
  };
  return (
    <div className="flex flex-col gap-1">
      {picking ? (
        <IssuePicker
          label={`Link ${pull.repo}#${pull.number} to issue`}
          exclude={[]}
          disabled={link.isPending}
          onPick={(key) => link.mutate(key)}
          onCancel={close}
        />
      ) : (
        <button
          type="button"
          onClick={() => setPicking(true)}
          aria-label={`Link ${pull.repo}#${pull.number} to issue`}
          className={`${buttonClass} w-fit`}
        >
          Link to issue
        </button>
      )}
      <FieldError error={link.error} />
    </div>
  );
}

function PullRequestRow({ pull, now }: { pull: InFlightPullRequest; now: Date }) {
  const label = `${pull.repo}#${pull.number}`;
  return (
    <li
      aria-label={label}
      className="flex flex-col gap-1 border-b border-border px-3 py-2 text-sm last:border-b-0"
    >
      <div className="flex items-center gap-2">
        <GitPullRequest className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <a
          href={pull.url}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 font-mono text-xs hover:underline"
        >
          {label}
        </a>
        <span className="min-w-0 flex-1 truncate">{pull.title ?? "Untitled"}</span>
        {pull.state === "draft" && (
          <span className="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
            Draft
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-xs text-muted-foreground">
        {pull.author && <span>by {pull.author}</span>}
        {pull.branch && <span className="font-mono">{pull.branch}</span>}
        {pull.openedAt && (
          <time dateTime={pull.openedAt} title={pull.openedAt}>
            opened {ago(pull.openedAt, now)}
          </time>
        )}
        {pull.issues.map((issue) => (
          <Link
            key={issue.key}
            to="/b/$key/list"
            params={{ key: issue.key.slice(0, issue.key.lastIndexOf("-")) }}
            search={{ issue: issue.key }}
            className="hover:underline"
          >
            <span className="font-mono">{issue.key}</span> {issue.title}
          </Link>
        ))}
      </div>
      {pull.issues.length === 0 && (
        <div className="pl-6">
          <LinkToIssue pull={pull} />
        </div>
      )}
    </li>
  );
}

function Group(props: { title: string; note?: string; pulls: InFlightPullRequest[]; now: Date }) {
  return (
    <section aria-label={props.title} className="flex flex-col gap-2">
      <header className="flex items-baseline gap-2">
        <h2 className="font-medium">{props.title}</h2>
        <span className="text-xs text-muted-foreground">{props.pulls.length}</span>
        {props.note && <span className="text-xs text-muted-foreground">{props.note}</span>}
      </header>
      <ul className="flex flex-col rounded-md border border-border">
        {props.pulls.map((pull) => (
          <PullRequestRow key={pull.url} pull={pull} now={props.now} />
        ))}
      </ul>
    </section>
  );
}

/** Every open pull request on watched repos, grouped by the agent behind it, with those tied to no issue apart. */
export function PullRequestsInFlight() {
  const flight = useQuery(pullRequestsInFlightQuery);
  const now = new Date();
  const { groups = [], unlinked = [] } = flight.data ?? {};
  const total = groups.reduce((n, g) => n + g.pullRequests.length, 0) + unlinked.length;
  return (
    <section className="flex flex-col gap-4">
      <header className="flex items-baseline gap-3">
        <h1 className="text-xl font-semibold">PRs in flight</h1>
        {flight.data && <span className="text-sm text-muted-foreground">{total} open</span>}
      </header>
      {flight.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the pull requests: {flight.error.message}
        </p>
      )}
      {flight.data && total === 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium">No open pull requests</p>
          <p className="text-sm text-muted-foreground">
            Open pull requests on a board's watched repos show here, grouped by the agent behind
            them. Watch a repo in board settings.
          </p>
        </div>
      )}
      {groups.map((group) => (
        <Group
          key={group.agent ?? "none"}
          title={group.agent ?? "No agent known"}
          {...(group.agent === null
            ? { note: "No run names the agent; only the GitHub author is known." }
            : {})}
          pulls={group.pullRequests}
          now={now}
        />
      ))}
      {unlinked.length > 0 && (
        <Group title="Unlinked" note="Tied to no issue." pulls={unlinked} now={now} />
      )}
    </section>
  );
}
