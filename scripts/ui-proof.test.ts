import { describe, expect, it } from "vitest";
import {
  type ChangedFile,
  COMMENT_MARKER,
  commentBody,
  pickShots,
  proofRequirement,
  proofTestsInReport,
  slug,
  touchedSpecs,
} from "./ui-proof.ts";

const changed = (filename: string, status = "modified"): ChangedFile => ({ filename, status });

describe("touchedSpecs", () => {
  it("lists added and edited specs under proof/, not removed ones or helpers", () => {
    expect(
      touchedSpecs([
        changed("proof/board.spec.ts", "added"),
        changed("proof/nested/epic.spec.ts"),
        changed("proof/old.spec.ts", "removed"),
        changed("proof/proof.ts"),
        changed("e2e/board.spec.ts"),
      ]),
    ).toEqual(["proof/board.spec.ts", "proof/nested/epic.spec.ts"]);
  });
});

describe("proofRequirement", () => {
  it("passes a PR that does not touch packages/web/", () => {
    expect(proofRequirement([changed("packages/core/src/x.ts")], []).ok).toBe(true);
  });

  it("fails a web change with no proof spec", () => {
    const result = proofRequirement([changed("packages/web/src/app.tsx")], ["ui-proof"]);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("no-ui-proof");
  });

  it("passes a web change that edits a proof spec", () => {
    const files = [changed("packages/web/src/app.tsx"), changed("proof/home.spec.ts")];
    expect(proofRequirement(files, []).ok).toBe(true);
  });

  it("does not count a removed spec or the proof helpers", () => {
    const files = [
      changed("packages/web/src/app.tsx"),
      changed("proof/home.spec.ts", "removed"),
      changed("proof/proof.ts"),
    ];
    expect(proofRequirement(files, []).ok).toBe(false);
  });

  it("passes a web change labelled no-ui-proof", () => {
    expect(proofRequirement([changed("packages/web/src/app.tsx")], ["no-ui-proof"]).ok).toBe(true);
  });
});

describe("proofTestsInReport", () => {
  it("takes each proof test's last attempt and its output folder, with describe titles", () => {
    const report = {
      suites: [
        {
          title: "proof/board.spec.ts",
          specs: [
            {
              title: "top level",
              file: "proof/board.spec.ts",
              tests: [
                {
                  projectName: "proof",
                  results: [
                    {
                      status: "failed",
                      attachments: [{ name: "video", path: "/r/a-retry0/video.webm" }],
                    },
                    { status: "passed", attachments: [{ name: "video", path: "/r/a/video.webm" }] },
                  ],
                },
                { projectName: "e2e", results: [] },
              ],
            },
          ],
          suites: [
            {
              title: "board",
              specs: [
                {
                  title: "drag a card",
                  file: "proof/board.spec.ts",
                  tests: [
                    { projectName: "proof", results: [{ status: "failed", attachments: [] }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(proofTestsInReport(report)).toEqual([
      { file: "proof/board.spec.ts", title: "top level", status: "passed", dir: "/r/a" },
      { file: "proof/board.spec.ts", title: "board › drag a card", status: "failed", dir: null },
    ]);
  });
});

describe("pickShots", () => {
  it("keeps the named shots in order and drops Playwright's own", () => {
    expect(pickShots(["video.webm", "02-b.png", "test-finished-1.png", "01-a.png"])).toEqual([
      "01-a.png",
      "02-b.png",
    ]);
  });

  it("falls back to Playwright's screenshots when the spec named none", () => {
    expect(pickShots(["test-failed-1.png"])).toEqual(["test-failed-1.png"]);
  });
});

describe("slug", () => {
  it("makes a path-safe name", () => {
    expect(slug("Board › drag a card (dark)!")).toBe("board-drag-a-card-dark");
  });
});

describe("commentBody", () => {
  const base = {
    baseUrl: "https://raw.example/pr-media/pr-7/abc1234def",
    sha: "abc1234def",
    runUrl: "https://github.com/o/r/actions/runs/1",
  };
  const manifest = {
    tests: [
      {
        file: "proof/home.spec.ts",
        title: "home page",
        status: "passed",
        shots: ["home/01-light.png", "home/02-dark.png"],
        gif: "home/walkthrough.gif",
      },
    ],
  };

  it("starts with the marker and shows the GIF and every shot inline", () => {
    const body = commentBody({ ...base, manifest, outcome: "success" });
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body).toContain("✅ Proof specs passed on abc1234.");
    expect(body).toContain(`![walkthrough](${base.baseUrl}/home/walkthrough.gif)`);
    expect(body).toContain(`![01-light](${base.baseUrl}/home/01-light.png)`);
    expect(body).toContain(`![02-dark](${base.baseUrl}/home/02-dark.png)`);
    expect(body).toContain(base.runUrl);
  });

  it("says when the run failed", () => {
    expect(commentBody({ ...base, manifest, outcome: "failure" })).toContain("❌");
  });

  it("says when the run failed before any test", () => {
    const body = commentBody({ ...base, manifest: { tests: [] }, outcome: "failure" });
    expect(body).toContain("before any proof test ran");
  });

  it("says when there was nothing to run", () => {
    const body = commentBody({ ...base, manifest: { tests: [] }, outcome: "skipped" });
    expect(body).toContain("No proof spec was added or edited");
  });
});
