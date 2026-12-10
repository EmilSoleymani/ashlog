CREATE TABLE `issue_pull_requests` (
	`issue_id` integer NOT NULL,
	`url` text NOT NULL,
	`run_id` integer,
	`created_at` text NOT NULL,
	CONSTRAINT `issue_pull_requests_pk` PRIMARY KEY(`issue_id`, `url`),
	CONSTRAINT `fk_issue_pull_requests_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`),
	CONSTRAINT `fk_issue_pull_requests_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`)
);
