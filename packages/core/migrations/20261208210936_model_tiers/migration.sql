ALTER TABLE `boards` ADD `default_model_tier` text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE `issues` ADD `model_tier` text;