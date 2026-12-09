// One connection of the claim-next race test (claim-next.test.ts): waits for
// the start signal, then makes two claim-next calls for its run.
import { parentPort, workerData } from "node:worker_threads";
import { AshlogError, claimNext, openDatabase } from "./index.ts";

const { path, agent, runId, start } = workerData as {
  path: string;
  agent: string;
  runId: number;
  start: Int32Array;
};
const { db, close } = openDatabase(path);
Atomics.wait(start, 0, 0);
const results: string[] = [];
for (let i = 0; i < 2; i++) {
  try {
    const out = claimNext(db, { kind: "agent", id: agent, runId }, { boards: ["ASH"] });
    results.push(out.issue?.key ?? out.code);
  } catch (err) {
    results.push(err instanceof AshlogError ? err.code : String(err));
  }
}
close();
parentPort?.postMessage(results);
