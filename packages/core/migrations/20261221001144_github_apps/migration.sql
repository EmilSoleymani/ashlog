CREATE TABLE `github_app_manifests` (
	`state` text PRIMARY KEY,
	`organization` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_github_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`kind` text NOT NULL,
	`account` text NOT NULL,
	`token_type` text,
	`token_box` text,
	`token_env` text,
	`expires_at` text,
	`repos` text NOT NULL,
	`app_id` integer,
	`app_slug` text,
	`app_url` text,
	`key_box` text,
	`webhook_secret_box` text,
	`installation_id` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_github_connections`(`id`, `kind`, `account`, `token_type`, `token_box`, `token_env`, `expires_at`, `repos`, `created_at`, `updated_at`) SELECT `id`, `kind`, `account`, `token_type`, `token_box`, `token_env`, `expires_at`, `repos`, `created_at`, `updated_at` FROM `github_connections`;--> statement-breakpoint
DROP TABLE `github_connections`;--> statement-breakpoint
ALTER TABLE `__new_github_connections` RENAME TO `github_connections`;--> statement-breakpoint
PRAGMA foreign_keys=ON;