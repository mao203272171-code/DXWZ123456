ALTER TABLE items ADD COLUMN email_reminded_at integer;
--> statement-breakpoint
ALTER TABLE items ADD COLUMN email_overdue_at integer;
--> statement-breakpoint
CREATE TABLE settings (
  id integer PRIMARY KEY,
  email text NOT NULL DEFAULT '',
  due_email integer NOT NULL DEFAULT 0,
  advance_email integer NOT NULL DEFAULT 0,
  daily_summary integer NOT NULL DEFAULT 0,
  summary_time text NOT NULL DEFAULT '08:00',
  overdue_email integer NOT NULL DEFAULT 0,
  default_advance_minutes integer NOT NULL DEFAULT 0,
  default_snooze text NOT NULL DEFAULT 'hour',
  updated_at integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE email_log (
  id integer PRIMARY KEY AUTOINCREMENT,
  kind text NOT NULL,
  item_id integer,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at integer NOT NULL,
  sent_at integer
);
