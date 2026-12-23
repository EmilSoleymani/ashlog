import type { QueryKey } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectLive, type LiveSource, staleKeys } from "./live.ts";

class FakeSource implements LiveSource {
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  listeners = new Map<string, (e: MessageEvent<string>) => void>();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  send(type: string, data: object) {
    this.listeners.get(type)?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }
  drop(gaveUp: boolean) {
    this.readyState = gaveUp ? 2 : 0;
    this.onerror?.(new Event("error"));
  }
}

let sources: FakeSource[];
let calls: (QueryKey[] | undefined)[];
const connect = () =>
  connectLive("ASH", {
    invalidate: (keys) => calls.push(keys),
    open: (url) => {
      const s = new FakeSource(url);
      sources.push(s);
      return s;
    },
  });

beforeEach(() => {
  vi.useFakeTimers();
  sources = [];
  calls = [];
});
afterEach(() => vi.useRealTimers());

describe("staleKeys", () => {
  it("refreshes the board's views, issues and roster on an issue change", () => {
    expect(staleKeys("issue.changed", "ASH", "ASH-1")).toEqual([
      ["boards", "ASH"],
      ["issues"],
      ["search"],
      ["roster"],
      ["needs-rework"],
    ]);
  });

  it("refreshes only the issue on a comment", () => {
    expect(staleKeys("comment.added", "ASH", "ash-3")).toEqual([["issues", "ASH-3"]]);
  });

  it("refreshes the roster on a run change", () => {
    expect(staleKeys("run.changed", "ASH", null)).toContainEqual(["roster"]);
  });
});

describe("connectLive", () => {
  it("opens the board's stream and batches events into one refresh", () => {
    const stop = connect();
    const [source] = sources as [FakeSource];
    expect(source.url).toBe("/boards/ASH/events");
    source.open();
    source.send("issue.changed", { issueKey: "ASH-1" });
    source.send("comment.added", { issueKey: "ASH-1" });
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(calls).toEqual([[...staleKeys("issue.changed", "ASH", "ASH-1"), ["issues", "ASH-1"]]]);
    stop();
    expect(source.closed).toBe(true);
  });

  it("refreshes everything when the browser reconnects a dropped stream", () => {
    connect();
    const [source] = sources as [FakeSource];
    source.open();
    expect(calls).toEqual([]);
    source.drop(false);
    source.open();
    expect(calls).toEqual([undefined]);
    expect(sources).toHaveLength(1);
  });

  it("opens a new stream when the browser gives up, and refreshes everything", () => {
    const stop = connect();
    const [first] = sources as [FakeSource];
    first.open();
    first.drop(true);
    expect(first.closed).toBe(true);
    vi.advanceTimersByTime(5_000);
    const second = sources[1] as FakeSource;
    expect(second.url).toBe("/boards/ASH/events");
    second.open();
    expect(calls).toEqual([undefined]);
    stop();
    second.drop(true);
    vi.advanceTimersByTime(10_000);
    expect(sources).toHaveLength(2);
  });
});
