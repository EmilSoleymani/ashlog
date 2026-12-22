ALTER TABLE `watched_repos` ADD `report_ci` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `watched_repos` ADD `ci_ignore` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `watched_repos_report_ci_unique` ON `watched_repos` (lower("repo")) WHERE "watched_repos"."report_ci" = 1;