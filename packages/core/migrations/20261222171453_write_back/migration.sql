ALTER TABLE `github_connections` ADD `installation_url` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `installation_permissions` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `write_back_comments` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `write_back_statuses` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `write_back_refused` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `pull_request_links` ADD `commented_at` text;--> statement-breakpoint
ALTER TABLE `pull_request_links` ADD `status_sha` text;