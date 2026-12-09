ALTER TABLE `issues` ADD `claim_actor_kind` text;--> statement-breakpoint
ALTER TABLE `issues` ADD `claim_actor_id` text;--> statement-breakpoint
ALTER TABLE `issues` ADD `claim_run_id` integer REFERENCES runs(id);--> statement-breakpoint
ALTER TABLE `issues` ADD `claimed_at` text;--> statement-breakpoint
ALTER TABLE `issues` ADD `send_backs` integer DEFAULT 0 NOT NULL;