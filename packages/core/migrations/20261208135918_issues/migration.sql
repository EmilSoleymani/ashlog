ALTER TABLE `boards` ADD `next_issue_number` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- SQLite cannot add NOT NULL columns without defaults, and no release could create
-- issues before this migration, so the placeholder table is rebuilt.
DROP TABLE `issues`;--> statement-breakpoint
CREATE TABLE `issues` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`column_id` integer NOT NULL,
	`number` integer NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`readiness` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_issues_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`),
	CONSTRAINT `fk_issues_column_id_columns_id_fk` FOREIGN KEY (`column_id`) REFERENCES `columns`(`id`)
);--> statement-breakpoint
CREATE UNIQUE INDEX `issues_board_number_unique` ON `issues` (`board_id`,`number`);
