ALTER TABLE `boards` ADD `archived_at` text;--> statement-breakpoint
ALTER TABLE `issues` ADD `archived_at` text;--> statement-breakpoint
-- No hard delete (CONTEXT.md: Archived): the database refuses to remove an issue or a board.
CREATE TRIGGER `issues_no_delete` BEFORE DELETE ON `issues`
BEGIN SELECT RAISE(ABORT, 'issues are archived, never deleted'); END;--> statement-breakpoint
CREATE TRIGGER `boards_no_delete` BEFORE DELETE ON `boards`
BEGIN SELECT RAISE(ABORT, 'boards are archived, never deleted'); END;
