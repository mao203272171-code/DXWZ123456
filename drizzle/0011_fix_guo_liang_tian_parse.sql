-- One-time correction for rows captured before the parser understood
-- 过两天/过几天: they landed undated in 以后. Re-date them from their
-- creation day (Asia/Shanghai): 过两天 = created day + 2, 过几天 = + 3,
-- at 09:00 like every other parsed date, and strip the phrase from the
-- title the way the fixed parser does. Only open, still-undated rows.
UPDATE items
SET scheduled_at = ((created_at + 28800000) / 86400000) * 86400000 - 28800000 + 2 * 86400000 + 32400000,
    pool = 'inbox',
    title = CASE WHEN title LIKE '过两天%' AND length(title) > 3 THEN substr(title, 4) ELSE title END
WHERE status = 'open' AND scheduled_at IS NULL AND raw LIKE '%过两天%';
--> statement-breakpoint
UPDATE items
SET scheduled_at = ((created_at + 28800000) / 86400000) * 86400000 - 28800000 + 3 * 86400000 + 32400000,
    pool = 'inbox',
    title = CASE WHEN title LIKE '过几天%' AND length(title) > 3 THEN substr(title, 4) ELSE title END
WHERE status = 'open' AND scheduled_at IS NULL AND raw LIKE '%过几天%';
