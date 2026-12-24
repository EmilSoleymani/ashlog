// A scripted agent of the demo (#241): no model, only what a real one would
// send. Every step is a tool call on /mcp with the agent's own token, carrying
// its run; it never touches the database or the core.
import type { AddEpicNoteInput, ClaimNextResult, HandBackInput, Run } from "@ashlog/core";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { BOARD } from "./script.ts";
import type { Api } from "./stage.ts";

export class DemoAgent {
  readonly name: string;
  readonly #client: Client;
  readonly #tiers: string[];
  #run: number | undefined;

  private constructor(name: string, client: Client, tiers: string[]) {
    this.name = name;
    this.#client = client;
    this.#tiers = tiers;
  }

  /** Makes the agent's token as the person and connects with it, as a harness would. */
  static async connect(api: Api, url: string, name: string, tiers: string[]): Promise<DemoAgent> {
    const { secret } = await api<{ secret: string }>("POST", "/tokens", {
      kind: "agent",
      name: `${name} demo`,
      agent: name,
    });
    const client = new Client({ name: "ashlog-demo", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${secret}` } },
      }),
    );
    return new DemoAgent(name, client, tiers);
  }

  get runId(): number {
    if (this.#run === undefined) throw new Error(`${this.name} has no run yet.`);
    return this.#run;
  }

  async #call<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const run = this.#run === undefined ? {} : { run_id: this.#run };
    const res = await this.#client.callTool({ name: tool, arguments: { ...args, ...run } });
    if (res.isError) throw new Error(`${this.name}, ${tool}: ${JSON.stringify(res.content)}`);
    return res.structuredContent as T;
  }

  async startRun(host: string): Promise<void> {
    const run = await this.#call<Run>("start_run", {
      harness: "Demo script",
      host,
      sessionLink: `https://example.com/sessions/${this.name}`,
      model: "none (scripted)",
    });
    this.#run = run.id;
  }

  claimNext(): Promise<ClaimNextResult> {
    return this.#call("claim_next", { boards: [BOARD.key], modelTiers: this.#tiers });
  }

  comment(ref: string, body: string): Promise<unknown> {
    return this.#call("comment", { ref, body });
  }

  addEpicNote(epic: string, note: AddEpicNoteInput): Promise<unknown> {
    return this.#call("add_epic_note", { epic, note });
  }

  handBack(input: HandBackInput): Promise<unknown> {
    return this.#call("hand_back", input);
  }

  async endRun(): Promise<void> {
    await this.#call("end_run");
    await this.#client.close();
  }
}
