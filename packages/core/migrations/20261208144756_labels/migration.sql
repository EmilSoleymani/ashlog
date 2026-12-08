CREATE TABLE `issue_labels` (
	`issue_id` integer NOT NULL,
	`label_id` integer NOT NULL,
	CONSTRAINT `issue_labels_pk` PRIMARY KEY(`issue_id`, `label_id`),
	CONSTRAINT `fk_issue_labels_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`),
	CONSTRAINT `fk_issue_labels_label_id_labels_id_fk` FOREIGN KEY (`label_id`) REFERENCES `labels`(`id`)
);
--> statement-breakpoint
CREATE TABLE `labels` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_labels_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `label_id` integer;--> statement-breakpoint
CREATE INDEX `issue_labels_label` ON `issue_labels` (`label_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `labels_board_name_unique` ON `labels` (`board_id`,lower("name"));