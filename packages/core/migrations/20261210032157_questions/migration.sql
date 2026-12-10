CREATE TABLE `questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`issue_id` integer NOT NULL,
	`question` text NOT NULL,
	`options` text NOT NULL,
	`recommended` text NOT NULL,
	`reason` text NOT NULL,
	`context` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`run_id` integer,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_questions_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`),
	CONSTRAINT `fk_questions_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `question_id` integer;--> statement-breakpoint
CREATE INDEX `questions_issue_id` ON `questions` (`issue_id`,`id`);