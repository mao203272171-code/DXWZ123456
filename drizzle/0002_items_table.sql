CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  raw TEXT NOT NULL,
  pool TEXT NOT NULL DEFAULT 'inbox',
  status TEXT NOT NULL DEFAULT 'open',
  scheduled_at INTEGER,
  starred INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  last_surfaced_at INTEGER
);
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
