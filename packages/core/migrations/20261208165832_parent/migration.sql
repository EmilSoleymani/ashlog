ALTER TABLE `issues` ADD `parent_id` integer REFERENCES issues(id);--> statement-breakpoint
CREATE INDEX `issues_parent` ON `issues` (`parent_id`);