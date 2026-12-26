ALTER TABLE items ADD COLUMN category_manual INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN category_order TEXT NOT NULL DEFAULT '';
