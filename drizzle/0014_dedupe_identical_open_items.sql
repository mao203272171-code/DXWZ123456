-- One tap once left two identical open reminders on the list. Keep the
-- earliest of each set of open items that are identical in every
-- meaningful field, drop the twins. Completed history is untouched.
DELETE FROM items
WHERE status = 'open'
  AND id NOT IN (
    SELECT MIN(id)
    FROM items
    WHERE status = 'open'
    GROUP BY owner_key, title, raw, pool, scheduled_at, category,
             starred, important, "repeat", remind_advance_minutes
  );
