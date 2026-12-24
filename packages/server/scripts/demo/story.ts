// The story of the demo (#241), one step after the other so that every run
// tells the same one. The agents get their issues from claim next like any
// other agent; the story only says which one that should be, and stops when a
// person changed the board so that it is another.
//
// opal and flint take Standard issues only. wren also takes Frontier ones, so
// however early the question is answered, its issue goes to wren.
import type { ClaimNextResult } from "@ashlog/core";
import { DemoAgent } from "./agents.ts";
import { QUESTION } from "./script.ts";
import type { Stage } from "./stage.ts";

/** How often wren asks for work while the question is open, at the default pace. */
const ASK_AGAIN_SECONDS = 2;

export interface StoryOptions {
  /** Lets this many seconds of the default pace pass. */
  pause: (seconds: number) => Promise<void>;
  /** Tells the person at the terminal what just happened. */
  say: (line: string) => void;
  /** Answer the question with its recommended option instead of waiting for a person. */
  autoAnswer: boolean;
}

type Claimed = ClaimNextResult & { issue: NonNullable<ClaimNextResult["issue"]> };

async function claim(agent: DemoAgent, expected: string): Promise<Claimed> {
  const result = await agent.claimNext();
  if (result.issue?.key !== expected) {
    throw new Error(
      `The demo went off its script: ${agent.name} should get ${expected} and got ` +
        `${result.issue?.key ?? "nothing"}. Start it again and leave the board alone while it plays.`,
    );
  }
  return result as Claimed;
}

/** Ends an agent's run once claim next has nothing left for it. */
async function leave(agent: DemoAgent): Promise<void> {
  const { issue } = await agent.claimNext();
  if (issue) throw new Error(`The demo went off its script: ${agent.name} still got ${issue.key}.`);
  await agent.endRun();
}

export async function playStory(stage: Stage, options: StoryOptions): Promise<void> {
  const { github } = stage;
  const { pause, say } = options;
  const join = (name: string, tiers: string[]) =>
    DemoAgent.connect(stage.api, stage.url, name, tiers);

  const opal = await join("opal", ["standard"]);
  const flint = await join("flint", ["standard"]);
  const wren = await join("wren", ["frontier", "standard"]);

  /** The usual end of an issue: a pull request, green CI, and a done hand-back. */
  const finish = async (agent: DemoAgent, key: string, title: string, summary: string) => {
    const pull = await github.open(key, title, agent.runId);
    say(`${agent.name} opened pull request #${pull.number} for ${key}`);
    await pause(5);
    await github.passCi(pull);
    await pause(2);
    await agent.handBack({ outcome: "done", summary, pullRequests: [pull.url] });
    say(`${agent.name} handed ${key} back: in review`);
    return pull;
  };
  const merge = async (pull: Awaited<ReturnType<typeof finish>>) => {
    await github.merge(pull);
    say(`Pull request #${pull.number} was merged: ${pull.key} is done`);
  };

  await opal.startRun("cloud");
  await pause(1);
  await flint.startRun("workstation");
  await pause(1);
  await wren.startRun("laptop");
  say("opal, flint and wren started their runs");
  await pause(4);

  await claim(opal, "LAMP-2");
  await claim(flint, "LAMP-3");
  await claim(wren, "LAMP-4");
  say("Each claimed another issue: opal LAMP-2, flint LAMP-3, wren LAMP-4");
  await pause(6);
  await opal.comment(
    "LAMP-2",
    "Reading the title from the page's `og:title`, and from `<title>` when it has none.",
  );
  await pause(4);
  await flint.comment("LAMP-3", "Building the list on test data until LAMP-2 is merged.");
  say("opal and flint commented on what they are doing");
  await pause(6);

  await wren.handBack({
    outcome: "needs_person",
    summary: "The storage works for both choices. How much to keep is not mine to decide.",
    questions: [QUESTION],
  });
  say(`wren asked a question on LAMP-4: ${QUESTION.question}`);
  await pause(2);
  await claim(wren, "LAMP-5");
  say("wren did not wait for the answer and claimed LAMP-5");
  await pause(8);

  const save = await finish(
    opal,
    "LAMP-2",
    "Save an article by its link",
    "Pasting a link saves the article with its title and site. Links that do not answer are refused.",
  );
  await pause(3);
  await claim(opal, "LAMP-7");
  say("opal claimed LAMP-7, because LAMP-6 is still blocked by LAMP-2");
  await pause(6);
  const list = await finish(
    flint,
    "LAMP-3",
    "Show saved articles, newest first",
    "The list shows title, site and saved date, newest first.",
  );
  await pause(4);
  await merge(save);
  await pause(4);
  await claim(flint, "LAMP-6");
  say("flint claimed LAMP-6, which LAMP-2 no longer blocks");
  await pause(6);

  await github.requestChanges(
    list,
    "Two articles saved in the same minute swap places on every reload. Sort by id as well.",
  );
  say(`A reviewer asked for changes on #${list.number}: LAMP-3 needs rework`);
  await pause(7);
  const read = await finish(
    wren,
    "LAMP-5",
    "Mark an article as read",
    "A read article moves to the archive, with Undo for a few seconds.",
  );
  await pause(3);
  const { reviews } = await claim(wren, "LAMP-3");
  say("wren claimed LAMP-3: rework comes before the fresh LAMP-8");
  await pause(5);
  await wren.comment("LAMP-3", `On it. The review says:\n\n> ${reviews[0]?.body}`);
  await pause(4);
  await merge(read);
  await pause(4);

  const titles = await finish(
    opal,
    "LAMP-7",
    "Keep long titles inside the article row",
    "Titles are cut after two lines; the full one shows on hover.",
  );
  await pause(2);
  await claim(opal, "LAMP-8");
  say("opal claimed LAMP-8");
  await pause(4);
  await github.push(list);
  say(`wren pushed a fix to #${list.number}`);
  await pause(4);
  await github.passCi(list);
  await wren.addEpicNote("LAMP-1", {
    kind: "learning",
    title: "Saved times are not unique",
    body: "Two articles can be saved in the same minute, so every list also sorts by id.",
  });
  await wren.handBack({
    outcome: "done",
    summary: "Articles saved in the same minute now keep their order. A test covers it.",
    pullRequests: [list.url],
  });
  say("wren handed LAMP-3 back again: in review");
  await pause(4);
  await merge(titles);
  await pause(3);
  await github.approve(list);
  await pause(2);
  await merge(list);
  await pause(4);

  const search = await finish(
    flint,
    "LAMP-6",
    "Search saved articles",
    "Search covers titles and text, and marks the words it found.",
  );
  await leave(flint);
  await pause(3);
  const position = await finish(
    opal,
    "LAMP-8",
    "Remember the reading position",
    "An article opens where the reader left off, on this device.",
  );
  await leave(opal);
  say("flint and opal found nothing more to do and ended their runs");
  await pause(3);
  await merge(search);
  await pause(2);
  await merge(position);
  await pause(3);

  const { answeredQuestions } = await answered(stage, wren, options);
  const answer = answeredQuestions[0]?.answer;
  const decision = answer?.option ?? answer?.text ?? QUESTION.recommended;
  say("wren claimed LAMP-4 and got the answer with it");
  await pause(4);
  await wren.comment("LAMP-4", `Building it as decided:\n\n> ${decision}`);
  await pause(6);
  const offline = await finish(
    wren,
    "LAMP-4",
    "Read saved articles offline",
    "Saved articles open without a connection, kept on the device as decided.",
  );
  await pause(3);
  await merge(offline);
  await leave(wren);
  say("wren ended its run");
}

/** Has wren ask for work until the question is answered and LAMP-4 is pickable again. */
async function answered(
  stage: Stage,
  wren: DemoAgent,
  { autoAnswer, pause, say }: StoryOptions,
): Promise<ClaimNextResult> {
  const { questions } = await stage.issue("LAMP-4");
  const question = questions[0];
  if (question?.state === "open") {
    if (autoAnswer) {
      await stage.api("POST", `/questions/${question.id}/answer`, {
        option: question.recommended,
      });
      say(`The question was answered: ${question.recommended}`);
      await pause(3);
    } else {
      say(`wren waits for work. Answer its question at ${stage.url}/questions`);
    }
  }
  let hinted = false;
  for (;;) {
    const result = await wren.claimNext();
    if (result.issue) {
      if (result.issue.key === "LAMP-4") return result;
      throw new Error(`The demo went off its script: wren got ${result.issue.key}, not LAMP-4.`);
    }
    // A person may also withdraw the question or pick another readiness.
    const { readiness } = await stage.issue("LAMP-4");
    if (!hinted && readiness !== "needs_info" && readiness !== "ready_for_agent") {
      hinted = true;
      say("LAMP-4 is not Ready for agent. Set it to that and move it to Todo for wren to go on.");
    }
    await pause(ASK_AGAIN_SECONDS);
  }
}
