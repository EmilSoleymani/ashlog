CREATE TABLE `issue_repos` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`issue_id` integer NOT NULL,
	`repo` text NOT NULL,
	`position` integer NOT NULL,
	CONSTRAINT `fk_issue_repos_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `issue_repos_issue_repo_unique` ON `issue_repos` (`issue_id`,lower("repo"));