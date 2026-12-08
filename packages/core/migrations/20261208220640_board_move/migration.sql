CREATE TABLE `issue_key_aliases` (
	`board_id` integer NOT NULL,
	`number` integer NOT NULL,
	`issue_id` integer NOT NULL,
	CONSTRAINT `issue_key_aliases_pk` PRIMARY KEY(`board_id`, `number`),
	CONSTRAINT `fk_issue_key_aliases_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`),
	CONSTRAINT `fk_issue_key_aliases_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`)
);
--> statement-breakpoint
CREATE INDEX `issue_key_aliases_issue` ON `issue_key_aliases` (`issue_id`);