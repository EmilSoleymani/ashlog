CREATE TABLE `pull_request_links` (
	`issue_id` integer NOT NULL,
	`pull_request_id` integer NOT NULL,
	`source` text NOT NULL,
	`run_id` integer,
	`created_at` text NOT NULL,
	CONSTRAINT `pull_request_links_pk` PRIMARY KEY(`issue_id`, `pull_request_id`),
	CONSTRAINT `fk_pull_request_links_issue_id_issues_id_fk` FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`),
	CONSTRAINT `fk_pull_request_links_pull_request_id_pull_requests_id_fk` FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`),
	CONSTRAINT `fk_pull_request_links_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pull_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`url` text NOT NULL,
	`state` text,
	`title` text,
	`branch` text,
	`head_sha` text,
	`author` text,
	`run_id` integer,
	`opened_at` text,
	`closed_at` text,
	`merged_at` text,
	`github_updated_at` text,
	`synced_at` text,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_pull_requests_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`)
);
--> statement-breakpoint
ALTER TABLE `activity` ADD `pull_request_id` integer;--> statement-breakpoint
CREATE INDEX `pull_request_links_pull_request` ON `pull_request_links` (`pull_request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `pull_requests_repo_number` ON `pull_requests` (lower("repo"),`number`);--> statement-breakpoint
-- Hand-back links were plain URLs (https://github.com/<owner>/<repo>/pull/<n>);
-- each becomes a pull request record, synced later by the poller, and a link
-- that keeps its run and time.
INSERT OR IGNORE INTO `pull_requests` (`repo`, `number`, `url`, `created_at`)
SELECT owner || '/' || substr(after, 1, instr(after, '/') - 1),
       CAST(substr(after, instr(after, '/') + 6) AS INTEGER), url, created_at
FROM (
  SELECT url, created_at,
         substr(rest, 1, instr(rest, '/') - 1) AS owner,
         substr(rest, instr(rest, '/') + 1) AS after
  FROM (SELECT url, created_at, substr(url, 20) AS rest FROM `issue_pull_requests`)
)
ORDER BY created_at, url;--> statement-breakpoint
INSERT INTO `pull_request_links` (`issue_id`, `pull_request_id`, `source`, `run_id`, `created_at`)
SELECT ipr.issue_id, pr.id, 'hand_back', ipr.run_id, ipr.created_at
FROM `issue_pull_requests` ipr
JOIN `pull_requests` pr
  ON lower(pr.repo) || '/pull/' || pr.number = lower(substr(ipr.url, 20))
WHERE true
ON CONFLICT DO NOTHING;--> statement-breakpoint
DROP TABLE `issue_pull_requests`;