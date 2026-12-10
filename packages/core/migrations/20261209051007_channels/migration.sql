CREATE TABLE `notification_channels` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`events` text NOT NULL,
	`secret_box` text,
	`secret_env` text,
	`chat_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_notification_channels_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `channel_id` integer;--> statement-breakpoint
ALTER TABLE `boards` ADD `allow_private_destinations` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `notification_channels_board_id` ON `notification_channels` (`board_id`,`id`);