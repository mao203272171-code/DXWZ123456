ALTER TABLE settings ADD COLUMN last_year_tip_year INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE settings SET last_year_tip_year = 2026;
