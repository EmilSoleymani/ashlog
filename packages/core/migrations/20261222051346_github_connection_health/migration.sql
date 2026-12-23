CREATE TABLE `github_repo_syncs` (
	`repo` text PRIMARY KEY,
	`connection_id` integer NOT NULL,
	`synced_at` text,
	`failure` text
);
--> statement-breakpoint
ALTER TABLE `github_connections` ADD `last_synced_at` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `failing_since` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `failure` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `failure_message` text;