import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { TypeIcon } from "@/components/issue-badges.tsx";
import { MarkdownText, READINESS } from "@/components/issue-view.tsx";
import { buttonClass, InlineError, inputClass, primaryClass } from "@/components/settings-ui.tsx";
import { api, ok } from "@/lib/api.ts";
import { type QueuedQuestion, questionQueueQuery } from "@/lib/queries.ts";
import { sessionQuery } from "@/lib/session.ts";
import { ago } from "@/lib/time.ts";
import { cn } from "@/lib/utils.ts";
import { IssueModal } from "./issue-list.tsx";

// The question queue (#151; ADR 0004, CONTEXT.md: Question queue): every open
// question across boards in the core's order. A person answers with an option,
// free text or both, or withdraws the question with a reason; either removes it
// from the queue. Every rule (readiness, the epic Decision) is the core's.

type Question = QueuedQuestion["question"];

/** The readiness a person may pick with the answer to an issue's last open question. */
const AFTER_ANSWER = ["ready_for_agent", "ready_for_human", "needs_triage"] as const;
type AfterAnswer = (typeof AFTER_ANSWER)[number];

/** Answering or withdrawing: on success every query refetches, so the queue and badge follow. */
function useQuestionAction<T>(fn: (input: T) => Promise<Response>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: T) => ok<unknown>(await fn(input)),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/** Who asked: the agent with a link to its run's session, or the person. */
function Asker({ question }: { question: Question }) {
  const { actor, sessionLink } = question;
  if (actor.kind !== "agent") return <span>{actor.id}</span>;
  return (
    <span>
      {actor.id}
      {actor.runId !== undefined && (
        <>
          {" · "}
          {sessionLink ? (
            <a
              href={sessionLink}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-foreground"
            >
              run {actor.runId}
            </a>
          ) : (
            `run ${actor.runId}`
          )}
        </>
      )}
    </span>
  );
}

function WithdrawForm({ question, onCancel }: { question: Question; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const id = useId();
  const withdraw = useQuestionAction((json: { reason: string }) =>
    api.questions[":id"].withdraw.$post({ param: { id: String(question.id) }, json }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    withdraw.mutate({ reason: reason.trim() });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-md border border-dashed p-3">
      <label htmlFor={id} className="text-sm font-medium">
        Why withdraw it?
      </label>
      <textarea
        id={id}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={2}
        className={inputClass}
      />
      <p className="text-xs text-muted-foreground">
        Withdrawing drops the issue's readiness to Needs triage.
      </p>
      <InlineError error={withdraw.error} />
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={!reason.trim() || withdraw.isPending}
          className={primaryClass}
        >
          Withdraw question
        </button>
        <button type="button" onClick={onCancel} className={buttonClass}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AnswerForm(props: { question: Question; last: boolean; readOnly: boolean }) {
  const { question } = props;
  const [option, setOption] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [readiness, setReadiness] = useState<AfterAnswer>("ready_for_agent");
  const [recordDecision, setRecordDecision] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const textId = useId();
  const answer = useQuestionAction(
    (json: { option?: string; text?: string; readiness?: AfterAnswer; recordDecision: boolean }) =>
      api.questions[":id"].answer.$post({ param: { id: String(question.id) }, json }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    answer.mutate({
      ...(option ? { option } : {}),
      ...(text.trim() ? { text: text.trim() } : {}),
      // Readiness only goes with the answer to the issue's last open question.
      ...(props.last ? { readiness } : {}),
      recordDecision,
    });
  };
  const disabled = props.readOnly || answer.isPending;
  return (
    <>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <fieldset disabled={disabled} className="flex flex-col gap-2">
          <legend className="sr-only">Options</legend>
          {question.options.map((o) => (
            <label
              key={o.label}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm hover:bg-accent",
                option === o.label && "border-primary bg-accent",
              )}
            >
              <input
                type="radio"
                name={`question-${question.id}`}
                value={o.label}
                checked={option === o.label}
                onChange={() => setOption(o.label)}
                className="mt-0.5 accent-primary"
              />
              <span className="flex flex-col">
                <span className="font-medium">
                  {o.label}
                  {o.label === question.recommended && (
                    <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                      Recommended
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground">{o.consequence}</span>
              </span>
            </label>
          ))}
          <p className="text-xs text-muted-foreground">
            Why {question.recommended}: {question.reason}
          </p>
          <label htmlFor={textId} className="text-sm font-medium">
            Answer in your own words{" "}
            <span className="font-normal text-muted-foreground">(optional with an option)</span>
          </label>
          <textarea
            id={textId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            className={inputClass}
          />
          <div className="flex flex-wrap items-center gap-4 text-sm">
            {props.last && (
              <label className="flex items-center gap-2">
                Then set readiness to
                <select
                  value={readiness}
                  onChange={(e) => setReadiness(e.target.value as AfterAnswer)}
                  className={inputClass}
                >
                  {AFTER_ANSWER.map((r) => (
                    <option key={r} value={r}>
                      {READINESS[r]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={recordDecision}
                onChange={(e) => setRecordDecision(e.target.checked)}
                className="accent-primary"
              />
              Record as a Decision on the epic
            </label>
          </div>
        </fieldset>
        <InlineError error={answer.error} />
        {!props.readOnly && (
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={disabled || (!option && !text.trim())}
              className={primaryClass}
            >
              Answer
            </button>
            {!withdrawing && (
              <button type="button" onClick={() => setWithdrawing(true)} className={buttonClass}>
                Withdraw...
              </button>
            )}
          </div>
        )}
      </form>
      {withdrawing && <WithdrawForm question={question} onCancel={() => setWithdrawing(false)} />}
    </>
  );
}

function QuestionCard(props: { item: QueuedQuestion; last: boolean; readOnly: boolean }) {
  const { question, issue, waiting } = props.item;
  const headingId = useId();
  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
    >
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <TypeIcon type={issue.type} />
          <Link
            to="/questions"
            search={{ issue: issue.key }}
            className="font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
          >
            {issue.key}
          </Link>
          <span className="min-w-0 truncate">{issue.title}</span>
          {waiting > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              {waiting} waiting behind it
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Asked by <Asker question={question} />{" "}
          <time dateTime={question.createdAt} title={question.createdAt}>
            {ago(question.createdAt, new Date())}
          </time>
        </p>
      </header>
      <h2 id={headingId} className="text-base font-semibold">
        {question.question}
      </h2>
      {question.context.trim() && (
        <details className="rounded-md border px-3 py-2">
          <summary className="cursor-pointer text-sm text-muted-foreground">Context</summary>
          <MarkdownText text={question.context} />
        </details>
      )}
      <AnswerForm question={question} last={props.last} readOnly={props.readOnly} />
    </article>
  );
}

/** The question queue page; `issue` names the issue open in the modal over it. */
export function Questions(props: { issue: string | undefined; onCloseIssue: () => void }) {
  const queue = useInfiniteQuery(questionQueueQuery);
  const session = useQuery(sessionQuery);
  const readOnly = session.data?.readOnly ?? false;
  const items = queue.data?.pages.flatMap((p) => p.questions) ?? [];
  const total = queue.data?.pages.at(-1)?.total;
  // How many open questions each issue has, among those loaded.
  const perIssue = new Map<string, number>();
  for (const { issue: i } of items) perIssue.set(i.key, (perIssue.get(i.key) ?? 0) + 1);
  return (
    <section className="flex max-w-3xl flex-col gap-4">
      <header className="flex items-baseline gap-3">
        <h1 className="text-xl font-semibold">Questions</h1>
        {total !== undefined && <span className="text-sm text-muted-foreground">{total} open</span>}
      </header>
      {readOnly && (
        <p className="text-sm text-muted-foreground">
          This browser is signed in read-only, so it cannot answer or withdraw questions.
        </p>
      )}
      {queue.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the questions: {queue.error.message}
        </p>
      )}
      {queue.data && items.length === 0 && (
        <div className="flex flex-col gap-1">
          <p className="font-medium">No open questions</p>
          <p className="text-sm text-muted-foreground">
            When an agent or a person asks a question on an issue, it waits here for an answer.
          </p>
        </div>
      )}
      {items.map((item) => (
        <QuestionCard
          key={item.question.id}
          item={item}
          last={perIssue.get(item.issue.key) === 1}
          readOnly={readOnly}
        />
      ))}
      {queue.hasNextPage && (
        <button
          type="button"
          onClick={() => queue.fetchNextPage()}
          disabled={queue.isFetchingNextPage}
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
