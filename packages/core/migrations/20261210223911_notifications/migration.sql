CREATE TABLE `notification_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`channel_id` integer NOT NULL,
	`purpose` text NOT NULL,
	`issue_id` integer,
	`attempt` integer NOT NULL,
	`ok` integer NOT NULL,
	`status` integer,
	`error` text,
	`at` text NOT NULL,
	CONSTRAINT `fk_notification_attempts_channel_id_notification_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `notification_channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_notification_attempts_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
ALTER TABLE `notification_channels` ADD `signing_secret_box` text;--> statement-breakpoint
CREATE INDEX `notification_attempts_channel_id` ON `notification_attempts` (`channel_id`,`id`);