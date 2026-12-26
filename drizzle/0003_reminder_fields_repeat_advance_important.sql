ALTER TABLE items ADD COLUMN remind_advance_minutes integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE items ADD COLUMN repeat text NOT NULL DEFAULT 'none';
--> statement-breakpoint
ALTER TABLE items ADD COLUMN important integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE items ADD COLUMN last_completed_at integer;
