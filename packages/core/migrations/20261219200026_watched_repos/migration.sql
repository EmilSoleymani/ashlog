CREATE TABLE `watched_repos` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`repo` text NOT NULL,
	`is_default` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_watched_repos_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watched_repos_board_repo_unique` ON `watched_repos` (`board_id`,lower("repo"));