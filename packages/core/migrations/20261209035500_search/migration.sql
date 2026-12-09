-- Basic search (#67): an FTS5 index over issue titles and descriptions, kept in step by triggers.
-- It reads its text from `issues` (external content), so the words are stored once.
CREATE VIRTUAL TABLE `issue_search` USING fts5(title, description, content='issues', content_rowid='id', tokenize='unicode61 remove_diacritics 2');--> statement-breakpoint
INSERT INTO `issue_search` (rowid, title, description) SELECT id, title, description FROM `issues`;--> statement-breakpoint
CREATE TRIGGER `issue_search_insert` AFTER INSERT ON `issues`
BEGIN INSERT INTO issue_search (rowid, title, description) VALUES (new.id, new.title, new.description); END;--> statement-breakpoint
CREATE TRIGGER `issue_search_update` AFTER UPDATE OF title, description ON `issues`
BEGIN
  INSERT INTO issue_search (issue_search, rowid, title, description) VALUES ('delete', old.id, old.title, old.description);
  INSERT INTO issue_search (rowid, title, description) VALUES (new.id, new.title, new.description);
END;
