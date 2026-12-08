CREATE TABLE `comments` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`issue_id` integer NOT NULL,
	`body` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	`edited_at` text,
	CONSTRAINT `fk_comments_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `comment_id` integer;--> statement-breakpoint
CREATE INDEX `comments_issue_id` ON `comments` (`issue_id`,`id`);