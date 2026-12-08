CREATE TABLE `issue_links` (
	`issue_id` integer NOT NULL,
	`blocker_id` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `issue_links_pk` PRIMARY KEY(`issue_id`, `blocker_id`),
	CONSTRAINT `fk_issue_links_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`),
	CONSTRAINT `fk_issue_links_blocker_id_issues_id_fk` FOREIGN KEY (`blocker_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE INDEX `issue_links_blocker` ON `issue_links` (`blocker_id`);