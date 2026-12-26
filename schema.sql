-- 注意力助手试用版 · 最终版数据表结构（SQLite）
-- 新建数据库直接执行本文件即可，不必按顺序跑 drizzle/ 里的 13 个迁移。
-- 所有时间字段均为毫秒时间戳；日期边界按 Asia/Shanghai 计算。
-- owner_key 用于多用户隔离：单人自用固定填 'owner'。

CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_key TEXT NOT NULL DEFAULT 'owner',
  title TEXT NOT NULL,
  raw TEXT NOT NULL,                       -- 用户输入的原句
  pool TEXT NOT NULL DEFAULT 'inbox',      -- today / inbox（近期）/ someday（以后）
  status TEXT NOT NULL DEFAULT 'open',     -- open / done
  scheduled_at INTEGER,                    -- 计划时间（毫秒），无日期为 NULL
  starred INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 0,   -- 当前专注事项
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  last_surfaced_at INTEGER,                -- 上次浮现时间（防沉底）
  remind_advance_minutes INTEGER NOT NULL DEFAULT 0,
  repeat TEXT NOT NULL DEFAULT 'none',     -- none / daily / weekly / monthly
  important INTEGER NOT NULL DEFAULT 0,
  last_completed_at INTEGER,
  email_reminded_at INTEGER,
  email_overdue_at INTEGER,
  banner_reminded_at INTEGER,              -- 页内横幅当天是否已提醒
  category TEXT NOT NULL DEFAULT '其他',    -- 生活/工作/地点/学习/健康/财务/其他或自定义
  category_manual INTEGER NOT NULL DEFAULT 0  -- 1=用户手动选的分类，自动识别不覆盖
);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_key TEXT NOT NULL DEFAULT 'owner',
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX categories_owner_name_unique ON categories (owner_key, name);

CREATE TABLE settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_key TEXT NOT NULL DEFAULT 'owner',
  email TEXT NOT NULL DEFAULT '',
  due_email INTEGER NOT NULL DEFAULT 0,
  advance_email INTEGER NOT NULL DEFAULT 0,
  daily_summary INTEGER NOT NULL DEFAULT 0,
  summary_time TEXT NOT NULL DEFAULT '08:00',
  overdue_email INTEGER NOT NULL DEFAULT 0,
  default_advance_minutes INTEGER NOT NULL DEFAULT 0,
  default_snooze TEXT NOT NULL DEFAULT 'hour',  -- hour/tonight/tomorrowMorning/tomorrow
  updated_at INTEGER NOT NULL DEFAULT 0,
  category_order TEXT NOT NULL DEFAULT '',      -- JSON 数组：分类拖动顺序
  last_year_tip_year INTEGER NOT NULL DEFAULT 0 -- 跨年提示上次展示的年份
);

CREATE TABLE email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_key TEXT NOT NULL DEFAULT 'owner',
  kind TEXT NOT NULL,                      -- test / due / advance / overdue / daily
  item_id INTEGER,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending / sent / failed
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
