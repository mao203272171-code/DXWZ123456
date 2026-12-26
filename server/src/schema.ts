import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const items = sqliteTable("items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /* Trial copy: rows belong to whoever opened the space (owner /
     a named connection / share-link guest), never shared across. */
  ownerKey: text("owner_key").notNull().default("owner"),
  title: text("title").notNull(),
  raw: text("raw").notNull(),
  pool: text("pool", { enum: ["today", "inbox", "someday"] })
    .notNull()
    .default("inbox"),
  status: text("status", { enum: ["open", "done"] })
    .notNull()
    .default("open"),
  scheduledAt: integer("scheduled_at"),
  starred: integer("starred").notNull().default(0),
  isCurrent: integer("is_current").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  completedAt: integer("completed_at"),
  lastSurfacedAt: integer("last_surfaced_at"),
  remindAdvanceMinutes: integer("remind_advance_minutes").notNull().default(0),
  repeat: text("repeat", { enum: ["none", "daily", "weekly", "monthly"] })
    .notNull()
    .default("none"),
  important: integer("important").notNull().default(0),
  lastCompletedAt: integer("last_completed_at"),
  emailRemindedAt: integer("email_reminded_at"),
  emailOverdueAt: integer("email_overdue_at"),
  /* Start-of-day (Asia/Shanghai) the in-page reminder banner last
     showed for this item. The banner shows at most once per item per
     day: once shown (seen, closed, completed, snoozed, or navigated
     away from) it stays gone until tomorrow. */
  bannerRemindedAt: integer("banner_reminded_at"),
  /* Category name: a preset （生活/工作/学习/健康/财务/地点/其他） or a custom
     category's name. Guessed once at creation; user edits stick. */
  category: text("category").notNull().default("其他"),
  /* 1 when the user picked the category themselves; auto-recognition
     (new-category scan) never overwrites a manual pick. */
  categoryManual: integer("category_manual").notNull().default(0),
});

/* User-added categories; presets live in code. Deleting a custom
   category moves its items back to 其他. */
export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerKey: text("owner_key").notNull().default("owner"),
  name: text("name").notNull(),
  color: text("color").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerKey: text("owner_key").notNull().default("owner"),
  /* Trial copy starts with no email and every mail switch off. */
  email: text("email").notNull().default(""),
  dueEmail: integer("due_email").notNull().default(0),
  advanceEmail: integer("advance_email").notNull().default(0),
  dailySummary: integer("daily_summary").notNull().default(0),
  summaryTime: text("summary_time").notNull().default("08:00"),
  overdueEmail: integer("overdue_email").notNull().default(0),
  defaultAdvanceMinutes: integer("default_advance_minutes").notNull().default(0),
  defaultSnooze: text("default_snooze", {
    enum: ["hour", "tonight", "tomorrowMorning", "tomorrow"],
  })
    .notNull()
    .default("hour"),
  updatedAt: integer("updated_at").notNull().default(0),
  /* JSON array of category names in the user's drag order; empty =
     default order (presets then customs). Unknown names append. */
  categoryOrder: text("category_order").notNull().default(""),
  /* Last year whose cross-year tip card was shown/dismissed; the tip
     shows once when the calendar year moves past this. */
  lastYearTipYear: integer("last_year_tip_year").notNull().default(0),
});

export const emailLog = sqliteTable("email_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerKey: text("owner_key").notNull().default("owner"),
  kind: text("kind", { enum: ["test", "due", "advance", "overdue", "daily"] }).notNull(),
  itemId: integer("item_id"),
  subject: text("subject").notNull(),
  status: text("status", { enum: ["pending", "sent", "failed"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at").notNull(),
  sentAt: integer("sent_at"),
});
