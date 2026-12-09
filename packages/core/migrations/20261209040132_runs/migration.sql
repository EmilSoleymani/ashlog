CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`agent_id` integer NOT NULL,
	`harness` text NOT NULL,
	`host` text NOT NULL,
	`session_link` text NOT NULL,
	`model` text,
	`started_at` text NOT NULL,
	`last_heartbeat_at` text NOT NULL,
	`ended_at` text,
	CONSTRAINT `fk_runs_agent_id_agents_id_fk` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `run_id` integer REFERENCES runs(id);--> statement-breakpoint
ALTER TABLE `comments` ADD `run_id` integer REFERENCES runs(id);--> statement-breakpoint
CREATE INDEX `runs_agent_id` ON `runs` (`agent_id`,`id`);