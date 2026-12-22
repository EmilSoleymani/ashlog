ALTER TABLE `pull_requests` ADD `ci_sha` text;--> statement-breakpoint
ALTER TABLE `pull_requests` ADD `ci_state` text;--> statement-breakpoint
ALTER TABLE `pull_requests` ADD `ci_failing` text;--> statement-breakpoint
ALTER TABLE `pull_requests` ADD `ci_statuses_only` integer;