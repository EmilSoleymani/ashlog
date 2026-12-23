import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Archive, Bot, GitPullRequest, Maximize2, User, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import Markdown from "react-markdown";
import { TYPES, TypeIcon } from "@/components/issue-badges.tsx";
import {
  DescriptionEditor,
  IssueMenu,
  LabelsField,
  ReposField,
  SelectField,
  StatusField,
  TitleEditor,
} from "@/components/issue-edit.tsx";
import {
  AddBlocker,
  AddSubIssue,
  CommentBox,
  ParentField,
  PullRequests,
  RemoveLink,
} from "@/components/issue-links.tsx";
import { ReworkBadge } from "@/components/pull-request-badges.tsx";
import {
  type Activity,
  type IssueDetail,
  issueActivityQuery,
  issueCommentsQuery,
  issueQuery,
} from "@/lib/queries.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";

// The one issue view (docs/ui/issue-list.md decisions 3-4 and 6). The side
// panel and the modal both render it; only the layout differs. Its fields,
// title and description save through issue-edit.tsx; its parent, links,
// sub-issues and comments through issue-links.tsx.

export const READINESS: Record<IssueDetail["readiness"], string> = {
  needs_triage: "Needs triage",
  needs_info: "Needs info",
  ready_for_agent: "Ready for agent",
  ready_for_human: "Ready for human",
};

const TIER_SOURCE: Record<IssueDetail["modelTierSource"], string> = {
  set: "",
  inherited: "inherited",
  board_default: "board default",
};

const TIERS = ["frontier", "standard", "light"] as const;

/** Select options from a value-to-label record. */
const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** The board an issue key belongs to: everything before its number. */
const boardOf = (key: string) => key.replace(/-\d+$/, "");

/** Opens another issue in the same container, on its own board's list. */
function IssueLink(props: { issueKey: string; modal: boolean; children?: ReactNode }) {
  return (
    <Link
      to="/b/$key/list"
      params={{ key: boardOf(props.issueKey) }}
      search={{ issue: props.issueKey, ...(props.modal ? { modal: true } : {}) }}
      className="font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      {props.children ?? props.issueKey}
    </Link>
  );
}

/** Rendered Markdown. Raw HTML is never rendered and unsafe link protocols are dropped. */
export function MarkdownText({ text }: { text: string }) {
  return (
    <div className="markdown text-sm">
      <Markdown skipHtml>{text}</Markdown>
    </div>
  );
}

/** The ancestors of an issue, root first, each fetched (and cached) on its own. */
function Ancestors({ parentKey, modal }: { parentKey: string; modal: boolean }) {
  const parent = useQuery(issueQuery(parentKey));
  return (
    <>
      {parent.data?.parentKey && <Ancestors parentKey={parent.data.parentKey} modal={modal} />}
      <li className="flex items-center gap-1">
        <span aria-hidden>/</span>
        <IssueLink issueKey={parentKey} modal={modal} />
      </li>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] items-start gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1">{children}</dd>
    </div>
  );
}

export function Fields({ issue, modal }: { issue: IssueDetail; modal: boolean }) {
  const claim = issue.claim;
  return (
    <dl aria-label="Fields" className="flex flex-col gap-2.5">
      <Field label="Type">
        <SelectField
          issue={issue}
          label="Type"
          value={issue.type}
          options={Object.entries(TYPES).map(([value, t]) => ({ value, label: t.label }))}
          toBody={(v) => ({ type: v as IssueDetail["type"] })}
        >
          <TypeIcon type={issue.type} />
        </SelectField>
      </Field>
      <Field label="Status">
        <StatusField issue={issue} />
        {issue.needsRework && <ReworkBadge />}
      </Field>
      <Field label="Readiness">
        <SelectField
          issue={issue}
          label="Readiness"
          value={issue.readiness}
          options={options(READINESS)}
          toBody={(v) => ({ readiness: v as IssueDetail["readiness"] })}
        />
      </Field>
      <Field label="Model tier">
        <SelectField
          issue={issue}
          label="Model tier"
          value={issue.modelTierSource === "set" ? issue.modelTier : ""}
          options={[
            {
              value: "",
              label:
                issue.modelTierSource === "set"
                  ? "Inherit"
                  : `${issue.modelTier} (${TIER_SOURCE[issue.modelTierSource]})`,
            },
            ...TIERS.map((t) => ({ value: t, label: t })),
          ]}
          toBody={(v) => ({ modelTier: v ? (v as IssueDetail["modelTier"]) : null })}
        />
      </Field>
      <Field label="Labels">
        <LabelsField issue={issue} />
      </Field>
      <Field label="Repos">
        <ReposField issue={issue} />
      </Field>
      <Field label="Parent">
        <ParentField issue={issue} link={(key) => <IssueLink issueKey={key} modal={modal} />} />
      </Field>
      <Field label="Claim">
        {claim ? (
          <>
            {claim.kind === "agent" ? (
              <Bot className="size-4" aria-hidden />
            ) : (
              <User className="size-4" aria-hidden />
            )}
            <span>{claim.id}</span>
            <span className="text-muted-foreground">since {ago(claim.since, new Date())}</span>
            {claim.sessionLink && (
              <a href={claim.sessionLink} className="text-xs underline" rel="noreferrer">
                session
              </a>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">Unclaimed</span>
        )}
      </Field>
    </dl>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

type Linked = { key: string; title: string; type: IssueDetail["type"]; status: string };

function IssueRows(props: {
  issues: (Linked & { open?: boolean })[];
  modal: boolean;
  /** A control at the end of each row, such as a remove button. */
  action?: (issue: Linked) => ReactNode;
}) {
  if (props.issues.length === 0) return null;
  return (
    <ul className="flex flex-col rounded-md border border-border">
      {props.issues.map((i) => (
        <li
          key={i.key}
          className="flex items-center gap-2 border-b border-border px-2 py-1.5 text-sm last:border-b-0"
        >
          <TypeIcon type={i.type} />
          <IssueLink issueKey={i.key} modal={props.modal} />
          <span className={cn("flex-1 truncate", i.open === false && "line-through")}>
            {i.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{i.status}</span>
          {props.action?.(i)}
        </li>
      ))}
    </ul>
  );
}

/** What an activity entry did, in a few words. */
function describe(entry: Activity): string {
  const fields = Object.keys(entry.changes ?? {}).join(", ");
  const phrases: Partial<Record<string, string>> = {
    "issue.created": "created the issue",
    "issue.updated": `changed ${fields || "the issue"}`,
    "issue.moved": "moved it",
    "issue.claimed": "claimed it",
    "issue.released": "released it",
    "issue.handed_back": "handed it back",
    "issue.sent_back": "sent it back",
    "issue.labeled": "added a label",
    "issue.unlabeled": "removed a label",
    "issue.parent_changed": "changed the parent",
    "issue.child_added": "added a child issue",
    "issue.child_removed": "removed a child issue",
    "issue.archived": "archived it",
    "issue.restored": "restored it",
    "pull_request.linked": "linked a pull request",
    "pull_request.updated": "updated a pull request",
    "pull_request.merged": "merged a pull request",
    "pull_request.unlinked": "unlinked a pull request",
    "comment.added": "commented",
    "comment.edited": "edited a comment",
    "question.asked": "asked a question",
    "question.answered": "answered a question",
    "question.withdrawn": "withdrew a question",
  };
  return phrases[entry.action] ?? entry.action;
}

function Actor({ actor }: { actor: { kind: string; id: string } }) {
  const Icon = actor.kind === "agent" ? Bot : actor.kind === "github" ? GitPullRequest : User;
  return (
    <span className="flex items-center gap-1 font-medium">
      <Icon className="size-3.5" aria-hidden />
      {actor.id}
    </span>
  );
}

/** Comments and history, Jira style: one tab each. */
function ActivityStream({ issueKey }: { issueKey: string }) {
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const comments = useInfiniteQuery(issueCommentsQuery(issueKey));
  const history = useInfiniteQuery({ ...issueActivityQuery(issueKey), enabled: tab === "history" });
  const shown = tab === "comments" ? comments : history;
  const now = new Date();
  const tabClass = (t: typeof tab) =>
    cn(
      "rounded px-2 py-1 text-sm",
      t === tab ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-accent",
    );
  return (
    <Section title="Activity">
      <div role="tablist" aria-label="Activity" className="flex gap-1">
        {(["comments", "history"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === tab}
            onClick={() => setTab(t)}
            className={tabClass(t)}
          >
            {t === "comments" ? "Comments" : "History"}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={tab === "comments" ? "Comments" : "History"}>
        {shown.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : shown.isError ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load: {shown.error.message}
          </p>
        ) : tab === "comments" ? (
          <ol className="flex flex-col gap-3">
            {comments.data?.pages
              .flatMap((p) => p.comments)
              .map((c) => (
                <li key={c.id} className="rounded-md border border-border p-3">
                  <div className="mb-1 flex items-center gap-2 text-xs">
                    <Actor actor={c.actor} />
                    <span className="text-muted-foreground">
                      {ago(c.createdAt, now)}
                      {c.editedAt && " (edited)"}
                    </span>
                  </div>
                  <MarkdownText text={c.body} />
                </li>
              ))}
            {comments.data?.pages[0]?.comments.length === 0 && (
              <li className="text-sm text-muted-foreground">No comments yet.</li>
            )}
          </ol>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {history.data?.pages
              .flatMap((p) => p.activity)
              .map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Actor actor={a.actor} />
                  <span>{describe(a)}</span>
                  <span className="text-muted-foreground">{ago(a.createdAt, now)}</span>
                </li>
              ))}
          </ol>
        )}
        {shown.hasNextPage && (
          <button
            type="button"
            onClick={() => shown.fetchNextPage()}
            className="mt-2 rounded-md border border-border px-3 py-1 text-xs hover:bg-accent"
          >
            Load more
          </button>
        )}
        {tab === "comments" && (
          <div className="mt-3">
            <CommentBox issueKey={issueKey} />
          </div>
        )}
      </div>
    </Section>
  );
}

/**
 * One issue, editable: breadcrumb, title, fields, description, children,
 * links and activity. `modal` picks the two-column modal layout over the
 * stacked panel layout; `onClose` closes whichever container holds it.
 */
export function IssueView(props: { issueKey: string; modal: boolean; onClose: () => void }) {
  const { issueKey, modal } = props;
  const query = useQuery(issueQuery(issueKey));
  const issue = query.data;
  // A sub-issue (a child of a non-epic) is the third level: nothing goes below it (ADR 0002).
  const parent = useQuery({
    ...issueQuery(issue?.parentKey ?? ""),
    enabled: !!issue?.parentKey,
  });
  const isSubIssue = !!parent.data && parent.data.type !== "epic";

  const header = (
    <div className="flex items-center gap-2">
      <nav aria-label="Issue breadcrumb" className="min-w-0 flex-1">
        <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <li>
            <Link
              to="/b/$key/list"
              params={{ key: boardOf(issueKey) }}
              className="hover:text-foreground hover:underline"
            >
              {issue?.boardKey ?? boardOf(issueKey)}
            </Link>
          </li>
          {issue?.parentKey && <Ancestors parentKey={issue.parentKey} modal={modal} />}
          <li className="flex items-center gap-1">
            <span aria-hidden>/</span>
            <span className="font-mono text-foreground">{issue?.key ?? issueKey}</span>
          </li>
        </ol>
      </nav>
      {!modal && (
        <Link
          to="."
          search={(prev) => ({ ...prev, modal: true })}
          aria-label="Open in modal"
          title="Open in modal"
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Maximize2 className="size-4" aria-hidden />
        </Link>
      )}
      {issue && <IssueMenu issue={issue} />}
      <button
        type="button"
        onClick={props.onClose}
        aria-label="Close issue"
        title="Close (Esc)"
        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );

  if (!issue) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        {query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load {issueKey}: {query.error.message}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Loading {issueKey}…</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {header}
      {issue.archivedAt && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md bg-amber-500/15 px-3 py-2 text-sm text-amber-800 dark:text-amber-200"
        >
          <Archive className="size-4" aria-hidden />
          Archived {ago(issue.archivedAt, new Date())}. It is hidden from the list and board;
          restore it from the actions menu.
        </p>
      )}
      <TitleEditor key={issue.key} issue={issue} icon={<TypeIcon type={issue.type} />} />
      <div className={cn("gap-6", modal ? "grid grid-cols-[1fr_17rem]" : "flex flex-col")}>
        <div className="flex min-w-0 flex-col gap-5">
          <Section title="Description">
            <DescriptionEditor key={issue.key} issue={issue} />
          </Section>
          {(issue.children.length > 0 || !isSubIssue) && (
            <Section title={issue.type === "epic" ? "Issues in this epic" : "Sub-issues"}>
              <IssueRows issues={issue.children} modal={modal} />
              {!isSubIssue && <AddSubIssue key={issue.key} issue={issue} />}
            </Section>
          )}
          <Section title="Links">
            {issue.blockedBy.length > 0 && (
              <h4 className="text-xs text-muted-foreground">Blocked by</h4>
            )}
            <IssueRows
              issues={issue.blockedBy}
              modal={modal}
              action={(i) => (
                <RemoveLink issue={issue.key} blocker={i.key} label={`Remove blocker ${i.key}`} />
              )}
            />
            {issue.blocks.length > 0 && <h4 className="text-xs text-muted-foreground">Blocks</h4>}
            <IssueRows
              issues={issue.blocks}
              modal={modal}
              action={(i) => (
                <RemoveLink issue={i.key} blocker={issue.key} label={`Stop blocking ${i.key}`} />
              )}
            />
            <AddBlocker key={issue.key} issue={issue} />
          </Section>
          <Section title="Pull requests">
            <PullRequests key={issue.key} issue={issue} />
          </Section>
          <ActivityStream issueKey={issue.key} />
        </div>
        <aside aria-label="Details" className={cn(!modal && "order-first")}>
          <Fields issue={issue} modal={modal} />
        </aside>
      </div>
    </div>
  );
}
