CREATE TABLE `github_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`kind` text NOT NULL,
	`account` text NOT NULL,
	`token_type` text NOT NULL,
	`token_box` text,
	`token_env` text,
	`expires_at` text,
	`repos` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
