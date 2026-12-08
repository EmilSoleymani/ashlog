-- SQLite needs a default to add a NOT NULL column. Existing issues get distinct
-- ranks, older issues higher, so no column starts with ties; the core always
-- sets rank itself.
ALTER TABLE `issues` ADD `rank` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `issues` SET `rank` = 'V' || printf('%09d', 999999999 - `number`) || 'z';--> statement-breakpoint
CREATE INDEX `issues_column_rank` ON `issues` (`column_id`,`rank`);
