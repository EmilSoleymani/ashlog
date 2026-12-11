CREATE TABLE `browser_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`token_id` integer NOT NULL,
	`secret_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_browser_sessions_token_id_api_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `api_tokens`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `browser_sessions_secret_hash` ON `browser_sessions` (`secret_hash`);--> statement-breakpoint
CREATE INDEX `browser_sessions_token` ON `browser_sessions` (`token_id`);