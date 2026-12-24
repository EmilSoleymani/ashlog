import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENDS_IN, QUESTION } from "./script.ts";
import { type Stage, setStage, sleep } from "./stage.ts";
import { playStory } from "./story.ts";

const TIMEOUT = 60_000;
const DEMO = fileURLToPath(new URL("../demo.ts", import.meta.url));

async function withStage<T>(use: (stage: Stage) => Promise<T>): Promise<T> {
  const stage = await setStage(0);
  try {
    return await use(stage);
  } finally {
    await stage.close();
  }
}

async function columnsOf(stage: Stage): Promise<Record<string, string>> {
  const statuses = Object.keys(ENDS_IN).map(
    async (key) => [key, (await stage.issue(key)).status] as const,
  );
  return Object.fromEntries(await Promise.all(statuses));
}

/** What the roster, the question queue and PRs in flight show right now. */
async function views({ api }: Stage) {
  const [roster, queue, flight] = await Promise.all([
    api<{ agents: { state: string }[] }>("GET", "/roster"),
    api<{ questions: unknown[] }>("GET", "/questions"),
    api<{ groups: { pullRequests: unknown[] }[] }>("GET", "/pull-requests/in-flight"),
  ]);
  return {
    working: roster.agents.filter((a) => a.state === "working").length,
    questions: queue.questions.length,
    inFlight: flight.groups.flatMap((g) => g.pullRequests).length,
  };
}

/** Plays the whole story without pauses, looking at the views wherever it would pause. */
function play() {
  return withStage(async (stage) => {
    const lines: string[] = [];
    const seen: Awaited<ReturnType<typeof views>>[] = [await views(stage)];
    let seconds = 0;
    await playStory(stage, {
      autoAnswer: true,
      say: (line) => lines.push(line),
      pause: async (s) => {
        seconds += s;
        seen.push(await views(stage));
      },
    });
    seen.push(await views(stage));
    return { lines, seen, seconds, columns: await columnsOf(stage) };
  });
}

describe("pnpm demo", () => {
  it(
    "ends with every issue in its column, and tells the same story twice",
    async () => {
      const [first, second] = await Promise.all([play(), play()]);
      expect(first.columns).toEqual(ENDS_IN);
      expect(second.columns).toEqual(ENDS_IN);
      expect(second.lines).toEqual(first.lines);

      // The pauses are nearly all the time it takes: 2 to 4 minutes at the default pace.
      expect(first.seconds).toBeGreaterThanOrEqual(120);
      expect(first.seconds).toBeLessThanOrEqual(230);

      const idle = { working: 0, questions: 0, inFlight: 0 };
      expect(first.seen[0]).toEqual(idle);
      expect(first.seen.at(-1)).toEqual(idle);
      const most = (view: keyof typeof idle) => Math.max(...first.seen.map((s) => s[view]));
      expect(most("working")).toBe(3);
      expect(most("questions")).toBe(1);
      expect(most("inFlight")).toBeGreaterThanOrEqual(2);
    },
    TIMEOUT,
  );

  it(
    "keeps to its story when a person answers early",
    async () => {
      await withStage(async (stage) => {
        const lines: string[] = [];
        let answered = false;
        await playStory(stage, {
          autoAnswer: false,
          say: (line) => lines.push(line),
          pause: async () => {
            // As soon as wren has moved on, long before the story would wait for it.
            if (answered || !lines.at(-1)?.includes("claimed LAMP-5")) return;
            answered = true;
            const { questions } = await stage.issue("LAMP-4");
            await stage.api("POST", `/questions/${questions[0]?.id}/answer`, { text: "Ask me." });
          },
        });
        expect(answered).toBe(true);
        expect(await columnsOf(stage)).toEqual(ENDS_IN);
        const comments = await stage.api<{ comments: { body: string }[] }>(
          "GET",
          "/issues/LAMP-4/comments",
        );
        expect(comments.comments.map((c) => c.body)).toContain(
          "Building it as decided:\n\n> Ask me.",
        );
      });
    },
    TIMEOUT,
  );

  it(
    "waits for the answer when the rest is done, whatever the person does first",
    async () => {
      await withStage(async (stage) => {
        const lines: string[] = [];
        const story = playStory(stage, {
          autoAnswer: false,
          say: (line) => lines.push(line),
          pause: () => sleep(1),
        });
        await expect
          .poll(() => lines.at(-1), { timeout: 30_000 })
          .toMatch(/^wren waits for work\. Answer its question at http/);
        expect(await columnsOf(stage)).toEqual({ ...ENDS_IN, "LAMP-4": "In progress" });

        // Kept for triage first: wren gets it only once it is Ready for agent in Todo.
        const { questions } = await stage.issue("LAMP-4");
        await stage.api("POST", `/questions/${questions[0]?.id}/answer`, {
          option: QUESTION.recommended,
          readiness: "needs_triage",
        });
        await expect.poll(() => lines.at(-1)).toMatch(/^LAMP-4 is not Ready for agent/);
        const { columnId } = await stage.issue("LAMP-9");
        await stage.api("PATCH", "/issues/LAMP-4", { readiness: "ready_for_agent", columnId });
        await story;
        expect(await columnsOf(stage)).toEqual(ENDS_IN);
      });
    },
    TIMEOUT,
  );

  // Windows has no SIGINT to send: kill() ends the process at once there.
  it.skipIf(process.platform === "win32")(
    "removes the temporary database on Ctrl+C",
    async () => {
      const temp = mkdtempSync(join(tmpdir(), "ashlog-demo-test-"));
      const child = spawn(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", DEMO, "--port", "0"],
        { env: { ...process.env, TMPDIR: temp }, stdio: ["pipe", "pipe", "inherit"] },
      );
      try {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        let output = "";
        child.stdout.on("data", (chunk) => {
          output += chunk;
        });
        await expect.poll(() => output, { timeout: 30_000 }).toContain("Press Enter");
        expect(readdirSync(temp)).toHaveLength(1);
        child.stdin.write("\n");
        await expect.poll(() => output, { timeout: 30_000 }).toContain("started their runs");
        child.kill("SIGINT");
        expect(await exited).toBe(0);
        expect(readdirSync(temp)).toEqual([]);
      } finally {
        child.kill("SIGKILL");
        rmSync(temp, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );
});
