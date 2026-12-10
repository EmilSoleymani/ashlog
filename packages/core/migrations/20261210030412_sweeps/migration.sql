ALTER TABLE `boards` ADD `stale_after_minutes` integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE `boards` ADD `dead_after_minutes` integer DEFAULT 720 NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `stale_at` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `end_reason` text;