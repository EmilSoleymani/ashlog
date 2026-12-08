CREATE TABLE `columns` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`name` text NOT NULL,
	`category` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_columns_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`)
);
--> statement-breakpoint
CREATE TABLE `issues` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`board_id` integer NOT NULL,
	`column_id` integer NOT NULL,
	CONSTRAINT `fk_issues_board_id_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`),
	CONSTRAINT `fk_issues_column_id_columns_id_fk` FOREIGN KEY (`column_id`) REFERENCES `columns`(`id`)
);
--> statement-breakpoint
CREATE INDEX `columns_board_position` ON `columns` (`board_id`,`position`);--> statement-breakpoint
-- Boards made before columns existed get the same six default columns a new board gets.
INSERT INTO `columns` (`board_id`, `name`, `category`, `position`, `created_at`, `updated_at`)
SELECT b.`id`, d.`name`, d.`category`, d.`position`, b.`created_at`, b.`created_at`
FROM `boards` b,
(SELECT 'Backlog' AS `name`, 'backlog' AS `category`, 0 AS `position`
 UNION ALL SELECT 'Todo', 'todo', 1
 UNION ALL SELECT 'In progress', 'in_progress', 2
 UNION ALL SELECT 'In review', 'in_review', 3
 UNION ALL SELECT 'Done', 'done', 4
 UNION ALL SELECT 'Canceled', 'canceled', 5) d
ORDER BY b.`id`, d.`position`;
