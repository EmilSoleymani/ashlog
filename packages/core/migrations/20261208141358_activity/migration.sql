CREATE TABLE `activity` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`issue_id` integer,
	`column_id` integer,
	`action` text NOT NULL,
	`changes` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_activity_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`),
	CONSTRAINT `fk_activity_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE INDEX `activity_board_id` ON `activity` (`board_id`,`id`);--> statement-breakpoint
CREATE INDEX `activity_issue_id` ON `activity` (`issue_id`,`id`);--> statement-breakpoint
-- Activity is append-only: the database refuses to change or remove it.
CREATE TRIGGER `activity_no_update` BEFORE UPDATE ON `activity`
BEGIN SELECT RAISE(ABORT, 'activity is append-only'); END;--> statement-breakpoint
CREATE TRIGGER `activity_no_delete` BEFORE DELETE ON `activity`
BEGIN SELECT RAISE(ABORT, 'activity is append-only'); END;
