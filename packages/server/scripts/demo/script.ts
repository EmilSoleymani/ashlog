// The words of the demo (#241): the board it starts from and the question an
// agent asks. story.ts plays it.
import type { AskQuestionInput, CreateIssuesItem, UpdateIssueInput } from "@ashlog/core";

export const BOARD = { key: "LAMP", name: "Lantern reading list" };

type DemoIssue = Omit<CreateIssuesItem, "columnId"> &
  Pick<UpdateIssueInput, "readiness" | "modelTier"> & {
    /** The column it starts in. */
    starts: "Backlog" | "Todo" | "In progress";
  };

const agentReady = { starts: "Todo", parent: "epic", readiness: "ready_for_agent" } as const;

/** In key order, LAMP-1 first; in Todo that is also the order they are picked in. */
export const ISSUES: DemoIssue[] = [
  {
    ref: "epic",
    type: "epic",
    title: "Reading list",
    description: "Save an article now, read it later, on any device and without a connection.",
    starts: "In progress",
  },
  {
    ...agentReady,
    ref: "save",
    type: "story",
    title: "Save an article by its link",
    description: "Paste a link and the article lands on the list with its title and site.",
  },
  {
    ...agentReady,
    type: "story",
    title: "Show saved articles, newest first",
    description: "One row per article: title, site and when it was saved.",
  },
  {
    ...agentReady,
    type: "story",
    title: "Read saved articles offline",
    description: "An article opened without a connection reads as it does online.",
    modelTier: "frontier",
  },
  {
    ...agentReady,
    type: "task",
    title: "Mark an article as read",
    description: "A read article leaves the list and moves to the archive.",
  },
  {
    ...agentReady,
    type: "story",
    title: "Search saved articles",
    description: "Find an article by words in its title or text.",
    blockedBy: ["save"],
  },
  {
    ...agentReady,
    type: "bug",
    title: "Long titles overflow the article row",
    description: "A title of more than two lines covers the row below it.",
  },
  {
    ...agentReady,
    type: "task",
    title: "Remember the reading position",
    description: "Opening an article again continues where the reader left off.",
  },
  {
    type: "task",
    title: "Write the launch post",
    description: "Announce the reading list to the people on the waiting list.",
    parent: "epic",
    starts: "Todo",
    readiness: "ready_for_human",
  },
  {
    type: "story",
    title: "Share a list with a friend",
    description: "An idea from a reader. Not planned yet.",
    parent: "epic",
    starts: "Backlog",
  },
];

/** The column each issue ends in, by key. */
export const ENDS_IN: Record<string, string> = {
  "LAMP-1": "In progress",
  "LAMP-2": "Done",
  "LAMP-3": "Done",
  "LAMP-4": "Done",
  "LAMP-5": "Done",
  "LAMP-6": "Done",
  "LAMP-7": "Done",
  "LAMP-8": "Done",
  "LAMP-9": "Todo",
  "LAMP-10": "Backlog",
};

export const QUESTION: AskQuestionInput = {
  question: "Should saved articles keep their images offline?",
  options: [
    {
      label: "Text and images",
      consequence: "Articles read the same offline. Each takes about 2 MB on the device.",
    },
    {
      label: "Text only",
      consequence: "Each article takes about 20 KB. Images show only with a connection.",
    },
  ],
  recommended: "Text and images",
  reason: "Recipes and tutorials make little sense without their pictures.",
  context:
    "The issue says an article should read offline as it does online, but not how much space " +
    "that may take. A list of 200 articles is about **400 MB** with images and **4 MB** without.",
};
