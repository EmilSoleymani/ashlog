// `pnpm demo` (#241): plays the headline demo on a real Ashlog with a temporary
// database. Three scripted agents (no model calls) work one board over MCP, with
// pull requests on a fake GitHub. It waits for Enter to start, and then for a
// person to answer the agent's question in the web UI.
//   --speed <n>    2 is twice as fast, 0.5 half as fast, max has no pauses
//   --auto-answer  answers the question itself, and exits when the story ends
//   --port <n>     where Ashlog listens; default 3000
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { type Stage, setStage } from "./demo/stage.ts";
import { playStory } from "./demo/story.ts";

const USAGE = "Usage: pnpm demo [--speed <number above 0, or max>] [--auto-answer] [--port <port>]";

function readOptions() {
  const { values } = parseArgs({
    options: {
      speed: { type: "string", default: "1" },
      "auto-answer": { type: "boolean", default: false },
      port: { type: "string", default: "3000" },
    },
  });
  const speed = values.speed === "max" ? Number.POSITIVE_INFINITY : Number(values.speed);
  if (!(speed > 0)) throw new Error(`Invalid speed: ${values.speed}`);
  const port = Number(values.port);
  if (!values.port || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${values.port}`);
  }
  return { speed, port, autoAnswer: values["auto-answer"] };
}

/** Resolves on Enter, or at once when there is no one to press it (input is closed). */
function enter(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      process.stdin.off("data", done).off("end", done).pause();
      resolve();
    };
    process.stdin.once("data", done).once("end", done).resume();
  });
}

let options: ReturnType<typeof readOptions>;
try {
  options = readOptions();
} catch (err) {
  console.error(`${(err as Error).message}\n${USAGE}`);
  process.exit(1);
}
const { speed, port, autoAnswer } = options;

let setting: Promise<Stage> | undefined;
let stopping = false;
async function stop(code: number): Promise<never> {
  stopping = true;
  // Also when interrupted while the stage is still being set.
  const stage = await setting?.catch(() => undefined);
  await stage?.close();
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (!stopping) void stop(0);
  });
}

try {
  setting = setStage(port);
  const stage = await setting;
  console.log(
    `Ashlog runs at ${stage.url} on a temporary database.\n` +
      `Sign in at ${stage.url}/sign-in with this person token:\n\n  ${stage.token}\n\n` +
      `Then open the board:       ${stage.url}/b/LAMP/board\n` +
      `The roster:                ${stage.url}/roster\n` +
      `The question queue:        ${stage.url}/questions\n` +
      `And the PRs in flight:     ${stage.url}/pull-requests\n\n` +
      "Press Enter to start the agents. Ctrl+C stops the demo and removes its database.",
  );
  await enter();
  const started = Date.now();
  await playStory(stage, {
    autoAnswer,
    pause: async (seconds) => {
      await delay((seconds * 1000) / speed);
    },
    say: (line) => {
      const seconds = Math.round((Date.now() - started) / 1000);
      const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (!stopping) console.log(`${clock}  ${line}`);
    },
  });
  if (autoAnswer) await stop(0);
  if (!stopping) console.log("\nThat was the demo. Ashlog stays up until you press Ctrl+C.");
} catch (err) {
  // Stopping cuts the story off in the middle of a step.
  if (!stopping) {
    console.error(`\n${(err as Error).message}`);
    await stop(1);
  }
}
