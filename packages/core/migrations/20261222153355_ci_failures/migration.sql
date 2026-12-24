CREATE TABLE `ci_failures` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`repo` text NOT NULL,
	`ref_kind` text NOT NULL,
	`ref` text NOT NULL,
	`source` text NOT NULL,
	`issue_id` integer NOT NULL,
	`passing` integer NOT NULL,
	`failed_sha` text NOT NULL,
	`passed_sha` text,
	CONSTRAINT `fk_ci_failures_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`),
	CONSTRAINT `fk_ci_failures_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ci_failures_source_unique` ON `ci_failures` (`board_id`,`repo`,`ref_kind`,`ref`,`source`);