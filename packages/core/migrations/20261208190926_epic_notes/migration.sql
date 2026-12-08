CREATE TABLE `epic_note_issues` (
	`note_id` integer NOT NULL,
	`issue_id` integer NOT NULL,
	CONSTRAINT `epic_note_issues_pk` PRIMARY KEY(`note_id`, `issue_id`),
	CONSTRAINT `fk_epic_note_issues_note_id_epic_notes_id_fk` FOREIGN KEY (`note_id`) REFERENCES `epic_notes`(`id`),
	CONSTRAINT `fk_epic_note_issues_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE TABLE `epic_notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`issue_id` integer NOT NULL,
	`kind` text NOT NULL,
	`fields` text NOT NULL,
	`actor_kind` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	`edited_at` text,
	CONSTRAINT `fk_epic_notes_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `note_id` integer;--> statement-breakpoint
CREATE INDEX `epic_notes_issue_kind` ON `epic_notes` (`issue_id`,`kind`,`id`);