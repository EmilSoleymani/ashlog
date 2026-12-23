CREATE TABLE `github_webhook_deliveries` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`connection_id` integer NOT NULL,
	`body_hash` text NOT NULL,
	`received_at` text NOT NULL,
	CONSTRAINT `fk_github_webhook_deliveries_connection_id_github_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `github_connections`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `github_connections` ADD `webhook_url` text;--> statement-breakpoint
ALTER TABLE `github_connections` ADD `webhook_last_delivery` text;--> statement-breakpoint
CREATE UNIQUE INDEX `github_webhook_deliveries_body_unique` ON `github_webhook_deliveries` (`connection_id`,`body_hash`);--> statement-breakpoint
CREATE INDEX `github_webhook_deliveries_received_idx` ON `github_webhook_deliveries` (`connection_id`,`received_at`);