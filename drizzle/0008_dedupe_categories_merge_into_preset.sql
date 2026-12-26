DELETE FROM categories WHERE name IN ('生活', '工作', '学习', '健康', '财务', '地点', '其他');
--> statement-breakpoint
DELETE FROM categories WHERE id NOT IN (SELECT MIN(id) FROM categories GROUP BY name);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS categories_name_unique ON categories (name);
