# A board owns its issues

Every issue belongs to exactly one board, and each board has a board key (`ASH`) that prefixes its issue keys (`ASH-42`), like Jira projects. We rejected boards as saved filters over a shared pool of issues (the GitHub Projects model): ownership makes it obvious where an issue lives, gives stable human-readable keys that agents put in branch names and PRs, and maps one GitHub repo or Jira project onto one board during migration. Saved views across boards can come later on top of this.

## Consequences

- Parent and child must be on the same board; blocked-by may cross boards.
- Moving an issue to another board gives it a new key; old keys remain aliases so links never break. Its descendants move with it.
