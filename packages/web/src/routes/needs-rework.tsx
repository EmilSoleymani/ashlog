import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, User } from "lucide-react";
import { StatusPill, TypeIcon } from "@/components/issue-badges.tsx";
import { MarkdownText } from "@/components/issue-view.tsx";
import { PullRequestItem } from "@/components/pull-request-badges.tsx";
import { buttonClass } from "@/components/settings-ui.tsx";
import { pullRequestName } from "@/lib/pull-requests.ts";
import { type ReworkItem, reworkQuery } from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";
import { IssueModal } from "./issue-list.tsx";

function ReworkCard({ item, now }: { item: ReworkItem; now: Date }) {
  const { claim } = item;
  const Icon = claim?.kind === "agent" ? Bot : User;
  // Only the pull requests that were sent back; the issue shows the rest.
  const sentBack = item.linkedPullRequests.filter((pull) =>
    item.reviews.some((r) => r.pullRequest === pull.url),
  );
  const names = new Map(sentBack.map((pull) => [pull.url, pullRequestName(pull)]));
  return (
    <li
      aria-label={`${item.key} ${item.title}`}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <div className="flex items-center gap-2 text-sm">
        <TypeIcon type={item.type} />
        <Link
          to="/needs-rework"
          search={{ issue: item.key }}
          className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
        >
          <span className="font-mono text-xs text-muted-foreground">{item.key}</span>
          <span className="truncate font-medium">{item.title}</span>
        </Link>
        {claim && (
          <span
            className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
            title={`Claimed by ${claim.id}`}
          >
            <Icon className="size-3.5" aria-hidden />
            {claim.id}
          </span>
        )}
        <StatusPill status={item.status} category={item.statusCategory} />
      </div>
      <ul className="rounded-md border border-border">
        {sentBack.map((pull) => (
          <PullRequestItem key={pull.url} pull={pull} />
        ))}
      </ul>
      <ul aria-label="Reviews" className="flex flex-col gap-2">
        {item.reviews.map((review) => (
          <li key={review.url} className="border-l-2 border-amber-500/60 pl-3">
            <p className="text-xs text-muted-foreground">
              <a href={review.url} target="_blank" rel="noreferrer" className="hover:underline">
                {review.author ?? "A deleted account"} requested changes
              </a>{" "}
              on {names.get(review.pullRequest)}{" "}
              <time dateTime={review.submittedAt} title={review.submittedAt}>
                {ago(review.submittedAt, now)}
              </time>
            </p>
            {review.body.trim() && <MarkdownText text={review.body} />}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** The Needs rework view across boards; `issue` names the issue open in the modal over it. */
export function NeedsRework(props: { issue: string | undefined; onCloseIssue: () => void }) {
  const rework = useInfiniteQuery(reworkQuery);
  const items = rework.data?.pages.flatMap((p) => p.issues) ?? [];
  const total = rework.data?.pages.at(-1)?.total;
  const now = new Date();
  return (
    <section className="flex max-w-3xl flex-col gap-4">
      <header className="flex items-baseline gap-3">
        <h1 className="text-xl font-semibold">Needs rework</h1>
        {total !== undefined && (
          <span className="text-sm text-muted-foreground">
            {total} {total === 1 ? "issue" : "issues"}
          </span>
        )}
      </header>
      {rework.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the issues: {rework.error.message}
        </p>
      )}
      {rework.data && items.length === 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium">Nothing needs rework</p>
          <p className="text-sm text-muted-foreground">
            An issue shows here when a review requests changes on one of its open pull requests, and
            leaves once it is handed back done again.
          </p>
        </div>
      )}
      {items.length > 0 && (
        <ul aria-label="Issues that need rework" className="flex flex-col gap-3">
          {items.map((item) => (
            <ReworkCard key={item.key} item={item} now={now} />
          ))}
        </ul>
      )}
      {rework.hasNextPage && (
        <button
          type="button"
          onClick={() => rework.fetchNextPage()}
          disabled={rework.isFetchingNextPage}
          className={cn(buttonClass, "self-start")}
        >
          Load more
        </button>
      )}
      {props.issue && (
        <IssueModal key={props.issue} issueKey={props.issue} onClose={props.onCloseIssue} />
      )}
    </section>
  );
}
