ALTER TABLE items ADD COLUMN owner_key text NOT NULL DEFAULT 'owner';
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN owner_key text NOT NULL DEFAULT 'owner';
--> statement-breakpoint
ALTER TABLE email_log ADD COLUMN owner_key text NOT NULL DEFAULT 'owner';
--> statement-breakpoint
CREATE TABLE categories_new (
  id integer PRIMARY KEY AUTOINCREMENT,
  owner_key text NOT NULL DEFAULT 'owner',
  name text NOT NULL,
  color text NOT NULL,
  created_at integer NOT NULL
);
--> statement-breakpoint
INSERT INTO categories_new (id, owner_key, name, color, created_at)
  SELECT id, 'owner', name, color, created_at FROM categories;
--> statement-breakpoint
DROP TABLE categories;
--> statement-breakpoint
ALTER TABLE categories_new RENAME TO categories;
--> statement-breakpoint
CREATE UNIQUE INDEX categories_owner_name_unique ON categories (owner_key, name);
--> statement-breakpoint
CREATE UNIQUE INDEX settings_owner_unique ON settings (owner_key);
--> statement-breakpoint
CREATE INDEX items_owner_idx ON items (owner_key);
--> statement-breakpoint
CREATE INDEX email_log_owner_idx ON email_log (owner_key);
