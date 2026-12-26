import {
  memo, useCallback, useEffect, useMemo, useRef, useState,
  type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
  type RefObject, type TouchEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createPortal, flushSync } from "react-dom";
import { SafeAreaTopScrim, useSpaceViewer } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();
type Item = ApiResponse<typeof api, "listItems">["items"][number];
type Settings = ApiResponse<typeof api, "getSettings">["settings"];
type EmailLog = ApiResponse<typeof api, "getEmailLog">["logs"][number];
type Category = ApiResponse<typeof api, "listItems">["categories"][number];
/* The page below the sky is three time sections, all visible at once:
   今天 / 近期 (the next 7 calendar days) / 以后 (further out, someday,
   or undated). Items move forward on their own as their day approaches. */
type Section = "today" | "recent" | "later" | "done";
type Pool = "today" | "inbox" | "someday";
type ManualPool = "today" | "recent" | "later" | "undated";


/* ---------- Asia/Shanghai time helpers (UTC+8, no DST) ---------- */
const OFF = 8 * 3600_000;
const DAY = 24 * 3600_000;
function sh(ms: number) {
  const d = new Date(ms + OFF);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay(),
  };
}
function startOfDay(ms: number) {
  const p = sh(ms);
  return Date.UTC(p.y, p.mo, p.d) - OFF;
}
const pad = (n: number) => String(n).padStart(2, "0");
const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/* No clock times anywhere: only 今天/近期/以后 plus the date. */
function fmtSched(ms: number, now: number): string {
  const p = sh(ms);
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff >= 2 && diff <= 7) return `${diff}天后`;
  if (diff === -1) return "昨天";
  if (diff <= -2 && diff >= -7) return `${-diff}天前`;
  if (p.y !== sh(now).y) return `${p.y}年${p.mo + 1}月${p.d}日`;
  return `${p.mo + 1}月${p.d}日 ${WEEK[p.dow] ?? ""}`;
}
/** Short right-aligned row date: 今天 / 明天 / 12月28日 / 2027年1月1日 */
function fmtRowTime(ms: number, now: number): string {
  const p = sh(ms);
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff >= 2 && diff <= 7) return `${diff}天后`;
  if (diff === -1) return "昨天";
  if (diff <= -2 && diff >= -7) return `${-diff}天前`;
  if (p.y !== sh(now).y) return `${p.y}年${p.mo + 1}月${p.d}日`;
  return `${p.mo + 1}月${p.d}日`;
}
function relLabel(ms: number, now: number): string {
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff > 1) return `${diff}天后`;
  return `已逾期 ${-diff} 天`;
}
/* 未定事项的时间分工 (用户 定版，2026-12-26 反转): 星空标签与
   首页列表胶囊看「放了几天」（超过 7 天变色提醒防沉底）; 待办
   列表胶囊与点开的详情卡 / 操作卡看带年的具体日期
   「2026年12月25日」，不带「记」字。
   今天刚记下的未定事项显示「刚记下」，不用「今天」——以后段里
   写「今天」会和今天段混淆（有日期的今天事项仍显示「今天」）。 */
function ageDaysOf(createdAt: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(createdAt)) / DAY);
}
function undatedAgeLabel(createdAt: number, now: number): string {
  const days = ageDaysOf(createdAt, now);
  return days <= 0 ? "刚记下" : `放了 ${days} 天`;
}
function undatedStale(createdAt: number, now: number): boolean {
  return ageDaysOf(createdAt, now) > 7;
}
/* Detail / action card: recorded date, always with the year, no 记. */
function recordedLabel(createdAt: number): string {
  const p = sh(createdAt);
  return `${p.y}年${p.mo + 1}月${p.d}日`;
}
/* 待办 list capsule for undated items: concrete date with year, no 记. */
function recordedShortLabel(createdAt: number): string {
  const p = sh(createdAt);
  return `${p.y}年${p.mo + 1}月${p.d}日`;
}
/* Home list capsule for undated items: how long it has been sitting. */
function parkedLabel(createdAt: number, now: number): string {
  const days = ageDaysOf(createdAt, now);
  return days <= 0 ? "刚记下" : `放了${days}天`;
}
function isTodayDerived(it: Item, now: number): boolean {
  if (it.status !== "open" || it.pool === "someday") return false;
  if (it.scheduledAt !== null) return it.scheduledAt <= startOfDay(now) + DAY - 1;
  return it.pool === "today";
}
/** End of the 近期 window: tomorrow plus the following 6 calendar days. */
function recentEnd(now: number): number {
  return startOfDay(now) + 8 * DAY - 1;
}
function sectionOf(it: Item, now: number): Section {
  if (it.status === "done") return "done";
  if (isTodayDerived(it, now)) return "today";
  if (
    it.pool !== "someday" &&
    it.scheduledAt !== null &&
    it.scheduledAt > startOfDay(now) + DAY - 1 &&
    it.scheduledAt <= recentEnd(now)
  ) {
    return "recent";
  }
  return "later";
}
type Kind = "today" | "recent" | "later";
/* Which sky zone a star lives in: 今天 left, 近期 middle, 以后 right.
   Done stars keep the zone their date belongs to (dim, unlabeled). */
function zoneKindOf(it: Item, now: number): Kind {
  const s = sectionOf(it, now);
  if (s !== "done") return s;
  if (it.pool === "someday" || it.scheduledAt === null)
    return it.pool === "today" && it.scheduledAt === null ? "today" : "later";
  const diff = Math.round((startOfDay(it.scheduledAt) - startOfDay(now)) / DAY);
  return diff <= 0 ? "today" : diff <= 7 ? "recent" : "later";
}
function sectionLabel(it: Item, now: number): string {
  const s = sectionOf(it, now);
  if (s === "done") return "已完成";
  if (s === "today") return "今天";
  if (s === "recent") return "近期";
  return it.pool === "someday" ? "以后想做" : "以后";
}
/** Calendar days from today to the scheduled day (明天 = 1). */
function dayDiff(ms: number, now: number): number {
  return Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
}
/** 近期 row date: 明天 / 后天 / 周三 12月30日 */
function fmtRecentTime(ms: number, now: number): string {
  const p = sh(ms);
  const diff = dayDiff(ms, now);
  if (diff === 1) return "明天";
  if (diff >= 2 && diff <= 7) return `${diff}天后`;
  return `${WEEK[p.dow] ?? ""} ${p.mo + 1}月${p.d}日`;
}
/* Reminder meta shown on rows and star labels: repeat only. */
/** Compact overdue badge, day granularity only. */
function overdueBadge(ms: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  return days <= 0 ? "已逾期" : `已逾期${days}天`;
}
function repeatLabel(repeat: Item["repeat"]): string {
  return repeat === "daily" ? "每天" : repeat === "weekly" ? "每周" : repeat === "monthly" ? "每月" : "";
}
function reminderMeta(it: Item): string {
  return repeatLabel(it.repeat);
}

/* ---------- categories （待办页的分类视角；首页仍是时间视角） ----------
   Presets mirror the server; custom categories come from listItems.
   The client guess only pre-selects the picker — the server guesses
   authoritatively when no category is picked. Keep keywords in sync
   with server/src/actions.ts. */
const PRESET_CATEGORIES: Category[] = [
  { id: "preset:生活", name: "生活", color: "#F08A4B", custom: false },
  { id: "preset:工作", name: "工作", color: "#2B6BFF", custom: false },
  { id: "preset:地点", name: "地点", color: "#0E9594", custom: false },
  { id: "preset:学习", name: "学习", color: "#6D5DF6", custom: false },
  { id: "preset:健康", name: "健康", color: "#1E9E6A", custom: false },
  { id: "preset:财务", name: "财务", color: "#C9932B", custom: false },
  { id: "preset:其他", name: "其他", color: "#8A93A3", custom: false },
];
const CATEGORY_KEYWORDS: Array<[string, string[]]> = [
  /* 地点 first: a place name wins over work/life words, so a bare
     「贵州」 (or 去北京开会) lands in 地点， not 其他/工作. */
  ["地点", [
    "北京", "天津", "上海", "重庆", "河北", "山西", "辽宁", "吉林", "黑龙江", "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南", "广东", "海南", "四川", "贵州", "云南", "陕西", "甘肃", "青海", "台湾", "内蒙古", "广西", "西藏", "宁夏", "新疆", "香港", "澳门",
    "广州", "深圳", "杭州", "成都", "西安", "南京", "武汉", "长沙", "青岛", "厦门", "三亚", "哈尔滨", "贵阳", "昆明", "大理", "丽江", "苏州", "无锡", "宁波", "福州", "济南", "郑州", "合肥", "石家庄", "太原", "沈阳", "大连", "长春", "南昌", "南宁", "海口", "兰州", "银川", "西宁", "呼和浩特", "乌鲁木齐", "拉萨", "珠海", "东莞", "佛山", "桂林", "张家界", "黄山", "九寨沟", "西双版纳", "香格里拉", "敦煌", "漠河", "长白山", "鼓浪屿", "西湖", "泰山", "华山", "峨眉山", "武夷山", "婺源", "凤凰古城", "乌镇", "西塘", "平遥", "开封", "洛阳",
    "日本", "东京", "大阪", "京都", "韩国", "首尔", "泰国", "曼谷", "清迈", "普吉", "新加坡", "马来西亚", "吉隆坡", "越南", "美国", "纽约", "洛杉矶", "旧金山", "英国", "伦敦", "法国", "巴黎", "德国", "意大利", "西班牙", "澳大利亚", "悉尼", "新西兰", "加拿大", "瑞士", "冰岛", "迪拜", "巴厘岛", "马尔代夫",
    "旅行", "旅游", "出差", "机票", "酒店", "民宿", "高铁", "机场", "车站", "火车票", "动车票", "航班", "订票", "景点", "景区", "签证", "护照", "行李", "自驾", "出行", "返程", "去玩", "游玩", "度假",
  ]],
  ["健康", ["洗脚", "吃药", "买药", "药", "游泳", "运动", "跑步", "健身", "医院", "看病", "体检", "牙医", "睡觉", "喝水", "疫苗", "按摩", "拉伸", "瑜伽", "体重", "血压", "血糖", "泡脚", "散步"]],
  ["工作", ["交报告", "报告", "开会", "会议", "客户", "项目", "汇报", "PPT", "ppt", "邮件", "合同", "面试", "述职", "需求", "上线", "发布", "工单", "老板", "同事", "方案", "加班"]],
  ["学习", ["研究", "学习", "看书", "阅读", "课程", "考试", "单词", "英语", "教程", "笔记", "复习", "作业", "论文", "读书", "练字", "背单词"]],
  ["生活", ["买菜", "打扫", "洗衣", "做饭", "快递", "取件", "搬家", "修理", "倒垃圾", "超市", "菜市场", "理发"]],
  ["财务", ["缴费", "账单", "还款", "信用卡", "房租", "水电", "保险", "基金", "股票", "理财", "报销", "发票", "贷款", "存款", "工资", "交税", "买"]],
];
function guessCategory(text: string): string {
  for (const [name, keywords] of CATEGORY_KEYWORDS) {
    if (keywords.some((k) => text.includes(k))) return name;
  }
  return "其他";
}
function categoryOf(categories: Category[], name: string): Category {
  return (
    categories.find((c) => c.name === name) ??
    PRESET_CATEGORIES.find((c) => c.name === name) ?? { id: `custom:${name}`, name, color: "#8A93A3", custom: true }
  );
}
const CUSTOM_COLORS = ["#E5484D", "#F08A4B", "#C9932B", "#1E9E6A", "#0E9594", "#2B6BFF", "#6D5DF6", "#D45D9E"];

/* ---------- thin-line icons (inline SVG, no emoji) ---------- */
const stroke = {
  fill: "none", stroke: "currentColor", strokeWidth: 1.7,
  strokeLinecap: "round", strokeLinejoin: "round",
} as const;
function SearchIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="7" {...stroke} />
      <path d="M16.5 16.5L21 21" {...stroke} />
    </svg>
  );
}
function MicIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" {...stroke} />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" {...stroke} />
    </svg>
  );
}
function PlusIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" {...stroke} />
    </svg>
  );
}
function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" {...stroke} />
    </svg>
  );
}
function ArrowUpIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" {...stroke} strokeWidth={2} />
    </svg>
  );
}
function ChevronIcon({ up }: { up?: boolean }) {
  return (
    <svg
      width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"
      style={{ transform: up ? "rotate(180deg)" : undefined, transition: "transform 0.25s" }}
    >
      <path d="M5.5 9.5L12 16l6.5-6.5" {...stroke} />
    </svg>
  );
}
function ExpandIcon({ compress }: { compress?: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      {compress ? (
        <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" {...stroke} />
      ) : (
        <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" {...stroke} />
      )}
    </svg>
  );
}
function LocateIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" {...stroke} />
      <path d="M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5" {...stroke} />
    </svg>
  );
}
function SwapIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8h13M13.5 4.5L17 8l-3.5 3.5M20 16H7M10.5 12.5L7 16l3.5 3.5" {...stroke} />
    </svg>
  );
}
function StarIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 3.6l2.5 5.2 5.7.7-4.2 4 1.1 5.6L12 16.4l-5.1 2.7L8 13.5l-4.2-4 5.7-.7z"
        fill="var(--gold)" stroke="var(--gold)" strokeWidth="1.4" strokeLinejoin="round"
      />
    </svg>
  );
}
function HomeIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5" {...stroke} strokeWidth={1.5} />
    </svg>
  );
}
function ListIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11" {...stroke} strokeWidth={1.5} />
      <circle cx="4.5" cy="6" r="1.3" fill="currentColor" />
      <circle cx="4.5" cy="12" r="1.3" fill="currentColor" />
      <circle cx="4.5" cy="18" r="1.3" fill="currentColor" />
    </svg>
  );
}
function UserIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="8" r="3.6" {...stroke} strokeWidth={1.5} />
      <path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8" {...stroke} strokeWidth={1.5} />
    </svg>
  );
}
/* Trophy for the 回顾 tab and achievement badges: thin line like the
   other bottom-menu icons (~22px in the bar). */
function TrophyIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 4h10v5a5 5 0 0 1-10 0z" {...stroke} strokeWidth={1.5} />
      <path d="M7 5.5H4.5a2.8 2.8 0 0 0 2.9 4M17 5.5h2.5a2.8 2.8 0 0 1-2.9 4" {...stroke} strokeWidth={1.5} />
      <path d="M12 14v3M8.5 20.5h7M10 17h4l.6 3.5H9.4z" {...stroke} strokeWidth={1.5} />
    </svg>
  );
}
function MedalIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="14.5" r="5.5" {...stroke} strokeWidth={1.7} />
      <path d="M12 11.8l.9 1.8 2 .3-1.45 1.4.35 2L12 16.4l-1.8.9.35-2L9.1 13.9l2-.3z" fill="currentColor" stroke="none" />
      <path d="M8.6 9.8L6 3.5h4l2 4.2 2-4.2h4l-2.6 6.3" {...stroke} strokeWidth={1.7} />
    </svg>
  );
}
function FlameIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 3.5c.6 3.2 4.8 5.3 4.8 9.3a4.8 4.8 0 0 1-9.6 0c0-1.9 1-3.3 2.1-4.7.4 1 1 1.7 1.9 2.1C10.7 7.9 11.2 5.6 12 3.5z"
        {...stroke} strokeWidth={1.7}
      />
    </svg>
  );
}
function BoltIcon({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M13 2.8L4.8 13.4h5.4L9 21.2l8.2-10.6h-5.4z" {...stroke} strokeWidth={1.7} />
    </svg>
  );
}
function UndoIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8.5 6L4.5 10l4 4" {...stroke} strokeWidth={1.8} />
      <path d="M4.5 10H15a4.5 4.5 0 0 1 0 9h-3" {...stroke} strokeWidth={1.8} />
    </svg>
  );
}
function BellIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15zM10 21a2.2 2.2 0 0 0 4 0" {...stroke} strokeWidth={1.9} />
    </svg>
  );
}
function MailIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <rect x="3" y="5.5" width="18" height="13" rx="2.5" {...stroke} strokeWidth={1.8} />
      <path d="M4 7.5l8 6 8-6" {...stroke} strokeWidth={1.8} />
    </svg>
  );
}
function ClockIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <circle cx="12" cy="12" r="8.5" {...stroke} strokeWidth={1.8} />
      <path d="M12 7.5V12l3 2" {...stroke} strokeWidth={1.8} />
    </svg>
  );
}
function SunriseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path d="M6.5 17a5.5 5.5 0 0 1 11 0" {...stroke} strokeWidth={1.8} />
      <path d="M12 5V2.8M4.6 8.6L3 7M19.4 8.6L21 7M3 20.5h18" {...stroke} strokeWidth={1.8} />
    </svg>
  );
}
function MoonIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" {...stroke} strokeWidth={1.8} />
    </svg>
  );
}
function CategoryIcon({ name, size = 16 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    生活: (<><path d="M4 11l8-7 8 7" {...stroke} /><path d="M6 9.5V20h12V9.5" {...stroke} /><path d="M10 20v-5h4v5" {...stroke} /></>),
    工作: (<><rect x="3" y="7.5" width="18" height="12" rx="2.5" {...stroke} /><path d="M9 7.5V6a3 3 0 0 1 3-3v0a3 3 0 0 1 3 3v1.5" {...stroke} /><path d="M3 13h18" {...stroke} /></>),
    学习: (<><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" {...stroke} /><path d="M5 18V4.5" {...stroke} /><path d="M9 7.5h6" {...stroke} /></>),
    健康: (<path d="M12 20s-7-4.6-9.3-9A5.4 5.4 0 0 1 12 6.2 5.4 5.4 0 0 1 21.3 11C19 15.4 12 20 12 20z" {...stroke} />),
    财务: (<><rect x="3" y="6" width="18" height="13" rx="2.5" {...stroke} /><path d="M3 10h18" {...stroke} /><circle cx="16.5" cy="14.5" r="1" fill="currentColor" /></>),
    地点: (<><path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z" {...stroke} /><circle cx="12" cy="10" r="2.6" {...stroke} /></>),
    其他: (<><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>),
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {paths[name] ?? (
        <><path d="M4 4h7l9 9-7 7-9-9z" {...stroke} /><circle cx="8" cy="8" r="1.3" fill="currentColor" /></>
      )}
    </svg>
  );
}
function TagIcon({ size = 16 }: { size?: number }) {
  return <CategoryIcon name="__custom" size={size} />;
}

function CheckIcon({ color = "#ffffff", size = 15 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12.5l5 5L20 6.5" fill="none" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
/* Four-point star sparkle for the current item in the star-sky card. */
function Sparkle({ size = 30, color = "#ffffff" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="pointer-events-none">
      <path d="M12 1c.7 6.5 2.2 9.3 11 11-8.8 1.7-10.3 4.5-11 11-.7-6.5-2.2-9.3-11-11C9.8 10.3 11.3 7.5 12 1z" fill={color} opacity="0.95" />
    </svg>
  );
}

/* Deterministic position per item id within its zone: same star, same
   place, every open. Candidates are rejection-sampled against placed
   stars so labels never collide; priority order is the caller's.
   Every label sits to the RIGHT of its star （星左标签右， one direction
   everywhere), so slots keep stars left-of-center to right-of-center
   and the labels fill the rest of the zone width. */
/* Cluster stride in zone units: the fixed center-to-center
   distance between neighbouring 今天/近期/以后 clusters, so
   sliding to the next kind always crosses the same proportion
   of a screen. 用户 kept asking for them closer — 间距还是有点大
   at 1.34, 还远 at 1.2 and again at 1.06 — then 再拉近三分之一，
   so the stride is 1.06 × 2/3 ≈ 0.71: clusters now sit well
   inside one screen of each other and their outer stars share
   the same patch of sky, separated by colour and grouping
   rather than open space. An empty kind still takes no
   cluster — the ones behind it slide up, keeping this stride. */
const ZONE_STRIDE = 0.71;
const zoneUnits = (n: number) => (n - 1) * ZONE_STRIDE + 1;

function starPositions(
  /* Only these fields are read, so a "+N" overflow badge can join the
     placement as a pseudo-star and reserve its own label room. */
  items: Array<Pick<Item, "id" | "title" | "status" | "scheduledAt">>,
  /* 回顾 sky: done items carry labels too, so placement must reserve
     label room for every star, not just open ones. */
  labeledAll = false,
  /* Zoom the label-width model is calibrated at: home opens ~0.55,
     回顾 fits nearer 0.8, so its labels reserve less plane width and
     the gold stars can spread across the zone instead of one column. */
  designZoom = 0.55,
): Map<number, { x: number; y: number; labelLeft: boolean; w: number }> {
  type Rect = { x0: number; x1: number; y0: number; y1: number };
  const placed: Array<{ x: number; y: number }> = [];
  const rects: Rect[] = [];
  const out = new Map<
    number,
    { x: number; y: number; labelLeft: boolean; w: number }
  >();
  const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  /* Constellation slots alternate left/right across the whole zone
     width and stagger down its height, so a cluster spreads
     horizontally as a constellation — never a column down the
     middle. The slot is a soft preference; collision penalties win. */
  const SLOTS: Array<[number, number]> = labeledAll
    ? [
        [0.1, 0.3], [0.58, 0.24], [0.24, 0.46], [0.64, 0.42],
        [0.12, 0.62], [0.54, 0.64], [0.38, 0.35], [0.66, 0.57],
        [0.2, 0.76], [0.58, 0.77], [0.44, 0.18], [0.08, 0.49],
        [0.62, 0.32], [0.3, 0.56], [0.48, 0.51], [0.16, 0.23],
      ]
    : [
        [0.16, 0.36], [0.6, 0.3], [0.24, 0.54], [0.64, 0.52],
        [0.14, 0.72], [0.52, 0.74], [0.34, 0.42], [0.66, 0.66],
        [0.2, 0.86], [0.56, 0.88], [0.4, 0.24], [0.12, 0.56],
        [0.62, 0.4], [0.3, 0.64], [0.44, 0.56], [0.18, 0.28],
      ];
  let slotIdx = 0;
  for (const it of items) {
    let v = (it.id * 2654435761) % 2147483648;
    const rnd = () => { v = (v * 1103515245 + 12345) % 2147483648; return v / 2147483648; };
    const labeled = labeledAll || it.status === "open";
    /* Label box in SCREEN pixels, converted to plane fractions at
       the design zoom. Labels counter-scale against zoom (font size
       × labelComp ≈ 1/zoom), so on screen a label is ~constant size
       whatever the pinch: title at 14px (CJK ≈14px, latin ≈7.5px,
       capped at the 150px max-width, wrapping past it) + padding,
       date subline under it. Star spacing on screen is plane
       spacing × zoom, so in plane units the label is screenW/zoom
       wide. The old model skipped the /zoom and labels overlapped
       by ~2× at the 0.55 fit zoom （两条长标题事项相邻时）.
       Design zoom 0.55 = the opening fit floor; zone ≈390px wide.
       Y: label screen height /(zoom × planeH); the normal-height
       planes (home ≈742px, 回顾 ≈546px at its 0.7 fit floor) both
       land near 0.085 of plane height for a one-line label, and
       fullscreen's taller plane only gains room. */
    const DESIGN_ZOOM = designZoom;
    const textW = [...it.title].reduce(
      (w, ch) => w + (ch.charCodeAt(0) > 255 ? 14 : ch === " " ? 4 : 7.5),
      0,
    );
    const subW = it.scheduledAt !== null ? 72 : 30;
    const lines = Math.max(1, Math.ceil(textW / 150));
    const labelW = labeled
      ? ((Math.min(162, Math.max(Math.min(textW, 150), subW) + 12)) * 1.08) /
        DESIGN_ZOOM /
        390
      : 0;
    const labelHalfH = labeled
      ? ((lines * 17 + 15) / 32) * 0.0425 + 0.006
      : 0;
    const slot: [number, number] = labeled
      ? (SLOTS[slotIdx++ % SLOTS.length] ?? [0.3, 0.5])
      : [0.1 + rnd() * 0.7, 0.2 + rnd() * 0.64];
    /* Label always right of the star: rect starts just past it. */
    const rectOf = (x: number, y: number): Rect => ({
      x0: x + 0.031,
      x1: x + 0.031 + labelW,
      y0: y - labelHalfH,
      y1: y + labelHalfH,
    });
    let best = { x: slot[0], y: slot[1], labelLeft: false };
    let bestPenalty = Infinity;
    const consider = (x: number, y: number) => {
      const rect = rectOf(x, y);
      /* Slot distance is a soft preference (single digits); any
         label collision, edge spill, or star-under-label costs
         hundreds, so a collision-free spot always wins when one
         exists anywhere in the field. */
      let penalty = Math.hypot(x - slot[0], (y - slot[1]) * 1.4) * 6;
      if (labeled) {
        if (rect.x1 > 0.996) penalty += 400 + (rect.x1 - 0.996) * 2000;
        for (const r of rects) {
          if (overlaps(rect, r)) {
            const area =
              (Math.min(rect.x1, r.x1) - Math.max(rect.x0, r.x0)) *
              (Math.min(rect.y1, r.y1) - Math.max(rect.y0, r.y0));
            penalty += 400 + area * 20000;
          }
        }
      }
      for (const q of placed) {
        const d = Math.hypot((x - q.x) * 0.55, y - q.y);
        if (d < 0.07) penalty += (0.07 - d) * 150;
        if (labeled && q.x > rect.x0 && q.x < rect.x1 && q.y > rect.y0 && q.y < rect.y1)
          penalty += 400;
      }
      for (const r of rects) {
        if (x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1) penalty += 400;
      }
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = { x, y, labelLeft: false };
      }
    };
    consider(slot[0], slot[1]);
    if (bestPenalty > 0.01) {
      // Jitter around the slot, then a deterministic grid over the
      // whole field so a free pocket is never missed by chance.
      for (let k = 0; k < 200; k++) {
        consider(
          Math.min(0.78, Math.max(0.06, slot[0] + (rnd() - 0.5) * 0.6)),
          Math.min(0.9, Math.max(0.14, slot[1] + (rnd() - 0.5) * 0.44)),
        );
      }
      for (let gx = 0.06; gx <= 0.781; gx += 0.02) {
        for (let gy = 0.14; gy <= 0.901; gy += 0.015) consider(gx, gy);
      }
    }
    placed.push(best);
    if (labeled) rects.push(rectOf(best.x, best.y));
    /* w = visual width right of the star (gap + label), so callers
       can center the whole cluster, labels included. */
    out.set(it.id, { ...best, w: labeled ? 0.031 + labelW : 0 });
  }
  return out;
}

const PLACEHOLDERS = ["记下来，别忘了…", "明天提醒我…", "以后想学…", "今天别忘了…"];
const SUGGESTIONS = ["明天提醒我交报告", "每天吃药", "以后想学游泳"];

/* ---------- browser speech recognition (real, or say it can't) ---------- */
type SpeechRec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
function speechCtor(): (new () => SpeechRec) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRec;
    webkitSpeechRecognition?: new () => SpeechRec;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/* Shared minute clock for countdown text only. One interval for the
   whole page; subscribers (rows, summary, banner) re-render their own
   text each minute — App and the star sky never tick. */
const minuteListeners = new Set<(n: number) => void>();
let minuteTimer: number | null = null;
let minuteValue = Math.floor(Date.now() / 60_000) * 60_000;
function useMinuteNow(): number {
  const [n, setN] = useState(minuteValue);
  useEffect(() => {
    minuteListeners.add(setN);
    if (minuteTimer === null) {
      minuteTimer = window.setInterval(() => {
        const next = Math.floor(Date.now() / 60_000) * 60_000;
        if (next !== minuteValue) {
          minuteValue = next;
          minuteListeners.forEach((fn) => fn(next));
        }
      }, 15_000);
    }
    return () => {
      minuteListeners.delete(setN);
      if (minuteListeners.size === 0 && minuteTimer !== null) {
        window.clearInterval(minuteTimer);
        minuteTimer = null;
      }
    };
  }, []);
  return n;
}

/* Rotating capture-bar hint, isolated: its 4.5s rotation re-renders
   only this span, never the page or the star sky. */
function RotatingPlaceholder() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setIdx((i) => (i + 1) % PLACEHOLDERS.length), 4500);
    return () => clearInterval(t);
  }, []);
  return (
    <span key={idx} className="placeholder-fade inline-block">
      {PLACEHOLDERS[idx]}
    </span>
  );
}

/* Due-reminder banner; its relative-time text ticks by the minute
   inside the banner only. */
/* Category picker: icon+color chips, used in manual capture and the
   edit card. Selected chip takes the category's own tint. */
function CategoryPicker({
  categories,
  value,
  onChange,
}: {
  categories: Category[];
  value: string;
  onChange: (name: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="选择分类">
      {categories.map((c) => {
        const selected = value === c.name;
        return (
          <button
            key={c.id}
            type="button"
            aria-label={`分类：${c.name}`}
            aria-pressed={selected}
            onClick={() => onChange(c.name)}
            className="flex h-[38px] items-center gap-1.5 rounded-full px-3.5 text-[13.5px] transition-all active:scale-[0.97]"
            style={
              selected
                ? { background: `${c.color}14`, color: c.color, fontWeight: 600, boxShadow: `inset 0 0 0 1px ${c.color}55` }
                : { background: "#FFFFFF", color: "#3A4353", boxShadow: "inset 0 0 0 1px #E9EDF3" }
            }
          >
            <CategoryIcon name={c.name} size={14} />
            {c.name}
          </button>
        );
      })}
    </div>
  );
}

function DueBanner({
  item,
  belowHeader,
  onComplete,
  onSnooze,
  onDismiss,
}: {
  item: Item;
  /* On 首页 the sky header （今天/日期/搜索/扩大） sits at the top: the
     banner floats below it over empty sky instead of covering it. */
  belowHeader: boolean;
  onComplete: () => void;
  onSnooze: () => void;
  onDismiss: () => void;
}) {
  const now = useMinuteNow();
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 z-40"
      style={belowHeader ? { paddingTop: "calc(env(safe-area-inset-top, 0px) + 84px)" } : undefined}
    >
      <div className={`mx-auto w-full max-w-[560px] px-3 ${belowHeader ? "" : "pt-safe"}`}>
        <div
          role="alert"
          aria-label={`别忘了：${item.title}`}
          className="sheet-up pointer-events-auto mt-2 flex items-center gap-2 rounded-[20px] bg-[#161A22]/92 px-4 py-3 shadow-[0_12px_36px_rgba(22,26,34,0.35)] backdrop-blur-xl"
        >
          <span className="text-[#F0C75E]">
            <BellIcon size={18} />
          </span>
          <p className="min-w-0 flex-1 truncate text-[15px] leading-snug text-white">
            <span className="font-semibold">别忘了：{item.title}</span>
            {item.scheduledAt !== null && (
              <span className="mono ml-2 text-[13px] text-white/65">
                {relLabel(item.scheduledAt, now)}
                {reminderMeta(item) ? ` · ${reminderMeta(item)}` : ""}
              </span>
            )}
          </p>
          <button
            type="button"
            aria-label={`完成：${item.title}`}
            onClick={onComplete}
            className="min-h-10 shrink-0 rounded-full bg-[#2B6BFF] px-3.5 text-sm font-medium text-white active:opacity-85"
          >
            完成
          </button>
          <button
            type="button"
            aria-label={`延后到明天：${item.title}`}
            onClick={onSnooze}
            className="min-h-10 shrink-0 rounded-full bg-white/15 px-3.5 text-sm text-white active:opacity-80"
          >
            延后明天
          </button>
          <button
            type="button"
            aria-label="知道了，先收起提醒"
            onClick={onDismiss}
            className="flex h-10 w-8 shrink-0 items-center justify-center text-white/60 active:opacity-70"
          >
            <CloseIcon size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

type Tab = "home" | "todos" | "review" | "me";

export function App() {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<Tab>("home");
  const [todosDoneOpen, setTodosDoneOpen] = useState(false);
  const scrollPos = useRef<Record<Tab, number>>({ home: 0, todos: 0, review: 0, me: 0 });
  const switchTab = (next: Tab) => {
    if (next === tab) return;
    scrollPos.current[tab] = window.scrollY;
    setTab(next);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => window.scrollTo(0, scrollPos.current[next])),
    );
  };
  /* Accordion below the sky: at most one of 今天/近期/以后 is expanded
     (today by default); tapping the expanded section's header folds
     it away (all three may be folded, null). Only a header tap (or
     landing a new/edited/searched item) changes this — sliding or
     zooming the sky never expands the sections below (用户). */
  const [expandedSection, setExpandedSection] = useState<Kind | null>("today");
  /* The sky's own selected zone: title, lit stars and the fullscreen
     switch bar follow it as the sky slides/zooms or the switch bar
     is tapped, without touching the accordion below. Null = all
     folded from the headers, every zone lit. A header tap expanding
     a section also brings the sky to that zone. */
  const [skyKind, setSkyKind] = useState<Kind | null>("today");
  /* Kind-switch pulse: tapping 今天/近期/以后 (fullscreen switch bar or
     the accordion headers) bumps seq; that kind's icons — sky stars and
     list-row dots — flare once (staggered, ~0.9s) then settle fixed.
     On first entry (seq 1, all) EVERY event shown on the home page
     plays: all three kinds' stars stagger 今天→近期→以后, the visible
     list rows and section-header dots in sync, done within ~1.2s.
     Entering the fullscreen sky bumps seq for all kinds (visible
     stars only, judged after the expand transition settles).
     Nothing bumps it on foreground return, so coming back never
     replays (no refresh feel). */
  const [kindPulse, setKindPulse] = useState<{
    kind: "today" | "recent" | "later";
    seq: number;
    all: boolean;
  }>({ kind: "today", seq: 1, all: true });
  /* Coming back to 首页： the current sheet's visible stars (and the
     list icons) flare once, then settle — same entry pulse. */
  const prevTabRef = useRef<Tab>("home");
  useEffect(() => {
    const prev = prevTabRef.current;
    prevTabRef.current = tab;
    if (tab === "home" && prev !== "home") {
      setKindPulse((p) => ({ kind: skyKind ?? "today", seq: p.seq + 1, all: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  /* Sky fullscreen (reported by StarCard): while expanded, the floating
     capture bar hides so browsing is unobstructed and the switch bar
     sits at the bottom safe area; collapsing brings the bar back. */
  const [skyExpanded, setSkyExpanded] = useState(false);
  const [reviewSkyExpanded, setReviewSkyExpanded] = useState(false);
  const [notice, setNotice] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [menuItemId, setMenuItemId] = useState<number | null>(null);
  /* Star tap detail card: seq bumps per tap so re-tapping the same
     star flashes and re-centers it again. */
  const [starDetail, setStarDetail] = useState<{ id: number; seq: number } | null>(null);
  const onStarDetail = useCallback(
    (id: number) => setStarDetail((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 })),
    [],
  );
  const closeStarDetail = useCallback(() => setStarDetail(null), []);
  const [editItemId, setEditItemId] = useState<number | null>(null);
  /* Reminder banner: once per item per day （一天提醒一次即可）.
     The moment a banner shows it is marked server-side
     (bannerRemindedAt = today), so closing it, completing/snoozing,
     switching tabs, or reopening the page never re-pops it that day;
     tomorrow it may remind again if still open. `bannerSeenToday`
     (key: itemId:startOfDay) is the in-session guard covering the gap
     before the server record refetches; `activeBanner` pins the one
     banner on screen so marking it seen doesn't yank it away. */
  const [bannerSeenToday, setBannerSeenToday] = useState<Set<string>>(new Set());
  const [activeBanner, setActiveBanner] = useState<{ id: number; day: number } | null>(null);
  /* Delete always goes through a confirmation card first (left-swipe
     delete button and the 操作卡 alike); nothing deletes directly. */
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [focusItemId, setFocusItemId] = useState<number | null>(null);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [flashDoneId, setFlashDoneId] = useState<number | null>(null);
  const flashComplete = useCallback((id: number) => {
    setFlashDoneId(id);
    window.setTimeout(() => setFlashDoneId((f) => (f === id ? null : f)), 1500);
  }, []);

  /* capture sheet state */
  const [sheetOpen, setSheetOpen] = useState(false);
  /* Click shield armed when the capture sheet is dismissed by tapping
     blank: the sheet unmounts on pointerdown (see CaptureSheet), so
     the tap's trailing click would otherwise fall through to whatever
     is under the finger (sky blank = fullscreen, a list row, a tab).
     The shield swallows that one click, then disarms. */
  const [dismissShield, setDismissShield] = useState(false);
  const shieldTimer = useRef<number | null>(null);
  const [capture, setCapture] = useState("");
  const [manual, setManual] = useState(false);
  const [manualPool, setManualPool] = useState<ManualPool>("today");
  const [manualTime, setManualTime] = useState("");
  /* Picked category for the capture sheet; null = guess from the text.
     Set when recording from a selected category on the 待办 page. */
  const [captureCategory, setCaptureCategory] = useState<string | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  const [listening, setListening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /* Synchronous twin of `submitting`: state updates land on the next
     render, so two submit fires in the same tick (Enter keydown +
     form submit, a synthesized second click) both saw
     submitting=false and each created an item — 用户 tapped once and
     got two identical records. The ref flips immediately. */
  const submittingRef = useRef(false);
  const captureRef = useRef<HTMLTextAreaElement>(null);
  /* Whether opening the capture sheet should also raise the keyboard.
     Set by openSheet per entry point (capsule tap yes, voice no). */
  const wantKeyboardRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<SpeechRec | null>(null);
  const noticeTimer = useRef<number | null>(null);

  /* App-level `now` is material time only (see the signature effect
     below): it changes when an item crosses into overdue / due / a new
     section / a new day — never just because a minute passed. Minute
     countdown text ticks inside its own components via useMinuteNow. */
  /* Fallback focus only (e.g. the sheet reopens after a failed save).
     The keyboard itself is raised synchronously inside openSheet's
     click handler — iOS ignores focus() outside the user gesture, so
     a delayed focus here would leave the card up with no keyboard. */
  useEffect(() => {
    if (sheetOpen && wantKeyboardRef.current) {
      captureRef.current?.focus({ preventScroll: true });
    }
  }, [sheetOpen]);
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3600);
  };

  /* Data loads on open, after actions (invalidate), and on returning to
     the foreground — never on a polling interval. A short staleTime
     absorbs focus-event bursts in the webview so they can't refetch
     (and repaint) the page over and over. */
  const query = useQuery({
    queryKey: ["items"],
    queryFn: () => api.listItems({}),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: false,
  });
  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  /* One entry per category id/name — chips and groups key off this
     list, so a duplicated name can never render twice. */
  const categories = useMemo(() => {
    const raw = query.data?.categories ?? PRESET_CATEGORIES;
    const seen = new Set<string>();
    return raw.filter((c) => {
      if (seen.has(c.id) || seen.has(c.name)) return false;
      seen.add(c.id);
      seen.add(c.name);
      return true;
    });
  }, [query.data]);
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({}),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: false,
  });
  const settings = settingsQuery.data?.settings ?? null;
  const emailLogQuery = useQuery({
    queryKey: ["emailLog"],
    queryFn: () => api.getEmailLog({ limit: 10 }),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: false,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["items"] });
  const onErr = (e: unknown) => showNotice(e instanceof Error ? e.message : "操作失败，请重试");

  const act = useMutation({
    mutationFn: async (v: { fn: () => Promise<{ ok: boolean; message: string | null }>; doneMsg?: string }) => ({
      res: await v.fn(),
      doneMsg: v.doneMsg,
    }),
    onSuccess: ({ res, doneMsg }) => {
      if (res.message) showNotice(res.message);
      else if (doneMsg) showNotice(doneMsg);
      invalidate();
    },
    onError: onErr,
  });
  const actMutate = act.mutate;
  const run = useCallback(
    (fn: () => Promise<{ ok: boolean; message: string | null }>, doneMsg?: string) =>
      actMutate({ fn, doneMsg }),
    [actMutate],
  );

  /* ---------- derived lists ---------- */
  const open = items.filter((i) => i.status === "open");
  const todayList = open
    .filter((i) => isTodayDerived(i, now))
    .sort((a, b) => {
      /* 星标置顶： starred pins to the very top of its section. */
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      const aOver = a.scheduledAt !== null && a.scheduledAt < startOfDay(now) ? 0 : 1;
      const bOver = b.scheduledAt !== null && b.scheduledAt < startOfDay(now) ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      if (a.important !== b.important) return a.important ? -1 : 1;
      if (aOver === 0) return (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0);
      const as = a.scheduledAt ?? Number.MAX_SAFE_INTEGER;
      const bs = b.scheduledAt ?? Number.MAX_SAFE_INTEGER;
      if (as !== bs) return as - bs;
      return a.createdAt - b.createdAt;
    });
  const recentList = open
    .filter((i) => sectionOf(i, now) === "recent")
    .sort(
      (a, b) =>
        Number(b.starred) - Number(a.starred) ||
        Number(b.important) - Number(a.important) ||
        (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0) ||
        a.createdAt - b.createdAt,
    );
  const laterList = open
    .filter((i) => sectionOf(i, now) === "later")
    .sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      if (a.important !== b.important) return a.important ? -1 : 1;
      // Dated far-future items first in date order, then undated ones
      // oldest first so nothing quietly sinks to the bottom.
      if (a.scheduledAt !== null && b.scheduledAt !== null) return a.scheduledAt - b.scheduledAt;
      if (a.scheduledAt !== null) return -1;
      if (b.scheduledAt !== null) return 1;
      return a.createdAt - b.createdAt;
    });
  const doneList = items
    .filter((i) => i.status === "done")
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));

  const current = todayList.find((i) => i.isCurrent) ?? todayList.find((i) => i.starred) ?? null;
  const nextItem = current ?? todayList[0] ?? null;

  /* Done today (repeating items completed today count too, even
     though they already rolled to their next round) — only to tell
     "all done" from "nothing today" in the empty text. No ratio is
     shown: headers count pending, 已完成 below counts done. */
  const doneTodayCount = items.filter((i) => {
    const at = i.lastCompletedAt ?? i.completedAt;
    return (
      at !== null &&
      startOfDay(at) === startOfDay(now) &&
      !(i.status === "open" && todayList.some((t) => t.id === i.id))
    );
  }).length;

  /* Due-reminder candidate (page open only): the earliest due item
     whose banner has not shown yet today — neither in this session
     (bannerSeenToday) nor in any earlier session today (the server
     record, bannerRemindedAt). One banner per item per day. */
  const dueReminderCandidate =
    open
      .filter(
        (i) =>
          i.scheduledAt !== null &&
          dayDiff(i.scheduledAt, now) <= 0 &&
          i.scheduledAt > now - 7 * DAY &&
          (i.bannerRemindedAt === null ||
            startOfDay(i.bannerRemindedAt) < startOfDay(now)) &&
          !bannerSeenToday.has(`${i.id}:${startOfDay(now)}`),
      )
      .sort((a, b) => (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0))[0] ?? null;

  /* Material-time ticker: checks every 15s but only updates App state
     when something visible actually changes — an item becomes overdue,
     its reminder trigger arrives, it moves 今天/近期/以后, evening
     starts, or the day rolls over. A resting page therefore does not
     re-render, flash, jump, or repaint the sky. */
  useEffect(() => {
    const signature = (t: number) =>
      [
        startOfDay(t),
        sh(t).h >= 20 ? 1 : 0,
        ...items
          .filter((i) => i.status === "open")
          .map(
            (i) =>
              `${i.id}:${sectionOf(i, t)}:${
                i.scheduledAt !== null && i.scheduledAt < t ? 1 : 0
              }:${
                i.scheduledAt !== null &&
                i.scheduledAt - i.remindAdvanceMinutes * 60_000 <= t
                  ? 1
                  : 0
              }`,
          ),
      ].join("|");
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow((prev) => (signature(t) === signature(prev) ? prev : t));
    }, 15_000);
    return () => window.clearInterval(id);
  }, [items]);

  const searching = searchOpen && search.trim().length > 0;
  const searchResults = useMemo(
    () =>
      searching
        ? items.filter(
            (i) =>
              i.title.toLowerCase().includes(search.trim().toLowerCase()) ||
              i.raw.toLowerCase().includes(search.trim().toLowerCase()) ||
              i.category.includes(search.trim()),
          )
        : [],
    [searching, search, items],
  );

  const searchHitIds = useMemo(
    () => new Set(searchResults.map((i) => i.id)),
    [searchResults],
  );
  const searchHitsIn = (list: Item[]) =>
    searching ? list.filter((i) => searchHitIds.has(i.id)).length : 0;
  /* Home sky is fixed to the current year: a search hit scheduled in
     a future year has no star there, so the banner names its year. */
  const firstSearchFutureYear =
    searching && searchResults[0]?.scheduledAt != null &&
    sh(searchResults[0].scheduledAt).y > sh(now).y
      ? sh(searchResults[0].scheduledAt).y
      : null;

  /* Cross-year tip, once: first open in a new year, if last year left
     unfinished items (carried into this year's sky) or lit stars
     (archived in the 回顾 sky). Server remembers the year shown. */
  const [yearTipDismissed, setYearTipDismissed] = useState(false);
  const thisYear = sh(now).y;
  const pastYearOpenCount = items.filter(
    (i) =>
      i.status === "open" &&
      i.scheduledAt !== null &&
      sh(i.scheduledAt).y < thisYear,
  ).length;
  const lastYearDoneCount = items.filter(
    (i) =>
      i.status === "done" &&
      sh(i.completedAt ?? i.updatedAt).y === thisYear - 1,
  ).length;
  const showYearTip =
    !yearTipDismissed &&
    settings !== null &&
    settings.lastYearTipYear < thisYear &&
    (pastYearOpenCount > 0 || lastYearDoneCount > 0);
  const ackYearTip = () => {
    setYearTipDismissed(true);
    void api
      .updateSettings({ lastYearTipYear: thisYear })
      .then(() => queryClient.invalidateQueries({ queryKey: ["settings"] }))
      .catch(() => {});
  };

  /* Search hit: auto-expand the section it lives in. */
  const firstSearchSection = searching && searchResults[0] ? sectionOf(searchResults[0], now) : null;
  useEffect(() => {
    if (firstSearchSection === "today" || firstSearchSection === "recent" || firstSearchSection === "later") {
      setExpandedSection(firstSearchSection);
      setSkyKind(firstSearchSection);
    }
  }, [firstSearchSection]);

  /* Collapsed accordion bars still remind: nearest item preview. */
  const todayPreview = nextItem
    ? `${nextItem.scheduledAt !== null ? `${fmtRowTime(nextItem.scheduledAt, now)} ` : ""}${nextItem.title}`
    : "";
  const recentPreview = recentList[0]
    ? `${recentList[0].scheduledAt !== null ? `${fmtRecentTime(recentList[0].scheduledAt, now)} ` : ""}${recentList[0].title}`
    : "";
  const laterNearest = laterList[0];
  const laterPreview = laterNearest
    ? `${laterNearest.scheduledAt !== null ? `${fmtRowTime(laterNearest.scheduledAt, now)} ` : ""}${laterNearest.title}`
    : "";

  const focusItem = focusItemId !== null ? items.find((i) => i.id === focusItemId) ?? null : null;
  const menuItem = menuItemId !== null ? items.find((i) => i.id === menuItemId) ?? null : null;
  const starDetailItem =
    starDetail !== null ? items.find((i) => i.id === starDetail.id) ?? null : null;
  const editItem = editItemId !== null ? items.find((i) => i.id === editItemId) ?? null : null;
  const deleteConfirmItem =
    deleteConfirmId !== null ? items.find((i) => i.id === deleteConfirmId) ?? null : null;

  /* Banner state machine. The banner only floats over the non-home
     tabs (home already carries the 今天 section). When a
     candidate first becomes visible it is pinned on screen and marked
     seen for today, server-side and in-session. From then on ANY
     disappearance — close, complete, snooze, switching to 首页，
     opening a sheet/edit/menu, the item being completed elsewhere —
     ends that item's reminder for today; it never re-pops. The next
     due item then gets its own single showing. */
  const bannerVisible =
    tab !== "home" && !sheetOpen && !skyExpanded && !focusItem && !editItem && !menuItem && !starDetailItem;
  const activeBannerItem =
    activeBanner !== null ? open.find((i) => i.id === activeBanner.id) ?? null : null;
  useEffect(() => {
    const today = startOfDay(Date.now());
    if (activeBanner !== null) {
      if (!bannerVisible || !activeBannerItem) {
        setActiveBanner(null);
      } else if (activeBanner.day !== today) {
        /* Left on screen across midnight: this showing counts as
           today's, so dismissing it doesn't instantly re-pop. */
        setActiveBanner({ id: activeBanner.id, day: today });
        setBannerSeenToday((prev) => {
          const next = new Set(prev);
          next.add(`${activeBanner.id}:${today}`);
          return next;
        });
        void api.markBannerReminded({ id: activeBanner.id }).catch(() => {});
      }
      return;
    }
    if (!bannerVisible || !dueReminderCandidate) return;
    const id = dueReminderCandidate.id;
    setActiveBanner({ id, day: today });
    setBannerSeenToday((prev) => {
      const next = new Set(prev);
      next.add(`${id}:${today}`);
      return next;
    });
    void api.markBannerReminded({ id }).catch(() => {});
  }, [activeBanner, activeBannerItem, bannerVisible, dueReminderCandidate, now]);
  const todayP = sh(now);
  const isEvening = todayP.h >= 20;

  /* ---------- capture ---------- */
  const openSheet = (opts?: {
    manualPool?: ManualPool;
    category?: string;
    focus?: boolean;
  }) => {
    /* Tapping the capture capsule must raise the keyboard in the same
       tap: flushSync renders the sheet synchronously inside the click
       handler, then focus() runs still within the user-gesture call
       stack, which is what iOS requires. Voice entry passes
       focus:false (no keyboard while listening); the manual-pool
       entry keeps its old behaviour. */
    const focus = opts?.focus ?? !opts?.manualPool;
    wantKeyboardRef.current = focus;
    flushSync(() => {
      setPlusOpen(false);
      setVoiceNote("");
      setCaptureCategory(opts?.category ?? null);
      if (opts?.manualPool) {
        setManual(true);
        setManualPool(opts.manualPool);
      } else {
        setManual(false);
      }
      setSheetOpen(true);
    });
    if (focus) captureRef.current?.focus({ preventScroll: true });
    else captureRef.current?.blur();
  };
  const closeSheet = useCallback(() => {
    wantKeyboardRef.current = false;
    captureRef.current?.blur();
    setSheetOpen(false);
    setPlusOpen(false);
    recRef.current?.stop();
    setListening(false);
  }, []);
  /* Dismiss by tapping blank outside the capture card. This runs on
     pointerdown, not click: on the real device the first tap outside
     a focused input is consumed just to drop the keyboard and the
     click never reaches the backdrop, so a click-only handler left
     the card and bubbles sitting there with no keyboard (用户).
     flushSync mounts the click shield before the finger lifts, so
     the trailing click lands on the shield instead of the page. */
  const closeSheetFromBackdrop = useCallback(() => {
    flushSync(() => {
      closeSheet();
      setDismissShield(true);
    });
    if (shieldTimer.current) window.clearTimeout(shieldTimer.current);
    /* Fallback only (finger held down, or no pointerup ever arrives):
       the shield normally disarms on the swallowed click, or just
       after pointerup when the system ate the click entirely. */
    shieldTimer.current = window.setTimeout(() => setDismissShield(false), 3000);
  }, [closeSheet]);
  const disarmShield = () => {
    if (shieldTimer.current) window.clearTimeout(shieldTimer.current);
    shieldTimer.current = null;
    setDismissShield(false);
  };
  const disarmShieldSoon = () => {
    if (shieldTimer.current) window.clearTimeout(shieldTimer.current);
    shieldTimer.current = window.setTimeout(() => setDismissShield(false), 90);
  };

  const startVoice = () => {
    const Ctor = speechCtor();
    if (!Ctor) {
      /* No speech recognition here: fall back to typing, keyboard up. */
      openSheet();
      setVoiceNote("这个浏览器不支持语音识别，可以用键盘上的听写，或直接打字。");
      return;
    }
    /* Voice entry: sheet opens without raising the keyboard. Already
       inside the sheet (manual mode / picked category): keep that
       state instead of resetting the form under the user. */
    if (!sheetOpen) openSheet({ focus: false });
    try {
      const rec = new Ctor();
      rec.lang = "zh-CN";
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = (e) => {
        let text = "";
        for (let i = 0; i < e.results.length; i++) {
          text += e.results[i]?.[0]?.transcript ?? "";
        }
        if (text) setCapture(text);
      };
      rec.onerror = (e) => {
        setListening(false);
        setVoiceNote(
          e.error === "not-allowed"
            ? "麦克风没开权限，可以用键盘听写或直接打字。"
            : "没听清，再点一次麦克风，或直接打字。",
        );
      };
      rec.onend = () => setListening(false);
      recRef.current = rec;
      setListening(true);
      setVoiceNote("正在听，说完会自动填进来…");
      rec.start();
    } catch {
      setListening(false);
      setVoiceNote("语音识别没能启动，可以用键盘听写或直接打字。");
    }
  };

  const submitCapture = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = capture.trim();
    if (!text || submittingRef.current) return;
    submittingRef.current = true;
    const wasManual = manual;
    /* Manual choices are the three sections (+未定时间); map them onto the
       stored pools so the item lands in the section the user picked:
       近期 without a time defaults to tomorrow 09:00, 以后 with a time
       keeps the date, 未定时间 stores no date at all. */
    const pickedTime = manual && manualTime ? new Date(`${manualTime}T09:00:00+08:00`).getTime() : null;
    let pool: Pool = "today";
    let sched: number | null = null;
    if (manualPool === "today") {
      pool = "today";
      sched = pickedTime;
    } else if (manualPool === "recent") {
      pool = "inbox";
      sched = pickedTime ?? startOfDay(Date.now()) + DAY + 9 * 3600_000;
    } else if (manualPool === "later") {
      if (pickedTime !== null) {
        pool = "inbox";
        sched = pickedTime;
      } else {
        pool = "someday";
        sched = null;
      }
    } else {
      pool = "inbox";
      sched = null;
    }
    // Clear + close immediately so a double tap can't create duplicates.
    const pickedCategory = captureCategory ?? undefined;
    setSubmitting(true);
    setCapture("");
    setManualTime("");
    setCaptureCategory(null);
    wantKeyboardRef.current = false;
    captureRef.current?.blur();
    setSheetOpen(false);
    setPlusOpen(false);
    try {
      const { item, categoryMethod } = wasManual
        ? await api.addItem({ text, forceInbox: false, pool, scheduledAt: sched, category: pickedCategory })
        : await api.addItem({ text, forceInbox: false, category: pickedCategory });
      setSearchOpen(false);
      setSearch("");
      /* New item: auto-expand the section it landed in. */
      const landed = sectionOf(item, Date.now());
      if (landed === "today" || landed === "recent" || landed === "later") {
        setExpandedSection(landed);
        setSkyKind(landed);
      }
      setHighlightId(item.id);
      window.setTimeout(() => setHighlightId((h) => (h === item.id ? null : h)), 3200);
      const when = item.scheduledAt !== null ? ` · ${fmtSched(item.scheduledAt, Date.now())}` : "";
      const meta = reminderMeta(item);
      const methodLabel =
        categoryMethod === "ai" ? "（AI识别）" : categoryMethod === "keyword" ? "（关键词识别）" : "";
      showNotice(
        `已收进「${sectionLabel(item, Date.now())}」· ${item.category}${methodLabel}${when}${meta ? ` · ${meta}` : ""}`,
      );
      invalidate();
    } catch (err) {
      onErr(err);
      setCapture(text);
      wantKeyboardRef.current = true;
      setSheetOpen(true);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const plusActions = [
    {
      label: "添加到「以后」",
      onClick: () => openSheet({ manualPool: "later" }),
    },
    {
      label: "搜索旧事项",
      onClick: () => {
        setPlusOpen(false);
        closeSheet();
        setSearchOpen(true);
      },
    },
  ];

  const onRowMenu = useCallback((id: number) => setMenuItemId(id), []);
  const onRowEdit = useCallback((id: number) => setEditItemId(id), []);
  const onRowDelete = useCallback((id: number) => setDeleteConfirmId(id), []);
  const rowProps = {
    categories,
    highlightId,
    searching,
    searchHitIds,
    onCompleteFlash: flashComplete,
    onMenu: onRowMenu,
    onEdit: onRowEdit,
    onRequestDelete: onRowDelete,
    run,
  };
  /* Stable sky props so the memoized star plane only repaints when its
     data actually changes — not on every clock tick or keystroke below. */
  /* Sky-side kind selection (slide/zoom zone follow, fullscreen
     switch bar, 回到现在， overflow): moves the sky's title, lit zone
     and pulse only — the accordion below never follows (用户). */
  const onSelectKind = useCallback((kind: Kind) => {
    setSkyKind(kind);
    setKindPulse((p) => ({ kind, seq: p.seq + 1, all: false }));
  }, []);
  /* Accordion header tap — the one place the sections below expand:
     expand that section (and bring the sky to its zone), or fold it
     away when it is already the expanded one (no pulse for folding,
     every zone lit again). */
  const onToggleSection = useCallback(
    (kind: Kind) => {
      if (expandedSection === kind) {
        setExpandedSection(null);
        setSkyKind(null);
      } else {
        setExpandedSection(kind);
        setSkyKind(kind);
        setKindPulse((p) => ({ kind, seq: p.seq + 1, all: false }));
      }
    },
    [expandedSection],
  );
  const fullscreenPulseTimer = useRef<number | null>(null);
  const onSkyExpandedChange = useCallback(
    (expanded: boolean) => {
      setSkyExpanded(expanded);
      if (fullscreenPulseTimer.current !== null) {
        window.clearTimeout(fullscreenPulseTimer.current);
        fullscreenPulseTimer.current = null;
      }
      if (expanded) {
        closeSheet();
        /* Entering fullscreen: EVERY visible event star flares once,
           staggered 今天→近期→以后， then settles — off-view stars
           flare later when panned into view, once per fullscreen
           session (StarCard's pan-reveal ledger).
           The bump waits for the 350ms height transition so the
           visibility snapshot is taken in the fullscreen geometry
           (more sky visible than the 56svh opening). Switching kind
           inside fullscreen still pulses only that kind. */
        fullscreenPulseTimer.current = window.setTimeout(() => {
          fullscreenPulseTimer.current = null;
          setKindPulse((p) => ({ kind: skyKind ?? "today", seq: p.seq + 1, all: true }));
        }, 380);
      }
    },
    [closeSheet, skyKind],
  );
  /* Pulse sequence: the entry pulse (all) covers every kind; a kind
     pulse only plays for the sky's currently selected kind — a stale
     seq from another kind plays nothing. List rows/dots additionally
     gate on their own section matching the pulse kind, so sliding
     the sky never flares the rows of a section it didn't select. */
  const pulseSeq =
    kindPulse.all || kindPulse.kind === skyKind ? kindPulse.seq : 0;
  const pulseAll = kindPulse.all && pulseSeq > 0;
  /* Row stagger: entry pulse caps the last delay at 300ms so rows
     finish with the sky inside ~1.2s; kind switches keep 60ms steps. */
  const rowPulseDelay = (idx: number) => Math.min(idx, pulseAll ? 5 : 8) * 60;
  const skyOverlay = useMemo(
    () => (
      <div className="mx-auto flex h-full w-full max-w-[560px] flex-col px-4">
        <header className="flex items-start justify-between pt-4">
          <div>
            {/* Title follows the sky's selected zone (slide, switch
                bar, or a header tap bringing the sky over) — never
                the accordion's expanded section on its own. */}
            <h1 className="text-[26px] font-bold leading-tight text-white">
              {skyKind === "recent"
                ? "近期"
                : skyKind === "later"
                  ? "以后"
                  : "今天"}
            </h1>
            <p className="mono mt-1 text-[12.5px] tracking-wide text-white/55">
              {todayP.y}年{todayP.mo + 1}月{todayP.d}日 {WEEK[todayP.dow]}
            </p>
          </div>
          <button
            type="button"
            aria-label={searchOpen ? "关闭搜索" : "搜索旧事项"}
            aria-expanded={searchOpen}
            onClick={() => {
              setSearchOpen((v) => !v);
              if (searchOpen) setSearch("");
            }}
            className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-white/15 text-white backdrop-blur-md active:bg-white/25"
          >
            {searchOpen ? <CloseIcon size={18} /> : <SearchIcon />}
          </button>
        </header>
        {searchOpen && (
          <input
            ref={searchRef}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label="搜索旧事项"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜关键词，找以前放进来的事…"
            className="pointer-events-auto mt-3 min-h-12 w-full rounded-full border border-white/15 bg-white/10 px-5 text-base text-white backdrop-blur-md placeholder:text-white/40"
          />
        )}
      </div>
    ),
    [searchOpen, search, todayP.y, todayP.mo, todayP.d, todayP.dow, skyKind],
  );

  return (
    <div className="relative min-h-dvh-safe overflow-x-clip bg-[#F3F5F8] text-[#161A22]">
      <SafeAreaTopScrim backgroundColor="#04081A" />
      {/* Bottom padding clears the floating capture capsule + menu
          stack (102px + safe area) with room to spare, so scrolling
          to the end always reveals the last section header whole. */}
      <main className="relative z-10 mx-auto w-full max-w-[560px] px-4 pb-[calc(196px+var(--twsa-safe-area-inset-bottom,0px))]">
        <div className={tab === "home" ? "" : "hidden"}>
        {/* ---------- star sky fused into the page top; header floats on it ---------- */}
        <StarCard
          items={items}
          now={now}
          searching={searching}
          searchIds={searchHitIds}
          firstSearchId={searchResults[0]?.id ?? null}
          highlightId={highlightId}
          flashDoneId={flashDoneId}
          currentId={current?.id ?? null}
          focusStarId={nextItem?.id ?? null}
          ready={!query.isPending}
          activeKind={skyKind}
          pulseSeq={pulseSeq}
          pulseAll={pulseAll}
          onSelectKind={onSelectKind}
          onExpandedChange={onSkyExpandedChange}
          onStar={onStarDetail}
          detailStar={starDetail}
          onCloseDetail={closeStarDetail}
          overlay={skyOverlay}
        />

        {query.isPending ? (
          <p className="relative z-20 -mt-9 rounded-[22px] bg-white py-14 text-center text-sm text-[#8A93A3] shadow-[0_6px_24px_rgba(22,26,34,0.06)]">正在打开…</p>
        ) : query.isError ? (
          <div className="relative z-20 -mt-9 rounded-[22px] bg-white py-14 text-center shadow-[0_6px_24px_rgba(22,26,34,0.06)]">
            <p className="text-sm text-[#D64545]">没能打开你的事项。</p>
            <button
              type="button"
              onClick={() => query.refetch()}
              className="mt-4 min-h-11 px-6 text-sm font-medium text-[#2B6BFF] active:opacity-70"
            >
              重新打开
            </button>
          </div>
        ) : (
          <>
            {/* ---------- accordion: at most one of 今天/近期/以后 expanded
                 (today by default; tapping its header folds it, all
                 three may fold); folded sections are compact bars
                 with count + nearest-item preview. 今天 floats over
                 the sky fade. ---------- */}
            {showYearTip && !searching && (
              <section
                aria-label={`新的一年提示：去年还有 ${pastYearOpenCount} 件没完成，去年点亮 ${lastYearDoneCount} 颗星`}
                className="sheet-up relative z-20 -mt-9 mb-3 rounded-[22px] bg-white px-4 py-3.5 shadow-[0_10px_28px_rgba(22,26,34,0.1)]"
                style={{ boxShadow: "inset 0 0 0 1px rgba(217,169,63,0.45), 0 10px 28px rgba(22,26,34,0.1)" }}
              >
                <p className="flex items-center gap-1.5 text-[15px] font-semibold text-[#161A22]">
                  <Sparkle size={15} color="#C9932B" />
                  新的一年，<span className="mono">{thisYear}</span> 年星空已点亮
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-[#5B6577]">
                  {pastYearOpenCount > 0 && (
                    <>
                      去年还有 <span className="mono font-medium text-[#161A22]">{pastYearOpenCount}</span> 件没完成，
                      已带到今年星空置顶提醒，不会丢。
                    </>
                  )}
                  {lastYearDoneCount > 0 && (
                    <>
                      去年点亮的 <span className="mono font-medium text-[#161A22]">{lastYearDoneCount}</span> 颗星，
                      收在回顾的 <span className="mono">{thisYear - 1}</span> 年星空里。
                    </>
                  )}
                </p>
                <div className="mt-2.5 flex gap-2">
                  <button
                    type="button"
                    aria-label="去回顾看看去年的星空"
                    onClick={() => {
                      ackYearTip();
                      switchTab("review");
                    }}
                    className="min-h-10 rounded-full bg-[#161A22] px-4 text-sm font-medium text-white active:opacity-80"
                  >
                    去回顾看看
                  </button>
                  <button
                    type="button"
                    aria-label="关闭新的一年提示"
                    onClick={ackYearTip}
                    className="min-h-10 rounded-full bg-[#F3F5F8] px-4 text-sm font-medium text-[#3A4353] active:opacity-70"
                  >
                    知道了
                  </button>
                </div>
              </section>
            )}
            {searching && (
              <p role="status" className="relative z-20 -mt-9 mb-3 px-1 text-sm text-[#5B6577]">
                {searchResults.length > 0 ? (
                  <>
                    找到 <span className="mono">{searchResults.length}</span> 件，
                    {firstSearchFutureYear !== null
                      ? <>第一件在 <span className="mono">{firstSearchFutureYear}</span> 年，下面高亮的就是它</>
                      : "星空里闪烁、下面高亮的就是它"}
                  </>
                ) : (
                  <>没找到带「{search.trim()}」的事，换个词试试。</>
                )}
              </p>
            )}

            <SectionCard
              title="今天"
              subtitle="待完成"
              count={todayList.length}
              searchHits={searchHitsIn(todayList)}
              dot="#2B6BFF"
              dotPulseSeq={pulseAll || kindPulse.kind === "today" ? pulseSeq : 0}
              dotPulseDelay={0}
              preview={todayPreview}
              expanded={expandedSection === "today"}
              onToggle={() => onToggleSection("today")}
              floating={!searching}
              emptyText={
                doneTodayCount > 0
                  ? "今天的都完成了。想到什么，在下面记下来别忘了。"
                  : "今天没有要提醒的事。想到什么，在下面记下来别忘了。"
              }
              footer={
                isEvening && todayList.length > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      run(async () => {
                        const r = await api.rolloverTomorrow({});
                        return { ok: r.ok, message: `已把 ${r.count} 件顺延到明天，今晚先休息。` };
                      })
                    }
                    className="block min-h-11 w-full border-t border-[#F0F3F8] text-center text-sm text-[#8A93A3] active:opacity-70"
                  >
                    晚间收尾：未完成的 {todayList.length} 件顺延到明天
                  </button>
                ) : undefined
              }
            >
              {/* No summary card above the rows: the header count
                  （待完成 N 件） plus the rows themselves are the
                  reminder — a blue 今天别忘了/下一件 card repeated
                  the first row and its buttons (用户). Actions live
                  on the row and its menu only. */}
              {todayList.length > 0 && (
                <ul>
                  {todayList.map((i, idx) => (
                    <ItemRow key={i.id} item={i} section="today" {...rowProps} iconPulseSeq={pulseAll || kindPulse.kind === "today" ? pulseSeq : 0} iconPulseDelay={rowPulseDelay(idx)} />
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard
              title="近期"
              subtitle="未来 7 天"
              count={recentList.length}
              searchHits={searchHitsIn(recentList)}
              dot="#6EA8FF"
              dotPulseSeq={pulseAll || kindPulse.kind === "recent" ? pulseSeq : 0}
              dotPulseDelay={pulseAll ? 140 : 0}
              preview={recentPreview}
              expanded={expandedSection === "recent"}
              onToggle={() => onToggleSection("recent")}
              emptyText="近期没有要提醒的事。"
            >
              {recentList.length > 0 && (
                <ul>
                  {recentList.map((i, idx) => (
                    <ItemRow key={i.id} item={i} section="recent" {...rowProps} iconPulseSeq={pulseAll || kindPulse.kind === "recent" ? pulseSeq : 0} iconPulseDelay={rowPulseDelay(idx)} />
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard
              title="以后"
              subtitle="7天以后 · 未定"
              count={laterList.length}
              searchHits={searchHitsIn(laterList)}
              dot="#D9A93F"
              dotPulseSeq={pulseAll || kindPulse.kind === "later" ? pulseSeq : 0}
              dotPulseDelay={pulseAll ? 280 : 0}
              preview={laterPreview}
              expanded={expandedSection === "later"}
              onToggle={() => onToggleSection("later")}
              emptyText="以后想做的先记这里，别忘了。写一句带「以后 / 想学」的。"
            >
              {laterList.length > 0 && (
                <ul>
                  {laterList.map((i, idx) => (
                    <ItemRow key={i.id} item={i} section="later" {...rowProps} iconPulseSeq={pulseAll || kindPulse.kind === "later" ? pulseSeq : 0} iconPulseDelay={rowPulseDelay(idx)} />
                  ))}
                </ul>
              )}
            </SectionCard>

          </>
        )}
        </div>
        <div className={tab === "todos" ? "" : "hidden"}>
          <TodosPage
            openList={open}
            doneList={doneList}
            categories={categories}
            now={now}
            rowProps={rowProps}
            doneOpen={todosDoneOpen}
            setDoneOpen={setTodosDoneOpen}
            onAdd={(category) => openSheet(category ? { category } : undefined)}
            onAddCategory={async (name, color) => {
              const res = await api.addCategory({ name, color });
              invalidate();
              showNotice(
                res.movedCount > 0
                  ? `已添加分类「${name}」，${res.method === "ai" ? "AI识别" : "关键词识别"}从「其他」迁入 ${res.movedCount} 件`
                  : `已添加分类「${name}」`,
              );
            }}
            onDeleteCategory={(name) =>
              run(() => api.deleteCategory({ name }))
            }
            onReorderCategories={async (names) => {
              await api.reorderCategories({ names });
              invalidate();
            }}
            onError={onErr}
          />
        </div>
        <div className={tab === "review" ? "" : "hidden"}>
          <ReviewPage
            doneList={doneList}
            categories={categories}
            now={now}
            active={tab === "review"}
            onSkyExpandedChange={setReviewSkyExpanded}
            onOpenItem={onRowMenu}
            onRestore={(item) =>
              run(
                () => api.completeItem({ id: item.id, done: false }),
                `已恢复：${item.title}`,
              )
            }
            onGoHome={() => switchTab("home")}
          />
        </div>
        <div className={tab === "me" ? "" : "hidden"}>
          <MePage
            stats={{
              today: todayList.length,
              recent: recentList.length,
              later: laterList.length,
              done: doneList.length,
            }}
            settings={settings}
            logs={emailLogQuery.data?.logs ?? []}
            now={now}
            onUpdate={async (patch) => {
              await api.updateSettings(patch);
              await queryClient.invalidateQueries({ queryKey: ["settings"] });
            }}
            onTestEmail={async () => {
              await api.requestTestEmail({});
              await queryClient.invalidateQueries({ queryKey: ["emailLog"] });
              showNotice("测试邮件已入队，Muse 会尽快发送，状态看发送记录。");
            }}
            onError={onErr}
          />
        </div>
      </main>

      {/* ---------- due reminder banner (page open only; nothing pushes
           when the page is closed — that note stays at the bottom).
           Once per item per day: showing it already recorded today
           server-side, so none of these exits can re-pop it today. ---------- */}
      {activeBannerItem && bannerVisible && (
        <DueBanner
          item={activeBannerItem}
          belowHeader={false}
          onComplete={() => {
            setActiveBanner(null);
            flashComplete(activeBannerItem.id);
            run(
              () => api.completeItem({ id: activeBannerItem.id, done: true }),
              `已完成：${activeBannerItem.title}`,
            );
          }}
          onSnooze={() => {
            setActiveBanner(null);
            run(
              () => api.snoozeItem({ id: activeBannerItem.id, kind: "tomorrow" }),
              `已延后到明天：${activeBannerItem.title}`,
            );
          }}
          onDismiss={() => {
            /* Already marked seen when shown; re-mark as a retry in
               case that call failed, then hide for the rest of today. */
            void api.markBannerReminded({ id: activeBannerItem.id }).catch(() => {});
            setActiveBanner(null);
          }}
        />
      )}

      {/* ---------- toast ---------- */}
      {notice && !sheetOpen && (
        <div
          role="status"
          className="fixed inset-x-0 bottom-36 z-[60] flex justify-center px-6"
          style={{ pointerEvents: "none" }}
        >
          <p className="max-w-full truncate rounded-full bg-[#161A22]/90 px-5 py-2.5 text-sm text-white shadow-[0_8px_28px_rgba(22,26,34,0.28)] backdrop-blur-xl">
            {notice}
          </p>
        </div>
      )}

      {/* ---------- floating capture bar (collapsed); hidden while the
           sky is fullscreen so nothing covers the switch bar ---------- */}
      {!sheetOpen && !focusItem && !skyExpanded && tab === "home" && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[45]">
          <div className="mx-auto w-full max-w-[560px] px-4 pb-safe">
            {plusOpen && (
              <div className="pointer-events-auto mb-2 ml-auto w-56 overflow-hidden rounded-3xl bg-white py-1 shadow-[0_12px_36px_rgba(22,26,34,0.16)]">
                {plusActions.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    onClick={a.onClick}
                    className="block min-h-12 w-full px-5 text-left text-[15px] text-[#161A22] active:bg-[#F3F5F8]"
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            )}
            <div className="pointer-events-auto mb-[56px] flex h-[46px] items-center gap-1.5 rounded-full border border-[#E7EBF1] bg-white pl-5 pr-1.5 shadow-[0_6px_20px_rgba(22,26,34,0.07)]">
              <button
                type="button"
                aria-label="记下来，别忘了"
                onClick={() => openSheet()}
                className="min-w-0 flex-1 truncate text-left text-sm text-[#A6AEBB]"
              >
                <RotatingPlaceholder />
              </button>
              <button
                type="button"
                aria-label="语音输入"
                onClick={startVoice}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E7EBF1] bg-white text-[#3A4353] active:bg-[#F3F5F8]"
              >
                <MicIcon size={17} />
              </button>
              <button
                type="button"
                aria-label="更多添加方式"
                aria-expanded={plusOpen}
                onClick={() => setPlusOpen((v) => !v)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E7EBF1] bg-white text-[#3A4353] active:bg-[#F3F5F8]"
              >
                <PlusIcon size={17} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- bottom tab bar, per 用户的 reference: four bare
           thin-line icons (~22px) floating on a light-grey frosted fade at
           the bottom, wide spacing, unselected icons have no backing
           at all and only the selected tab sits in a small grey-white
           pill (~72×44px, light shadow) — no white capsule strip,
           container fully transparent. Hidden in sky fullscreen and
           focus mode. Recording lives on the home capture capsule
           and the 待办 title + button. ---------- */}
      {!skyExpanded && !reviewSkyExpanded && !focusItem && (
        <nav aria-label="底部菜单" className="fixed inset-x-0 bottom-0 z-40">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[104px]"
            style={{
              background:
                "linear-gradient(180deg, rgba(236,238,241,0) 0%, rgba(236,238,241,0.62) 28%, rgba(236,238,241,0.93) 58%, rgba(236,238,241,0.97) 100%)",
              backdropFilter: "blur(18px)",
              WebkitBackdropFilter: "blur(18px)",
              maskImage:
                "linear-gradient(180deg, transparent 0%, black 32%)",
              WebkitMaskImage:
                "linear-gradient(180deg, transparent 0%, black 32%)",
            }}
          />
          <div className="relative mx-auto w-full max-w-[560px] px-4 pb-safe">
            <div className="mb-2 flex items-center justify-center gap-1">
              {(
                [
                  { key: "home", label: "首页", icon: <HomeIcon /> },
                  { key: "todos", label: "待办", icon: <ListIcon /> },
                  { key: "review", label: "回顾", icon: <TrophyIcon /> },
                  { key: "me", label: "我的", icon: <UserIcon /> },
                ] as Array<{ key: Tab; label: string; icon: ReactNode }>
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-label={t.label}
                  aria-current={tab === t.key ? "page" : undefined}
                  onClick={() => switchTab(t.key)}
                  className={`flex h-[44px] w-[72px] shrink-0 items-center justify-center rounded-full transition-colors ${
                    tab === t.key
                      ? "bg-[#F5F6F8] text-[#161A22] shadow-[0_3px_12px_rgba(22,26,34,0.12)]"
                      : "text-[#7A828F] active:text-[#3A4353]"
                  }`}
                >
                  {t.icon}
                </button>
              ))}
            </div>
          </div>
        </nav>
      )}

      {/* ---------- capture sheet (expanded) ---------- */}
      {sheetOpen && !skyExpanded && (
        <CaptureSheet
          capture={capture}
          setCapture={setCapture}
          manual={manual}
          setManual={setManual}
          manualPool={manualPool}
          setManualPool={setManualPool}
          manualTime={manualTime}
          setManualTime={setManualTime}
          categories={categories}
          captureCategory={captureCategory}
          setCaptureCategory={setCaptureCategory}
          plusOpen={plusOpen}
          setPlusOpen={setPlusOpen}
          plusActions={plusActions}
          voiceNote={voiceNote}
          listening={listening}
          submitting={submitting}
          captureRef={captureRef}
          onClose={closeSheet}
          onBackdropClose={closeSheetFromBackdrop}
          onVoice={startVoice}
          onSubmit={() => void submitCapture()}
        />
      )}
      {/* Swallows the trailing click of the blank tap that dismissed
          the capture sheet (see closeSheetFromBackdrop); invisible
          and gone as soon as that click lands or the finger lifts. */}
      {dismissShield && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[55]"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            disarmShieldSoon();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            disarmShield();
          }}
        />
      )}

      {/* ---------- per-item menu ---------- */}
      {menuItem && (
        <ItemMenu
          item={menuItem}
          categories={categories}
          now={now}
          run={run}
          onCompleteFlash={flashComplete}
          onEdit={(id) => {
            setMenuItemId(null);
            setEditItemId(id);
          }}
          onRequestDelete={(id) => setDeleteConfirmId(id)}
          onClose={() => setMenuItemId(null)}
        />
      )}

      {/* ---------- star detail card (tap a star) ---------- */}
      {starDetailItem && (
        <StarDetailCard
          key={starDetailItem.id}
          item={starDetailItem}
          categories={categories}
          now={now}
          run={run}
          onCompleteFlash={flashComplete}
          onEdit={(id) => {
            setStarDetail(null);
            setEditItemId(id);
          }}
          onRequestDelete={(id) => {
            setStarDetail(null);
            setDeleteConfirmId(id);
          }}
          onFocus={(id) => {
            setStarDetail(null);
            setFocusItemId(id);
          }}
          onClose={closeStarDetail}
        />
      )}

      {/* ---------- edit reminder card ---------- */}
      {editItem && (
        <EditSheet
          key={editItem.id}
          item={editItem}
          categories={categories}
          now={now}
          onClose={() => setEditItemId(null)}
          onSaved={(saved) => {
            setEditItemId(null);
            const landed = sectionOf(saved, Date.now());
            if (landed === "today" || landed === "recent" || landed === "later") {
              setExpandedSection(landed);
              setSkyKind(landed);
            }
            setHighlightId(saved.id);
            window.setTimeout(
              () => setHighlightId((h) => (h === saved.id ? null : h)),
              3200,
            );
            const meta = reminderMeta(saved);
            showNotice(
              `已保存提醒：${saved.title}${
                saved.scheduledAt !== null ? ` · ${fmtSched(saved.scheduledAt, Date.now())}` : ""
              }${meta ? ` · ${meta}` : ""}`,
            );
            invalidate();
          }}
          onReclassified={invalidate}
          onError={onErr}
        />
      )}

      {/* ---------- delete confirmation: the only path to deletion ---------- */}
      {deleteConfirmItem && (
        <DeleteConfirm
          item={deleteConfirmItem}
          onCancel={() => setDeleteConfirmId(null)}
          onConfirm={() => {
            const target = deleteConfirmItem;
            setDeleteConfirmId(null);
            if (menuItemId === target.id) setMenuItemId(null);
            run(() => api.deleteItem({ id: target.id }), `已删除：${target.title}`);
          }}
        />
      )}

      {focusItem && (
        <FocusOverlay
          item={focusItem}
          onClose={() => setFocusItemId(null)}
          onComplete={() => {
            flashComplete(focusItem.id);
            run(() => api.completeItem({ id: focusItem.id, done: true }), `已完成：${focusItem.title}`);
            setFocusItemId(null);
          }}
          onCapture={async (text) => {
            await api.addItem({ text, forceInbox: true });
            invalidate();
          }}
        />
      )}
    </div>
  );
}

/* ---------- 待办 page: the category view ----------
   首页 answers "别忘了啥" by time （星空 + 今天/近期/以后）; this page
   answers "都是些什么事" by category — chips to filter, groups to
   tidy, search to find. Rows still show their time as a badge, so
   nothing about reminding is lost, but the grouping no longer
   duplicates the home page. */
type RowProps = {
  categories: Category[];
  highlightId: number | null;
  searching: boolean;
  searchHitIds: Set<number>;
  onCompleteFlash: (id: number) => void;
  onMenu: (id: number) => void;
  onEdit: (id: number) => void;
  onRequestDelete: (id: number) => void;
  run: (fn: () => Promise<{ ok: boolean; message: string | null }>, doneMsg?: string) => void;
};
function TodosPage({
  openList,
  doneList,
  categories,
  now,
  rowProps,
  doneOpen,
  setDoneOpen,
  onAdd,
  onAddCategory,
  onDeleteCategory,
  onReorderCategories,
  onError,
}: {
  openList: Item[];
  doneList: Item[];
  categories: Category[];
  now: number;
  rowProps: RowProps;
  doneOpen: boolean;
  setDoneOpen: (v: boolean) => void;
  onAdd: (category?: string) => void;
  onAddCategory: (name: string, color: string) => Promise<void>;
  onDeleteCategory: (name: string) => void;
  onReorderCategories: (names: string[]) => Promise<void>;
  onError: (e: unknown) => void;
}) {
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState<string>("全部");
  const [filter, setFilter] = useState<"all" | "important" | "repeat" | "overdue">("all");
  const [manageOpen, setManageOpen] = useState(false);

  /* Search + secondary filter; category is applied separately so the
     chips can show live counts under the current search/filter. */
  const matches = (i: Item) => {
    if (
      query.trim() &&
      !`${i.title}${i.raw}${i.category}`.toLowerCase().includes(query.trim().toLowerCase())
    )
      return false;
    if (filter === "important") return i.important;
    if (filter === "repeat") return i.repeat !== "none";
    if (filter === "overdue")
      return i.status === "open" && i.scheduledAt !== null && i.scheduledAt < startOfDay(now);
    return true;
  };
  const byTime = (a: Item, b: Item) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (a.important !== b.important) return a.important ? -1 : 1;
    const as = a.scheduledAt ?? Number.MAX_SAFE_INTEGER;
    const bs = b.scheduledAt ?? Number.MAX_SAFE_INTEGER;
    if (as !== bs) return as - bs;
    return a.createdAt - b.createdAt;
  };
  const visibleOpen = openList.filter(matches);
  const countOf = (name: string) => visibleOpen.filter((i) => i.category === name).length;
  /* Items whose category name is not in the list (stale custom) still
     get their own group — otherwise 全部 counts them but no group
     shows them and the counts never add up. */
  const knownNames = new Set(categories.map((c) => c.name));
  const orphanCats = [...new Set(visibleOpen.map((i) => i.category))]
    .filter((n) => !knownNames.has(n))
    .map((n) => categoryOf(categories, n));
  const groups = [...categories, ...orphanCats]
    .filter((c) => catFilter === "全部" || c.name === catFilter)
    .map((c) => ({
      category: c,
      list: visibleOpen.filter((i) => i.category === c.name).sort(byTime),
    }))
    .filter((g) => catFilter !== "全部" || g.list.length > 0);
  const visibleDone = doneList.filter(
    (i) => matches(i) && (catFilter === "全部" || i.category === catFilter),
  );
  /* Filtering auto-expands 已完成， but the header must still be able
     to fold it: an explicit tap wins over the auto-expand. */
  const [doneOverride, setDoneOverride] = useState<boolean | null>(null);
  const doneExpanded = doneOverride ?? (doneOpen || query.trim().length > 0 || filter !== "all");
  const filtering = query.trim().length > 0 || filter !== "all" || catFilter !== "全部";

  const filterDefs = [
    { key: "all", label: "全部状态" },
    { key: "important", label: "重要" },
    { key: "repeat", label: "重复" },
    { key: "overdue", label: "逾期" },
  ] as const;

  return (
    /* Extra bottom room so the last card scrolls clear of the
       floating bottom menu and its frosted fade. */
    <div className="pb-8 pt-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] font-bold leading-tight tracking-wide text-[#161A22]">待办</h1>
          <p className="mono mt-1 text-[12px] tracking-wide text-[#9AA3B2]">
            按分类整理 · 未完成 {openList.length} 件 · 已完成 {doneList.length} 件
          </p>
        </div>
        <button
          type="button"
          aria-label="记一件事"
          onClick={() => onAdd(catFilter !== "全部" ? catFilter : undefined)}
          className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full text-white shadow-[0_6px_16px_rgba(43,107,255,0.32)] active:opacity-85"
          style={{ background: "linear-gradient(150deg,#3D7BFF,#2B6BFF 60%,#1F56D6)" }}
        >
          <PlusIcon size={17} />
        </button>
      </div>

      <div className="relative mt-3.5">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#B6BECB]"
        >
          <SearchIcon size={15} />
        </span>
        <input
          aria-label="搜索待办"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜待办、分类…"
          className="min-h-10 w-full rounded-full bg-white pl-10 pr-4 text-[14px] text-[#161A22] shadow-[0_4px_16px_rgba(22,26,34,0.04)] ring-1 ring-black/[0.03] placeholder:text-[#A6AEBB]"
        />
      </div>

      {/* category chips + status filter: one tight filter block,
          chips primary, status a quieter row right under them */}
      <div
        className="-mx-4 mt-3 flex gap-1.5 overflow-x-auto px-4 pb-0.5"
        role="group"
        aria-label="按分类筛选"
        style={{ scrollbarWidth: "none" }}
      >
        <button
          type="button"
          aria-label="分类：全部"
          aria-pressed={catFilter === "全部"}
          onClick={() => setCatFilter("全部")}
          className={`flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] shadow-[0_3px_10px_rgba(22,26,34,0.04)] transition-colors ${
            catFilter === "全部"
              ? "bg-[#161A22] font-medium text-white"
              : "bg-white text-[#8A93A3] ring-1 ring-black/[0.03] active:text-[#3A4353]"
          }`}
        >
          全部
          <span className={`mono text-xs ${catFilter === "全部" ? "text-white/60" : "text-[#B6BECB]"}`}>
            {visibleOpen.length}
          </span>
        </button>
        {categories.map((c) => {
          const selected = catFilter === c.name;
          return (
            <button
              key={c.id}
              type="button"
              aria-label={`分类：${c.name}，${countOf(c.name)} 件`}
              aria-pressed={selected}
              onClick={() => setCatFilter(selected ? "全部" : c.name)}
              className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] shadow-[0_3px_10px_rgba(22,26,34,0.04)] ring-1 ring-black/[0.03] transition-colors"
              style={
                selected
                  ? { background: c.color, color: "#ffffff", fontWeight: 600 }
                  : { background: "#ffffff", color: "#5B6577" }
              }
            >
              <span style={{ color: selected ? "#ffffff" : c.color }}>
                <CategoryIcon name={c.name} size={14} />
              </span>
              {c.name}
              <span className="mono text-xs" style={{ color: selected ? "rgba(255,255,255,0.65)" : "#B6BECB" }}>
                {countOf(c.name)}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          aria-label="管理分类，新增或删除自定义分类"
          onClick={() => setManageOpen(true)}
          className="flex min-h-8 shrink-0 items-center gap-1 rounded-full border border-dashed border-[#C9D2DF] px-3 text-[12.5px] text-[#8A93A3] active:text-[#3A4353]"
        >
          <PlusIcon size={14} />
          分类
        </button>
      </div>

      {/* secondary filters, stackable with the category */}
      <div className="mt-1.5 flex items-center gap-1" role="group" aria-label="筛选待办">
        {filterDefs.map((f) => (
          <button
            key={f.key}
            type="button"
            aria-label={`筛选：${f.label}`}
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={`min-h-8 rounded-full px-2.5 text-[12.5px] transition-colors ${
              filter === f.key
                ? "bg-[#EAF1FF] font-medium text-[#2B6BFF]"
                : "text-[#8A93A3] active:text-[#3A4353]"
            }`}
          >
            {f.label}
          </button>
        ))}
        {filtering && (
          <button
            type="button"
            aria-label="清除全部筛选"
            onClick={() => {
              setQuery("");
              setCatFilter("全部");
              setFilter("all");
            }}
            className="ml-auto min-h-8 px-2 text-[12.5px] text-[#8A93A3] active:opacity-70"
          >
            清除筛选
          </button>
        )}
      </div>

      {groups.length === 0 ? (
        <section className="mt-3 rounded-[22px] bg-white px-4 py-8 text-center shadow-[0_6px_24px_rgba(22,26,34,0.05)] ring-1 ring-black/[0.03]">
          <p className="text-sm text-[#8A93A3]">
            {filtering ? "没有符合的待办，换个筛选试试。" : "还没有待办，点右上角 + 记一件。"}
          </p>
        </section>
      ) : (
        groups.map(({ category: c, list }) => (
          <section
            key={c.id}
            aria-label={`${c.name}，${list.length} 件`}
            className="mt-3 rounded-[22px] bg-white px-4 pb-1 pt-2.5 shadow-[0_6px_24px_rgba(22,26,34,0.05)] ring-1 ring-black/[0.03]"
          >
            <div className="flex min-h-8 items-center gap-2 px-0.5">
              <span
                aria-hidden="true"
                className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full"
                style={{ background: `${c.color}1A`, color: c.color }}
              >
                <CategoryIcon name={c.name} size={14} />
              </span>
              <span className="text-[15px] font-semibold leading-tight tracking-wide text-[#161A22]">{c.name}</span>
              <span className="mono ml-auto shrink-0 rounded-full bg-[#F3F5F8] px-2 py-0.5 text-[11px] text-[#8A93A3]">
                {list.length} 件
              </span>
            </div>
            {list.length > 0 ? (
              <ul className="mt-0.5">
                {list.map((i) => (
                  <ItemRow key={i.id} item={i} section={sectionOf(i, now)} timeBadge {...rowProps} />
                ))}
              </ul>
            ) : (
              <p className="px-2 py-4 text-center text-sm text-[#8A93A3]">
                「{c.name}」里还没有待办。
              </p>
            )}
          </section>
        ))
      )}

      {/* done, folded at the bottom, same filters apply */}
      <section
        aria-label={`已完成，${visibleDone.length} 件`}
        className="mt-3 rounded-[22px] bg-white px-4 pb-1 shadow-[0_6px_24px_rgba(22,26,34,0.05)] ring-1 ring-black/[0.03]"
      >
        <button
          type="button"
          aria-expanded={doneExpanded}
          aria-label={`已完成，${visibleDone.length} 件，${doneExpanded ? "收起" : "展开"}`}
          onClick={() => {
            setDoneOverride(!doneExpanded);
            setDoneOpen(!doneExpanded);
          }}
          className="flex min-h-11 w-full items-center gap-2 px-0.5 text-left active:opacity-70"
        >
          <span
            aria-hidden="true"
            className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-[#E7F6EF] text-[#1E9E6A]"
          >
            <CheckIcon color="#1E9E6A" size={14} />
          </span>
          <span className="text-[14.5px] text-[#8A93A3]">已完成</span>
          <span className="mono ml-auto shrink-0 rounded-full bg-[#F3F5F8] px-2 py-0.5 text-[11px] text-[#8A93A3]">
            {visibleDone.length} 件
          </span>
          <span aria-hidden="true" className="shrink-0 text-[#B6BECB]">
            <ChevronIcon up={doneExpanded} />
          </span>
        </button>
        {doneExpanded &&
          (visibleDone.length > 0 ? (
            <ul>
              {visibleDone.map((i) => (
                <ItemRow key={i.id} item={i} section="done" timeBadge {...rowProps} />
              ))}
            </ul>
          ) : (
            <p className="px-2 pb-5 pt-1 text-center text-sm text-[#8A93A3]">
              {filtering ? "这个筛选下还没有完成的事。" : "还没有完成的事。做完一件，打个勾。"}
            </p>
          ))}
      </section>

      {manageOpen && (
        <CategoryManageSheet
          categories={categories}
          countOf={(name) => openList.filter((i) => i.category === name).length}
          onAdd={onAddCategory}
          onDelete={(name) => {
            onDeleteCategory(name);
            if (catFilter === name) setCatFilter("全部");
          }}
          onReorder={onReorderCategories}
          onError={onError}
          onClose={() => setManageOpen(false)}
        />
      )}
    </div>
  );
}

/* Manage categories: drag the handle to reorder (presets and customs
   alike; order persists server-side and every surface follows), add a
   custom one (name + colour; 「其他」is auto-scanned for matches),
   delete custom ones (their items fall back to 其他）. */
function CategoryManageSheet({
  categories,
  countOf,
  onAdd,
  onDelete,
  onReorder,
  onError,
  onClose,
}: {
  categories: Category[];
  countOf: (name: string) => number;
  onAdd: (name: string, color: string) => Promise<void>;
  onDelete: (name: string) => void;
  onReorder: (names: string[]) => Promise<void>;
  onError: (e: unknown) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState(CUSTOM_COLORS[0] ?? "#E5484D");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  /* Slot order while dragging; rendered rows stay in base order and
     transform into their slots so neighbours glide instead of jump. */
  const [order, setOrder] = useState<string[]>(() => categories.map((c) => c.name));
  const [drag, setDrag] = useState<{ name: string; dy: number; rowH: number } | null>(null);
  const dragRef = useRef<{
    name: string;
    pointerId: number;
    startY: number;
    startIndex: number;
    rowH: number;
    base: string[];
    order: string[];
  } | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const catKey = categories.map((c) => c.name).join("\u0001");
  useEffect(() => {
    if (!dragRef.current) setOrder(categories.map((c) => c.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catKey]);

  const byName = new Map(categories.map((c) => [c.name, c]));
  const renderNames = drag && dragRef.current ? dragRef.current.base : order;
  const renderCats = renderNames
    .map((n) => byName.get(n))
    .filter((c): c is Category => Boolean(c));

  const saveOrder = (names: string[]) => {
    void onReorder(names).catch((e: unknown) => {
      onError(e);
      setOrder(categories.map((c) => c.name));
    });
  };
  const handlePointerDown = (catName: string) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    const row = rowRefs.current.get(catName);
    const rowH = row?.offsetHeight ?? 53;
    const base = order.filter((n) => byName.has(n));
    dragRef.current = {
      name: catName,
      pointerId: e.pointerId,
      startY: e.clientY,
      startIndex: base.indexOf(catName),
      rowH,
      base,
      order: base,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ name: catName, dy: 0, rowH });
  };
  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const dy = e.clientY - d.startY;
    const target = Math.max(
      0,
      Math.min(d.base.length - 1, d.startIndex + Math.round(dy / d.rowH)),
    );
    if (d.order.indexOf(d.name) !== target) {
      const next = d.order.filter((n) => n !== d.name);
      next.splice(target, 0, d.name);
      d.order = next;
      setOrder(next);
    }
    setDrag({ name: d.name, dy, rowH: d.rowH });
  };
  const handlePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    if (d.order.join("\u0001") !== d.base.join("\u0001")) saveOrder(d.order);
  };
  const handleKeyMove = (catName: string, delta: number) => {
    const idx = order.indexOf(catName);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= order.length) return;
    const next = [...order];
    const [moved] = next.splice(idx, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    setOrder(next);
    saveOrder(next);
  };

  const add = async () => {
    const v = name.trim();
    if (!v) {
      setError("先给分类起个名字。");
      return;
    }
    if (categories.some((c) => c.name === v)) {
      setError(`已有这个分类「${v}」，不用重复添加。`);
      return;
    }
    if (adding) return;
    setAdding(true);
    setError("");
    try {
      await onAdd(v, color);
      setName("");
      onClose();
    } catch (e) {
      onError(e);
      setAdding(false);
    }
  };

  return (
    <BottomSheet title="管理分类" onClose={onClose}>
      <ul className="relative">
        {renderCats.map((c, baseIndex) => {
          const isDragged = drag?.name === c.name;
          const slot = order.indexOf(c.name);
          const shift = drag
            ? isDragged
              ? drag.dy
              : (slot - baseIndex) * drag.rowH
            : 0;
          return (
          <li
            key={c.id}
            ref={(el) => {
              if (el) rowRefs.current.set(c.name, el);
              else rowRefs.current.delete(c.name);
            }}
            className={`flex min-h-[52px] items-center gap-3 border-b border-[#F0F3F8] bg-white py-1.5 last:border-b-0 ${
              isDragged ? "relative z-10 rounded-2xl shadow-[0_10px_28px_rgba(22,26,34,0.16)]" : ""
            }`}
            style={{
              transform: shift ? `translateY(${shift}px)` : undefined,
              transition: drag && !isDragged ? "transform 0.18s ease" : undefined,
            }}
          >
            <span
              aria-hidden="true"
              className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full"
              style={{ background: `${c.color}1F`, color: c.color }}
            >
              <CategoryIcon name={c.name} size={16} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[15px] text-[#161A22]">{c.name}</span>
            <span className="mono shrink-0 text-xs text-[#8A93A3]">{countOf(c.name)} 件</span>
            {c.custom ? (
              confirmDelete === c.name ? (
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`确认删除分类：${c.name}`}
                    onClick={() => {
                      setConfirmDelete(null);
                      onDelete(c.name);
                    }}
                    className="min-h-9 rounded-full bg-[#FDECEC] px-3 text-[13px] font-medium text-[#D64545] active:opacity-80"
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    aria-label="取消删除"
                    onClick={() => setConfirmDelete(null)}
                    className="min-h-9 px-2 text-[13px] text-[#8A93A3] active:opacity-70"
                  >
                    取消
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`删除分类：${c.name}`}
                  onClick={() => setConfirmDelete(c.name)}
                  className="min-h-9 shrink-0 px-2 text-[13px] text-[#D64545] active:opacity-70"
                >
                  删除
                </button>
              )
            ) : (
              <span className="shrink-0 rounded-full bg-[#F3F5F8] px-2 py-0.5 text-[11px] text-[#8A93A3]">
                预设
              </span>
            )}
            <button
              type="button"
              aria-label={`拖动排序：${c.name}`}
              onPointerDown={handlePointerDown(c.name)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  handleKeyMove(c.name, -1);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  handleKeyMove(c.name, 1);
                }
              }}
              className="flex min-h-11 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-[#B6BECB] active:cursor-grabbing"
            >
              <svg width="14" height="20" viewBox="0 0 14 20" aria-hidden="true">
                {[3, 10, 17].map((y) =>
                  [4, 10].map((x) => (
                    <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" fill="currentColor" />
                  )),
                )}
              </svg>
            </button>
          </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs leading-relaxed text-[#8A93A3]">
        按住右侧手柄拖动排序，待办、编辑和回顾都按这个顺序。删除自定义分类，它下面的事项会归到「其他」，不会被删掉。
      </p>

      <p className="mt-4 text-[13px] font-medium text-[#8A93A3]">新增分类</p>
      <div className="mt-2 flex gap-2">
        <input
          {...FIELDS.addCategory.name}
          aria-label="新分类名称"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
          placeholder="比如：孩子、股票、宠物"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#E3E8F0] bg-[#F7F9FC] px-3.5 text-[15px] text-[#161A22]"
        />
        <button
          type="button"
          aria-label="添加分类"
          disabled={adding}
          onClick={() => void add()}
          className="min-h-11 shrink-0 rounded-full bg-[#2B6BFF] px-4 text-sm font-medium text-white active:opacity-85 disabled:opacity-50"
        >
          {adding ? "添加并识别中…" : "添加"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-[13px] text-[#D64545]">
          {error}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2" role="group" aria-label="选择分类颜色">
        <span className="text-[13px] text-[#8A93A3]">颜色</span>
        {CUSTOM_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`颜色 ${c}`}
            aria-pressed={color === c}
            onClick={() => setColor(c)}
            className="flex h-9 w-9 items-center justify-center rounded-full active:opacity-80"
            style={color === c ? { boxShadow: `inset 0 0 0 2px ${c}` } : undefined}
          >
            <span aria-hidden="true" className="h-5 w-5 rounded-full" style={{ background: c }} />
          </button>
        ))}
      </div>
    </BottomSheet>
  );
}

/* ---------- 我的 page: profile card, email reminders, preferences ---------- */
function IconCircle({
  tint,
  color,
  children,
}: {
  tint: string;
  color: string;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full"
      style={{ background: tint, color }}
    >
      {children}
    </span>
  );
}

function Switch({
  label,
  hint,
  icon,
  tint,
  color,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  icon: ReactNode;
  tint: string;
  color: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex min-h-[50px] items-center gap-3 border-b border-[#F0F2F6] py-2.5 last:border-b-0">
      <IconCircle tint={tint} color={color}>
        {icon}
      </IconCircle>
      <div className="min-w-0 flex-1">
        <p className="text-[14.5px] leading-snug text-[#161A22]">{label}</p>
        {hint && <p className="mt-0.5 text-[11.5px] leading-snug text-[#9AA3B2]">{hint}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative h-[26px] w-[44px] shrink-0 rounded-full transition-colors ${
          checked ? "bg-[#101C3E]" : "bg-[#E3E8F0]"
        }`}
      >
        <span
          aria-hidden="true"
          className="absolute top-[2px] h-[22px] w-[22px] rounded-full bg-white shadow-[0_1px_4px_rgba(22,26,34,0.25)] transition-all"
          style={{ left: checked ? 20 : 2 }}
        />
      </button>
    </div>
  );
}

/* ---------- 回顾：已完成事件的成就回顾 ----------
   Every number is computed from the real done items (completion time =
   completedAt, falling back to updatedAt for older rows). Badges unlock
   only when the data actually reaches them; locked ones show honest
   progress. Nothing here is seeded or faked. */
/* ---------- 回顾星空: the same sky, holding finished things ----------
   Completed items are glowing gold four-point stars (✦) with
   their completion date, labels tight against the star.
   Each completion year is its own sheet (custom year input, undated
   completions on the 未定 sheet); drag and pinch inside the sheet,
   tap blank sky for fullscreen, tap a star for its detail card. */
type SheetKey = number | "undated";
function ReviewSky({
  doneList,
  categories,
  now,
  active,
  total,
  monthCount,
  streak,
  nextMilestone,
  onRestore,
  onExpandedChange,
}: {
  doneList: Item[];
  categories: Category[];
  now: number;
  active: boolean;
  total: number;
  monthCount: number;
  streak: number;
  nextMilestone: number;
  onRestore: (item: Item) => void;
  onExpandedChange: (expanded: boolean) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const planeRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [expanded, setExpanded] = useState(false);
  const [sheetKey, setSheetKey] = useState<SheetKey>(() => sh(now).y);
  const [sheetFrom, setSheetFrom] = useState(44);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [flashIds, setFlashIds] = useState<Set<number>>(new Set());
  const [visibleIds, setVisibleIds] = useState<Set<number> | null>(null);
  const [yearInputOpen, setYearInputOpen] = useState(false);
  const [yearDraft, setYearDraft] = useState("");
  const [yearError, setYearError] = useState("");
  const yearInputRef = useRef<HTMLInputElement | null>(null);

  const doneAt = (i: Item) => i.completedAt ?? i.updatedAt;
  const fmtDoneFull = (ms: number) => {
    const p = sh(ms);
    return `${p.y}年${p.mo + 1}月${p.d}日`;
  };
  /* A completion without a recorded time belongs to the 未定 sheet. */
  const sheetOf = (i: Item): SheetKey =>
    i.completedAt === null ? "undated" : sh(i.completedAt).y;
  const sheetItems = useMemo(
    () =>
      doneList
        .filter((i) => sheetOf(i) === sheetKey)
        .sort((a, b) => doneAt(b) - doneAt(a)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doneList, sheetKey],
  );
  /* Normal height shows at most 12 labeled gold stars （最近完成的优先，
     sheetItems is newest-first); the rest fold into a "+N" badge that
     opens fullscreen, where every star shows. The badge joins the
     placement as a pseudo-star so labels keep avoiding each other. */
  const REVIEW_CAP = 12;
  const overflowCount = expanded ? 0 : Math.max(0, sheetItems.length - REVIEW_CAP);
  const visibleItems = useMemo(
    () => (expanded ? sheetItems : sheetItems.slice(0, REVIEW_CAP)),
    [sheetItems, expanded],
  );
  const positions = useMemo(
    () =>
      starPositions(
        overflowCount > 0
          ? [
              ...visibleItems,
              { id: -1, title: `+${overflowCount}`, status: "done" as const, scheduledAt: null },
            ]
          : visibleItems,
        true,
        /* Reserve label room at the real opening zoom (~0.55 fit
           floor; review labels are 12px vs the model's 14px, hence
           0.62): at the old 0.8 the reservation was ~20% short and
           12 gold labels overlapped each other. */
        0.62,
      ),
    [visibleItems, overflowCount],
  );
  const latestId = doneList.length > 0 ? doneList[0]!.id : null;
  const selected = sheetItems.find((i) => i.id === selectedId) ?? null;

  const zoneW = Math.min(Math.max(size.w, 320), 640);
  const sheetLeft = Math.round(zoneW * 0.65);
  const planeW = zoneW + sheetLeft * 2;
  const planeH = Math.round(size.h * (expanded ? 2.1 : 1.3));
  const bgStars = useMemo(() => {
    let seed = sheetKey === "undated" ? 7919 : sheetKey * 31 + 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    return Array.from({ length: 170 }, () => ({
      x: rnd(),
      y: rnd(),
      r: rnd() < 0.12 ? 2 : 1,
      o: 0.18 + rnd() * 0.55,
    }));
  }, [sheetKey]);

  const viewRef = useRef({ x: 0, y: 0, scale: 1 });
  const [zoom, setZoom] = useState(1);
  const applyView = useCallback(() => {
    const el = planeRef.current;
    if (!el) return;
    const v = viewRef.current;
    el.style.transform = `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.scale})`;
    setZoom((prev) => (Math.abs(prev - v.scale) > 0.02 ? v.scale : prev));
  }, []);
  const clampView = useCallback(
    (v: { x: number; y: number; scale: number }, soft = false) => {
      /* 0.16 floor is rubber overshoot; release settles to 0.22. */
      const s = Math.min(2.9, Math.max(0.16, Number.isFinite(v.scale) ? v.scale : 1));
      const m = soft ? 90 : 0;
      /* Same pan guarantee as the home sky: zoomed out, the plane is
         smaller than the box and used to be pinned dead-center —
         sliding did nothing and release sprang back. Expand the
         travel interval symmetrically to at least 1.2 viewport
         widths / 0.75 heights at every zoom; the soft margin is
         rubber overshoot past that during a gesture. */
      let minX = Math.min(0, size.w - planeW * s);
      let maxX = Math.max(0, size.w - planeW * s);
      let minY = Math.min(0, size.h - planeH * s);
      let maxY = Math.max(0, size.h - planeH * s);
      const wantX = size.w * 1.2;
      if (maxX - minX < wantX) {
        const c = (minX + maxX) / 2;
        minX = c - wantX / 2;
        maxX = c + wantX / 2;
      }
      const wantY = size.h * 0.75;
      if (maxY - minY < wantY) {
        const c = (minY + maxY) / 2;
        minY = c - wantY / 2;
        maxY = c + wantY / 2;
      }
      return {
        scale: s,
        x: Math.min(maxX + m, Math.max(minX - m, v.x)),
        y: Math.min(maxY + m, Math.max(minY - m, v.y)),
      };
    },
    [size, planeW, planeH],
  );
  const animRef = useRef<number | null>(null);
  const stopAnim = () => {
    if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    animRef.current = null;
  };
  const glideTo = useCallback(
    (target: { x: number; y: number; scale: number }, ms = 520) => {
      stopAnim();
      const from = { ...viewRef.current };
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        const e = 1 - Math.pow(1 - k, 3);
        viewRef.current = {
          x: from.x + (target.x - from.x) * e,
          y: from.y + (target.y - from.y) * e,
          scale: from.scale + (target.scale - from.scale) * e,
        };
        applyView();
        animRef.current = k < 1 ? requestAnimationFrame(step) : null;
      };
      animRef.current = requestAnimationFrame(step);
    },
    [applyView],
  );
  const openingView = useCallback(
    (scale = 1) => {
      const pts = sheetItems
        .map((i) => positions.get(i.id))
        .filter(
          (p): p is { x: number; y: number; labelLeft: boolean; w: number } =>
            !!p,
        );
      if (pts.length === 0) {
        return clampView({
          x: size.w / 2 - (planeW / 2) * scale,
          y: size.h * 0.42 - (planeH / 2) * scale,
          scale,
        });
      }
      /* Fit the gold constellation with its labels into the clear
         area (below the achievement overlay, above the year pills). */
      const bx0 = sheetLeft + Math.min(...pts.map((q) => q.x)) * zoneW;
      const bx1 = sheetLeft + Math.max(...pts.map((q) => q.x)) * zoneW;
      const by0 = Math.min(...pts.map((q) => q.y)) * planeH;
      const by1 = Math.max(...pts.map((q) => q.y)) * planeH;
      const mL = 24;
      const mR = 104;
      const availW = Math.max(120, size.w - 16 - mL - mR);
      /* Clear area: below the achievement overlay (~128px), above the
         watermark + year track + expand button (~196px fullscreen,
         ~176px normal) so no star or label opens under them and the
         lowest star is never clipped by the bottom chrome. The fit
         floor is low enough that the whole constellation actually
         fits that area instead of spilling past it. */
      const topReserve = expanded ? 128 : 116;
      const bottomReserve = expanded ? 196 : 118;
      const availH = Math.max(120, size.h - topReserve - bottomReserve);
      const fit = Math.max(
        expanded ? 0.5 : 0.55,
        Math.min(1, availW / Math.max(1, bx1 - bx0), availH / Math.max(1, by1 - by0)),
      );
      const sc = Math.min(scale, fit);
      const cy = (by0 + by1) / 2;
      /* When the constellation is taller than the clear area (12-star
         cap), anchor its top below the stats overlay instead of
         centering — centering pushed the top labels over 本月/连续. */
      const spanH = (by1 - by0) * sc;
      return clampView({
        x: (size.w - ((bx1 - bx0) * sc + mL + mR)) / 2 + mL - bx0 * sc,
        y:
          spanH > availH
            ? topReserve + 4 - by0 * sc
            : topReserve + availH / 2 - cy * sc,
        scale: sc,
      });
    },
    [sheetItems, positions, sheetLeft, zoneW, planeW, planeH, size, clampView, expanded],
  );

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /* Snap (no glide) when the sheet or the box changes shape. */
  const snapKeyRef = useRef("");
  useEffect(() => {
    if (size.w === 0) return;
    const key = `${sheetKey}|${expanded}|${Math.round(size.w)}x${Math.round(size.h)}`;
    if (snapKeyRef.current === key) return;
    snapKeyRef.current = key;
    viewRef.current = openingView(viewRef.current.scale);
    applyView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, sheetKey, expanded]);
  useEffect(() => {
    onExpandedChange(expanded);
  }, [expanded, onExpandedChange]);
  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    const prevHtml = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
      document.documentElement.style.overflow = prevHtml;
    };
  }, [expanded]);
  /* Leaving 回顾 always leaves fullscreen too — never come back to a
     sky that still thinks it is expanded （收起 in the normal page). */
  useEffect(() => {
    if (!active && expanded) setExpanded(false);
  }, [active, expanded]);

  /* Visible gold stars flare once: entering 回顾, switching sheet,
     entering fullscreen; in fullscreen, stars panned into view flare
     once per session. */
  const revealedRef = useRef<Set<number>>(new Set());
  const flashVisible = useCallback(() => {
    const v = viewRef.current;
    const ids = sheetItems
      .filter((i) => {
        const p = positions.get(i.id);
        if (!p) return false;
        const sx = (sheetLeft + p.x * zoneW) * v.scale + v.x;
        const sy = p.y * planeH * v.scale + v.y;
        return sx > -20 && sx < size.w + 20 && sy > -20 && sy < size.h + 20;
      })
      .map((i) => i.id);
    ids.forEach((id) => revealedRef.current.add(id));
    setFlashIds(new Set(ids));
    window.setTimeout(() => setFlashIds(new Set()), 1700);
  }, [sheetItems, positions, sheetLeft, zoneW, planeH, size]);
  const wasActiveRef = useRef(false);
  useEffect(() => {
    if (active && !wasActiveRef.current && size.w > 0) {
      const t = window.setTimeout(flashVisible, 120);
      wasActiveRef.current = true;
      return () => window.clearTimeout(t);
    }
    if (!active) wasActiveRef.current = false;
  }, [active, size.w, flashVisible]);
  const syncVisible = useCallback(() => {
    const v = viewRef.current;
    const ids = new Set<number>();
    /* The "+N" overflow badge (id -1) follows the same rule. */
    for (const id of [...sheetItems.map((i) => i.id), -1]) {
      const p = positions.get(id);
      if (!p) continue;
      const sx = (sheetLeft + p.x * zoneW) * v.scale + v.x;
      const sy = p.y * planeH * v.scale + v.y;
      if (sx > -60 && sx < size.w + 60 && sy > -60 && sy < size.h + 60)
        ids.add(id);
    }
    setVisibleIds((prev) => {
      if (prev && prev.size === ids.size && [...ids].every((id) => prev.has(id)))
        return prev;
      return ids;
    });
    if (expanded) {
      const fresh = [...ids].filter((id) => !revealedRef.current.has(id));
      if (fresh.length > 0) {
        fresh.forEach((id) => revealedRef.current.add(id));
        setFlashIds((prev) => new Set([...prev, ...fresh]));
        window.setTimeout(
          () =>
            setFlashIds((prev) => {
              const next = new Set(prev);
              fresh.forEach((id) => next.delete(id));
              return next;
            }),
          1700,
        );
      }
    }
  }, [sheetItems, positions, sheetLeft, zoneW, planeH, size, expanded]);
  useEffect(() => {
    syncVisible();
  }, [syncVisible]);

  const switchSheet = (key: SheetKey) => {
    if (key === sheetKey) return;
    const rank = (k: SheetKey) => (k === "undated" ? 99999 : k);
    setSheetFrom(rank(key) > rank(sheetKey) ? 44 : -44);
    setSheetKey(key);
    setSelectedId(null);
    revealedRef.current = new Set();
    /* Flash is driven by the sheetKey effect below — a timeout here
       would capture the OLD sheet's stars and flash those instead. */
  };
  const firstSheetRef = useRef(true);
  useEffect(() => {
    if (firstSheetRef.current) {
      firstSheetRef.current = false;
      return;
    }
    if (!active || size.w === 0) return;
    const t = window.setTimeout(flashVisible, 280);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetKey]);

  /* ---- gestures: drag pan + pinch, tap blank toggles fullscreen ----
     A finger landing on UI (a gold star, the year track, a button)
     still registers: single-finger it behaves as before (tap / track
     scroll, no sky pan, no fullscreen toggle), but a second finger
     anywhere completes the pinch — previously the UI finger was
     swallowed and pinch-zoom silently never formed. Pinch range
     0.22–2.5 with rubber overshoot; release settles inside it and
     never jumps back up. */
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const suppressClickRef = useRef(0);
  const dragRef = useRef<{
    moved: boolean;
    onUi: boolean;
    lastX: number;
    lastY: number;
    vx: number;
    vy: number;
    lastT: number;
    pinchDist: number;
    pinchScale: number;
    pinchMid: { x: number; y: number };
  } | null>(null);
  /* Keep the webview from stealing the pinch for page zoom (WeChat /
     iOS Safari): claim two-finger touchmove + gesture events with
     native non-passive listeners. Single-finger moves stay native so
     the year track still scrolls. */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onTouchMove = (e: globalThis.TouchEvent) => {
      if (e.touches.length >= 2) e.preventDefault();
    };
    const onGesture = (e: Event) => e.preventDefault();
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("gesturestart", onGesture);
    el.addEventListener("gesturechange", onGesture);
    return () => {
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("gesturestart", onGesture);
      el.removeEventListener("gesturechange", onGesture);
    };
  }, []);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    /* Self-heal stale pointers (a swallowed up/cancel) so pinch
       can never be refused forever. */
    if (pointersRef.current.size >= 2 && (dragRef.current?.pinchDist ?? 0) === 0) {
      pointersRef.current.clear();
      dragRef.current = null;
    }
    if (pointersRef.current.size >= 2) return;
    const onUi = (e.target as HTMLElement).closest("[data-sky-ui]") !== null;
    if (!onUi || pointersRef.current.size === 1) stopAnim();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointersRef.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      dragRef.current = {
        moved: true,
        onUi: false,
        lastX: (a.x + b.x) / 2,
        lastY: (a.y + b.y) / 2,
        vx: 0,
        vy: 0,
        lastT: performance.now(),
        pinchDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        pinchScale: viewRef.current.scale,
        pinchMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
      suppressClickRef.current = performance.now();
      /* A pinch finger resting on the current-year track button must
         not fire its long-press year input mid-pinch. */
      if (longPressTimer.current !== null)
        window.clearTimeout(longPressTimer.current);
      for (const id of pointersRef.current.keys()) {
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(id);
        } catch {
          /* capture is a nicety, not a requirement */
        }
      }
    } else if (pts.length === 1) {
      dragRef.current = {
        moved: false,
        onUi,
        lastX: e.clientX,
        lastY: e.clientY,
        vx: 0,
        vy: 0,
        lastT: performance.now(),
        pinchDist: 0,
        pinchScale: viewRef.current.scale,
        pinchMid: { x: e.clientX, y: e.clientY },
      };
      /* No capture on UI: the year track must scroll natively and
         buttons/stars must receive their click. */
      if (!onUi) {
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* capture is a nicety, not a requirement */
        }
      }
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId) || !dragRef.current) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const d = dragRef.current;
    const pts = [...pointersRef.current.values()];
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (pts.length === 2 && d.pinchDist > 0) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
      const raw = d.pinchScale * (dist / d.pinchDist);
      const scale =
        raw > 2.5
          ? Math.min(2.9, 2.5 + (raw - 2.5) * 0.25)
          : raw < 0.22
            ? Math.max(0.16, 0.22 - (0.22 - raw) * 0.25)
            : raw;
      const v = viewRef.current;
      const px = (mid.x - v.x) / v.scale;
      const py = (mid.y - v.y) / v.scale;
      viewRef.current = clampView(
        { x: mid.x - px * scale, y: mid.y - py * scale, scale },
        true,
      );
      d.moved = true;
      d.lastX = (a.x + b.x) / 2;
      d.lastY = (a.y + b.y) / 2;
      d.lastT = performance.now();
      applyView();
      syncVisible();
      return;
    }
    if (pts.length !== 1) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    if (Math.abs(e.clientX - d.pinchMid.x) + Math.abs(e.clientY - d.pinchMid.y) > 7) {
      d.moved = true;
      if (longPressTimer.current !== null)
        window.clearTimeout(longPressTimer.current);
    }
    const t = performance.now();
    const dt = Math.max(1, t - d.lastT);
    d.vx = (dx / dt) * 16;
    d.vy = (dy / dt) * 16;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.lastT = t;
    /* A drag that started on UI scrolls the track / leaves the sky
       alone; it only counts as moved so its click is suppressed. */
    if (d.moved && !d.onUi) {
      const v = viewRef.current;
      viewRef.current = clampView({ x: v.x + dx, y: v.y + dy, scale: v.scale }, true);
      applyView();
      syncVisible();
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const wasPinch = pointersRef.current.size >= 2;
    pointersRef.current.delete(e.pointerId);
    const d = dragRef.current;
    if (pointersRef.current.size === 1 && wasPinch) {
      /* One pinch finger left: hand over to a drag from exactly
         where it rests — no jump, never a tap. */
      const rest = [...pointersRef.current.values()][0];
      if (rest && d) {
        d.pinchDist = 0;
        d.onUi = false;
        d.moved = true;
        d.lastX = rest.x;
        d.lastY = rest.y;
        d.pinchMid = { x: rest.x, y: rest.y };
        d.vx = 0;
        d.vy = 0;
        d.lastT = performance.now();
      }
      suppressClickRef.current = performance.now();
      return;
    }
    if (pointersRef.current.size > 0) return;
    dragRef.current = null;
    if (!d) return;
    if (d.moved || wasPinch) suppressClickRef.current = performance.now();
    const v = viewRef.current;
    const settledScale = Math.min(2.5, Math.max(0.22, v.scale));
    if (!d.moved && !wasPinch) {
      if (d.onUi) return;
      if (selectedId !== null) setSelectedId(null);
      else toggleExpanded();
      return;
    }
    if (d.onUi && !wasPinch) return;
    /* Momentum, then settle scale and edges. */
    let { vx, vy } = d;
    let cur = { ...v };
    const step = () => {
      vx *= 0.94;
      vy *= 0.94;
      cur = clampView(
        { x: cur.x + vx, y: cur.y + vy, scale: cur.scale },
        true,
      );
      viewRef.current = cur;
      applyView();
      syncVisible();
      if (Math.abs(vx) > 0.4 || Math.abs(vy) > 0.4) {
        animRef.current = requestAnimationFrame(step);
      } else {
        glideTo(clampView({ ...cur, scale: settledScale }), 320);
      }
    };
    if (Math.abs(vx) > 1 || Math.abs(vy) > 1 || settledScale !== v.scale) {
      stopAnim();
      animRef.current = requestAnimationFrame(step);
    } else {
      glideTo(clampView(cur), 280);
    }
  };
  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) {
      revealedRef.current = new Set();
      window.setTimeout(flashVisible, 420);
    }
  };
  const panToStar = (item: Item) => {
    /* Flash in place; the detail card carries the info. Panning the
       plane here fought the page scroll and could throw the sky. */
    setFlashIds(new Set([item.id]));
    window.setTimeout(() => setFlashIds(new Set()), 1700);
  };

  const ringR = 30;
  const ringC = 2 * Math.PI * ringR;
  const ringFrac = Math.min(1, total / Math.max(1, nextMilestone));
  /* ---- 年份星轨: years are star points on a thin line; swipe the
     track to travel year by year (snap to nearest on release), tap a
     year to jump, long-press the current year to type any year.
     未定 sits at the far end of the track. ---- */
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [trackScroll, setTrackScroll] = useState(0);
  const trackCenterYear = Math.max(2026, sheetKey === "undated" ? sh(now).y : sheetKey);
  const trackStart = Math.max(2026, trackCenterYear - 6);
  const trackYears = Array.from({ length: 13 }, (_, k) => trackStart + k);
  const trackItems: SheetKey[] = [...trackYears, "undated"];
  const ITEM_W = 64;
  const scrollTrackTo = useCallback(
    (key: SheetKey, smooth = true) => {
      const el = trackRef.current;
      if (!el) return;
      const idx = trackItems.indexOf(key);
      if (idx < 0) return;
      el.scrollTo({ left: idx * ITEM_W, behavior: smooth ? "smooth" : "auto" });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trackCenterYear],
  );
  const trackFromScroll = useRef(false);
  useEffect(() => {
    if (trackFromScroll.current) {
      trackFromScroll.current = false;
      return;
    }
    scrollTrackTo(sheetKey);
  }, [sheetKey, scrollTrackTo]);
  const trackTimer = useRef<number | null>(null);
  const onTrackScroll = () => {
    const el = trackRef.current;
    if (!el) return;
    /* Whole-sky re-render per scroll frame is the 回顾 page's jank:
       only publish movement the eye can see. */
    setTrackScroll((prev) => (Math.abs(prev - el.scrollLeft) >= 2 ? el.scrollLeft : prev));
    if (trackTimer.current !== null) window.clearTimeout(trackTimer.current);
    trackTimer.current = window.setTimeout(() => {
      const idx = Math.round(el.scrollLeft / ITEM_W);
      const key = trackItems[Math.max(0, Math.min(trackItems.length - 1, idx))];
      if (key !== undefined && key !== sheetKey) {
        trackFromScroll.current = true;
        switchSheet(key);
      }
      if (key !== undefined) scrollTrackTo(key);
    }, 130);
  };
  const longPressTimer = useRef<number | null>(null);
  const yearTrack = (
    <div
      data-sky-ui
      role="group"
      aria-label="年份星轨：左右滑动切换年份，长按当前年份输入任意年份"
      className="relative w-full"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-6 top-[7px] h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent, rgba(240,199,94,0.45) 18%, rgba(240,199,94,0.45) 82%, transparent)",
        }}
      />
      <div
        ref={trackRef}
        onScroll={onTrackScroll}
        className="flex snap-x snap-mandatory overflow-x-auto"
        style={{
          scrollbarWidth: "none",
          paddingInline: "calc(50% - 32px)",
          touchAction: "pan-x",
        }}
      >
        {trackItems.map((key, idx) => {
          const dist = Math.abs(trackScroll / ITEM_W - idx);
          const near = Math.max(0, 1 - dist / 3);
          const isCurrent = key === sheetKey;
          return (
            <button
              key={String(key)}
              type="button"
              data-sky-ui
              aria-label={
                isCurrent && key !== "undated"
                  ? `当前${key}年回顾星空，长按输入任意年份`
                  : key === "undated"
                    ? "切换到未定年份回顾星空"
                    : `切换到${key}年回顾星空`
              }
              aria-pressed={isCurrent}
              onClick={() => {
                if (key !== sheetKey) switchSheet(key);
                scrollTrackTo(key);
              }}
              onPointerDown={() => {
                if (!isCurrent || key === "undated") return;
                longPressTimer.current = window.setTimeout(() => {
                  setYearDraft(String(key));
                  setYearInputOpen(true);
                  window.setTimeout(() => yearInputRef.current?.select(), 60);
                }, 550);
              }}
              onPointerUp={() => {
                if (longPressTimer.current !== null)
                  window.clearTimeout(longPressTimer.current);
              }}
              onPointerLeave={() => {
                if (longPressTimer.current !== null)
                  window.clearTimeout(longPressTimer.current);
              }}
              onContextMenu={(e) => e.preventDefault()}
              className="flex min-h-0 w-16 shrink-0 snap-center flex-col items-center gap-1 pb-1 pt-0"
              style={{ opacity: 0.35 + near * 0.65 }}
            >
              <span
                aria-hidden="true"
                className="block rounded-full"
                style={{
                  width: 5 + near * 5,
                  height: 5 + near * 5,
                  marginTop: 5 - near * 2.5,
                  background: isCurrent ? "#F0C75E" : "rgba(255,255,255,0.75)",
                  boxShadow: isCurrent
                    ? "0 0 12px 3px rgba(240,199,94,0.65)"
                    : "0 0 5px 1px rgba(255,255,255,0.3)",
                }}
              />
              <span
                className={`mono leading-none ${
                  isCurrent ? "font-semibold text-[#F0C75E]" : "text-white/80"
                }`}
                style={{ fontSize: 12 + near * 5 }}
              >
                {key === "undated" ? "未定" : key}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <section
      ref={wrapRef}
      aria-label="成就星空：已完成事项是发光的金色四角星"
      className={`sky-height touch-none select-none overflow-hidden ${
        expanded ? "fixed inset-0 z-40" : "relative"
      }`}
      style={{
        width: expanded ? undefined : "100vw",
        marginLeft: expanded ? undefined : "calc(50% - 50vw)",
        height: expanded ? "100dvh" : "45svh",
        minHeight: expanded ? undefined : 340,
        background:
          "linear-gradient(180deg,#0B1226 0%,#101C3E 34%,#1B2C57 58%,#43598C 80%,#B9C4D8 93%,#F3F5F8 100%)",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={(e) => {
        /* A pinch/drag release must not click the star or button
           under a finger; timestamped so a stale flag never eats
           a later legit tap. */
        if (performance.now() - suppressClickRef.current < 600) {
          suppressClickRef.current = 0;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onWheel={(e) => {
        stopAnim();
        const v = viewRef.current;
        if (e.ctrlKey || e.metaKey) {
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          const scale = Math.min(2.5, Math.max(0.22, v.scale * (e.deltaY < 0 ? 1.08 : 0.93)));
          const px = (mx - v.x) / v.scale;
          const py = (my - v.y) / v.scale;
          viewRef.current = clampView({ x: mx - px * scale, y: my - py * scale, scale });
        } else {
          viewRef.current = clampView({ x: v.x - e.deltaX, y: v.y - e.deltaY, scale: v.scale });
        }
        applyView();
        syncVisible();
      }}
    >
      <div
        key={String(sheetKey)}
        className="sky-sheet-in absolute inset-0"
        style={{ ["--sheet-from" as string]: `${sheetFrom}px` }}
      >
        <div
          ref={planeRef}
          className="absolute left-0 top-0 origin-top-left will-change-transform"
          style={{ width: planeW, height: planeH }}
        >
          {bgStars.map((b, idx) => (
            <span
              key={idx}
              aria-hidden="true"
              className="absolute rounded-full bg-white"
              style={{
                left: b.x * planeW,
                top: b.y * planeH,
                width: b.r,
                height: b.r,
                opacity: b.o,
              }}
            />
          ))}
          {visibleItems.map((i, idx) => {
            const p = positions.get(i.id);
            if (!p) return null;
            const x = sheetLeft + p.x * zoneW;
            const y = p.y * planeH;
            const isLatest = i.id === latestId;
            const flashing = flashIds.has(i.id);
            const showLabel = true;
            const d = sh(doneAt(i));
            const dateLabel =
              i.completedAt === null
                ? "完成时间未定"
                : d.y === sh(now).y
                  ? `${d.mo + 1}月${d.d}日`
                  : `${d.y}年${d.mo + 1}月${d.d}日`;
            const delay = `${Math.min(300, idx * 45)}ms`;
            const labelComp = Math.min(3.7, Math.max(0.78, 1 / zoom));
            const dotComp = Math.min(3.7, Math.max(0.85, 1 / zoom));
            return (
              <button
                key={i.id}
                type="button"
                data-sky-ui
                tabIndex={visibleIds === null || visibleIds.has(i.id) ? 0 : -1}
                aria-hidden={visibleIds !== null && !visibleIds.has(i.id)}
                aria-label={`已点亮的星：${i.title}（${dateLabel}完成）`}
                onClick={() => {
                  setSelectedId(i.id);
                  panToStar(i);
                }}
                className="absolute flex min-h-0 items-center justify-center"
                style={{
                  left: x - 22,
                  top: y - 22,
                  width: 44,
                  height: 44,
                  zIndex: selectedId === i.id ? 5 : 2,
                }}
              >
                <span
                  aria-hidden="true"
                  className={`relative flex items-center justify-center ${
                    flashing ? "kind-pulse" : ""
                  }`}
                  style={{ animationDelay: flashing ? delay : undefined }}
                >
                  {flashing && (
                    <span
                      className="kind-ring absolute rounded-full border border-[#F0C75E]"
                      style={{ width: 26, height: 26, animationDelay: delay }}
                    />
                  )}
                  {/* The gold star: a glowing four-point sparkle, not
                      a plain dot — every star the same size, the
                      latest one only burns a little brighter. */}
                  <span
                    className="block"
                    style={{
                      filter: isLatest
                        ? "drop-shadow(0 0 6px rgba(240,199,94,0.9)) drop-shadow(0 0 16px rgba(240,199,94,0.45))"
                        : "drop-shadow(0 0 5px rgba(240,199,94,0.8)) drop-shadow(0 0 12px rgba(240,199,94,0.35))",
                    }}
                  >
                    <Sparkle
                      size={Math.round(15 * dotComp)}
                      color="#F5CE6B"
                    />
                  </span>
                </span>
                {showLabel && (
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute w-max max-w-[170px] rounded-lg px-1.5 py-0.5 ${p.labelLeft ? "text-right" : "text-left"}`}
                    style={{
                      ...(p.labelLeft ? { right: 33 } : { left: 33 }),
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "rgba(6,13,34,0.35)",
                    }}
                  >
                    <span
                      className="block whitespace-normal break-words leading-tight text-white/90"
                      style={{ fontSize: 12 * labelComp, maxWidth: 150 * labelComp }}
                    >
                      {i.title}
                    </span>
                    {expanded && (
                      <span
                        className="mono block leading-tight text-[#F0C75E]/85"
                        style={{ fontSize: 10 * labelComp }}
                      >
                        {dateLabel}
                      </span>
                    )}
                  </span>
                )}
              </button>
            );
          })}
          {overflowCount > 0 &&
            (() => {
              const p = positions.get(-1);
              if (!p) return null;
              const comp = Math.min(3.7, Math.max(0.78, 1 / zoom));
              const inView = visibleIds === null || visibleIds.has(-1);
              return (
                <button
                  type="button"
                  data-sky-ui
                  tabIndex={inView ? 0 : -1}
                  aria-hidden={!inView}
                  aria-label={`还有 ${overflowCount} 颗星，点开全屏看全部`}
                  onClick={toggleExpanded}
                  className="absolute z-[3] flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-[#F0C75E]/45 bg-[#0B1226]/55 px-2.5 py-1 backdrop-blur-sm active:bg-[#0B1226]/80"
                  style={{
                    left: sheetLeft + p.x * zoneW,
                    top: p.y * planeH,
                    minHeight: 32,
                  }}
                >
                  <Sparkle size={Math.round(11 * comp)} color="#F5CE6B" />
                  <span
                    className="mono font-medium leading-none text-[#F0C75E]"
                    style={{ fontSize: 12.5 * comp }}
                  >
                    +{overflowCount}
                  </span>
                </button>
              );
            })()}
        </div>
      </div>

      {/* Achievement overlay: left info, right milestone ring. The
          numbers belong to the sheet being viewed: this year shows
          the lifetime total + 本月/连续， any other year （空年 too)
          shows that year's own count — never this year's stats
          floating over an empty 2030 sky. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between px-5 pt-5">
        <div>
          <p className="flex items-center gap-1.5 text-[13px] text-white/60">
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#F0C75E]" />
            成就回顾
          </p>
          <p className="mt-1 text-[15px] text-white/85">
            已点亮{" "}
            <span className="mono text-[34px] font-semibold leading-none text-[#F0C75E]">
              {sheetKey === sh(now).y ? total : sheetItems.length}
            </span>{" "}
            颗星
          </p>
          <p className="mt-1 text-[13px] text-white/55">
            {sheetKey !== sh(now).y ? (
              sheetKey === "undated"
                ? "未定时间的完成"
                : sheetItems.length === 0
                  ? `${sheetKey} 年还没有点亮的星`
                  : `${sheetKey} 年点亮的星`
            ) : total === 0 ? (
              "完成第一件事，点亮第一颗星"
            ) : (
              <>
                本月完成 <span className="mono text-white/85">{monthCount}</span> 件
                <span aria-hidden="true"> · </span>
                连续完成 <span className="mono text-white/85">{streak}</span> 天
              </>
            )}
          </p>
        </div>
        {sheetKey === sh(now).y && (
        <div className="relative shrink-0" style={{ width: 76, height: 76 }}>
          <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
            <circle cx="38" cy="38" r={ringR} fill="rgba(11,18,38,0.35)" stroke="rgba(255,255,255,0.18)" strokeWidth="5" />
            <circle
              cx="38"
              cy="38"
              r={ringR}
              fill="none"
              stroke="#F0C75E"
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={ringC}
              strokeDashoffset={ringC * (1 - ringFrac)}
              transform="rotate(-90 38 38)"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="mono text-[13px] font-semibold leading-none text-white">
              {total}/{nextMilestone}
            </span>
            <span className="mt-0.5 text-[10px] leading-none text-white/55">下一里程</span>
          </div>
        </div>
        )}
      </div>

      {/* Year watermark only as the empty-year hint: with stars lit
          it sat under their labels （洗脚压水印） and duplicated the
          year track + stats, so a lit sky stays clean. */}
      {sheetItems.length === 0 && (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute z-[6]"
        style={{
          left: "max(1.25rem, calc(50% - 260px))",
          bottom: expanded ? 152 : 132,
        }}
      >
        <span
          className={`mono block font-semibold leading-none ${
            sheetItems.length === 0
              ? "text-[56px] text-white/[0.13]"
              : "text-[40px] text-white/[0.1]"
          }`}
        >
          {sheetKey === "undated" ? "未定" : sheetKey}
        </span>
        <p
          className={`mt-1 ${sheetItems.length === 0 ? "text-[13px] text-white/55" : "text-[12px] text-white/45"}`}
        >
          {sheetItems.length > 0
            ? sheetKey === "undated"
              ? `未定 · 点亮 ${sheetItems.length} 颗星`
              : `${sheetKey} · 点亮 ${sheetItems.length} 颗星`
            : sheetKey === "undated"
              ? "没有未定时间的完成"
              : `${sheetKey} 这一年还没有点亮的星`}
        </p>
      </div>
      )}

      {/* 年份星轨 along the bottom, above the dissolve. */}
      <div
        className="absolute inset-x-0 z-10"
        style={{ bottom: expanded ? "calc(20px + env(safe-area-inset-bottom, 0px))" : 40 }}
      >
        {yearTrack}
      </div>
      <button
        type="button"
        data-sky-ui
        aria-label={expanded ? "收起成就星空全屏" : "扩大成就星空全屏"}
        onClick={toggleExpanded}
        className="absolute right-4 z-10 flex min-h-9 items-center gap-1 rounded-full border border-white/25 bg-white/10 px-3 text-[13px] text-white/85 backdrop-blur-md active:bg-white/20"
        style={{ bottom: expanded ? "calc(92px + env(safe-area-inset-bottom, 0px))" : 96 }}
      >
        <ExpandIcon compress={expanded} />
        {expanded ? "收起" : "扩大"}
      </button>
      {expanded && (
        <button
          type="button"
          data-sky-ui
          aria-label="回到今年的成就星空"
          onClick={() => {
            switchSheet(sh(now).y);
            glideTo(openingView(1));
          }}
          className="absolute right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white/85 backdrop-blur-md active:bg-white/20"
          style={{ bottom: "calc(140px + env(safe-area-inset-bottom, 0px))" }}
        >
          <LocateIcon />
        </button>
      )}

      {yearInputOpen &&
        createPortal(
          <div className="fixed inset-0 z-[60] flex items-end justify-center">
            <button
              type="button"
              aria-label="取消输入回顾星空年份"
              className="absolute inset-0 bg-[#0B1226]/45 backdrop-blur-[2px]"
              onClick={() => setYearInputOpen(false)}
            />
            <form
              aria-label="输入回顾星空年份"
              className="sheet-up relative mx-4 mb-[max(1rem,env(safe-area-inset-bottom))] w-full max-w-sm rounded-[26px] bg-white p-5 shadow-[0_24px_60px_rgba(11,18,38,0.35)]"
              onSubmit={(e) => {
                e.preventDefault();
                const y = Number.parseInt(yearDraft, 10);
                if (Number.isFinite(y) && y >= 2026 && y <= 9999) {
                  setYearError("");
                  switchSheet(y);
                  setYearInputOpen(false);
                } else {
                  setYearError("从 2026 年开始，请输入 2026 或以后的年份");
                }
              }}
            >
              <p className="text-[17px] font-semibold text-[#161A22]">去哪一年的星空？</p>
              <p className="mt-1 text-[13px] text-[#8A93A3]">
                从 2026 年开始，任意年份都可以；没点亮星的年份是空星空。
              </p>
              {yearError && (
                <p role="alert" className="mt-2 text-[13px] font-medium text-[#D64545]">
                  {yearError}
                </p>
              )}
              <input
                ref={yearInputRef}
                aria-label="回顾星空年份"
                inputMode="numeric"
                pattern="[0-9]*"
                autoFocus
                value={yearDraft}
                onChange={(e) => setYearDraft(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
                placeholder="如 2027"
                className="mono mt-4 min-h-12 w-full rounded-2xl border border-[#E7EBF1] bg-[#F7F9FC] px-4 text-center text-xl font-semibold text-[#161A22]"
              />
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  aria-label="取消切换回顾星空年份"
                  onClick={() => setYearInputOpen(false)}
                  className="min-h-11 flex-1 rounded-full bg-[#F3F5F8] text-[15px] font-medium text-[#3A4353] active:opacity-70"
                >
                  取消
                </button>
                <button
                  type="submit"
                  aria-label="切换到输入的年份回顾星空"
                  className="min-h-11 flex-1 rounded-full bg-[#161A22] text-[15px] font-medium text-white active:opacity-80"
                >
                  去这一年
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}

      {selected &&
        createPortal(
          <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <section
              role="dialog"
              aria-label={`已点亮的星详情：${selected.title}`}
              className="sheet-up w-full max-w-md rounded-[26px] border border-white/15 bg-[#101C3E]/92 p-5 text-white shadow-[0_24px_60px_rgba(11,18,38,0.5)] backdrop-blur-xl"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                  style={{
                    background: "radial-gradient(circle at 35% 30%, #FFE9A8, #E8B84B 60%, #C9932B)",
                    boxShadow: "0 0 18px 3px rgba(240,199,94,0.45)",
                  }}
                >
                  <Sparkle size={18} color="#7A5510" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-[13px] text-white/55">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: categoryOf(categories, selected.category).color }}
                    />
                    {categoryOf(categories, selected.category).name}
                  </p>
                  <h2 className="mt-1 text-[20px] font-semibold leading-snug">{selected.title}</h2>
                  <p className="mono mt-1 text-sm text-[#F0C75E]">
                    {selected.completedAt !== null
                      ? `${fmtDoneFull(selected.completedAt)} 完成`
                      : "完成时间未定"}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="关闭已点亮的星详情"
                  onClick={() => setSelectedId(null)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white/80 active:bg-white/20"
                >
                  <CloseIcon size={15} />
                </button>
              </div>
              <button
                type="button"
                aria-label={`恢复：${selected.title}`}
                onClick={() => {
                  onRestore(selected);
                  setSelectedId(null);
                }}
                className="mt-4 min-h-11 w-full rounded-full text-[15px] font-semibold text-[#7A5510] active:opacity-85"
                style={{
                  background: "linear-gradient(135deg,#FFE9A8,#F0C75E 55%,#D9A93F)",
                }}
              >
                恢复
              </button>
            </section>
          </div>,
          document.body,
        )}
    </section>
  );
}

function ReviewPage({
  doneList,
  categories,
  now,
  active,
  onOpenItem,
  onRestore,
  onGoHome,
  onSkyExpandedChange,
}: {
  doneList: Item[];
  categories: Category[];
  now: number;
  active: boolean;
  onOpenItem: (id: number) => void;
  onRestore: (item: Item) => void;
  onGoHome: () => void;
  onSkyExpandedChange: (expanded: boolean) => void;
}) {
  const [catFilter, setCatFilter] = useState<string | null>(null);
  /* 完成时间线 grouping: 按日 (default) / 按月 / 按年. tlOpen null =
     default expansion (latest month + latest year open). */
  const [tlMode, setTlMode] = useState<"day" | "month" | "year">("day");
  const [tlOpen, setTlOpen] = useState<Set<string> | null>(null);
  /* Badge detail sheet: which badge is open (null = closed) and the
     direction of the last prev/next swap, for the slide-in. */
  const [badgeIdx, setBadgeIdx] = useState<number | null>(null);
  const [badgeDir, setBadgeDir] = useState(1);
  const badgeTouch = useRef<{ x: number; y: number; scrollTop: number } | null>(null);
  const doneAt = (i: Item) => i.completedAt ?? i.updatedAt;
  const asc = [...doneList].sort((a, b) => doneAt(a) - doneAt(b));
  const total = asc.length;
  const nowP = sh(now);
  const monthCount = asc.filter((i) => {
    const p = sh(doneAt(i));
    return p.y === nowP.y && p.mo === nowP.mo;
  }).length;

  /* streaks over distinct completion days (Shanghai calendar days) */
  const daySet = new Set(asc.map((i) => startOfDay(doneAt(i))));
  let streak = 0;
  {
    let cursor = daySet.has(startOfDay(now)) ? startOfDay(now) : startOfDay(now) - DAY;
    while (daySet.has(cursor)) {
      streak += 1;
      cursor -= DAY;
    }
  }
  let bestStreak = 0;
  let streakUnlockAt: number | null = null;
  /* Completion-day runs, for the 坚持一周 badge detail: the run that
     first reached 7 days (its first 7 days are the contributors), or
     the longest run so far while still locked. */
  const streakRuns: Array<{ start: number; end: number; length: number }> = [];
  {
    let run = 0;
    let runStart = 0;
    let prev: number | null = null;
    for (const day of [...daySet].sort((a, b) => a - b)) {
      if (prev !== null && day - prev === DAY) run += 1;
      else { run = 1; runStart = day; }
      prev = day;
      if (run > bestStreak) bestStreak = run;
      if (run === 7 && streakUnlockAt === null) {
        const hit = asc.find((i) => startOfDay(doneAt(i)) === day);
        streakUnlockAt = hit ? doneAt(hit) : day;
      }
      const last = streakRuns[streakRuns.length - 1];
      if (last && last.start === runStart) { last.end = day; last.length = run; }
      else streakRuns.push({ start: runStart, end: day, length: run });
    }
  }
  const streakUnlockRun = streakRuns.find((r) => r.length >= 7) ?? null;
  const streakBestRun =
    streakRuns.reduce<(typeof streakRuns)[number] | null>(
      (best, r) => (best === null || r.length > best.length ? r : best),
      null,
    );
  const streakRun = streakUnlockRun ?? streakBestRun;
  const streakItems = streakRun
    ? asc.filter((i) => {
        const day = startOfDay(doneAt(i));
        const end = streakUnlockRun
          ? streakUnlockRun.start + 6 * DAY
          : streakRun.end;
        return day >= streakRun.start && day <= end;
      })
    : [];
  const streakUnlockItem = streakUnlockRun
    ? (asc.find(
        (i) => startOfDay(doneAt(i)) === streakUnlockRun.start + 6 * DAY,
      ) ?? null)
    : null;

  /* per-day and per-category tallies, with the moment a badge threshold
     was first crossed (for its unlock date) */
  const dayCounts = new Map<number, number>();
  const catCounts = new Map<string, number>();
  let burstUnlockAt: number | null = null;
  let burstUnlockItem: Item | null = null;
  let burstDay: number | null = null;
  let catUnlockAt: number | null = null;
  let catUnlockItem: Item | null = null;
  for (const i of asc) {
    const day = startOfDay(doneAt(i));
    const dc = (dayCounts.get(day) ?? 0) + 1;
    dayCounts.set(day, dc);
    if (dc === 3 && burstUnlockAt === null) {
      burstUnlockAt = doneAt(i);
      burstUnlockItem = i;
      burstDay = day;
    }
    const cc = (catCounts.get(i.category) ?? 0) + 1;
    catCounts.set(i.category, cc);
    if (cc === 10 && catUnlockAt === null) {
      catUnlockAt = doneAt(i);
      catUnlockItem = i;
    }
  }
  /* Badge-detail contributors: the day / category that carries the
     badge (the unlocking one, else the current leader). */
  if (burstDay === null && dayCounts.size > 0) {
    burstDay = [...dayCounts.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }
  const burstItems =
    burstDay === null ? [] : asc.filter((i) => startOfDay(doneAt(i)) === burstDay);
  const leadCategory =
    catUnlockItem?.category ??
    (catCounts.size > 0
      ? [...catCounts.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
      : null);
  const catItemsAll = leadCategory
    ? asc.filter((i) => i.category === leadCategory)
    : [];
  const catItems = catUnlockItem ? catItemsAll.slice(0, 10) : catItemsAll;
  const earlyItems = asc.filter((i) => sh(doneAt(i)).h < 9);
  const nightItems = asc.filter((i) => sh(doneAt(i)).h >= 22);
  const maxDayCount = Math.max(0, ...dayCounts.values());
  const maxCatCount = Math.max(0, ...catCounts.values());
  const early = asc.find((i) => sh(doneAt(i)).h < 9);
  const night = asc.find((i) => sh(doneAt(i)).h >= 22);
  const nthAt = (n: number) => (asc[n - 1] ? doneAt(asc[n - 1] as Item) : null);

  type Badge = {
    key: string;
    name: string;
    desc: string;
    icon: ReactNode;
    iconLarge: ReactNode;
    progress: number;
    goal: number;
    unlockAt: number | null;
    /* Real completed items that carry this badge (asc order), the
       item that crossed the line, and the next-step hint while
       locked — all computed from doneList, nothing invented. */
    contributors: Item[];
    unlockItem: Item | null;
    hint: string;
  };
  const badges: Badge[] = [
    {
      key: "first", name: "初露锋芒", desc: "完成第 1 件",
      icon: <Sparkle size={24} color="currentColor" />,
      iconLarge: <Sparkle size={46} color="currentColor" />,
      progress: total, goal: 1, unlockAt: nthAt(1),
      contributors: asc.slice(0, 1), unlockItem: asc[0] ?? null,
      hint: "完成第一件事，这颗星就点亮。",
    },
    {
      key: "ten", name: "十全十美", desc: "累计完成 10 件",
      icon: <TrophyIcon size={24} />, iconLarge: <TrophyIcon size={44} />,
      progress: total, goal: 10, unlockAt: nthAt(10),
      contributors: asc.slice(0, 10), unlockItem: asc[9] ?? null,
      hint: `再完成 ${Math.max(0, 10 - total)} 件就点亮。`,
    },
    {
      key: "fifty", name: "百星计划", desc: "累计完成 50 件",
      icon: <MedalIcon />, iconLarge: <MedalIcon size={46} />,
      progress: total, goal: 50, unlockAt: nthAt(50),
      contributors: asc.slice(0, 50), unlockItem: asc[49] ?? null,
      hint: `再完成 ${Math.max(0, 50 - total)} 件就点亮。`,
    },
    {
      key: "week", name: "坚持一周", desc: "连续 7 天有完成",
      icon: <FlameIcon />, iconLarge: <FlameIcon size={44} />,
      progress: bestStreak, goal: 7, unlockAt: streakUnlockAt,
      contributors: streakItems, unlockItem: streakUnlockItem,
      hint:
        streak > 0 && streak < 7
          ? `你已连续 ${streak} 天，再坚持 ${7 - streak} 天就点亮。`
          : "从今天起连续 7 天每天完成一件就点亮。",
    },
    {
      key: "burst", name: "一日三件", desc: "一天完成 3 件",
      icon: <BoltIcon />, iconLarge: <BoltIcon size={44} />,
      progress: maxDayCount, goal: 3, unlockAt: burstUnlockAt,
      contributors: burstItems, unlockItem: burstUnlockItem,
      hint:
        maxDayCount > 0
          ? `最亮的一天完成了 ${maxDayCount} 件，一天里完成 3 件就点亮。`
          : "一天里完成 3 件就点亮。",
    },
    {
      key: "early", name: "早起鸟", desc: "上午完成一件",
      icon: <SunriseIcon size={24} />, iconLarge: <SunriseIcon size={44} />,
      progress: early ? 1 : 0, goal: 1, unlockAt: early ? doneAt(early) : null,
      contributors: earlyItems, unlockItem: early ?? null,
      hint: "明天上午完成一件就点亮。",
    },
    {
      key: "night", name: "夜猫子", desc: "深夜完成一件",
      icon: <MoonIcon size={24} />, iconLarge: <MoonIcon size={42} />,
      progress: night ? 1 : 0, goal: 1, unlockAt: night ? doneAt(night) : null,
      contributors: nightItems, unlockItem: night ?? null,
      hint: "今晚深夜完成一件就点亮。",
    },
    {
      key: "cat", name: "分类达人", desc: "单分类完成 10 件",
      icon: <TagIcon size={24} />, iconLarge: <TagIcon size={42} />,
      progress: maxCatCount, goal: 10, unlockAt: catUnlockAt,
      contributors: catItems, unlockItem: catUnlockItem,
      hint: leadCategory
        ? `「${leadCategory}」再完成 ${Math.max(0, 10 - maxCatCount)} 件就点亮。`
        : "任一分类累计完成 10 件就点亮。",
    },
  ];
  const unlockedCount = badges.filter((b) => b.unlockAt !== null).length;
  const fmtDoneFull = (ms: number) => {
    const p = sh(ms);
    return `${p.y}年${p.mo + 1}月${p.d}日`;
  };
  const fmtUnlock = (ms: number) => {
    const p = sh(ms);
    return p.y === nowP.y
      ? `${p.mo + 1}月${p.d}日解锁`
      : `${p.y}年${p.mo + 1}月${p.d}日解锁`;
  };

  /* next cumulative milestone for the hero ring */
  const milestones = [1, 10, 50, 100, 200, 500, 1000];
  const nextMilestone = milestones.find((m) => m > total) ?? total;

  /* last 7 days rhythm */
  const week = Array.from({ length: 7 }, (_, k) => {
    const day = startOfDay(now) - (6 - k) * DAY;
    return { day, count: dayCounts.get(day) ?? 0, isToday: k === 6 };
  });
  const weekTotal = week.reduce((s, d) => s + d.count, 0);
  const weekMax = Math.max(0, ...week.map((d) => d.count));

  /* category rows: only categories that actually have completions,
     in the user's category order (same as 待办 chips/groups) */
  const catRank = new Map(categories.map((c, i) => [c.name, i]));
  const catRows = [...catCounts.entries()]
    .map(([name, count]) => ({ category: categoryOf(categories, name), count }))
    .sort(
      (a, b) =>
        (catRank.get(a.category.name) ?? Number.MAX_SAFE_INTEGER) -
        (catRank.get(b.category.name) ?? Number.MAX_SAFE_INTEGER),
    );
  const catMax = Math.max(1, ...catRows.map((r) => r.count));

  /* timeline groups, newest day first */
  const filtered = [...doneList]
    .filter((i) => catFilter === null || i.category === catFilter)
    .sort((a, b) => doneAt(b) - doneAt(a));
  const groups: Array<{ day: number; items: Item[] }> = [];
  for (const i of filtered) {
    const day = startOfDay(doneAt(i));
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(i);
    else groups.push({ day, items: [i] });
  }
  type TlMonth = { key: string; label: string; shortLabel: string; items: Item[] };
  const monthGroups: TlMonth[] = [];
  for (const i of filtered) {
    const p = sh(doneAt(i));
    const key = `${p.y}-${p.mo}`;
    const last = monthGroups[monthGroups.length - 1];
    if (last && last.key === key) last.items.push(i);
    else monthGroups.push({ key, label: `${p.y}年${p.mo + 1}月`, shortLabel: `${p.mo + 1}月`, items: [i] });
  }
  const yearGroups: Array<{
    key: string; label: string; count: number; months: TlMonth[];
  }> = [];
  for (const m of monthGroups) {
    const y = m.key.split("-")[0] ?? "";
    const last = yearGroups[yearGroups.length - 1];
    if (last && last.key === y) {
      last.months.push(m);
      last.count += m.items.length;
    } else {
      yearGroups.push({ key: y, label: `${y}年`, count: m.items.length, months: [m] });
    }
  }
  const tlDefaultOpen = new Set<string>([
    ...(monthGroups[0] ? [`m:${monthGroups[0].key}`] : []),
    ...(yearGroups[0] ? [`y:${yearGroups[0].key}`] : []),
  ]);
  const tlIsOpen = (key: string) =>
    tlOpen === null ? tlDefaultOpen.has(key) : tlOpen.has(key);
  const tlToggle = (key: string) => {
    const next = new Set(tlOpen ?? tlDefaultOpen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTlOpen(next);
  };
  const dayLabel = (day: number) => {
    const diff = Math.round((startOfDay(now) - day) / DAY);
    if (diff === 0) return "今天";
    if (diff === 1) return "昨天";
    const p = sh(day);
    return p.y === nowP.y
      ? `${p.mo + 1}月${p.d}日 ${WEEK[p.dow] ?? ""}`
      : `${p.y}年${p.mo + 1}月${p.d}日 ${WEEK[p.dow] ?? ""}`;
  };

  const card =
    "rounded-[24px] bg-white px-4 py-4 shadow-[0_6px_24px_rgba(22,26,34,0.05)]";
  const sectionHead = (title: string, right?: ReactNode) => (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-[16px] font-semibold text-[#161A22]">{title}</h2>
      {right}
    </div>
  );

  /* Row date: 今天 / 昨天 / 12月26日 （跨年带年） — the timeline
     itself already says 已完成， so rows show when, not that. */
  const doneDateLabel = (i: Item) => {
    const ms = doneAt(i);
    const diff = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
    if (diff === 0) return "今天";
    if (diff === 1) return "昨天";
    const p = sh(ms);
    return p.y === nowP.y ? `${p.mo + 1}月${p.d}日` : `${p.y}年${p.mo + 1}月${p.d}日`;
  };

  const timelineItems = (items: Item[]) => (
      <ul className="relative">
        <span
          aria-hidden="true"
          className="absolute bottom-3.5 left-[17.5px] top-3.5 w-px"
          style={{ background: "linear-gradient(180deg,rgba(217,169,63,0.45),rgba(217,169,63,0.12))" }}
        />
        {items.map((i) => {
          const c = categoryOf(categories, i.category);
          return (
            <li key={i.id} className="relative flex items-center gap-1">
              <button
                type="button"
                aria-label={`查看已完成：${i.title}，${i.category}，${doneDateLabel(i)}完成`}
                onClick={() => onOpenItem(i.id)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-1 py-2 text-left active:bg-[#F7F9FC]"
              >
                <span
                  aria-hidden="true"
                  className="relative z-10 flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-full bg-[#FBF3DF] ring-[3px] ring-white"
                >
                  <StarIcon size={12} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-[14.5px] font-medium leading-snug text-[#161A22]">
                    {i.title}
                  </span>
                  <span className="mt-[3px] flex flex-wrap items-center gap-1.5">
                    <span
                      className="flex items-center gap-1 rounded-full px-1.5 py-px text-[10.5px] font-medium"
                      style={{ background: `${c.color}1A`, color: c.color }}
                    >
                      <CategoryIcon name={c.name} size={10} />
                      {c.name}
                    </span>
                    <span className="mono text-[11.5px] text-[#9AA3B2]">
                      {doneDateLabel(i)}
                    </span>
                    {i.important && <StarIcon size={12} />}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
  );

  const openBadge = badgeIdx !== null ? (badges[badgeIdx] ?? null) : null;
  const stepBadge = (dir: number) => {
    setBadgeDir(dir);
    setBadgeIdx((i) =>
      i === null ? i : (i + dir + badges.length) % badges.length,
    );
  };

  return (
    <div>
      <ReviewSky
        doneList={doneList}
        categories={categories}
        now={now}
        active={active}
        total={total}
        monthCount={monthCount}
        streak={streak}
        nextMilestone={nextMilestone}
        onRestore={onRestore}
        onExpandedChange={onSkyExpandedChange}
      />
      <div className="relative z-10 -mt-7 space-y-3">
      {/* ---------- achievement badges, horizontal scroll ---------- */}
      <section aria-label={`成就徽章，已解锁 ${unlockedCount} 个，共 ${badges.length} 个`} style={{ animationDelay: "60ms" }}>
        <div className="flex items-baseline justify-between gap-3 px-0.5">
          <h2 className="text-[16px] font-semibold text-[#161A22]">成就徽章</h2>
          <span className="mono rounded-full bg-[#FBF3DF] px-2.5 py-1 text-[11px] font-medium text-[#C9932B]">
            已解锁 {unlockedCount}/{badges.length}
          </span>
        </div>
        <div
          className="-mx-4 mt-2.5 flex gap-2.5 overflow-x-auto px-4 pb-1"
          style={{ scrollbarWidth: "none" }}
        >
          {badges.map((b, idx) => {
            const unlocked = b.unlockAt !== null;
            return (
              <button
                type="button"
                key={b.key}
                aria-label={
                  unlocked
                    ? `徽章 ${b.name}，${b.desc}，${fmtUnlock(b.unlockAt as number)}，点开详情`
                    : `徽章 ${b.name}，${b.desc}，进度 ${Math.min(b.progress, b.goal)}/${b.goal}，未解锁，点开详情`
                }
                onClick={() => {
                  setBadgeDir(1);
                  setBadgeIdx(idx);
                }}
                className="w-[108px] shrink-0 rounded-[20px] px-3 py-2.5 text-center shadow-[0_6px_24px_rgba(22,26,34,0.05)] transition-transform active:scale-[0.97]"
                style={
                  unlocked
                    ? {
                        background: "linear-gradient(180deg,#FDF6E3 0%,#FFFFFF 72%)",
                        boxShadow: "inset 0 0 0 1px rgba(217,169,63,0.4), 0 6px 24px rgba(22,26,34,0.05)",
                      }
                    : { background: "#FFFFFF" }
                }
              >
                <span
                  aria-hidden="true"
                  className="mx-auto flex h-[42px] w-[42px] items-center justify-center rounded-full"
                  style={
                    unlocked
                      ? {
                          background: "linear-gradient(145deg,#F0C75E 0%,#C9932B 100%)",
                          color: "#FFFFFF",
                          boxShadow: "0 6px 16px rgba(201,147,43,0.38)",
                        }
                      : { background: "#EEF1F6", color: "#B6BECB" }
                  }
                >
                  {b.icon}
                </span>
                <p
                  className={`mt-2.5 text-[14px] font-semibold leading-tight ${
                    unlocked ? "text-[#161A22]" : "text-[#8A93A3]"
                  }`}
                >
                  {b.name}
                </p>
                <p className="mt-1 min-h-[20px] text-[11px] leading-snug text-[#8A93A3]">
                  {b.desc}
                </p>
                {unlocked ? (
                  <p className="mono mt-1.5 text-[11px] font-medium text-[#C9932B]">
                    {fmtUnlock(b.unlockAt as number)}
                  </p>
                ) : (
                  <div className="mt-1.5">
                    <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-[#EEF1F6]">
                      <div
                        className="h-full rounded-full bg-[#D9A93F]"
                        style={{ width: `${Math.min(100, (b.progress / b.goal) * 100)}%` }}
                      />
                    </div>
                    <p className="mono mt-1.5 text-[11px] text-[#B6BECB]">
                      {Math.min(b.progress, b.goal)}/{b.goal}
                    </p>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </section>


      {/* ---------- badge detail sheet: tap any badge, locked or not ---------- */}
      {openBadge !== null && badgeIdx !== null && createPortal(
        <div
          className="fixed inset-0 z-50"
          role="dialog"
          aria-modal="true"
          aria-label={`徽章详情：${openBadge.name}`}
        >
          <button
            type="button"
            aria-label="关闭徽章详情"
            onClick={() => setBadgeIdx(null)}
            className="absolute inset-0 h-full w-full bg-[#0A1128]/50 backdrop-blur-[3px]"
          />
          <div className="absolute inset-x-0 bottom-0">
            <div className="mx-auto w-full max-w-[560px] px-3 pb-safe">
              <div
                className="badge-sheet-up mb-3 max-h-[88dvh] overflow-y-auto rounded-[28px] bg-white shadow-[0_24px_64px_rgba(4,8,26,0.45)]"
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (t) {
                    badgeTouch.current = {
                      x: t.clientX,
                      y: t.clientY,
                      scrollTop: e.currentTarget.scrollTop,
                    };
                  }
                }}
                onTouchEnd={(e) => {
                  const start = badgeTouch.current;
                  badgeTouch.current = null;
                  const t = e.changedTouches[0];
                  if (!start || !t) return;
                  const dx = t.clientX - start.x;
                  const dy = t.clientY - start.y;
                  if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
                    stepBadge(dx < 0 ? 1 : -1);
                  } else if (dy > 80 && start.scrollTop <= 0) {
                    setBadgeIdx(null);
                  }
                }}
              >
                {/* navy star header: deep sky, fine star-track arcs,
                    micro gold particles — quiet, not glittery */}
                <div
                  className="relative overflow-hidden px-5 pb-7 pt-3 text-center text-white"
                  style={{
                    background:
                      "radial-gradient(120% 90% at 50% 0%, #16295C 0%, #0C1D42 46%, #060D22 100%)",
                  }}
                >
                  <svg
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1/2 top-[54px] -translate-x-1/2"
                    width="340" height="190" viewBox="0 0 340 190" fill="none"
                  >
                    <ellipse cx="170" cy="95" rx="162" ry="58" stroke="rgba(240,199,94,0.20)" strokeWidth="0.7" transform="rotate(-8 170 95)" />
                    <ellipse cx="170" cy="95" rx="128" ry="44" stroke="rgba(255,255,255,0.10)" strokeWidth="0.6" transform="rotate(-8 170 95)" />
                    <ellipse cx="170" cy="95" rx="196" ry="72" stroke="rgba(255,255,255,0.06)" strokeWidth="0.6" transform="rotate(-8 170 95)" />
                    <circle cx="318" cy="62" r="1.8" fill="#F0C75E" opacity="0.85" />
                    <circle cx="34" cy="128" r="1.4" fill="#F0C75E" opacity="0.6" />
                  </svg>
                  {[
                    [7, 16, 1.6], [15, 58, 1.1], [24, 28, 1], [71, 14, 1.2],
                    [85, 40, 1.7], [93, 68, 1.1], [65, 80, 1], [37, 10, 1.1],
                    [53, 90, 1.2], [11, 84, 1], [45, 22, 0.9], [79, 88, 0.9],
                    [30, 76, 0.9], [90, 22, 1],
                  ].map(([x, y, r], i) => (
                    <span
                      key={i}
                      aria-hidden="true"
                      className="pointer-events-none absolute rounded-full bg-[#F0C75E]"
                      style={{
                        left: `${x}%`, top: `${y}%`, width: r, height: r,
                        opacity: 0.25 + (i % 4) * 0.13,
                        boxShadow: "0 0 5px rgba(240,199,94,0.55)",
                      }}
                    />
                  ))}
                  <div aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-white/25" />
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={() => setBadgeIdx(null)}
                    className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white/75 backdrop-blur-md active:bg-white/15"
                  >
                    <CloseIcon size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="上一枚徽章"
                    onClick={() => stepBadge(-1)}
                    className="absolute left-3.5 top-[112px] flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-white/[0.05] text-white/70 backdrop-blur-md active:bg-white/12"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M14.5 5.5L8 12l6.5 6.5" {...stroke} strokeWidth={1.8} />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label="下一枚徽章"
                    onClick={() => stepBadge(1)}
                    className="absolute right-3.5 top-[112px] flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-white/[0.05] text-white/70 backdrop-blur-md active:bg-white/12"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M9.5 5.5L16 12l-6.5 6.5" {...stroke} strokeWidth={1.8} />
                    </svg>
                  </button>

                  <div key={openBadge.key} className="badge-swap" style={{ ["--badge-from" as string]: `${badgeDir * 26}px` }}>
                    <div className="relative mx-auto mt-5 h-[116px] w-[116px]">
                      {/* soft halo behind the medallion */}
                      <span
                        aria-hidden="true"
                        className="absolute left-1/2 top-1/2 h-[104px] w-[104px] -translate-x-1/2 -translate-y-1/2 rounded-full"
                        style={{
                          background:
                            openBadge.unlockAt !== null
                              ? "radial-gradient(circle, rgba(240,199,94,0.38) 0%, rgba(240,199,94,0.12) 55%, transparent 72%)"
                              : "radial-gradient(circle, rgba(140,160,200,0.16) 0%, transparent 70%)",
                        }}
                      />
                      {openBadge.unlockAt === null ? (
                        <svg
                          aria-hidden="true"
                          className="absolute inset-0 -rotate-90"
                          width="116" height="116" viewBox="0 0 116 116"
                        >
                          <circle cx="58" cy="58" r="54" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2" />
                          <circle
                            cx="58" cy="58" r="54" fill="none"
                            stroke="#D9A93F" strokeWidth="2" strokeLinecap="round"
                            strokeDasharray={2 * Math.PI * 54}
                            strokeDashoffset={
                              2 * Math.PI * 54 *
                              (1 - Math.min(1, openBadge.progress / openBadge.goal))
                            }
                          />
                        </svg>
                      ) : (
                        /* outer fine ring, clear of the medallion */
                        <span
                          aria-hidden="true"
                          className="absolute inset-0 rounded-full"
                          style={{ boxShadow: "inset 0 0 0 0.5px rgba(240,199,94,0.45)" }}
                        />
                      )}
                      <span
                        aria-hidden="true"
                        className="badge-glow absolute left-1/2 top-1/2 flex h-[98px] w-[98px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
                        style={
                          openBadge.unlockAt !== null
                            ? {
                                /* champagne metal: lit from upper-left,
                                   deepening to bronze at the rim */
                                background:
                                  "radial-gradient(circle at 32% 26%, #FFF3CF 0%, #F6D98A 30%, #E3B34E 62%, #B9822A 100%)",
                                color: "#8A5E14",
                                boxShadow:
                                  "0 0 0 0.5px rgba(246,217,138,0.8), 0 0 26px 2px rgba(240,199,94,0.32), 0 16px 32px rgba(0,0,0,0.4), inset 0 1px 1px rgba(255,255,255,0.75), inset 0 -6px 12px rgba(122,85,16,0.35)",
                              }
                            : {
                                background:
                                  "radial-gradient(circle at 32% 26%, #33415F 0%, #22304E 55%, #16223C 100%)",
                                color: "#8A97B0",
                                boxShadow:
                                  "inset 0 0 0 0.5px rgba(255,255,255,0.14), inset 0 1px 1px rgba(255,255,255,0.12), 0 12px 26px rgba(0,0,0,0.35)",
                              }
                        }
                      >
                        {/* engraved inner ring */}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-[7px] rounded-full"
                          style={{
                            boxShadow:
                              openBadge.unlockAt !== null
                                ? "inset 0 0 0 0.5px rgba(122,85,16,0.45), 0 0.5px 0 rgba(255,243,207,0.55)"
                                : "inset 0 0 0 0.5px rgba(255,255,255,0.13)",
                          }}
                        />
                        <span
                          className="relative flex items-center justify-center"
                          style={
                            openBadge.unlockAt !== null
                              ? { filter: "drop-shadow(0 1px 0 rgba(255,243,207,0.65))" }
                              : undefined
                          }
                        >
                          {openBadge.iconLarge}
                        </span>
                      </span>
                    </div>
                    <h2 className="mt-5 pl-[0.24em] text-[21px] font-semibold leading-tight tracking-[0.24em]">
                      {openBadge.name}
                    </h2>
                    <p className="mt-1.5 text-xs tracking-[0.08em] text-white/50">{openBadge.desc}</p>
                    <p
                      className={`mono mt-4 inline-block rounded-full px-3.5 py-[5px] text-[11px] tracking-[0.06em] ${
                        openBadge.unlockAt !== null
                          ? "bg-[#F0C75E]/[0.07] text-[#F0C75E]"
                          : "bg-white/[0.05] text-white/60"
                      }`}
                      style={{
                        boxShadow:
                          openBadge.unlockAt !== null
                            ? "inset 0 0 0 0.5px rgba(240,199,94,0.55)"
                            : "inset 0 0 0 0.5px rgba(255,255,255,0.16)",
                      }}
                    >
                      {openBadge.unlockAt !== null
                        ? `已解锁 · ${fmtDoneFull(openBadge.unlockAt)}`
                        : `未解锁 · ${Math.min(openBadge.progress, openBadge.goal)}/${openBadge.goal}`}
                    </p>
                  </div>
                </div>

                {/* body */}
                <div
                  key={`body-${openBadge.key}`}
                  className="badge-swap px-6 pb-6 pt-5"
                  style={{ ["--badge-from" as string]: `${badgeDir * 26}px` }}
                >
                  {openBadge.unlockAt !== null ? (
                    /* 达成那件： no box — a fine gold rule, a small
                       label, the title carrying the weight */
                    <div>
                      <p className="flex items-center gap-2.5 text-[11px] font-medium tracking-[0.22em] text-[#C9932B]">
                        达成那件
                        <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-[#D9A93F]/50 to-transparent" />
                      </p>
                      {openBadge.unlockItem ? (
                        <>
                          <p className="mt-2.5 text-[17px] font-semibold leading-snug tracking-wide text-[#161A22]">
                            {openBadge.unlockItem.title}
                          </p>
                          <p className="mono mt-1 text-xs tracking-wide text-[#8A93A3]">
                            {openBadge.unlockItem.category} · {fmtDoneFull(doneAt(openBadge.unlockItem))} 完成
                          </p>
                        </>
                      ) : (
                        <p className="mono mt-2.5 text-[13px] text-[#5B6577]">
                          {fmtDoneFull(openBadge.unlockAt)} 解锁
                        </p>
                      )}
                    </div>
                  ) : (
                    <div>
                      <div className="flex items-baseline justify-between">
                        <p className="text-[13px] text-[#3A4353]">
                          还差{" "}
                          <span className="mono font-semibold text-[#C9932B]">
                            {openBadge.goal - Math.min(openBadge.progress, openBadge.goal)}
                          </span>
                        </p>
                        <p className="mono text-xs text-[#8A93A3]">
                          {Math.min(openBadge.progress, openBadge.goal)}/{openBadge.goal}
                        </p>
                      </div>
                      <div aria-hidden="true" className="mt-2.5 h-1 overflow-hidden rounded-full bg-[#EEF1F6]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.min(100, (openBadge.progress / openBadge.goal) * 100)}%`,
                            background: "linear-gradient(90deg,#E3B34E 0%,#C9932B 100%)",
                          }}
                        />
                      </div>
                      <p className="mt-3 text-[13px] leading-relaxed text-[#5B6577]">
                        {openBadge.hint}
                      </p>
                    </div>
                  )}

                  <div className="mt-6 flex items-baseline justify-between border-t border-[#F0F2F6] pt-4">
                    <h3 className="text-[11px] font-medium tracking-[0.22em] text-[#8A93A3]">
                      为它点亮的星
                    </h3>
                    <span className="mono text-[11px] text-[#B6BECB]">
                      共 {openBadge.contributors.length} 件
                    </span>
                  </div>
                  {openBadge.contributors.length === 0 ? (
                    <p className="py-5 text-center text-[13px] text-[#B6BECB]">
                      还没有为它点亮的星
                    </p>
                  ) : (
                    <>
                      <ul className="divide-y divide-[#F0F2F6]">
                        {[...openBadge.contributors].reverse().slice(0, 5).map((i) => {
                          const isUnlock = openBadge.unlockItem?.id === i.id;
                          return (
                            <li key={i.id} className="flex items-center gap-3 py-3">
                              <span
                                aria-hidden="true"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                                style={{
                                  background: isUnlock
                                    ? "radial-gradient(circle at 35% 30%, #FFF3CF, #F0C75E 70%, #D9A93F)"
                                    : "#FBF6E9",
                                  boxShadow: isUnlock
                                    ? "0 2px 8px rgba(201,147,43,0.35), inset 0 0 0 0.5px rgba(201,147,43,0.5)"
                                    : "inset 0 0 0 0.5px rgba(217,169,63,0.35)",
                                }}
                              >
                                <Sparkle size={13} color={isUnlock ? "#8A5E14" : "#D9A93F"} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span
                                  className={`block truncate text-sm leading-snug text-[#161A22] ${
                                    isUnlock ? "font-semibold" : "font-medium"
                                  }`}
                                >
                                  {i.title}
                                </span>
                                <span className="mono mt-0.5 block text-[11px] tracking-wide text-[#8A93A3]">
                                  {i.category} · {fmtDoneFull(doneAt(i))}
                                </span>
                              </span>
                              {isUnlock && (
                                <span
                                  className="shrink-0 rounded-full px-2 py-[3px] text-[10px] font-medium tracking-[0.08em] text-[#C9932B]"
                                  style={{ boxShadow: "inset 0 0 0 0.5px rgba(217,169,63,0.55)" }}
                                >
                                  达成那件
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {openBadge.contributors.length > 5 && (
                        <p className="mono mt-2.5 text-center text-[11px] text-[#B6BECB]">
                          共 {openBadge.contributors.length} 件，只列最近 5 件
                        </p>
                      )}
                    </>
                  )}

                  {/* dots: small and quiet */}
                  <div className="mt-5 flex items-center justify-center gap-1" role="group" aria-label="切换徽章">
                    {badges.map((b, idx) => (
                      <button
                        key={b.key}
                        type="button"
                        aria-label={`切换到徽章 ${b.name}`}
                        aria-current={idx === badgeIdx ? "true" : undefined}
                        onClick={() => {
                          setBadgeDir(idx > badgeIdx ? 1 : -1);
                          setBadgeIdx(idx);
                        }}
                        className="flex h-5 min-h-0 items-center justify-center px-1"
                      >
                        <span
                          aria-hidden="true"
                          className="block h-1 rounded-full transition-all"
                          style={{
                            width: idx === badgeIdx ? 14 : 4,
                            background: idx === badgeIdx ? "#C9932B" : "#DDE3EC",
                          }}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {total > 0 && (
        <>
          {/* ---------- last 7 days rhythm ---------- */}
          <section aria-label={`本周节奏，最近 7 天完成 ${weekTotal} 件`} className={card} style={{ animationDelay: "120ms" }}>
            {sectionHead(
              "本周节奏",
              <span className="mono text-[12px] text-[#8A93A3]">
                最近 7 天 · 共 {weekTotal} 件
              </span>,
            )}
            <div className="mt-2 flex items-end gap-2">
              {week.map((d, idx) => {
                const p = sh(d.day);
                const isMax = weekMax > 0 && d.count === weekMax;
                const h = d.count === 0 ? 4 : 8 + (d.count / weekMax) * 34;
                return (
                  <div key={d.day} className="flex min-w-0 flex-1 flex-col items-center">
                    <span
                      className={`mono text-[12px] leading-none ${
                        d.count === 0
                          ? "text-[#C9D2DF]"
                          : isMax
                            ? "font-semibold text-[#C9932B]"
                            : "text-[#5B6577]"
                      }`}
                    >
                      {d.count}
                    </span>
                    <div className="mt-1.5 flex h-[46px] w-full items-end justify-center">
                      <div
                        aria-hidden="true"
                        className="w-full max-w-[26px] rounded-t-[8px] rounded-b-[4px]"
                        style={{
                          height: h,
                          animationDelay: `${idx * 45}ms`,
                          background:
                            d.count === 0
                              ? "#EEF1F6"
                              : isMax
                                ? "linear-gradient(180deg,#F0C75E 0%,#D9A93F 100%)"
                                : "linear-gradient(180deg,#3E7BFF 0%,#1B3A7A 100%)",
                        }}
                      />
                    </div>
                    <span
                      className={`mt-2 text-[11px] leading-none ${
                        d.isToday ? "font-semibold text-[#2B6BFF]" : "text-[#8A93A3]"
                      }`}
                    >
                      {d.isToday ? "今天" : WEEK[p.dow]}
                    </span>
                    <span className="mono mt-1 text-[10px] leading-none text-[#B6BECB]">
                      {p.mo + 1}/{p.d}
                    </span>
                  </div>
                );
              })}
            </div>
            <div aria-hidden="true" className="mt-2 border-t border-[#F0F3F8] pt-2">
              <p className="text-center text-[11.5px] text-[#8A93A3]">
                {weekMax > 0
                  ? `最亮的一天完成了 ${weekMax} 件`
                  : "最近 7 天还没有完成，今天点亮一颗"}
              </p>
            </div>
          </section>

          {/* ---------- category review; tap to filter the timeline ---------- */}
          <section aria-label="分类回顾" className={card} style={{ animationDelay: "180ms" }}>
            {sectionHead(
              "分类回顾",
              <span className="text-[12px] text-[#B6BECB]">点分类筛选下方时间线</span>,
            )}
            <div className="mt-2">
              {catRows.map(({ category: c, count }) => {
                const selected = catFilter === c.name;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={`分类 ${c.name}，完成 ${count} 件${selected ? "，已筛选，再点清除" : "，点按筛选时间线"}`}
                    aria-pressed={selected}
                    onClick={() => setCatFilter(selected ? null : c.name)}
                    className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors active:opacity-80"
                    style={selected ? { background: `${c.color}14` } : undefined}
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full"
                      style={{ background: `${c.color}1F`, color: c.color }}
                    >
                      <CategoryIcon name={c.name} size={16} />
                    </span>
                    <span className="w-[52px] shrink-0 truncate text-[14.5px] font-medium text-[#161A22]">
                      {c.name}
                    </span>
                    <span aria-hidden="true" className="h-[6px] min-w-0 flex-1 overflow-hidden rounded-full bg-[#EEF1F6]">
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${(count / catMax) * 100}%`, background: c.color }}
                      />
                    </span>
                    <span className="mono shrink-0 text-[14px] font-semibold text-[#161A22]">
                      {count}
                      <span className="ml-0.5 text-[11px] font-normal text-[#B6BECB]">件</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </>
      )}

      {/* ---------- completion timeline ---------- */}
      <section
        aria-label={`完成时间线${catFilter ? `，已筛选分类 ${catFilter}` : ""}，共 ${filtered.length} 件`}
        className={card}
        style={{ animationDelay: "240ms" }}
      >
        {sectionHead(
          "完成时间线",
          catFilter ? (
            <button
              type="button"
              aria-label={`清除分类筛选 ${catFilter}`}
              onClick={() => setCatFilter(null)}
              className="flex min-h-8 items-center gap-1 rounded-full bg-[#FBF3DF] px-3 text-[12px] font-medium text-[#C9932B] active:opacity-75"
            >
              {catFilter}
              <CloseIcon size={12} />
            </button>
          ) : (
            <span className="mono text-[12px] text-[#8A93A3]">共 {total} 件</span>
          ),
        )}
        {total > 0 && (
          <div
            className="mt-3 flex rounded-full bg-[#F3F5F8] p-1"
            role="group"
            aria-label="完成时间线分组方式"
          >
            {(
              [
                ["day", "按日"],
                ["month", "按月"],
                ["year", "按年"],
              ] as Array<["day" | "month" | "year", string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-label={`${label}回顾完成时间线`}
                aria-pressed={tlMode === mode}
                onClick={() => setTlMode(mode)}
                className={`min-h-9 flex-1 rounded-full text-sm transition-colors ${
                  tlMode === mode
                    ? "bg-white font-medium text-[#161A22] shadow-[0_2px_8px_rgba(22,26,34,0.08)]"
                    : "text-[#8A93A3] active:text-[#3A4353]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {total === 0 ? (
          <div className="px-2 pb-4 pt-8 text-center">
            <span aria-hidden="true" className="mx-auto block w-fit opacity-35">
              <Sparkle size={34} color="#8A93A3" />
            </span>
            <p className="mt-3 text-[15px] font-medium text-[#161A22]">还没有完成的事项</p>
            <p className="mx-auto mt-1 max-w-[260px] text-[13px] leading-relaxed text-[#8A93A3]">
              做完一件打个勾，它就会变成一颗星，留在这里回顾。
            </p>
            <button
              type="button"
              aria-label="去首页看看今天的待办"
              onClick={onGoHome}
              className="mt-4 min-h-11 rounded-full bg-[#2B6BFF] px-5 text-sm font-medium text-white shadow-[0_6px_16px_rgba(43,107,255,0.3)] active:opacity-85"
            >
              看看今天的待办
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-2 pb-4 pt-8 text-center">
            <p className="text-sm text-[#8A93A3]">「{catFilter}」里还没有完成的事。</p>
            <button
              type="button"
              aria-label="清除分类筛选，看全部完成"
              onClick={() => setCatFilter(null)}
              className="mt-3 min-h-10 px-4 text-sm font-medium text-[#2B6BFF] active:opacity-70"
            >
              看全部
            </button>
          </div>
        ) : tlMode === "day" ? (
          groups.map((g) => (
            <div key={g.day}>
              <div className="mb-1 mt-4 flex items-center gap-3 first:mt-3">
                <h3 className="shrink-0 text-[14px] font-semibold text-[#161A22]">
                  {dayLabel(g.day)}
                </h3>
                <span aria-hidden="true" className="h-px flex-1 bg-[#F0F3F8]" />
                <span className="mono shrink-0 text-[11px] text-[#B6BECB]">
                  {g.items.length} 件
                </span>
              </div>
              {timelineItems(g.items)}
            </div>
          ))
        ) : tlMode === "month" ? (
          monthGroups.map((m) => {
            const open = tlIsOpen(`m:${m.key}`);
            return (
              <div key={m.key}>
                <button
                  type="button"
                  aria-label={`${m.label}，完成 ${m.items.length} 件，${open ? "收起" : "展开"}明细`}
                  aria-expanded={open}
                  onClick={() => tlToggle(`m:${m.key}`)}
                  className="mt-3 flex min-h-11 w-full items-center gap-3 rounded-2xl px-1 text-left active:bg-[#F7F9FC]"
                >
                  <span className="shrink-0 text-[15px] font-semibold text-[#161A22]">
                    {m.label}
                  </span>
                  <span aria-hidden="true" className="h-px flex-1 bg-[#F0F3F8]" />
                  <span className="mono shrink-0 text-[11px] text-[#B6BECB]">
                    {m.items.length} 件
                  </span>
                  <span className="shrink-0 text-[#B6BECB]">
                    <ChevronIcon up={open} />
                  </span>
                </button>
                {open && timelineItems(m.items)}
              </div>
            );
          })
        ) : (
          yearGroups.map((y) => {
            const yOpen = tlIsOpen(`y:${y.key}`);
            return (
              <div key={y.key}>
                <button
                  type="button"
                  aria-label={`${y.label}，完成 ${y.count} 件，${yOpen ? "收起" : "展开"}到月`}
                  aria-expanded={yOpen}
                  onClick={() => tlToggle(`y:${y.key}`)}
                  className="mt-3 flex min-h-11 w-full items-center gap-3 rounded-2xl px-1 text-left active:bg-[#F7F9FC]"
                >
                  <span className="shrink-0 text-[16px] font-semibold text-[#161A22]">
                    {y.label}
                  </span>
                  <span aria-hidden="true" className="h-px flex-1 bg-[#F0F3F8]" />
                  <span className="mono shrink-0 text-[11px] text-[#B6BECB]">
                    {y.count} 件
                  </span>
                  <span className="shrink-0 text-[#B6BECB]">
                    <ChevronIcon up={yOpen} />
                  </span>
                </button>
                {yOpen &&
                  y.months.map((m) => {
                    const open = tlIsOpen(`m:${m.key}`);
                    return (
                      <div key={m.key} className="ml-3">
                        <button
                          type="button"
                          aria-label={`${y.label}${m.shortLabel}，完成 ${m.items.length} 件，${open ? "收起" : "展开"}明细`}
                          aria-expanded={open}
                          onClick={() => tlToggle(`m:${m.key}`)}
                          className="mt-1 flex min-h-10 w-full items-center gap-3 rounded-2xl px-1 text-left active:bg-[#F7F9FC]"
                        >
                          <span className="shrink-0 text-[14px] font-medium text-[#3A4353]">
                            {m.shortLabel}
                          </span>
                          <span aria-hidden="true" className="h-px flex-1 bg-[#F0F3F8]" />
                          <span className="mono shrink-0 text-[11px] text-[#B6BECB]">
                            {m.items.length} 件
                          </span>
                          <span className="shrink-0 text-[#B6BECB]">
                            <ChevronIcon up={open} />
                          </span>
                        </button>
                        {open && timelineItems(m.items)}
                      </div>
                    );
                  })}
              </div>
            );
          })
        )}
      </section>
      </div>
    </div>
  );
}

function MePage({
  stats,
  settings,
  logs,
  now,
  onUpdate,
  onTestEmail,
  onError,
}: {
  stats: { today: number; recent: number; later: number; done: number };
  settings: Settings | null;
  logs: EmailLog[];
  now: number;
  onUpdate: (patch: Partial<Settings>) => Promise<void>;
  onTestEmail: () => Promise<void>;
  onError: (e: unknown) => void;
}) {
  /* Trial copy: the profile line is whoever opened the space, not the
     original owner. Share-link guests have no name, so they are 我. */
  const viewer = useSpaceViewer();
  const displayName = viewer?.you.name?.trim() || "我";
  const [email, setEmail] = useState("");
  const [emailDirty, setEmailDirty] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [emailEditing, setEmailEditing] = useState(false);
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    if (settings && !emailDirty) setEmail(settings.email);
  }, [settings, emailDirty]);

  const save = (patch: Partial<Settings>) => {
    void onUpdate(patch).catch(onError);
  };
  const saveEmail = () => {
    const v = email.trim();
    /* Empty clears the address (and the server turns the daily
       summary off with it); a non-empty value must look like mail. */
    if (v !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      setEmailError("邮箱格式不对，检查一下再保存。");
      return;
    }
    setEmailError("");
    setEmailDirty(false);
    setEmailEditing(false);
    save({ email: v });
  };
  const card =
    "rounded-[20px] bg-white px-4 py-1.5 shadow-[0_4px_20px_rgba(22,26,34,0.04)] ring-1 ring-black/[0.03]";
  /* Log date: 今天 / 昨天 / 12月25日 （跨年带年） — never 逾期 wording. */
  const logDateLabel = (ms: number) => {
    const diff = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
    if (diff === 0) return "今天";
    if (diff === 1) return "昨天";
    const p = sh(ms);
    return p.y === sh(now).y
      ? `${p.mo + 1}月${p.d}日`
      : `${p.y}年${p.mo + 1}月${p.d}日`;
  };
  const kindLabel: Record<EmailLog["kind"], string> = {
    test: "测试",
    due: "到点",
    advance: "提前",
    overdue: "逾期",
    daily: "每日汇总",
  };
  const statusLabel: Record<EmailLog["status"], string> = {
    pending: "待发送",
    sent: "已发送",
    failed: "发送失败",
  };
  const statusColor: Record<EmailLog["status"], string> = {
    pending: "#D9A93F",
    sent: "#1E9E6A",
    failed: "#D64545",
  };
  /* Only the daily-summary switch is shown (date-only reminders);
     legacy due/advance/overdue flags must not claim 已开启. */
  const anyEmailOn = !!(settings && settings.dailySummary && settings.email);
  const statCols = [
    { label: "今天", value: stats.today, dot: "#101C3E" },
    { label: "近期", value: stats.recent, dot: "#6EA8FF" },
    { label: "以后", value: stats.later, dot: "#C9A24B" },
  ];
  return (
    <div className="space-y-5 px-0.5 pt-6">
      {/* profile: one quiet line — small avatar, name, motto */}
      <section aria-label="我的" className="flex items-center gap-3 px-1">
        <span
          aria-hidden="true"
          className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-[16px] font-semibold tracking-wide text-[#101C3E] shadow-[0_2px_10px_rgba(22,26,34,0.06)] ring-1 ring-[#E9D9AC]"
        >
          {displayName.slice(0, 1).toUpperCase()}
          <span className="absolute bottom-[3px] right-[3px] h-[5px] w-[5px] rounded-full bg-[#C9A24B]" />
        </span>
        <div className="min-w-0">
          <h1 className="text-[17px] font-semibold leading-tight tracking-[0.18em] text-[#161A22]">{displayName}</h1>
          <p className="mt-0.5 flex items-center gap-1.5 text-[12px] tracking-wide text-[#9AA3B2]">
            <span aria-hidden="true" className="h-[3px] w-[3px] rounded-full bg-[#C9A24B]" />
            别忘了每一件
          </p>
        </div>
        <span aria-hidden="true" className="ml-auto shrink-0 opacity-80">
          <Sparkle size={15} color="#C9A24B" />
        </span>
      </section>

      {/* three counts in one small card, hairline-divided */}
      <section
        aria-label="事项概览"
        className="grid grid-cols-3 rounded-[20px] bg-white px-2 py-4 shadow-[0_4px_20px_rgba(22,26,34,0.04)] ring-1 ring-black/[0.03]"
      >
        {statCols.map((s, i) => (
          <div
            key={s.label}
            className={`text-center ${i > 0 ? "border-l border-[#EEF1F6]" : ""}`}
          >
            <p className="mono text-[21px] font-medium leading-none tracking-tight text-[#161A22]">
              {s.value}
            </p>
            <p className="mt-2 flex items-center justify-center gap-1.5 text-[11px] tracking-[0.16em] text-[#9AA3B2]">
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] rounded-full"
                style={{ background: s.dot }}
              />
              {s.label}
            </p>
          </div>
        ))}
      </section>

      {/* email reminders */}
      <section aria-label="邮箱提醒" className={card}>
        <div className="flex items-center gap-3 pb-1 pt-3">
          <h2 className="flex-1 text-[12.5px] font-medium tracking-[0.2em] text-[#9AA3B2]">邮箱提醒</h2>
          <span
            className={`flex items-center gap-1.5 text-[11.5px] font-medium ${
              anyEmailOn ? "text-[#1E9E6A]" : "text-[#9AA3B2]"
            }`}
          >
            <span
              aria-hidden="true"
              className="h-[5px] w-[5px] rounded-full"
              style={{ background: anyEmailOn ? "#1E9E6A" : "#B6BECB" }}
            />
            {settings ? (anyEmailOn ? "已开启" : "已关闭") : "读取中"}
          </span>
        </div>

        <div className="flex min-h-[52px] items-center gap-3 border-b border-[#F0F2F6] py-2.5">
          <IconCircle tint="#EEF2FA" color="#1B3A7A">
            <MailIcon size={15} />
          </IconCircle>
          <div className="min-w-0 flex-1">
            <p className="text-[14.5px] leading-snug text-[#161A22]">收件邮箱</p>
            <p className="mt-0.5 truncate text-[12.5px] leading-snug text-[#9AA3B2]">
              {settings?.email || "未设置"}
            </p>
          </div>
          <button
            type="button"
            aria-label="修改收件邮箱"
            aria-expanded={emailEditing}
            onClick={() => {
              setEmail(settings?.email ?? email);
              setEmailDirty(false);
              setEmailError("");
              setEmailEditing((v) => !v);
            }}
            className="min-h-11 shrink-0 px-1 text-[13.5px] font-medium text-[#2B6BFF] active:opacity-70"
          >
            {emailEditing ? "收起" : "修改"}
          </button>
        </div>
        {emailEditing && (
          <div className="sheet-up border-b border-[#F0F2F6] py-3">
            <div className="flex gap-2">
              <input
                {...FIELDS.updateSettings.email}
                id="reminder-email"
                type="email"
                autoFocus
                aria-label="收件邮箱"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setEmailDirty(true);
                  setEmailError("");
                }}
                placeholder="name@example.com"
                className="min-h-11 min-w-0 flex-1 rounded-full border border-[#E7EBF1] bg-white px-4 text-[15px] text-[#161A22]"
              />
              <button
                type="button"
                aria-label="保存邮箱"
                onClick={saveEmail}
                className="min-h-11 shrink-0 rounded-full bg-[#101C3E] px-4 text-sm font-medium text-white active:opacity-85"
              >
                保存
              </button>
            </div>
            {emailError && (
              <p role="alert" className="mt-1.5 text-[13px] text-[#D64545]">
                {emailError}
              </p>
            )}
          </div>
        )}

        {settings ? (
          <div>
            <Switch
              label="每日早晨汇总"
              hint="汇总今天要做的事，逾期一并提醒"
              icon={<SunriseIcon size={15} />}
              tint="#FBF3DF"
              color="#C9932B"
              checked={settings.dailySummary && !!settings.email}
              onChange={(v) => {
                if (v && !settings.email) {
                  setEmailError("先填收件邮箱，才能开启每日汇总。");
                  setEmailEditing(true);
                  return;
                }
                save({ dailySummary: v });
              }}
            />
            {settings.dailySummary && settings.email && (
              <div className="flex min-h-[50px] items-center gap-3 border-b border-[#F0F2F6] py-2.5">
                <IconCircle tint="#F3F5F8" color="#8A93A3">
                  <ClockIcon size={15} />
                </IconCircle>
                <label htmlFor="summary-time" className="flex-1 text-[14.5px] text-[#161A22]">
                  汇总时间
                </label>
                <input
                  id="summary-time"
                  type="time"
                  aria-label="每日汇总时间"
                  value={settings.summaryTime}
                  onChange={(e) => {
                    if (e.target.value) save({ summaryTime: e.target.value });
                  }}
                  className="mono min-h-8 rounded-full bg-[#F3F5F8] px-3 text-[13px] text-[#161A22]"
                />
              </div>
            )}
          </div>
        ) : (
          <p className="py-4 text-sm text-[#8A93A3]">正在读取设置…</p>
        )}

        <div className="flex items-center gap-3 py-3.5">
          <p className="min-w-0 flex-1 text-[11px] leading-relaxed tracking-wide text-[#9AA3B2]">
            邮件由 Muse 邮箱发出，页面关掉也会按时发送
          </p>
          <button
            type="button"
            aria-label="发送测试邮件"
            disabled={testing || !settings?.email}
            onClick={() => {
              setTesting(true);
              void onTestEmail()
                .catch(onError)
                .finally(() => setTesting(false));
            }}
            className="min-h-9 shrink-0 rounded-full px-3.5 text-[12.5px] font-medium text-[#2B6BFF] ring-1 ring-[#D8E5FF] active:opacity-80 disabled:opacity-50"
          >
            {testing ? "入队中…" : "发送测试邮件"}
          </button>
        </div>

        <div className="flex min-h-10 items-center gap-2.5 border-t border-[#F0F2F6] pb-2 pt-3">
          {logs.length === 0 ? (
            <p className="text-[12.5px] text-[#9AA3B2]">还没有发送记录</p>
          ) : (
            <>
              <span
                aria-hidden="true"
                className="h-[6px] w-[6px] shrink-0 rounded-full"
                style={{
                  background: statusColor[logs[0]!.status],
                  boxShadow: `0 0 6px 1px ${statusColor[logs[0]!.status]}44`,
                }}
              />
              <p className="min-w-0 flex-1 truncate text-[12.5px] text-[#8A93A3]">
                最近发送{" "}
                <span className="text-[#3A4353]">{kindLabel[logs[0]!.kind]}</span>
                {" · "}
                {logDateLabel(logs[0]!.sentAt ?? logs[0]!.createdAt)}
              </p>
              <span
                className="shrink-0 text-[11.5px] font-medium tracking-wide"
                style={{ color: statusColor[logs[0]!.status] }}
              >
                {statusLabel[logs[0]!.status]}
              </span>
            </>
          )}
        </div>
      </section>

    </div>
  );
}

/* ---------- one accordion section: expanded card or compact bar ----------
   At most one of 今天/近期/以后 is expanded. Collapsed sections are a
   single bar — coloured dot (matching its stars), title, count, the
   nearest item as a preview, chevron down — so they still remind
   without taking the screen. Tapping a bar expands it (collapsing
   the rest) and glides the sky to that zone; tapping the expanded
   section's header (chevron up) folds it away — all three may fold. */
function SectionCard({
  title,
  subtitle,
  count,
  searchHits,
  dot,
  dotPulseSeq = 0,
  dotPulseDelay = 0,
  preview,
  expanded,
  onToggle,
  floating,
  emptyText,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  /* Pending （待完成） count only — done items live in the 已完成
     section below, so the two numbers never contradict. */
  count: number;
  searchHits: number;
  dot: string;
  /* Header-dot flare, in sync with the sky/row pulse (0 = still). */
  dotPulseSeq?: number;
  dotPulseDelay?: number;
  preview: string;
  expanded: boolean;
  onToggle: () => void;
  floating?: boolean;
  emptyText: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const shell = `rounded-[22px] bg-white px-4 ${
    floating
      ? "relative z-20 -mt-9 shadow-[0_10px_32px_rgba(22,26,34,0.09)]"
      : "mt-2.5 shadow-[0_6px_24px_rgba(22,26,34,0.05)]"
  }`;
  const dotPulsing = dotPulseSeq > 0;
  const dotEl = (
    <span
      key={dotPulsing ? `pulse-${dotPulseSeq}` : "still"}
      aria-hidden="true"
      className={`relative h-2.5 w-2.5 shrink-0 rounded-full ${dotPulsing ? "soft-pulse" : ""}`}
      style={{
        background: dot,
        /* translucent currentColor feeds soft-pulse's gentle glow */
        color: `${dot}66`,
        boxShadow: `0 0 ${expanded ? 8 : 6}px ${expanded ? 2 : 1}px ${dot}55`,
        ...(dotPulsing ? { animationDelay: `${dotPulseDelay}ms` } : {}),
      }}
    />
  );
  /* One header layout for all three sections, folded or expanded:
     dot, title, middle note (subtitle when expanded,
     nearest-item preview when folded), count pill, chevron — the
     count pill sits in the same place in every state. */
  const middle = expanded ? subtitle : preview ? `· ${preview}` : undefined;
  const headerInner = (
    <>
      {dotEl}
      <span className="shrink-0 whitespace-nowrap text-[17px] font-semibold leading-tight text-[#161A22]">
        {title}
      </span>
      {middle && (
        <span className="min-w-0 flex-1 truncate text-[13px] text-[#8A93A3]">{middle}</span>
      )}
      {searchHits > 0 && (
        <span className="shrink-0 whitespace-nowrap rounded-full bg-[#EAF1FF] px-2.5 py-0.5 text-xs font-medium text-[#2B6BFF]">
          命中 {searchHits}
        </span>
      )}
      <span className="mono ml-auto shrink-0 rounded-full bg-[#F3F5F8] px-2.5 py-1 text-xs text-[#8A93A3]">
        {count} 件
      </span>
      <span aria-hidden="true" className="shrink-0 text-[#B6BECB]">
        {expanded ? <ChevronIcon up /> : <ChevronIcon />}
      </span>
    </>
  );
  if (!expanded) {
    return (
      <section aria-label={`${title}，待完成 ${count} 件`} className={shell}>
        <button
          type="button"
          aria-expanded={false}
          aria-label={`展开${title}，待完成 ${count} 件${preview ? `，最近一件：${preview}` : ""}`}
          onClick={onToggle}
          className="flex min-h-[52px] w-full items-center gap-2.5 px-0.5 text-left active:opacity-70"
        >
          {headerInner}
        </button>
      </section>
    );
  }
  return (
    <section aria-label={`${title}，待完成 ${count} 件`} className={`${shell} pb-2`}>
      <button
        type="button"
        aria-expanded={true}
        aria-label={`折叠${title}，待完成 ${count} 件`}
        onClick={onToggle}
        className="flex min-h-[52px] w-full items-center gap-2.5 px-0.5 text-left active:opacity-70"
      >
        {headerInner}
      </button>
      {count > 0 ? (
        <div className="mt-1">{children}</div>
      ) : (
        <p className="px-2 py-5 text-center text-sm leading-relaxed text-[#8A93A3]">{emptyText}</p>
      )}
      {footer}
    </section>
  );
}

/* ---------- star sky fused into the page top: one year, one sky ----------
   No card, no border: the sky is full-bleed at the very top of the page
   at 56dvh (the first screen's main act), the header floats on it
   (passed in as `overlay`), and its bottom edge dissolves through a
   gradient into the page's light ground, with the accordion's today
   card floating over the fade. A quick tap on blank sky expands it to
   true fullscreen (100dvh) free browsing with a 今天/近期/以后 switch
   bar; tapping blank again or 收起 returns to 56dvh.

   每一年是一片星空，首页固定显示当前年份这一片： no year switching
   here — when the year turns, the sky turns with it. Undated items
   live in this sky as faint-gold 以后 stars; future-year items stay
   out of the home sky (they are in the 以后 list below, and search
   names their year). Year-by-year browsing lives in the 回顾 sky.

   Partitioned left to right — 今天 zone, 近期 zone, 以后 zone (the
   未定 sheet is a single 以后 zone): each kind's stars spread only
   inside its own zone, faint boundary lines and zone-name
   watermarks between them. Sliding sideways moves between zones
   with a light snap into the nearest zone (selecting its kind);
   the switch bar / accordion glide to a zone. The plane is larger
   than the viewport (deep space at both ends, ~1.75× the viewport
   tall, ≥2× in fullscreen), so dragging also pans vertically with
   inertia and a rubber-band edge. The background starfield moves
   at 0.4× for depth. Panning is transform-only, no re-render. */
const StarCard = memo(function StarCard({
  items,
  now,
  searching,
  searchIds,
  firstSearchId,
  highlightId,
  flashDoneId,
  currentId,
  focusStarId,
  ready,
  activeKind,
  pulseSeq,
  pulseAll,
  onSelectKind,
  onExpandedChange,
  overlay,
  onStar,
  detailStar,
  onCloseDetail,
}: {
  items: Item[];
  now: number;
  searching: boolean;
  searchIds: Set<number>;
  firstSearchId: number | null;
  highlightId: number | null;
  flashDoneId: number | null;
  currentId: number | null;
  focusStarId: number | null;
  ready: boolean;
  /* The accordion's expanded section (null = all folded): its zone
     is where the sky rests and its stars stay lit, the other kinds
     dim a little. The fullscreen switch bar selects through here. */
  activeKind: Kind | null;
  /* Kind-switch pulse sequence: active-kind stars flare once per bump;
     pulseAll (first entry) flares every kind, 今天→近期→以后. */
  pulseSeq: number;
  pulseAll: boolean;
  onSelectKind: (kind: Kind) => void;
  /* Reports fullscreen on/off so App can hide the capture bar. */
  onExpandedChange: (expanded: boolean) => void;
  overlay: ReactNode;
  onStar: (id: number) => void;
  /* Open star detail card (App-owned): tapping a star flashes it and
     glides it to center-upper, above the card; tapping blank sky
     closes the card instead of toggling fullscreen. */
  detailStar: { id: number; seq: number } | null;
  onCloseDetail: () => void;
}) {
  const detailStarId = detailStar?.id ?? null;
  /* Tap blank sky: 56dvh ⇄ true fullscreen 100dvh free browsing.
     Declared up here because the sheet cap below reads it: normal
     height folds each cluster to 6 labeled stars, fullscreen shows
     them all. */
  const [skyExpanded, setSkyExpanded] = useState(false);
  useEffect(() => {
    if (!skyExpanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    /* Fullscreen sky is fixed to the viewport; a scrolled page behind
       it can offset it in some webviews, so park the page at top. */
    window.scrollTo(0, 0);
    return () => {
      document.body.style.overflow = prev;
    };
  }, [skyExpanded]);
  const currentYear = String(sh(now).y);
  /* Home shows the current year's sky — the year pill is just its
     label （到哪一年显示哪年）, not a year picker. The only switch is
     当年星空 / 未定星空. The current year's sheet also carries
     undated items as 以后 gold
     stars, last year's unfinished items (去年 · 已逾期), and the
     近期 window spilling a few days into January. Last year's
     completions archive to the 回顾 sky, not here. */
  const [sheetKey, setSheetKey] = useState<string>(currentYear);
  /* Year rollover while the page stays open: follow into the new
     year's sky instead of stranding on last year's sheet. */
  useEffect(() => {
    setSheetKey((k) => (k === "undated" || k === currentYear ? k : currentYear));
  }, [currentYear]);
  const [sheetFrom, setSheetFrom] = useState(44);
  const inSheet = (it: Item, key: string) => {
    if (key === "undated")
      return (
        it.status === "open" &&
        it.scheduledAt === null &&
        sectionOf(it, now) === "later"
      );
    const y = Number.parseInt(key, 10);
    if (it.scheduledAt !== null && sh(it.scheduledAt).y === y) {
      /* Past-year completions live in 回顾; in their own year's home
         sheet they still show dim. Current year keeps only this
         year's done stars. */
      return true;
    }
    if (key !== currentYear) return false;
    if (it.status === "done" && sh(it.completedAt ?? it.updatedAt).y < sh(now).y)
      return false;
    return (
      it.scheduledAt === null ||
      sh(it.scheduledAt).y < sh(now).y ||
      it.scheduledAt <= recentEnd(now)
    );
  };
  const inHomeSky = (it: Item) => inSheet(it, sheetKey);
  const isPastYearOpen = (it: Item) =>
    it.status === "open" &&
    it.scheduledAt !== null &&
    sh(it.scheduledAt).y < sh(now).y;
  const sheetFor = () => {
    const sheetItems = items.filter((it) => inSheet(it, sheetKey));
    const rank = (i: Item) => {
      if (i.status === "done") return 5;
      if (i.id === currentId) return 0;
      /* Carried over from last year: pinned, never quietly lost. */
      if (isPastYearOpen(i)) return 0.5;
      const s = sectionOf(i, now);
      const base = s === "today" ? 1 : s === "recent" ? 2 : 3;
      return base + (i.starred ? 0 : 0.5);
    };
    const ordered = [...sheetItems].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
    /* One continuous sky, clusters left to right: 今天 stars gather
       in one cluster, 近期 in the next, 以后 in the third — no
       boundary lines, no zone text, just constellations in the same
       sky that sliding left/right moves between. An empty kind
       takes no space: the clusters behind it slide up to fill the
       gap （近期 empty → 以后 slides up beside 今天； 今天 empty →
       近期 takes 今天's place, 以后 follows), and spread back out
       when it gains an item — always keeping ZONE_STRIDE's fixed
       center-to-center proportion between clusters. The 未定 sheet is a
       single 以后 cluster. Positions are in zone units:
       x = zone index × ZONE_STRIDE + local x, uncompressed — the
       slots themselves are the cluster, and squeezing them toward
       the center only made labels collide. */
    const allKinds: Kind[] = ["today", "recent", "later"];
    const openKinds = allKinds.filter((k) =>
      ordered.some((i) => i.status === "open" && zoneKindOf(i, now) === k),
    );
    const presentKinds = allKinds.filter((k) =>
      ordered.some((i) => zoneKindOf(i, now) === k),
    );
    const zones: Kind[] =
      sheetKey === "undated"
        ? ["later"]
        : openKinds.length > 0
          ? openKinds
          : presentKinds.length > 0
            ? presentKinds
            : ["today"];
    /* A done star whose kind currently has no open items joins the
       nearest present cluster (dim, unlabeled) instead of holding
       an empty kind's space open or piling up dead-center. */
    const firstZone: Kind = zones[0] ?? "today";
    const zoneFor = (i: Item): Kind => {
      if (sheetKey === "undated") return "later";
      const k = zoneKindOf(i, now);
      if (zones.includes(k)) return k;
      return zones.reduce(
        (best, z) =>
          Math.abs(allKinds.indexOf(z) - allKinds.indexOf(k)) <
          Math.abs(allKinds.indexOf(best) - allKinds.indexOf(k))
            ? z
            : best,
        firstZone,
      );
    };
    /* Normal height: each cluster shows at most 6 labeled stars —
       重要/星标/去年逾期 first, then 日期近， undated by 放得久 — and
       the rest fold into a "+N" badge in that cluster; tapping it
       opens fullscreen, where every star shows with the same label
       avoidance. Search hits, the just-born star, the open detail
       and the current item always show, cap or not. Done stars are
       dim unlabeled dots and don't count against the cap. */
    const CAP = 6;
    const forced = new Set<number>();
    for (const id of [currentId, highlightId, detailStarId, flashDoneId])
      if (id !== null) forced.add(id);
    if (searching) for (const id of searchIds) forced.add(id);
    const capRank = (i: Item): [number, number, number] => {
      const urgent =
        i.important || i.starred || isPastYearOpen(i) ||
        (i.scheduledAt !== null && i.scheduledAt < startOfDay(now));
      return [
        urgent ? 0 : 1,
        i.scheduledAt ?? Number.MAX_SAFE_INTEGER,
        i.createdAt,
      ];
    };
    const positions = new Map<number, { x: number; y: number; labelLeft: boolean }>();
    const visibleIds = new Set<number>();
    const overflow: Array<{ zone: Kind; zi: number; count: number }> = [];
    zones.forEach((zone, zi) => {
      const group = ordered.filter((i) => zoneFor(i) === zone);
      const open = group.filter((i) => i.status === "open");
      let shown = group;
      if (!skyExpanded && open.length > CAP) {
        const ranked = [...open].sort((a, b) => {
          const ra = capRank(a);
          const rb = capRank(b);
          return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2] || a.id - b.id;
        });
        const keep = new Set(ranked.slice(0, CAP).map((i) => i.id));
        for (const i of open) if (forced.has(i.id)) keep.add(i.id);
        const hidden = open.length - keep.size;
        shown = group.filter((i) => i.status === "done" || keep.has(i.id));
        if (hidden > 0) overflow.push({ zone, zi, count: hidden });
      }
      for (const i of shown) visibleIds.add(i.id);
      const badge =
        !skyExpanded && overflow.some((o) => o.zi === zi)
          ? [{
              id: -(zi + 1),
              title: `+${overflow.find((o) => o.zi === zi)?.count ?? 0}`,
              status: "open" as const,
              scheduledAt: null,
            }]
          : [];
      const placedStars = starPositions([...shown, ...badge]);
      /* Center each cluster's visual box (stars + labels) on its
         zone center, so sliding between 今天/近期/以后 always
         crosses the same fixed proportion — one ZONE_STRIDE,
         center to center — whatever the counts. Without this a
         one-star 今天 sits left-of-center in its zone while fuller
         clusters fill theirs, and the 今天→近期 gap reads wider
         than 近期→以后 (用户, 2026-12-26). The shift stays inside
         the zone; a box wider than the zone just centers and
         spills evenly toward its neighbours. */
      let lo = Infinity;
      let hi = -Infinity;
      for (const pos of placedStars.values()) {
        lo = Math.min(lo, pos.x);
        hi = Math.max(hi, pos.x + pos.w);
      }
      let shift = 0;
      if (Number.isFinite(lo)) {
        const want = 0.5 - (lo + hi) / 2;
        shift =
          hi - lo <= 0.966
            ? Math.max(0.03 - lo, Math.min(0.996 - hi, want))
            : want;
      }
      for (const [id, pos] of placedStars) {
        positions.set(id, {
          x: zi * ZONE_STRIDE + pos.x + shift,
          y: pos.y,
          labelLeft: pos.labelLeft,
        });
      }
    });
    const visibleOrdered = ordered.filter((i) => visibleIds.has(i.id));
    return {
      key: sheetKey,
      items: sheetItems,
      ordered: visibleOrdered,
      positions,
      zones,
      overflow,
    };
  };
  const sheet = useMemo(
    () => sheetFor(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, sheetKey, currentId, now, skyExpanded, searching, searchIds, highlightId, detailStarId, flashDoneId],
  );

  // Background starfield for this sheet (parallax layer), seeded by the
  // sheet key so every year has its own sky. Dots spill past the plane
  // edges so the slower layer never uncovers a corner.
  const bgDots = useMemo(() => {
    let seed = 987654321;
    for (const ch of sheetKey) seed = (seed * 31 + ch.charCodeAt(0)) % 2147483648;
    let v = seed;
    const rnd = () => { v = (v * 1103515245 + 12345) % 2147483648; return v / 2147483648; };
    return Array.from({ length: 210 }, () => {
      const roll = rnd();
      return {
        x: -30 + rnd() * 160,
        y: -30 + rnd() * 160,
        r: roll > 0.96 ? 2 : 1 + rnd() * 0.8,
        o: 0.12 + rnd() * 0.45,
        c: roll < 0.78 ? "#ffffff" : roll < 0.9 ? "#ECD9A8" : "#BACDF0",
      };
    });
  }, [sheetKey]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const skySectionRef = useRef<HTMLElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const dotsRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  /* Switch-bar counts always match the list below （今天/近期/以后 over
     every open item; undated counts as 以后 and shows in this sky). */
  const kindCounts: Record<"today" | "recent" | "later", number> = {
    today: items.filter((i) => i.status === "open" && sectionOf(i, now) === "today").length,
    recent: items.filter((i) => i.status === "open" && sectionOf(i, now) === "recent").length,
    later: items.filter((i) => i.status === "open" && sectionOf(i, now) === "later").length,
  };
  const panRef = useRef({ x: 0, y: -90 });
  /* Pinch zoom (home sky and fullscreen alike): scale 0.22–2.5 with
     rubber overshoot, anchored at the two-finger midpoint. 0.22× is
     the overview: all three clusters （今天/近期/以后） fit one screen
     with room to spare.
     Screen
     position of a plane point is pan + point × scale (origin 0 0);
     every geometry helper below goes through that. */
  const scaleRef = useRef(1);
  const [zoom, setZoom] = useState(1);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{
    ids: [number, number];
    startDist: number;
    startScale: number;
    startPan: { x: number; y: number };
    startMid: { x: number; y: number };
  } | null>(null);
  const suppressKindGlideRef = useRef(false);
  const animRaf = useRef<number | null>(null);
  const initialized = useRef(false);
  const scrolledHighlight = useRef<number | null>(null);
  const scrolledSearch = useRef<string | null>(null);
  /* Timestamped: a pinch that ends without a click must not
     eat the next legit tap minutes later. */
  const suppressClick = useRef(0);
  const drag = useRef<{
    id: number; startX: number; startY: number; panX: number; panY: number;
    lastX: number; lastY: number; lastT: number; vx: number; vy: number;
    moved: boolean; captured: boolean; onButton: boolean; startT: number;
  } | null>(null);

  /* Fullscreen pan-reveal pulse: while browsing the fullscreen sky,
     every open star that newly enters the clear viewport and hasn't
     flared yet this fullscreen session flares once (staggered, halo
     ring, then fixed) — including stars swept in during momentum.
     playedRef is the session ledger: reset on entering fullscreen,
     entry/kind pulses mark their targets there, and panning away and
     back never replays. entryPendingRef gates the checker until the
     entry pulse snapshot lands, so entry-visible stars flare exactly
     once (via the entry pulse) and only later reveals use this path.
     Checks are rAF-throttled from applyPan and only set state when a
     fresh batch is found, so dragging stays transform-only and the
     page below never repaints. */
  const playedRef = useRef<Set<number>>(new Set());
  const entryPendingRef = useRef(true);
  const revealSeqRef = useRef(0);
  const revealRafRef = useRef<number | null>(null);
  const checkRevealRef = useRef<() => void>(() => {});
  const [revealPulse, setRevealPulse] = useState<
    Map<number, { seq: number; delay: number }>
  >(new Map());
  const scheduleRevealCheck = () => {
    if (revealRafRef.current !== null) return;
    revealRafRef.current = requestAnimationFrame(() => {
      revealRafRef.current = null;
      checkRevealRef.current();
    });
  };

  const zoneW = size.w > 0 ? Math.min(Math.max(size.w, 320), 640) : 390;
  /* Plane is ~1.75× the viewport tall normally, ≥2× in fullscreen so
     there is always sky to browse in every direction. */
  const planeH = size.h > 0 ? Math.round(size.h * (skyExpanded ? 2.1 : 1.75)) : 700;
  /* The zones sit side by side in the middle of the plane with deep
     space on both ends, so sliding left/right moves between 今天 →
     近期 → 以后 (and never into another year). */
  const sheetLeft = Math.round(zoneW * 0.65);
  const planeW = zoneW * zoneUnits(sheet.zones.length) + sheetLeft * 2;

  /* Stars whose 44px button is not fully inside the viewport are
     not operable until panned into view (drag, search): keep them
     out of the tab order and the accessibility tree while off-view
     or half-clipped at an edge — with clusters pulled close, a
     neighbouring star peeking in at the edge is a visual cue, not
     a half-cut tap target. Synced only when the pan settles —
     never per drag frame, so panning stays transform-only. */
  const [visibleStarIds, setVisibleStarIds] = useState<Set<number> | null>(null);
  const syncVisibleStars = () => {
    if (size.w === 0 || size.h === 0) return;
    const pan = panRef.current;
    const sc = scaleRef.current;
    const ids = new Set<number>();
    /* Overflow "+N" badges (negative ids) follow the same rule. */
    const checkIds = [
      ...sheet.ordered.map((i) => i.id),
      ...sheet.overflow.map((o) => -(o.zi + 1)),
    ];
    for (const id of checkIds) {
      const pos = sheet.positions.get(id);
      if (!pos) continue;
      const sx = pan.x + (sheetLeft + pos.x * zoneW) * sc;
      const sy = pan.y + pos.y * planeH * sc;
      if (sx >= 22 && sx <= size.w - 22 && sy >= 22 && sy <= size.h - 22) {
        ids.add(id);
      }
    }
    setVisibleStarIds((prev) =>
      prev !== null && prev.size === ids.size && [...ids].every((id) => prev.has(id))
        ? prev
        : ids,
    );
  };

  const MIN_SCALE = 0.22;
  const MAX_SCALE = 2.5;
  /* Pan bounds: normally the plane must cover the viewport, but
     zoomed right out (0.22×) the whole plane is narrower than the
     screen and that rule left ~20px of travel — the sky felt locked
     left/right (用户). So guarantee a minimum travel at every zoom —
     1.2 viewport widths across, 0.75 heights down — expanding the
     interval symmetrically around its center when the plane-covering
     range is smaller. At 1× and above the range is already larger,
     so nothing changes there; zoomed out, the constellation can be
     slid around freely and stays where it lands (locate brings it
     home). */
  const boundsFor = (sc: number) => {
    let minX = Math.min(0, size.w - planeW * sc);
    let maxX = Math.max(0, size.w - planeW * sc);
    let minY = Math.min(0, size.h - planeH * sc);
    let maxY = Math.max(0, size.h - planeH * sc);
    const wantX = size.w * 1.2;
    if (maxX - minX < wantX) {
      const c = (minX + maxX) / 2;
      minX = c - wantX / 2;
      maxX = c + wantX / 2;
    }
    const wantY = size.h * 0.75;
    if (maxY - minY < wantY) {
      const c = (minY + maxY) / 2;
      minY = c - wantY / 2;
      maxY = c + wantY / 2;
    }
    return { minX, maxX, minY, maxY };
  };
  const bounds = () => boundsFor(scaleRef.current);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const rubber = (v: number, lo: number, hi: number) => {
    if (v < lo) return lo - Math.min(72, (lo - v) * 0.35);
    if (v > hi) return hi + Math.min(72, (v - hi) * 0.35);
    return v;
  };
  /* Zoom overshoot past 0.22×/2.5× resists, then settles back on release. */
  const rubberScale = (raw: number) =>
    raw > MAX_SCALE
      ? Math.min(2.9, MAX_SCALE + (raw - MAX_SCALE) * 0.25)
      : raw < MIN_SCALE
        ? Math.max(0.16, MIN_SCALE - (MIN_SCALE - raw) * 0.25)
        : raw;

  const applyView = (rawX: number, rawY: number, sc: number) => {
    const b = boundsFor(sc);
    const x = size.w > 0 ? clamp(rawX, b.minX - size.w * 0.75, b.maxX + size.w * 0.75) : rawX;
    const y = size.h > 0 ? clamp(rawY, b.minY - size.h * 0.75, b.maxY + size.h * 0.75) : rawY;
    panRef.current = { x, y };
    scaleRef.current = sc;
    setZoom((prev) => (Math.abs(prev - sc) > 0.02 ? sc : prev));
    if (planeRef.current) {
      planeRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${sc})`;
    }
    if (dotsRef.current) {
      /* Background layer zooms at 0.4× for depth, like its pan. */
      dotsRef.current.style.transform = `translate3d(${x * 0.4}px, ${y * 0.4}px, 0) scale(${1 + (sc - 1) * 0.4})`;
    }
    /* Zooming out reveals stars too: same fullscreen reveal check. */
    scheduleRevealCheck();
  };
  const applyPan = (rawX: number, rawY: number) =>
    applyView(rawX, rawY, scaleRef.current);

  const cancelAnim = () => {
    if (animRaf.current !== null) cancelAnimationFrame(animRaf.current);
    animRaf.current = null;
  };

  const animateTo = (
    tx: number,
    ty: number,
    dur = 650,
    targetScale: number = scaleRef.current,
    /* Detail-card centering may overscroll into deep space so even
       an edge star can sit dead center; drags settle it back. */
    pad = 0,
  ) => {
    cancelAnim();
    const targetS = clamp(targetScale, MIN_SCALE, MAX_SCALE);
    const b = boundsFor(targetS);
    const target = {
      x: clamp(tx, b.minX - pad, b.maxX + pad),
      y: clamp(ty, b.minY - pad, b.maxY + pad),
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || dur <= 0) {
      applyView(target.x, target.y, targetS);
      syncVisibleStars();
      return;
    }
    const from = { ...panRef.current };
    const fromS = scaleRef.current;
    let start: number | null = null;
    const step = (t: number) => {
      if (start === null) start = t;
      const k = clamp((t - start) / dur, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      applyView(
        from.x + (target.x - from.x) * e,
        from.y + (target.y - from.y) * e,
        fromS + (targetS - fromS) * e,
      );
      if (k >= 1) syncVisibleStars();
      animRaf.current = k < 1 ? requestAnimationFrame(step) : null;
    };
    animRaf.current = requestAnimationFrame(step);
  };
  /* Slide feel (用户): the sky stops exactly where the slide lands —
     no snap, no forced centering on release; momentum decays
     naturally and only a rubber overshoot past the plane's edges
     (or past the zoom limits) settles back. While sliding, the
     sky's title / switch bar follow the zone under the center
     the moment it crosses — selecting it pulses its visible stars
     right then, mid-slide, without moving the sky. The accordion
     below never follows a slide or zoom (用户): it only expands on
     a section-header tap. All-folded normal view stays folded;
     searching / an open star card never switch zones. */
  const slideFollowRef = useRef(false);
  const followZone = () => {
    if (
      sheet.zones.length < 2 || searching || detailStarId !== null ||
      size.w === 0 || (!skyExpanded && activeKind === null)
    )
      return;
    const centerX = (size.w / 2 - panRef.current.x) / scaleRef.current;
    const zi = clamp(
      Math.round(((centerX - sheetLeft) / zoneW - 0.5) / ZONE_STRIDE),
      0,
      sheet.zones.length - 1,
    );
    const kind = sheet.zones[zi];
    if (!kind || kind === activeKind) return;
    suppressKindGlideRef.current = true;
    slideFollowRef.current = true;
    onSelectKind(kind);
  };
  /* Settle pan/scale back inside their edges after a rubber
     overshoot — nothing else moves. */
  const settleView = () => {
    const b = bounds();
    const p = panRef.current;
    const sc = scaleRef.current;
    if (
      p.x < b.minX || p.x > b.maxX || p.y < b.minY || p.y > b.maxY ||
      sc < MIN_SCALE || sc > MAX_SCALE
    ) {
      animateTo(p.x, p.y, 420, clamp(sc, MIN_SCALE, MAX_SCALE));
      return true;
    }
    return false;
  };

  const startMomentum = (vx: number, vy: number) => {
    if (Math.hypot(vx, vy) < 0.06) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    cancelAnim();
    let rawX = panRef.current.x;
    let rawY = panRef.current.y;
    let velX = vx;
    let velY = vy;
    let last: number | null = null;
    const step = (t: number) => {
      if (last === null) last = t;
      const dt = clamp(t - last, 0, 32);
      last = t;
      rawX += velX * dt;
      rawY += velY * dt;
      const decay = Math.exp(-dt / 330);
      velX *= decay;
      velY *= decay;
      const b = bounds();
      applyPan(rubber(rawX, b.minX, b.maxX), rubber(rawY, b.minY, b.maxY));
      followZone();
      if (Math.hypot(velX, velY) < 0.025) {
        animRaf.current = null;
        syncVisibleStars();
        settleView();
        return;
      }
      animRaf.current = requestAnimationFrame(step);
    };
    animRaf.current = requestAnimationFrame(step);
  };

  /* Clear-viewport rect for flares. Fullscreen: the bottom stack
     (year pills + switch bar) covers ~130px, so a star under it
     hasn't really been seen yet — it flares when panned clear.
     Normal height keeps the looser margin the entry pulse uses. */
  const inFlareRect = (sx: number, sy: number) =>
    skyExpanded
      ? sx >= -24 && sx <= size.w + 24 && sy >= -24 && sy <= size.h - 130
      : sx >= -24 && sx <= size.w + 24 && sy >= -24 && sy <= size.h + 24;

  /* A sheet's opening view: rest on one zone — 今天 by default (the
     expanded section's zone; 未定 rests on its only 以后 zone) — and
     fit that zone's open stars, labels included, into the clear
     area. The other zones wait off to the right, a slide away. */
  /* Where a kind sits in zone units: its cluster start when it has
     open items, or the boundary it would occupy when empty (近期
     empty between 今天 and 以后 → the gap's center), so an
     explicit glide to an empty kind still lands beside its
     neighbours instead of jumping to the first cluster. */
  const zonePos = (kind: Kind, zones: Kind[] = sheet.zones): number => {
    const idx = zones.indexOf(kind);
    if (idx >= 0) return idx * ZONE_STRIDE;
    const order: Kind[] = ["today", "recent", "later"];
    const before = zones.filter(
      (z) => order.indexOf(z) < order.indexOf(kind),
    ).length;
    return before * ZONE_STRIDE - ZONE_STRIDE / 2;
  };

  const openingPan = (target: ReturnType<typeof sheetFor>, zoneArg?: Kind) => {
    let zone: Kind =
      target.key === "undated" ? "later" : (zoneArg ?? activeKind ?? "today");
    /* Opening view (no explicit kind): aim at the first cluster
       that actually has open items — 今天 empty means 近期 has
       taken its place and is what the eye should land on. */
    if (
      zoneArg === undefined &&
      target.key !== "undated" &&
      !target.ordered.some(
        (i) => i.status === "open" && zoneKindOf(i, now) === zone,
      ) &&
      target.zones[0]
    ) {
      zone = target.zones[0];
    }
    const zi = zonePos(zone, target.zones);
    const pts = target.ordered
      .filter((i) => i.status === "open" && zoneKindOf(i, now) === zone)
      .flatMap((i) => {
        const q = target.positions.get(i.id);
        return q ? [{ ...q, title: i.title, scheduledAt: i.scheduledAt }] : [];
      });
    if (pts.length === 0) {
      const b = boundsFor(1);
      return {
        x: clamp(size.w / 2 - (sheetLeft + (zi + 0.5) * zoneW), b.minX, b.maxX),
        y: b.minY * 0.45,
        scale: 1,
      };
    }
    /* Fit the zone's constellation, labels included, into the clear
       area on open — no label clipped at the edge, under the pills,
       or under the card below. Labels always sit right of their
       star and counter-scale when zoomed out, so their screen width
       stays ~constant; reserve the rightmost star's actual label
       width (not a blanket 185px, which shoved the whole cluster
       into the left half) plus the star-to-label gap. */
    const bx0 = sheetLeft + Math.min(...pts.map((q) => q.x)) * zoneW;
    const bx1 = sheetLeft + Math.max(...pts.map((q) => q.x)) * zoneW;
    const by0 = Math.min(...pts.map((q) => q.y)) * planeH;
    const by1 = Math.max(...pts.map((q) => q.y)) * planeH;
    const rightStar = pts.reduce((a, q) => (q.x > a.x ? q : a), pts[0]!);
    const rightTextW = [...rightStar.title].reduce(
      (w, ch) => w + (ch.charCodeAt(0) > 255 ? 14 : ch === " " ? 4 : 7.5),
      0,
    );
    const mL = 24;
    const mR =
      Math.min(
        162,
        Math.max(Math.min(rightTextW, 150), rightStar.scheduledAt !== null ? 72 : 30) + 12,
      ) + 16;
    const top = 96;
    /* Bottom reserve clears the pills / locate / dissolve (normal)
       and the switch bar + pills (fullscreen); the generous normal
       reserve also rests the cluster center-upper instead of
       leaving a blank upper sky with the stars sunk low. */
    const bottomReserve = skyExpanded ? 212 : 176;
    const availW = Math.max(120, size.w - 16 - mL - mR);
    const availH = Math.max(120, size.h - top - bottomReserve);
    const scale = clamp(
      Math.min(1, availW / Math.max(1, bx1 - bx0), availH / Math.max(1, by1 - by0)),
      0.55,
      1,
    );
    const b = boundsFor(scale);
    const x =
      (size.w - ((bx1 - bx0) * scale + mL + mR)) / 2 + mL - bx0 * scale;
    const y = top + (availH - (by1 - by0) * scale) / 2 - by0 * scale;
    return {
      x: clamp(x, b.minX, b.maxX),
      y: clamp(y, b.minY, b.maxY),
      scale,
    };
  };

  const sheetFlashSeq = useRef(0);
  const switchSheet = (key: string) => {
    if (key === sheetKey) return;
    const rank = (k: string) => (k === "undated" ? 99999 : Number.parseInt(k, 10));
    setSheetFrom(rank(key) > rank(sheetKey) ? 44 : -44);
    setSheetKey(key);
  };
  /* Switching sheet: refit the new constellation and flare its
     visible stars once, staggered. */
  const prevSheetKey = useRef(sheetKey);
  const sheetSwitchAt = useRef(0);
  useEffect(() => {
    const switched = prevSheetKey.current !== sheetKey;
    if (!switched && Date.now() - sheetSwitchAt.current > 800) return;
    if (size.w === 0) return;
    const open = openingPan(sheet);
    applyView(open.x, open.y, open.scale);
    syncVisibleStars();
    if (!switched) return;
    prevSheetKey.current = sheetKey;
    sheetSwitchAt.current = Date.now();
    playedRef.current = new Set(
      sheet.ordered.filter((i) => i.status === "open").map((i) => i.id),
    );
    const seq = ++sheetFlashSeq.current;
    const map = new Map<number, { seq: number; delay: number }>();
    sheet.ordered
      .filter((i) => i.status === "open")
      .forEach((i, idx) => map.set(i.id, { seq, delay: Math.min(300, idx * 45) }));
    setRevealPulse(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetKey, sheet, size]);
  /* Search / new item: if its star lives in the current year's sky
     while the 未定 sheet is showing, come back to the current year. */
  useEffect(() => {
    const id = searching ? firstSearchId : highlightId;
    if (id === null || sheetKey === currentYear) return;
    const it = items.find((i) => i.id === id);
    if (it && inSheet(it, currentYear)) switchSheet(currentYear);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, firstSearchId, highlightId, items]);

  // Pan (both axes) so one star sits in the middle of the viewport
  // (yFrac < 0.5 parks it center-upper, above the detail card).
  // Future-year items have no star in the home sky: nothing to pan to.
  const panToStar = (
    item: Item,
    targetScale: number = scaleRef.current,
    yFrac = 0.5,
    pad = 0,
  ) => {
    if (size.w === 0 || !inHomeSky(item)) return;
    const pos = sheet.positions.get(item.id);
    const starX = sheetLeft + (pos ? pos.x * zoneW : zoneW / 2);
    const starY = pos ? pos.y * planeH : planeH / 2;
    animateTo(
      size.w / 2 - starX * targetScale,
      size.h * yFrac - starY * targetScale,
      700,
      targetScale,
      pad,
    );
  };

  /* Glide the view to one kind's zone (今天 left, 近期 middle, 以后
     right), fitting that zone's stars into the clear area so none
     hide under the header or the card below. An empty zone still
     glides to where it would sit, beside its neighbours. Zoomed-in
     browsing keeps its zoom and just centers the zone. On the 未定
     sheet every kind rests on the single 以后 zone. */
  const panToKind = (kind: Kind) => {
    if (size.w === 0) return;
    /* Overview zoom keeps its scale and just centers the zone —
       refitting here would jump the pinch back up to ~0.55×+. */
    if (scaleRef.current >= 0.62 && scaleRef.current <= 1.15) {
      const open = openingPan(sheet, kind);
      animateTo(open.x, open.y, 700, open.scale);
      return;
    }
    const zi = zonePos(kind);
    const sc = scaleRef.current;
    animateTo(
      size.w / 2 - (sheetLeft + (zi + 0.5) * zoneW) * sc,
      panRef.current.y,
      700,
    );
  };

  /* Accordion / fullscreen switch changed the active kind: glide to
     that kind's zone. Folding (null) leaves the sky where it is.
     Search and new-item glides take precedence. */
  const lastActiveKind = useRef(activeKind);
  useEffect(() => {
    if (lastActiveKind.current === activeKind) return;
    lastActiveKind.current = activeKind;
    /* 「回到现在」 already glides home (and resets zoom); don't let
       the kind change it triggers glide somewhere else instead. */
    if (suppressKindGlideRef.current) {
      suppressKindGlideRef.current = false;
      return;
    }
    if (sheetKey === "undated" && activeKind !== null && activeKind !== "later") {
      switchSheet(currentYear);
      return;
    }
    if (activeKind !== null && !searching && highlightId === null)
      panToKind(activeKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKind]);

  /* Expand/collapse keeps the same patch of sky centered: remember the
     center as a fraction of the plane, re-apply while height animates. */
  const pendingCenter = useRef<{ fx: number; fy: number } | null>(null);
  const toggleSky = () => {
    if (size.w > 0 && planeW > 0 && planeH > 0) {
      pendingCenter.current = {
        fx: (size.w / 2 - panRef.current.x) / (planeW * scaleRef.current),
        fy: (size.h / 2 - panRef.current.y) / (planeH * scaleRef.current),
      };
      window.setTimeout(() => {
        pendingCenter.current = null;
      }, 500);
    }
    const next = !skyExpanded;
    /* New fullscreen session, new ledger: the entry pulse plays the
       visible stars, panning then reveals the rest one flare each.
       Leaving clears it too, so re-entering replays from scratch. */
    playedRef.current = new Set();
    entryPendingRef.current = next;
    if (!next) {
      /* Collapsing: stars already in view have been seen — seed the
         ledger so they don't flare again, but stars slid into view
         afterwards still flare the moment they enter. */
      const pan = panRef.current;
      const sc = scaleRef.current;
      for (const it of sheet.ordered) {
        if (it.status !== "open") continue;
        const pos = sheet.positions.get(it.id);
        if (!pos) continue;
        const sx = pan.x + (sheetLeft + pos.x * zoneW) * sc;
        const sy = pan.y + pos.y * planeH * sc;
        if (sx >= -24 && sx <= size.w + 24 && sy >= -24 && sy <= size.h + 24)
          playedRef.current.add(it.id);
      }
    }
    /* The same zone stays centered across the height change (the
       pendingCenter effect below) — expanding never yanks the view
       back to 今天 while browsing 近期/以后. */
    setRevealPulse((prev) => (prev.size === 0 ? prev : new Map()));
    setSkyExpanded(next);
    onExpandedChange(next);
  };
  useEffect(() => {
    const pc = pendingCenter.current;
    if (!pc || size.w === 0) return;
    /* A sheet switch during the expand transition refits the new
       constellation; the old center fraction must not override it
       on the next resize step. */
    if (Date.now() - sheetSwitchAt.current < 800) {
      pendingCenter.current = null;
      return;
    }
    const b = bounds();
    applyPan(
      clamp(size.w / 2 - pc.fx * planeW * scaleRef.current, b.minX, b.maxX),
      clamp(size.h / 2 - pc.fy * planeH * scaleRef.current, b.minY, b.maxY),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, planeW, planeH]);

  // 「回到现在」: glide back to the current/next star (or the sheet's
  // opening view when today is empty), wherever the sky was dragged
  // or zoomed to — scale resets to 1× on the way.
  const goHome = () => {
    if (activeKind !== "today") suppressKindGlideRef.current = true;
    onSelectKind("today");
    /* From the 未定 sheet, 回到现在 returns to this year's sky (the
       sheet-switch effect refits the opening view). */
    if (sheetKey === "undated") {
      switchSheet(currentYear);
      return;
    }
    const focus = focusStarId !== null ? items.find((i) => i.id === focusStarId) : undefined;
    if (focus && inHomeSky(focus)) panToStar(focus, 1);
    else {
      const open = openingPan(sheet);
      animateTo(open.x, open.y, 650, open.scale);
    }
  };

  // Measure the viewport; the plane geometry follows it.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    /* Same size → same state object: RO callbacks must not repaint the
       sky or re-run the pan-keeping effects. */
    const update = () => {
      /* Hidden tab (display:none) reports 0 — keep the last real size
         so returning home doesn't rebuild or jump the sky. */
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      setSize((prev) =>
        prev.w === el.clientWidth && prev.h === el.clientHeight
          ? prev
          : { w: el.clientWidth, h: el.clientHeight },
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Opening view, once data is in: the current year's sheet at its
  // opening pan (centroid of its stars, see openingPan).
  useEffect(() => {
    if (initialized.current || !ready || size.w === 0) return;
    const open = openingPan(sheet);
    applyView(open.x, open.y, open.scale);
    initialized.current = true;
    syncVisibleStars();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, size, sheet]);

  /* Pan-reveal check (both heights): fresh open stars inside the
     clear rect flare as one staggered batch, top-to-bottom, last
     delay capped at 300ms like the entry pulse. Marked played the
     moment the batch is made, so momentum frames can't double-fire
     and sliding back never replays. Search suppresses it (hits ring
     instead) without marking, so clearing search still reveals. */
  const checkReveal = () => {
    if (
      entryPendingRef.current ||
      !ready ||
      searching ||
      size.w === 0 ||
      size.h === 0
    )
      return;
    const pan = panRef.current;
    const sc = scaleRef.current;
    const fresh: Array<{ id: number; sx: number; sy: number }> = [];
    for (const it of sheet.ordered) {
      if (it.status !== "open" || playedRef.current.has(it.id)) continue;
      const pos = sheet.positions.get(it.id);
      if (!pos) continue;
      const sx = pan.x + (sheetLeft + pos.x * zoneW) * sc;
      const sy = pan.y + pos.y * planeH * sc;
      if (!inFlareRect(sx, sy)) continue;
      /* Born / completing flashes already showed this star. */
      if (it.id === highlightId || it.id === flashDoneId) {
        playedRef.current.add(it.id);
        continue;
      }
      fresh.push({ id: it.id, sx, sy });
    }
    if (fresh.length === 0) return;
    fresh.sort((a, b) => a.sy - b.sy || a.sx - b.sx);
    const step =
      fresh.length > 1 ? Math.min(60, Math.floor(300 / (fresh.length - 1))) : 0;
    const seq = ++revealSeqRef.current;
    fresh.forEach((f) => playedRef.current.add(f.id));
    setRevealPulse((prev) => {
      const next = new Map(prev);
      fresh.forEach((f, n) => next.set(f.id, { seq, delay: n * step }));
      return next;
    });
    /* Entries expire after the flare settles; removal only swaps the
       key back to "still" (no class, no replay). An entry/kind pulse
       in between deletes its targets first, so expiry never remounts
       a star that pulse is still keying. */
    window.setTimeout(() => {
      setRevealPulse((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const f of fresh) {
          if (next.get(f.id)?.seq === seq) {
            next.delete(f.id);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1600);
  };
  useEffect(() => {
    checkRevealRef.current = checkReveal;
  });
  /* Clearing search while fullscreen reveals whatever is in view. */
  useEffect(() => {
    if (!searching) scheduleRevealCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching]);

  /* Pulse visibility snapshot: only stars inside the current viewport
     flare — off-view stars stay still, the view never moves for the
     animation, and dragging them into view later does not replay it.
     Taken once per pulseSeq, after the opening pan above has landed;
     on a kind switch the sky glides to that kind's cluster, so
     visibility is judged at the glide's landing view. In fullscreen
     the snapshot also feeds the pan-reveal ledger below. */
  const [pulseVisible, setPulseVisible] = useState<{
    seq: number;
    ids: Set<number>;
  } | null>(null);
  const pulseSnapKind = useRef<string | null>(null);
  useEffect(() => {
    if (pulseSeq === 0 || !ready || size.w === 0 || size.h === 0) return;
    if (pulseVisible?.seq === pulseSeq) return;
    let pan = { ...panRef.current };
    const slideFollow = slideFollowRef.current;
    slideFollowRef.current = false;
    if (
      !pulseAll && !slideFollow &&
      pulseSnapKind.current !== null && pulseSnapKind.current !== activeKind
    ) {
      const pts: Array<{ x: number; y: number }> = [];
      for (const it of sheet.items) {
        if (sectionOf(it, now) !== activeKind) continue;
        const pos = sheet.positions.get(it.id);
        if (pos) pts.push({ x: sheetLeft + pos.x * zoneW, y: pos.y * planeH });
      }
      if (pts.length > 0) {
        const b = bounds();
        const sc = scaleRef.current;
        pan = {
          x: clamp(size.w / 2 - (pts.reduce((a, q) => a + q.x, 0) / pts.length) * sc, b.minX, b.maxX),
          y: clamp(size.h * 0.44 - (pts.reduce((a, q) => a + q.y, 0) / pts.length) * sc, b.minY, b.maxY),
        };
      }
    }
    pulseSnapKind.current = activeKind;
    const ids = new Set<number>();
    const snapScale = scaleRef.current;
    for (const it of sheet.ordered) {
      const pos = sheet.positions.get(it.id);
      if (!pos) continue;
      const sx = pan.x + (sheetLeft + pos.x * zoneW) * snapScale;
      const sy = pan.y + pos.y * planeH * snapScale;
      if (inFlareRect(sx, sy)) ids.add(it.id);
    }
    setPulseVisible({ seq: pulseSeq, ids });
    /* Reveal ledger (both heights): stars this pulse actually
       flares count as played, so sliding away and back never
       replays them; the entry (all) snapshot also opens the
       pan-reveal gate. While searching the flare is suppressed,
       so nothing is marked — clearing search lets the checker
       reveal them instead. */
    {
      if (!searching) {
        const flared: number[] = [];
        for (const it of sheet.ordered) {
          if (
            it.status === "open" &&
            ids.has(it.id) &&
            (pulseAll || sectionOf(it, now) === activeKind)
          ) {
            playedRef.current.add(it.id);
            flared.push(it.id);
          }
        }
        if (flared.length > 0) {
          setRevealPulse((prev) => {
            if (!flared.some((id) => prev.has(id))) return prev;
            const next = new Map(prev);
            flared.forEach((id) => next.delete(id));
            return next;
          });
        }
      }
      /* Only the entry pulse opens the gate and kicks a check; a
         kind switch flares just its own kind — other stars reveal
         only when the glide/drag actually slides them into view
         (applyPan's checks), never from the switch itself. */
      if (pulseAll) {
        entryPendingRef.current = false;
        scheduleRevealCheck();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulseSeq, pulseAll, activeKind, ready, size, sheet, skyExpanded, searching]);

  useEffect(() => {
    if (initialized.current) syncVisibleStars();
    scheduleRevealCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, size, planeH]);

  // Keep the plane in bounds when geometry changes (resize).
  useEffect(() => {
    if (!initialized.current || size.w === 0 || detailStarId !== null) return;
    const b = bounds();
    const p = panRef.current;
    const cx = clamp(p.x, b.minX, b.maxX);
    const cy = clamp(p.y, b.minY, b.maxY);
    if (cx !== p.x || cy !== p.y) applyPan(cx, cy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, planeW, planeH]);

  // A newly captured item: the sky glides to its new star, which
  // flashes as it is born (future-year items have no home star).
  useEffect(() => {
    if (highlightId === null) {
      scrolledHighlight.current = null;
      return;
    }
    if (scrolledHighlight.current === highlightId || size.w === 0) return;
    const item = items.find((i) => i.id === highlightId);
    if (!item) return;
    scrolledHighlight.current = highlightId;
    panToStar(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightId, items, sheet, size]);

  // Search hit: glide the first hit's star to center; hits ring-flash.
  // A future-year hit has no home star — the banner names its year.
  useEffect(() => {
    if (!searching || firstSearchId === null) {
      scrolledSearch.current = null;
      return;
    }
    const key = String(firstSearchId);
    if (scrolledSearch.current === key || size.w === 0) return;
    const item = items.find((i) => i.id === firstSearchId);
    if (!item) return;
    scrolledSearch.current = key;
    panToStar(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, firstSearchId, items, sheet, size]);

  // Star tapped: it flashes once and the sky glides it to
  // center-upper, clear of the detail card rising from the bottom.
  // Closing the card leaves the sky exactly where it is.
  const handledDetailSeq = useRef(0);
  useEffect(() => {
    if (!detailStar) {
      handledDetailSeq.current = 0;
      return;
    }
    if (handledDetailSeq.current === detailStar.seq || size.w === 0) return;
    const item = items.find((i) => i.id === detailStar.id);
    if (!item) return;
    handledDetailSeq.current = detailStar.seq;
    playedRef.current.add(item.id);
    const seq = ++revealSeqRef.current;
    setRevealPulse((prev) => {
      const next = new Map(prev);
      next.set(item.id, { seq, delay: 0 });
      return next;
    });
    window.setTimeout(() => {
      setRevealPulse((prev) => {
        if (prev.get(item.id)?.seq !== seq) return prev;
        const next = new Map(prev);
        next.delete(item.id);
        return next;
      });
    }, 1600);
    panToStar(item, scaleRef.current, skyExpanded ? 0.36 : 0.4, Math.max(size.w, size.h) * 0.6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailStar, items, size, skyExpanded]);

  // Desktop wheel pans the sky in both axes while it can still move;
  // at the edge the page scrolls as usual. Ctrl/⌘+wheel (trackpad
  // pinch) zooms anchored at the cursor, same limits as two fingers.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const deltaScale = e.deltaMode === 1 ? 16 : 1;
      let dx = e.deltaX * deltaScale;
      let dy = e.deltaY * deltaScale;
      if (e.ctrlKey || e.metaKey) {
        if (dy === 0) return;
        e.preventDefault();
        cancelAnim();
        const rect = el.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const s0 = scaleRef.current;
        const s1 = clamp(s0 * Math.exp(-dy * 0.0018), MIN_SCALE, MAX_SCALE);
        if (s1 === s0) return;
        const px = (mx - panRef.current.x) / s0;
        const py = (my - panRef.current.y) / s0;
        const b = boundsFor(s1);
        applyView(
          rubber(mx - px * s1, b.minX, b.maxX),
          rubber(my - py * s1, b.minY, b.maxY),
          s1,
        );
        syncVisibleStars();
        return;
      }
      if (e.shiftKey && dx === 0) {
        dx = dy;
        dy = 0;
      }
      if (dx === 0 && dy === 0) return;
      const b = bounds();
      const p = panRef.current;
      const canX = (dx > 0 && p.x > b.minX + 1) || (dx < 0 && p.x < b.maxX - 1);
      const canY = (dy > 0 && p.y > b.minY + 1) || (dy < 0 && p.y < b.maxY - 1);
      if (canX || canY) {
        e.preventDefault();
        cancelAnim();
        applyPan(clamp(p.x - dx, b.minX, b.maxX), clamp(p.y - dy, b.minY, b.maxY));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, planeW, planeH]);

  /* Keep the webview from stealing the pinch for page zoom (WeChat /
     iOS Safari): two-finger touchmove and proprietary gesture events
     are claimed by the sky. Native non-passive listeners — React's
     synthetic touch handlers are passive at the root, so a
     preventDefault there would be ignored. Single-finger moves are
     left alone; touch-action:none already locks those to the sky. */
  useEffect(() => {
    /* On the section, not just the viewport: a pinch finger landing
       on the expand/search/pill buttons must be claimed too. */
    const el = skySectionRef.current;
    if (!el) return;
    const onTouchMove = (e: globalThis.TouchEvent) => {
      if (e.touches.length >= 2) e.preventDefault();
    };
    const onGesture = (e: Event) => e.preventDefault();
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("gesturestart", onGesture);
    el.addEventListener("gesturechange", onGesture);
    return () => {
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("gesturestart", onGesture);
      el.removeEventListener("gesturechange", onGesture);
    };
  }, []);

  /* One pointer handler for touch and mouse: drag anywhere on the sky
     to pan it in any direction; two fingers pinch-zoom anchored at
     their midpoint (home sky and fullscreen alike). touch-action:none
     (class below) locks the gesture to the sky so the page doesn't
     scroll along; below the sky the page scrolls normally. Gesture
     split is strict: moving >6px is a drag (never toggles fullscreen),
     a tap on a star opens its detail card (never toggles), a pinch
     never taps anything, and only a quick tap on blank sky toggles
     56dvh ⇄ fullscreen (or closes the detail card when one is open).
     Lifting one pinch finger hands over to a single-finger drag from
     exactly where the remaining finger is — no jump. */
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    /* Self-heal: two tracked pointers with no live pinch means an
       up/cancel was swallowed somewhere — without this, every later
       pinch is refused forever. */
    if (pointersRef.current.size >= 2 && pinchRef.current === null) {
      pointersRef.current.clear();
      drag.current = null;
    }
    if (pointersRef.current.size >= 2) return;
    cancelAnim();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const entries = [...pointersRef.current.entries()];
      const first = entries[0];
      const second = entries[1];
      if (!first || !second) return;
      const rect = viewportRef.current?.getBoundingClientRect();
      pinchRef.current = {
        ids: [first[0], second[0]],
        startDist: Math.max(
          1,
          Math.hypot(second[1].x - first[1].x, second[1].y - first[1].y),
        ),
        startScale: scaleRef.current,
        startPan: { ...panRef.current },
        startMid: {
          x: (first[1].x + second[1].x) / 2 - (rect?.left ?? 0),
          y: (first[1].y + second[1].y) / 2 - (rect?.top ?? 0),
        },
      };
      drag.current = null;
      suppressClick.current = performance.now();
      for (const [id] of entries) {
        try {
          e.currentTarget.setPointerCapture(id);
        } catch {
          /* capture is a nicety, not a requirement */
        }
      }
      return;
    }
    drag.current = {
      id: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      panX: panRef.current.x, panY: panRef.current.y,
      lastX: e.clientX, lastY: e.clientY, lastT: performance.now(),
      vx: 0, vy: 0, moved: false, captured: false,
      onButton: (e.target as HTMLElement).closest("button") !== null,
      startT: performance.now(),
    };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const tracked = pointersRef.current.get(e.pointerId);
    if (tracked) {
      tracked.x = e.clientX;
      tracked.y = e.clientY;
    }
    const pinch = pinchRef.current;
    if (pinch) {
      const pa = pointersRef.current.get(pinch.ids[0]);
      const pb = pointersRef.current.get(pinch.ids[1]);
      if (!pa || !pb) return;
      const rect = viewportRef.current?.getBoundingClientRect();
      const mid = {
        x: (pa.x + pb.x) / 2 - (rect?.left ?? 0),
        y: (pa.y + pb.y) / 2 - (rect?.top ?? 0),
      };
      const dist = Math.max(1, Math.hypot(pb.x - pa.x, pb.y - pa.y));
      const sc = rubberScale((pinch.startScale * dist) / pinch.startDist);
      /* Anchor: the plane point under the starting midpoint stays
         under the moving midpoint — zoom and two-finger pan in one. */
      const px = (pinch.startMid.x - pinch.startPan.x) / pinch.startScale;
      const py = (pinch.startMid.y - pinch.startPan.y) / pinch.startScale;
      const b = boundsFor(sc);
      applyView(
        rubber(mid.x - px * sc, b.minX, b.maxX),
        rubber(mid.y - py * sc, b.minY, b.maxY),
        sc,
      );
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 6) d.moved = true;
    if (!d.moved) return;
    if (!d.captured) {
      d.captured = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* capture is a nicety, not a requirement */
      }
    }
    const t = performance.now();
    const dt = t - d.lastT;
    if (dt > 0) {
      d.vx = d.vx * 0.7 + ((e.clientX - d.lastX) / dt) * 0.3;
      d.vy = d.vy * 0.7 + ((e.clientY - d.lastY) / dt) * 0.3;
    }
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.lastT = t;
    const b = bounds();
    applyPan(rubber(d.panX + dx, b.minX, b.maxX), rubber(d.panY + dy, b.minY, b.maxY));
    followZone();
  };
  const endDrag = (withMomentum: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) suppressClick.current = performance.now();
    /* Quick tap on blank sky (not a drag, not a star): close the star
       detail card if one is open — the sky stays where it is — else
       toggle fullscreen. */
    if (withMomentum && !d.moved && !d.onButton && performance.now() - d.startT < 600) {
      if (detailStarId !== null) onCloseDetail();
      else toggleSky();
      return;
    }
    syncVisibleStars();
    /* A real fling keeps its momentum and zone-snaps when it runs
       out; a slow drag snaps (or settles) right here. */
    const fling =
      withMomentum && d.moved && performance.now() - d.lastT < 80 &&
      Math.hypot(d.vx, d.vy) >= 0.06;
    if (!settleView() && fling) {
      startMomentum(d.vx, d.vy);
    }
  };
  const endPointer = (e: ReactPointerEvent, withMomentum: boolean) => {
    const wasPinch = pinchRef.current !== null;
    pointersRef.current.delete(e.pointerId);
    if (!wasPinch) {
      endDrag(withMomentum);
      return;
    }
    suppressClick.current = performance.now();
    if (pointersRef.current.size === 1) {
      /* One finger left: it becomes a drag from its current spot and
         the current pan — seamless, no jump, and its eventual lift
         never reads as a tap. Scale settles when it lifts. */
      pinchRef.current = null;
      const rest = [...pointersRef.current.entries()][0];
      if (!rest) return;
      drag.current = {
        id: rest[0],
        startX: rest[1].x, startY: rest[1].y,
        panX: panRef.current.x, panY: panRef.current.y,
        lastX: rest[1].x, lastY: rest[1].y, lastT: performance.now(),
        vx: 0, vy: 0, moved: true, captured: true,
        onButton: true, startT: performance.now(),
      };
      return;
    }
    pinchRef.current = null;
    drag.current = null;
    syncVisibleStars();
    settleView();
  };

  /* Small pills centered at the sky's bottom edge, just above the
     white card below (the original spot): selected is a white pill,
     the other a dark frosted one — readable on the fade and in
     fullscreen alike. */
  const yearPills = (
    <div className="pointer-events-auto flex items-center gap-1.5">
      <button
        type="button"
        aria-label={`切换到${currentYear}年星空`}
        aria-pressed={sheetKey !== "undated"}
        onClick={() => switchSheet(currentYear)}
        className={`mono min-h-[28px] rounded-full px-2.5 text-xs backdrop-blur-md ${
          sheetKey !== "undated"
            ? "bg-white/95 font-semibold text-[#161A22] shadow-[0_4px_14px_rgba(4,8,26,0.18)]"
            : "border border-white/20 bg-[#101C3E]/55 text-white/90"
        }`}
      >
        {currentYear}
      </button>
      <button
        type="button"
        aria-label="切换到未定年份星空"
        aria-pressed={sheetKey === "undated"}
        onClick={() => switchSheet("undated")}
        className={`min-h-[28px] rounded-full px-2.5 text-xs backdrop-blur-md ${
          sheetKey === "undated"
            ? "bg-white/95 font-semibold text-[#161A22] shadow-[0_4px_14px_rgba(4,8,26,0.18)]"
            : "border border-white/20 bg-[#101C3E]/55 text-white/90"
        }`}
      >
        未定
      </button>
    </div>
  );

  const locateButton = (extraClass: string, style?: { right: string }) => (
    <button
      type="button"
      aria-label="回到现在"
      onClick={goHome}
      className={`flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-white/15 text-white shadow-[0_6px_18px_rgba(4,8,26,0.3)] backdrop-blur-md active:bg-white/30 ${extraClass}`}
      style={style}
    >
      <LocateIcon />
    </button>
  );

  return (
    <section
      ref={skySectionRef}
      aria-label={
        skyExpanded
          ? "星空全屏浏览：左右滑动在今天、近期、以后三区间移动，上下拖动，双指缩放，底部可切换今天、近期、以后"
          : "星空：要做的事是星星，今天、近期、以后分三区从左到右，左右滑动切换区，轻点空白扩大全屏"
      }
      className={`sky-height touch-none overflow-hidden ${skyExpanded ? "fixed inset-0 z-30" : "relative"}`}
      style={{
        width: skyExpanded ? undefined : "100vw",
        marginLeft: skyExpanded ? undefined : "calc(50% - 50vw)",
        /* svh (not dvh) at rest: the sky must not resize — and the page
           below jump — every time mobile browser chrome shows/hides.
           Short screens cap the sky so the three section headers
           below rest above the floating capture capsule instead of
           sliding under it and the bottom menu (用户): sections
           (~308px with 今天 expanded) + capsule stack (102px) +
           safe area must fit under the sky; taller screens keep
           56svh, and longer lists still scroll fully into view
           (main's bottom padding clears the floating stack). */
        height: skyExpanded
          ? "100dvh"
          : "min(56svh, max(300px, calc(100svh - 392px - var(--twsa-safe-area-inset-bottom, 0px))))",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointer(e, true)}
      onPointerCancel={(e) => endPointer(e, false)}
      onClickCapture={(e) => {
        if (performance.now() - suppressClick.current < 600) {
          suppressClick.current = 0;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {/* fixed night base: deep indigo, lighter toward the horizon */}
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg,#04081A 0%,#081230 42%,#0C1D42 78%,#0E2145 100%)",
        }}
      />

      <div
        ref={viewportRef}
        tabIndex={0}
        role="application"
        aria-label="星空浏览区：左右滑动在今天、近期、以后三区间移动，拖动平移，双指捏合缩放，轻点空白扩大或收起，方向键平移，加减键缩放，回车扩大或收起"
        onKeyDown={(e) => {
          const step = 90;
          const p = panRef.current;
          if (e.key === "ArrowLeft") { e.preventDefault(); animateTo(p.x + step, p.y, 260); }
          else if (e.key === "ArrowRight") { e.preventDefault(); animateTo(p.x - step, p.y, 260); }
          else if (e.key === "ArrowUp") { e.preventDefault(); animateTo(p.x, p.y + step, 260); }
          else if (e.key === "ArrowDown") { e.preventDefault(); animateTo(p.x, p.y - step, 260); }
          else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") {
            e.preventDefault();
            const s0 = scaleRef.current;
            const s1 = clamp(s0 * (e.key === "+" || e.key === "=" ? 1.3 : 1 / 1.3), MIN_SCALE, MAX_SCALE);
            if (s1 === s0 || size.w === 0) return;
            const mx = size.w / 2;
            const my = size.h / 2;
            const px = (mx - p.x) / s0;
            const py = (my - p.y) / s0;
            animateTo(mx - px * s1, my - py * s1, 300, s1);
          }
          else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (detailStarId !== null) onCloseDetail();
            else toggleSky();
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
        className="absolute inset-0 cursor-grab touch-none select-none [-webkit-touch-callout:none] active:cursor-grabbing"
      >
        {/* The current year's sky: keyed by year so the turn of the
            year fades the new heaven in. */}
        <div
          key={sheetKey}
          className="sky-sheet-in absolute inset-0"
          style={{ ["--sheet-from" as string]: `${sheetFrom}px` }}
        >
        {/* parallax background starfield + nebula glow, 0.4× pan speed */}
        <div
          ref={dotsRef}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 will-change-transform"
          style={{
            width: planeW,
            height: planeH,
            transformOrigin: "0 0",
            transform: `translate3d(${panRef.current.x * 0.4}px, ${panRef.current.y * 0.4}px, 0) scale(${1 + (scaleRef.current - 1) * 0.4})`,
          }}
        >
          <div
            className="absolute rounded-full"
            style={{
              left: "6%", top: "-12%", width: 460, height: 460,
              background:
                "radial-gradient(circle, rgba(64,96,168,0.34), transparent 68%)",
            }}
          />
          <div
            className="absolute rounded-full"
            style={{
              left: "52%", top: "38%", width: 520, height: 520,
              background:
                "radial-gradient(circle, rgba(88,72,150,0.22), transparent 68%)",
            }}
          />
          <div
            className="absolute rounded-full"
            style={{
              left: "78%", top: "-6%", width: 380, height: 380,
              background:
                "radial-gradient(circle, rgba(46,110,140,0.20), transparent 68%)",
            }}
          />
          {bgDots.map((d, i) => (
            <span
              key={i}
              className="absolute rounded-full"
              style={{
                left: `${d.x}%`, top: `${d.y}%`,
                width: d.r, height: d.r,
                background: d.c, opacity: d.o,
              }}
            />
          ))}
        </div>

        {/* the item-star plane itself, 1× pan speed: only this
            sheet's stars, field centered with deep space around */}
        <div
          ref={planeRef}
          className="absolute left-0 top-0 will-change-transform"
          style={{
            width: planeW,
            height: planeH,
            transformOrigin: "0 0",
            transform: `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0) scale(${scaleRef.current})`,
          }}
        >

          {/* No year watermark in the normal sky — the date above and
              the 2026/未定 pills below already say it, and the big
              year + 件数 sat awkwardly against the stars. Only an
              empty sheet keeps the big watermark as its hint; it
              lives in the plane and pans/zooms with the sky. */}
          {sheet.items.length === 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute"
              style={{ left: sheetLeft + 14, top: planeH * 0.455 }}
            >
              <span className="mono block text-[40px] font-bold leading-none tracking-wide text-white/[0.06]">
                {sheet.key === "undated" ? "未定" : sheet.key}
              </span>
              <p className="mono mt-1 text-[11.5px] tracking-wide text-white/40">
                {sheet.key === "undated"
                  ? "未定年份还没有事项"
                  : `${sheet.key} 这一年还没有事项`}
              </p>
            </div>
          )}
          <StarZone
            pageKey={sheet.key}
            items={sheet.items}
            ordered={sheet.ordered}
            positions={sheet.positions}
            zones={sheet.zones}
            left={sheetLeft}
            width={zoneW * zoneUnits(sheet.zones.length)}
            height={planeH}
            ready={ready}
            now={now}
            activeKind={sheetKey === "undated" ? "later" : activeKind}
            pulseSeq={pulseSeq}
            pulseAll={pulseAll}
            pulseVisibleIds={
              pulseVisible?.seq === pulseSeq ? pulseVisible.ids : null
            }
            revealPulse={revealPulse}
            selectedId={detailStarId}
            visibleStarIds={visibleStarIds}
            skyExpanded={skyExpanded}
            zoom={zoom}
            searching={searching}
            searchIds={searchIds}
            highlightId={highlightId}
            flashDoneId={flashDoneId}
            currentId={currentId}
            onStar={onStar}
            overflow={sheet.overflow}
            onOverflow={(kind) => {
              onSelectKind(kind);
              if (!skyExpanded) toggleSky();
            }}
          />
        </div>
        </div>
      </div>

      {/* bottom dissolve (normal height only): the sky melts into the
          page's light ground; the today card floats up over this fade.
          In fullscreen the sky covers everything, no dissolve. */}
      {!skyExpanded && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[104px]"
          style={{
            background:
              "linear-gradient(180deg, rgba(243,245,248,0) 0%, rgba(243,245,248,0.45) 58%, #F3F5F8 100%)",
          }}
        />
      )}

      {/* header + current item float on the sky */}
      <div className="pointer-events-none absolute inset-0 z-20">{overlay}</div>

      {/* expand / collapse: also triggered by tapping blank sky */}
      <button
        type="button"
        aria-label={skyExpanded ? "收起星空" : "扩大星空到全屏"}
        aria-expanded={skyExpanded}
        onClick={toggleSky}
        className="absolute top-4 z-30 flex h-11 items-center gap-1.5 rounded-full border border-white/20 bg-white/15 px-3.5 text-sm text-white backdrop-blur-md active:bg-white/25"
        style={{ right: "max(4.5rem, calc(50% - 264px + 3.5rem))" }}
      >
        <ExpandIcon compress={skyExpanded} />
        {skyExpanded ? "收起" : "扩大"}
      </button>


      {/* fullscreen bottom stack: the 今天/近期/以后 switch bar right
          at the bottom safe area, locate above it. The capture bar is
          hidden in fullscreen (App), so nothing covers the bar.
          Blank strip stays tap/drag-through. */}
      {skyExpanded ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-safe">
          <div className="relative mx-auto mb-4 flex w-full max-w-[560px] flex-col items-center gap-2.5">
            {yearPills}
            <div
              role="group"
              aria-label="切换星的种类：今天、近期、以后"
              className="pointer-events-auto flex gap-1 rounded-full border border-white/15 bg-[#060D22]/55 p-1 backdrop-blur-md"
            >
              {(
                [
                  { kind: "today" as const, label: "今天", dot: "#ffffff", glow: "0 0 8px 2px rgba(255,255,255,0.8)" },
                  { kind: "recent" as const, label: "近期", dot: "#6EA8FF", glow: "0 0 8px 2px rgba(110,168,255,0.65)" },
                  { kind: "later" as const, label: "以后", dot: "#D9C491", glow: "0 0 8px 2px rgba(217,196,145,0.65)" },
                ]
              ).map((k) => {
                const active =
                  sheetKey === "undated" ? k.kind === "later" : activeKind === k.kind;
                const count =
                  sheetKey === "undated" && k.kind === "later"
                    ? sheet.ordered.filter((i) => i.status === "open").length
                    : kindCounts[k.kind];
                return (
                  <button
                    key={k.kind}
                    type="button"
                    aria-pressed={active}
                    aria-label={`切换到${k.label}的星，${count} 件`}
                    onClick={() => {
                      if (sheetKey === "undated" && k.kind !== "later")
                        switchSheet(currentYear);
                      onSelectKind(k.kind);
                    }}
                    className={`flex min-h-11 items-center gap-1.5 rounded-full px-4 text-[15px] transition-colors ${
                      active
                        ? "bg-white font-semibold text-[#161A22]"
                        : "text-white/85 active:bg-white/15"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: k.dot, boxShadow: k.glow }}
                    />
                    {k.label}
                    <span className={`mono text-xs ${active ? "text-[#8A93A3]" : "text-white/55"}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            {locateButton("pointer-events-auto absolute bottom-[132px] right-0")}
          </div>
        </div>
      ) : (
        <>
          <div className="absolute bottom-[48px] left-1/2 z-10 -translate-x-1/2">
            {yearPills}
          </div>
          {/* dragged too far? one tap glides back to now */}
          {locateButton("absolute bottom-[44px] z-10", {
            right: "max(1rem, calc(50% - 264px))",
          })}
        </>
      )}
    </section>
  );
});

function StarZone({
  pageKey,
  items,
  ordered,
  positions,
  zones,
  left,
  width,
  height,
  ready,
  now,
  activeKind,
  pulseSeq,
  pulseAll,
  pulseVisibleIds,
  revealPulse,
  selectedId,
  visibleStarIds,
  skyExpanded,
  zoom,
  searching,
  searchIds,
  highlightId,
  flashDoneId,
  currentId,
  onStar,
  overflow,
  onOverflow,
}: {
  pageKey: string;
  items: Item[];
  ordered: Item[];
  positions: Map<number, { x: number; y: number; labelLeft: boolean }>;
  /* Zones left to right （今天/近期/以后； 未定 is just 以后). Star x is
     in zone units, so left% = x / zoneUnits(zones.length). */
  zones: Kind[];
  left: number;
  width: number;
  height: number;
  ready: boolean;
  now: number;
  activeKind: Kind | null;
  pulseSeq: number;
  pulseAll: boolean;
  /* Stars inside the viewport when the pulse started; null while the
     snapshot is pending (nothing flares yet), off-view stars excluded. */
  pulseVisibleIds: Set<number> | null;
  /* Pan-reveal flares (fullscreen): star id → batch seq + stagger
     delay, for stars panned into view unplayed this session. */
  revealPulse: Map<number, { seq: number; delay: number }>;
  /* Star whose detail card is open: keeps a soft static ring. */
  selectedId: number | null;
  /* Stars currently inside the viewport; off-view stars leave the tab
     order / accessibility tree until panned into view. Null = not
     measured yet. */
  visibleStarIds: Set<number> | null;
  skyExpanded: boolean;
  zoom: number;
  searching: boolean;
  searchIds: Set<number>;
  highlightId: number | null;
  flashDoneId: number | null;
  currentId: number | null;
  onStar: (id: number) => void;
  /* Folded stars per cluster (normal height only): a "+N" badge sits
     at positions.get(-(zi+1)); tapping opens fullscreen with all. */
  overflow: Array<{ zone: Kind; zi: number; count: number }>;
  onOverflow: (kind: Kind) => void;
}) {
  /* Stagger delays (ms) for the pulse. Kind switch: active-kind open
     stars flare in sequence (60ms apart, capped), others stay dim and
     still. Entry pulse (pulseAll): every open star flares, ordered
     今天→近期→以后, with the step squeezed so the last delay stays
     ≤300ms — the whole show settles within ~1.2s. */
  const pulseDelayMs = new Map<number, number>();
  if (pulseSeq > 0 && !searching) {
    const kindRank = { today: 0, recent: 1, later: 2, done: 3 } as const;
    const targets = ordered.filter(
      (i) =>
        i.status === "open" &&
        (pulseVisibleIds?.has(i.id) ?? false) &&
        (pulseAll || sectionOf(i, now) === activeKind),
    );
    if (pulseAll) {
      targets.sort(
        (a, b) =>
          kindRank[sectionOf(a, now)] - kindRank[sectionOf(b, now)] ||
          ordered.indexOf(a) - ordered.indexOf(b),
      );
    }
    const step = pulseAll
      ? targets.length > 1
        ? Math.min(60, Math.floor(300 / (targets.length - 1)))
        : 0
      : 60;
    targets.forEach((i, n) => {
      pulseDelayMs.set(i.id, pulseAll ? n * step : Math.min(n, 8) * step);
    });
  }
  /* One flare per star: pan-reveal batches underneath, the current
     entry/kind pulse on top (its targets had reveal entries deleted
     when the snapshot landed, so there is no fallback replay). The
     key carries the batch identity so each flare mounts once. */
  const flare = new Map<number, { key: string; delay: number }>();
  for (const [id, e] of revealPulse) {
    flare.set(id, { key: `reveal-${e.seq}`, delay: e.delay });
  }
  for (const [id, delay] of pulseDelayMs) {
    flare.set(id, { key: `pulse-${pulseSeq}`, delay });
  }
  return (
    <div className="absolute top-0" style={{ left, width, height }}>
      {/* soft nebula wash so each zone of the one sky breathes a little */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-full"
        style={{
          right: "-18%", top: "4%", width: 340, height: 340,
          background:
            "radial-gradient(circle, rgba(64,96,168,0.20), transparent 68%)",
        }}
      />

      {ordered.map((i) => {
        /* Zoom counter-compensation: zooming out must not shrink
           labels and stars into invisibility — the 3.7 cap floors
           the on-screen label at ~11px even at the 0.22 minimum
           zoom; zooming in eases them back down a little. */
        const labelComp = Math.min(3.7, Math.max(0.78, 1 / zoom));
        const dotComp = Math.min(3.7, Math.max(0.85, 1 / zoom));
        const pos = positions.get(i.id) ?? { x: 0.5, y: 0.5, labelLeft: false };
        const done = i.status === "done";
        const isCurrent = i.id === currentId && !done;
        /* Three kinds of stars, same classification as the sections
           below — one base size for all of them at any zoom, colour
           alone tells them apart: 以后淡金 → 近期蓝 → 今天亮白
           (slightly brighter, never bigger; 逾期带淡朱砂光晕). */
        const kind = sectionOf(i, now);
        const todayish = kind === "today";
        const overdue = !done && i.scheduledAt !== null && i.scheduledAt < startOfDay(now);
        const lit = searching ? searchIds.has(i.id) : activeKind === null || kind === activeKind;
        /* Every shown open star is labeled: normal height caps each
           cluster at 6, fullscreen shows all — either way the label
           is the point of the star being there. */
        const showLabel = !done;
        const scale = skyExpanded ? 1.35 : 1.15;
        const size = (done ? 3 : 6.5) * scale * dotComp;
        const color = done
          ? "rgba(255,255,255,0.35)"
          : overdue
            ? "#F0B49E"
            : todayish
              ? "#ffffff"
              : kind === "recent"
                ? "#6EA8FF"
                : "#D9C491";
        /* 三类星光晕统一尺寸，只以颜色区分（逾期同尺寸淡朱砂）。 */
        const glow = done
          ? "none"
          : `0 0 13px 3.5px ${
              overdue
                ? "rgba(232,160,140,0.55)"
                : todayish
                  ? "rgba(255,255,255,0.6)"
                  : kind === "recent"
                    ? "rgba(110,168,255,0.5)"
                    : "rgba(227,201,138,0.55)"
            }, 0 0 3px 1px ${color}`;
        const meta = reminderMeta(i);
        const pastYear =
          !done && i.scheduledAt !== null && sh(i.scheduledAt).y < sh(now).y;
        /* 未定星的标签副行看放了几天（超 7 天变色），不再只写「以后」;
           记录日期留给点开的详情卡。 */
        const undatedLater = !done && kind === "later" && i.scheduledAt === null;
        const staleUndated = undatedLater && undatedStale(i.createdAt, now);
        const labelSubBase = done
          ? null
          : pastYear
            ? "去年 · 已逾期"
            : todayish
              ? i.scheduledAt !== null
                ? `${overdue ? "逾期 " : ""}${fmtRowTime(i.scheduledAt, now)}`
                : "今天"
            : kind === "recent" && i.scheduledAt !== null
              ? fmtRowTime(i.scheduledAt, now)
              : i.scheduledAt !== null
                ? fmtRowTime(i.scheduledAt, now)
                : undatedAgeLabel(i.createdAt, now);
        const labelSub =
          labelSubBase !== null && meta ? `${labelSubBase} · ${meta}` : labelSubBase;
        const born = highlightId === i.id;
        const flashing = flashDoneId === i.id;
        const flareEntry = flare.get(i.id);
        const pulsing =
          flareEntry !== undefined && !done && !born && !flashing;
        const pulseDelay = pulsing ? `${flareEntry?.delay ?? 0}ms` : undefined;
        const flareKey = pulsing && flareEntry ? flareEntry.key : "still";
        const inView = visibleStarIds === null || visibleStarIds.has(i.id);
        return (
          <button
            key={i.id}
            type="button"
            tabIndex={done || !inView ? -1 : 0}
            aria-hidden={done || !inView}
            aria-label={`事项星：${i.title}（${pastYear ? "去年未完成，已逾期" : `${sectionLabel(i, now)}${overdue ? "，已逾期" : ""}${undatedLater ? `，${undatedAgeLabel(i.createdAt, now)}` : ""}`}）`}
            onClick={() => onStar(i.id)}
            className={`absolute z-[2] flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center transition-opacity duration-700 ${done ? "pointer-events-none" : ""}`}
            style={{ left: `${(pos.x / zoneUnits(zones.length)) * 100}%`, top: `${pos.y * 100}%` }}
          >
            {(born || (searching && searchIds.has(i.id))) && (
              <span aria-hidden="true" className="star-ring absolute h-5 w-5 rounded-full border border-white/80" />
            )}
            {selectedId === i.id && (
              <span
                aria-hidden="true"
                className="absolute h-7 w-7 rounded-full border border-white/45"
                style={{ boxShadow: "0 0 14px 2px rgba(255,255,255,0.18)" }}
              />
            )}
            {!done && (
              <span
                aria-hidden="true"
                className={`absolute ${isCurrent ? "star-breathe" : ""}`}
                style={{ opacity: lit ? 1 : 0.55 }}
              >
                {/* keyed by flare batch so each switch/entry/reveal
                    replays the one-shot flare; inner span so
                    star-breathe survives */}
                <span
                  key={flareKey}
                  className={`block ${pulsing ? "kind-pulse" : ""}`}
                  style={pulsing ? { animationDelay: pulseDelay } : undefined}
                >
                  <Sparkle
                    size={Math.round(18 * (skyExpanded ? 1.15 : 1) * dotComp)}
                    color={
                      overdue
                        ? "rgba(240,180,158,0.9)"
                        : todayish
                          ? "rgba(255,255,255,0.9)"
                          : kind === "recent"
                            ? "rgba(140,180,255,0.9)"
                            : "rgba(232,205,140,0.9)"
                    }
                  />
                </span>
              </span>
            )}
            {pulsing && (
              <span
                key={`ring-${flareKey}`}
                aria-hidden="true"
                className="kind-ring absolute h-5 w-5 rounded-full border"
                style={{ borderColor: color, animationDelay: pulseDelay }}
              />
            )}
            <span
              key={flareKey}
              className={`relative flex items-center justify-center ${pulsing ? "kind-pulse" : ""}`}
              style={pulsing ? { animationDelay: pulseDelay } : undefined}
            >
              <span
                aria-hidden="true"
                className={`relative rounded-full ${flashing ? "star-complete" : born ? "star-born" : overdue ? "star-overdue" : ""}`}
                style={{
                  width: size, height: size,
                  background: flashing ? "#ffffff" : color,
                  /* Non-selected kinds only dim a little, never vanish. */
                  opacity: lit || born || flashing ? 1 : 0.6,
                  boxShadow: flashing
                    ? "0 0 22px 7px rgba(255,255,255,0.75)"
                    : lit
                      ? glow
                      : done
                        ? "none"
                        : `0 0 7px 2px ${color}55`,
                }}
              />
            </span>
            {showLabel && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute top-1/2 w-max -translate-y-1/2 rounded-lg bg-[#060D22]/35 px-1.5 py-0.5 ${pos.labelLeft ? "right-1/2 mr-3 text-right" : "left-1/2 ml-3 text-left"}`}
                style={{ maxWidth: 190 * labelComp }}
              >
                <span
                  className={`block whitespace-normal break-words leading-tight ${
                    isCurrent
                      ? "font-medium text-white"
                      : lit
                        ? "text-white/95"
                        : "text-white/85"
                  }`}
                  style={{
                    fontSize: (skyExpanded ? 14 : 13) * labelComp,
                    maxWidth: 150 * labelComp,
                  }}
                >
                  {i.title}
                </span>
                {labelSub !== null && (
                  <span
                    className={`mono flex items-center gap-1 whitespace-nowrap leading-tight ${
                      pos.labelLeft ? "flex-row-reverse" : ""
                    } ${
                      overdue
                        ? "text-[#F0A49A]"
                        : staleUndated
                          ? "font-medium text-[#F5B971]"
                          : kind === "recent"
                            ? "text-[#A9C8FF]"
                            : kind === "later"
                              ? "text-[#E3D3A8]"
                              : "text-white/60"
                    }`}
                    style={{ fontSize: 10 * labelComp }}
                  >
                    <span className="whitespace-nowrap">{labelSub}</span>
                  </span>
                )}
              </span>
            )}
          </button>
        );
      })}

      {overflow.map((o) => {
        const pos = positions.get(-(o.zi + 1));
        if (!pos) return null;
        const comp = Math.min(3.7, Math.max(0.78, 1 / zoom));
        const zoneLabel =
          o.zone === "today" ? "今天" : o.zone === "recent" ? "近期" : "以后";
        const color =
          o.zone === "today" ? "#ffffff" : o.zone === "recent" ? "#A9C8FF" : "#E3D3A8";
        const inView =
          visibleStarIds === null || visibleStarIds.has(-(o.zi + 1));
        return (
          <button
            key={`overflow-${o.zi}`}
            type="button"
            tabIndex={inView ? 0 : -1}
            aria-hidden={!inView}
            aria-label={`${zoneLabel}还有 ${o.count} 颗星，点开全屏看全部`}
            onClick={() => onOverflow(o.zone)}
            className="absolute z-[3] flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-white/25 bg-[#060D22]/55 px-2.5 py-1 backdrop-blur-sm active:bg-[#060D22]/80"
            style={{
              left: `${(pos.x / zoneUnits(zones.length)) * 100}%`,
              top: `${pos.y * 100}%`,
              minHeight: 32,
            }}
          >
            <span
              aria-hidden="true"
              className="rounded-full"
              style={{
                width: 5 * comp,
                height: 5 * comp,
                background: color,
                boxShadow: `0 0 8px 2px ${color}66`,
              }}
            />
            <span
              className="mono font-medium leading-none"
              style={{ fontSize: 12.5 * comp, color }}
            >
              +{o.count}
            </span>
          </button>
        );
      })}

      {ready && items.length === 0 && (
        <p
          className="absolute top-[46%] -translate-x-1/2 whitespace-nowrap text-center text-sm text-white/45"
          style={{ left: `${(0.5 / zoneUnits(zones.length)) * 100}%` }}
        >
          {pageKey === "undated"
            ? "未定年份还没有星，放进一件事，它就挂上来。"
            : "这一年还没有星，放进一件事，它就挂上来。"}
        </p>
      )}
    </div>
  );
}

/* ---------- one white-card row: icon circle, words, time ---------- */
const ItemRow = memo(function ItemRow({
  item,
  section,
  categories,
  timeBadge = false,
  iconPulseSeq = 0,
  iconPulseDelay = 0,
  searching,
  searchHitIds,
  highlightId,
  onMenu,
  onEdit,
  onCompleteFlash,
  onRequestDelete,
  run,
}: {
  item: Item;
  section: Section;
  categories: Category[];
  /* 待办 (category view): right side becomes a time badge
     （今天 21:00 / 明天 09:00 / 未定， overdue in red). */
  timeBadge?: boolean;
  /* Kind-switch pulse for the row's dot icon (home accordion only;
     0 = no pulse, e.g. the 待办 page). Delay staggers rows 60ms apart. */
  iconPulseSeq?: number;
  iconPulseDelay?: number;
  searching: boolean;
  searchHitIds: Set<number>;
  highlightId: number | null;
  onMenu: (id: number) => void;
  onEdit: (id: number) => void;
  onCompleteFlash: (id: number) => void;
  onRequestDelete: (id: number) => void;
  run: (fn: () => Promise<{ ok: boolean; message: string | null }>, doneMsg?: string) => void;
}) {
  /* Row countdown/badge text ticks by the minute, inside the row only. */
  const now = useMinuteNow();
  /* Left swipe only reveals the red 删除 button and snaps open; tapping
     it asks for confirmation. Even a full swipe never deletes directly. */
  const REVEAL = -88;
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const horizontal = useRef<boolean | null>(null);
  const baseDx = useRef(0);
  const lastX = useRef<number | null>(null);
  /* A swipe (or tap-to-close on an open row) must not also open a card. */
  const suppressClick = useRef(false);
  const done = item.status === "done";
  const overdue = !done && item.scheduledAt !== null && item.scheduledAt < startOfDay(now);
  const revealed = dx <= REVEAL / 2;

  const onTouchStart = (e: TouchEvent) => {
    startX.current = e.touches[0]?.clientX ?? null;
    startY.current = e.touches[0]?.clientY ?? null;
    horizontal.current = null;
    lastX.current = startX.current;
    baseDx.current = dx;
    setDragging(true);
  };
  const onTouchMove = (e: TouchEvent) => {
    if (startX.current === null) return;
    const x = e.touches[0]?.clientX ?? startX.current;
    const y = e.touches[0]?.clientY ?? startY.current ?? 0;
    lastX.current = x;
    /* Direction lock: a mostly-vertical gesture is page scroll and
       must not drag the row sideways (or reveal 删除）. */
    if (horizontal.current === null && startY.current !== null) {
      const adx = Math.abs(x - startX.current);
      const ady = Math.abs(y - startY.current);
      if (Math.max(adx, ady) > 8) horizontal.current = adx > ady;
    }
    if (horizontal.current === false) return;
    setDx(Math.max(-110, Math.min(0, baseDx.current + (x - startX.current))));
  };
  const onTouchEnd = () => {
    const moved =
      startX.current !== null && lastX.current !== null
        ? Math.abs(lastX.current - startX.current)
        : 0;
    /* A plain tap on an already-open row slides it back shut; a real
       swipe snaps open past halfway, otherwise back to rest. */
    suppressClick.current =
      (moved >= 6 && horizontal.current !== false) || baseDx.current <= REVEAL / 2;
    if (baseDx.current <= REVEAL / 2 && moved < 6) setDx(0);
    else setDx(dx <= REVEAL / 2 ? REVEAL : 0);
    setDragging(false);
    startX.current = null;
    lastX.current = null;
  };

  const searchHit = searching && searchHitIds.has(item.id);
  const sched = item.scheduledAt;

  /* Right-hand time per section: 今天 / 近期 明天 / 以后 日期.
     Undated 以后 rows: the home pill carries how long it has been
     parked, the 待办 badge the concrete date with year (both amber
     once past 7 days so a long-parked item still stands out); the
     star label keeps 放了几天 too. */
  const undatedLater = !done && section === "later" && sched === null;
  const timeText = done
    ? item.completedAt !== null
      ? fmtRowTime(item.completedAt, now)
      : ""
    : section === "recent" && sched !== null
      ? fmtRecentTime(sched, now)
      : sched !== null
        ? fmtRowTime(sched, now)
        : section === "today"
          ? "今天"
          : "";


  const meta = reminderMeta(item);
  /* Home rows: the subline keeps only the category (rendered beside
     it). Dated 近期/以后 rows add nothing more unless waiting a week
     or more; undated 以后 rows already show 放了几天 in the right
     pill, so the subline never repeats it. */
  const ageDays = ageDaysOf(item.createdAt, now);
  const staleUndated = undatedLater && ageDays > 7;
  const sublineBase = done
    ? "已完成"
    : section === "today"
      ? item.isCurrent
        ? "现在做这一件"
        : overdue && sched !== null
          ? relLabel(sched, now)
          : item.starred
            ? "星标置顶"
            : "今天做"
      : ageDays >= 7 && !undatedLater
        ? `放了 ${ageDays} 天`
        : "";
  const subline = [sublineBase, !done ? meta : ""].filter(Boolean).join(" · ");
  /* Category view rows carry a time badge, so the subline keeps only
     what the badge doesn't say — the undated date is in the badge,
     dated age only once it has waited a week or more. */
  const sublineShown =
    timeBadge && !done
      ? overdue && sched !== null
        ? relLabel(sched, now)
        : section === "today"
          ? item.isCurrent
            ? "现在做这一件"
            : item.starred
              ? "星标置顶"
              : "今天做"
          : meta
            ? meta
            : ageDays >= 7 && !undatedLater
              ? `放了 ${ageDays} 天`
              : ""
      : subline;
  const cat = categoryOf(categories, item.category);
  /* Moved to today without a date is still 今天 — 未定 only ever
     describes a later item with no date (which shows its recorded
     date instead), so the capsule never contradicts 今天做. */
  const badgeText = done
    ? timeText
    : undatedLater
      ? recordedShortLabel(item.createdAt)
      : section === "today"
        ? "今天"
        : sched === null
          ? "未定"
          : overdue
            ? fmtSched(sched, now)
            : section === "recent"
              ? fmtRecentTime(sched, now)
              : fmtRowTime(sched, now);

  const iconPulsing = iconPulseSeq > 0 && !done;
  const circle = (
    <span
      key={iconPulsing ? `pulse-${iconPulseSeq}` : "still"}
      aria-hidden="true"
      style={
        iconPulsing
          ? {
              animationDelay: `${iconPulseDelay}ms`,
              /* translucent currentColor feeds soft-pulse's glow */
              color: overdue
                ? "rgba(214,69,69,0.28)"
                : section === "later"
                  ? "rgba(217,169,63,0.30)"
                  : "rgba(43,107,255,0.26)",
            }
          : undefined
      }
      className={`relative flex h-8 w-8 items-center justify-center rounded-full transition-colors ${iconPulsing ? "soft-pulse" : ""} ${
        done
          ? "bg-[#2B6BFF]"
          : overdue
            ? "bg-[#FDECEC]"
            : section === "today"
              ? "bg-[#EAF1FF]"
              : section === "recent"
                ? "bg-[#EAF1FF]"
                : "bg-[#FBF3DF]"
      }`}
    >
      {done ? (
        <CheckIcon color="#ffffff" size={14} />
      ) : (
        <span
          className="rounded-full"
          style={{
            width: section === "today" ? 8 : section === "recent" ? 7 : 6,
            height: section === "today" ? 8 : section === "recent" ? 7 : 6,
            background: overdue
              ? "#D64545"
              : section === "today"
                ? "#2B6BFF"
                : section === "recent"
                  ? "#6EA8FF"
                  : "#D9A93F",
          }}
        />
      )}
    </span>
  );

  return (
    <li className="relative overflow-hidden">
      <button
        type="button"
        aria-label={`删除：${item.title}`}
        aria-hidden={!revealed}
        tabIndex={revealed ? 0 : -1}
        onClick={() => {
          /* Row slides back to rest behind the confirmation card, so
             cancelling leaves everything exactly as it was. */
          setDx(0);
          onRequestDelete(item.id);
        }}
        className="absolute inset-y-0 right-0 flex w-[88px] items-center justify-center rounded-r-[14px] bg-[#D64545] text-[15px] font-medium text-white active:bg-[#C23A3A]"
        style={{
          opacity: dx < -8 ? Math.min(1, -dx / 70) : 0,
          pointerEvents: revealed ? "auto" : "none",
        }}
      >
        删除
      </button>
      <div
        className={`relative flex items-center border-b border-[#EEF1F6] px-0.5 last:border-b-0 ${
          timeBadge ? "min-h-[50px] gap-2 py-1" : "min-h-[60px] gap-2.5 px-1 py-2"
        } ${
          searchHit ? "-mx-2 rounded-2xl border-b-transparent bg-[#EAF1FF] px-3" : "bg-white"
        }`}
        style={{
          transform: `translateX(${dx}px)`,
          transition: dragging ? "none" : "transform 0.22s cubic-bezier(0.22, 0.9, 0.3, 1)",
          opacity: searching && !searchHit ? 0.45 : 1,
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <button
          type="button"
          aria-label={done ? `恢复：${item.title}` : `完成：${item.title}`}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            if (!done) onCompleteFlash(item.id);
            run(
              () => api.completeItem({ id: item.id, done: !done }),
              done ? `已恢复：${item.title}` : `已完成：${item.title}`,
            );
          }}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full active:opacity-70"
        >
          {circle}
        </button>
        {/* 点事项行打开操作卡；··· 直接打开编辑提醒（用户 定版）。 */}
        <button
          type="button"
          aria-label={`更多操作：${item.title}`}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            onMenu(item.id);
          }}
          className="min-w-0 flex-1 text-left active:opacity-70"
        >
          <span className="flex items-center gap-2">
            <span
              className={`min-w-0 leading-snug ${
                timeBadge
                  ? "break-words text-[15px]"
                  : "truncate text-[16px]"
              } ${
                done
                  ? "text-[#B6BECB] line-through"
                  : highlightId === item.id || searchHit
                    ? "font-semibold text-[#2B6BFF]"
                    : "text-[#161A22]"
              }`}
            >
              {item.title}
            </span>
            {overdue && sched !== null && (
              <span className="shrink-0 rounded-full bg-[#FDECEC] px-2 py-0.5 text-[11px] font-medium text-[#D64545]">
                {overdueBadge(sched, now)}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs">
            {/* Category view （待办）: the group header already names
                the category, so the row keeps only its subline. */}
            {!timeBadge && (
              <>
                <span
                  aria-hidden="true"
                  className="h-[6px] w-[6px] shrink-0 rounded-full"
                  style={{ background: cat.color }}
                />
                <span className="shrink-0 font-medium" style={{ color: cat.color }}>
                  {cat.name}
                </span>
              </>
            )}
            {sublineShown && (
              <span className={`min-w-0 truncate ${overdue ? "text-[#D64545]" : "text-[#8A93A3]"}`}>
                {timeBadge ? sublineShown : `· ${sublineShown}`}
              </span>
            )}
          </span>
        </button>
        {(item.starred || item.important) && !done && (
          <span aria-label={item.important ? "重要" : "星标置顶"} className="shrink-0">
            <StarIcon />
          </span>
        )}
        {timeBadge ? (
          <span
            className="mono flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-[3px] text-[11.5px]"
            style={
              overdue
                ? { background: "#FDECEC", color: "#D64545", fontWeight: 600 }
                : staleUndated
                  ? { background: "#FEF3E2", color: "#B45309", fontWeight: 600 }
                    : section === "today" && !done
                      ? { background: "#EAF1FF", color: "#2B6BFF", fontWeight: 500 }
                      : done || sched === null
                        ? { background: "#F3F5F8", color: "#8A93A3" }
                        : { background: "#F3F5F8", color: "#5B6577" }
            }
          >
            {badgeText}
          </span>
        ) : undatedLater ? (
          <span
            className={`mono shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[12.5px] ${
              staleUndated
                ? "bg-[#FEF3E2] font-semibold text-[#B45309]"
                : "bg-[#F3F5F8] text-[#8A93A3]"
            }`}
          >
            {parkedLabel(item.createdAt, now)}
          </span>
        ) : timeText ? (
          <span
            className={`mono flex shrink-0 items-center gap-1 text-right text-[15px] ${
              overdue
                ? "font-semibold text-[#D64545]"
                : section === "today" && !done
                  ? "font-medium text-[#2B6BFF]"
                  : section === "recent"
                    ? "text-[#4A7FD4]"
                    : "text-[#8A93A3]"
            }`}
          >
            {timeText}
          </span>
        ) : null}
        <button
          type="button"
          aria-label={`编辑提醒：${item.title}`}
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            onEdit(item.id);
          }}
          className="flex h-11 w-9 shrink-0 items-center justify-center text-base tracking-widest text-[#B6BECB] active:text-[#8A93A3]"
        >
          ···
        </button>
      </div>
    </li>
  );
});

/* ---------- generic bottom sheet: white card over a dimmed page ---------- */
function BottomSheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  /* Portal to body: sheets opened from inside <main> (e.g. 管理分类 on
     the 待办 page) must paint above the floating bottom menu, which
     lives outside main's stacking context. */
  return createPortal(
    <div className="fixed inset-0 z-50" role="dialog" aria-label={title}>
      <button
        type="button"
        aria-label="关闭"
        onClick={onClose}
        className="absolute inset-0 h-full w-full bg-[#161A22]/40 backdrop-blur-[3px]"
      />
      <div className="absolute inset-x-0 bottom-0">
        <div className="mx-auto w-full max-w-[560px] px-3 pb-safe">
          <div className="sheet-up mb-3 max-h-[78vh] overflow-y-auto rounded-[28px] bg-white px-5 pb-5 pt-3 shadow-2xl">
            <div aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-[#E3E8F0]" />
            <div className="mt-3 flex items-center justify-between gap-3">
              <h2 className="min-w-0 truncate text-lg font-semibold text-[#161A22]">{title}</h2>
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={onClose}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#E7EBF1] text-[#8A93A3] active:bg-[#F3F5F8]"
              >
                <CloseIcon />
              </button>
            </div>
            <div className="mt-2">{children}</div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------- delete confirmation card: the only path to deletion.
   Both the left-swipe 删除 button and the 操作卡 land here; cancel
   (or tapping the backdrop) leaves the item and its star untouched. ---------- */
function DeleteConfirm({
  item,
  onCancel,
  onConfirm,
}: {
  item: Item;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60]"
      role="alertdialog"
      aria-modal="true"
      aria-label={`删除『${item.title}』？删了就不再提醒`}
    >
      <button
        type="button"
        aria-label="取消删除"
        onClick={onCancel}
        className="absolute inset-0 h-full w-full bg-[#161A22]/40 backdrop-blur-[3px]"
      />
      <div className="absolute inset-x-0 bottom-0">
        <div className="mx-auto w-full max-w-[560px] px-3 pb-safe">
          <div className="sheet-up mb-3 rounded-[28px] bg-white px-5 pb-5 pt-3 shadow-2xl">
            <div aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-[#E3E8F0]" />
            <h2 className="mt-4 text-lg font-semibold leading-snug text-[#161A22]">
              删除『{item.title}』？
            </h2>
            <p className="mt-1 text-sm text-[#8A93A3]">删了就不再提醒。</p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={onCancel}
                className="min-h-12 flex-1 rounded-full bg-[#F3F5F8] text-base font-medium text-[#3A4353] active:opacity-70"
              >
                取消
              </button>
              <button
                type="button"
                onClick={onConfirm}
                className="min-h-12 flex-1 rounded-full bg-[#D64545] text-base font-medium text-white active:bg-[#C23A3A]"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- star detail card: tap a star, it flashes and glides to
   center-upper while this frosted card rises from the bottom (over
   the fullscreen switch bar too; closing brings the bar back).
   Three main actions — 完成 / 延后 / 编辑提醒 — with 专注 and 删除
   as quiet small entries; delete still goes through confirmation.
   No backdrop: the sky stays draggable behind it, and tapping blank
   sky closes the card without moving the view. ---------- */
function StarDetailCard({
  item,
  categories,
  now,
  run,
  onCompleteFlash,
  onEdit,
  onRequestDelete,
  onFocus,
  onClose,
}: {
  item: Item;
  categories: Category[];
  now: number;
  run: (fn: () => Promise<{ ok: boolean; message: string | null }>, doneMsg?: string) => void;
  onCompleteFlash: (id: number) => void;
  onEdit: (id: number) => void;
  onRequestDelete: (id: number) => void;
  onFocus: (id: number) => void;
  onClose: () => void;
}) {
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const done = item.status === "done";
  const overdue = !done && item.scheduledAt !== null && item.scheduledAt < startOfDay(now);
  const cat = categoryOf(categories, item.category);
  const meta = [
    reminderMeta(item),
    item.important && !done ? "重要" : "",
    item.starred && !done ? "星标置顶" : "",
    item.isCurrent && !done ? "现在做这一件" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const snooze = (
    label: string,
    kind: "tomorrow" | "nextWeek" | "thisYear",
    doneMsg: string,
  ) => (
    <button
      key={kind}
      type="button"
      aria-label={`延后${label}：${item.title}`}
      onClick={() => {
        run(() => api.snoozeItem({ id: item.id, kind }), doneMsg);
        onClose();
      }}
      className="min-h-11 flex-1 rounded-full border border-white/20 bg-white/10 px-2 text-sm text-white active:bg-white/20"
    >
      {label}
    </button>
  );
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50" role="dialog" aria-label={`事项详情：${item.title}`}>
      <div className="mx-auto w-full max-w-[560px] px-3 pb-safe">
        <div className="sheet-up pointer-events-auto mb-3 rounded-[28px] border border-white/15 bg-[#0B1730]/75 px-5 pb-4 pt-4 text-white shadow-[0_18px_48px_rgba(2,6,20,0.45)] backdrop-blur-xl">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-[13px] text-white/65">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: cat.color, boxShadow: `0 0 6px 1px ${cat.color}88` }}
                />
                {cat.name}
                <span aria-hidden="true" className="text-white/35">·</span>
                {sectionLabel(item, now)}
              </p>
              <h2 className="mt-1.5 text-[22px] font-semibold leading-snug">{item.title}</h2>
              <p className={`mono mt-1.5 flex items-center gap-1.5 text-sm ${overdue ? "text-[#F0A49A]" : "text-white/75"}`}>
                {item.scheduledAt !== null && !done ? (
                  <>
                    {overdue
                      ? relLabel(item.scheduledAt, now)
                      : fmtSched(item.scheduledAt, now)}
                  </>
                ) : done ? (
                  item.completedAt !== null ? `已完成 · ${fmtSched(item.completedAt, now)}` : "已完成"
                ) : sectionOf(item, now) === "later" ? (
                  /* Detail card is the recorded-date module; 放了几天
                     shows on the star label. */
                  `未定时间 · ${recordedLabel(item.createdAt)}`
                ) : (
                  "今天"
                )}
              </p>
              {meta && <p className="mt-1 text-[13px] text-white/55">{meta}</p>}
            </div>
            <button
              type="button"
              aria-label="关闭详情"
              onClick={onClose}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white/80 active:bg-white/20"
            >
              <CloseIcon size={15} />
            </button>
          </div>

          {snoozeOpen && !done ? (
            <div className="mt-4">
              <p className="mb-2 text-[13px] text-white/55">延后到</p>
              {item.scheduledAt !== null && sh(item.scheduledAt).y < sh(now).y && (
                <button
                  type="button"
                  aria-label={`延到今年：${item.title}`}
                  onClick={() => {
                    run(
                      () => api.snoozeItem({ id: item.id, kind: "thisYear" }),
                      `已延到今年：${item.title}`,
                    );
                    onClose();
                  }}
                  className="mb-2 min-h-11 w-full rounded-full border border-[#F0C75E]/50 bg-[#F0C75E]/15 px-2 text-sm font-medium text-[#F0C75E] active:bg-[#F0C75E]/25"
                >
                  延到今年
                </button>
              )}
              <div className="flex gap-2">
                {item.scheduledAt !== null && item.scheduledAt > startOfDay(now) + DAY - 1 ? (
                  <>
                    {snooze("延1天", "tomorrow", `已延1天：${item.title}`)}
                    {snooze("延一周", "nextWeek", `已延一周：${item.title}`)}
                  </>
                ) : (
                  <>
                    {snooze("明天", "tomorrow", `已延后到明天：${item.title}`)}
                    {snooze("下周", "nextWeek", `已延后到下周：${item.title}`)}
                  </>
                )}
              </div>
              <button
                type="button"
                aria-label="返回详情操作"
                onClick={() => setSnoozeOpen(false)}
                className="mt-2 min-h-9 px-1 text-sm text-white/60 active:text-white"
              >
                返回
              </button>
            </div>
          ) : (
            <div className="mt-4 flex gap-2">
              {done ? (
                <button
                  type="button"
                  aria-label={`恢复：${item.title}`}
                  onClick={() => {
                    run(() => api.completeItem({ id: item.id, done: false }), `已恢复：${item.title}`);
                    onClose();
                  }}
                  className="min-h-12 flex-1 rounded-full bg-white text-[15px] font-semibold text-[#161A22] active:bg-white/85"
                >
                  恢复
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    aria-label={`完成：${item.title}`}
                    onClick={() => {
                      onCompleteFlash(item.id);
                      run(() => api.completeItem({ id: item.id, done: true }), `已完成：${item.title}`);
                      onClose();
                    }}
                    className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-full bg-white text-[15px] font-semibold text-[#161A22] active:bg-white/85"
                  >
                    <CheckIcon color="#161A22" size={15} />
                    完成
                  </button>
                  <button
                    type="button"
                    aria-label={`延后：${item.title}`}
                    aria-expanded={snoozeOpen}
                    onClick={() => setSnoozeOpen(true)}
                    className="min-h-12 flex-1 rounded-full border border-white/20 bg-white/10 text-[15px] text-white active:bg-white/20"
                  >
                    延后
                  </button>
                  <button
                    type="button"
                    aria-label={`编辑提醒：${item.title}`}
                    onClick={() => onEdit(item.id)}
                    className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-white/20 bg-white/10 text-[15px] text-white active:bg-white/20"
                  >
                    <BellIcon size={15} />
                    编辑提醒
                  </button>
                </>
              )}
            </div>
          )}

          <div className="mt-2 flex items-center justify-between">
            {!done ? (
              <button
                type="button"
                aria-label={`开始专注：${item.title}`}
                onClick={() => {
                  if (!item.isCurrent) run(() => api.setCurrent({ id: item.id }));
                  onFocus(item.id);
                }}
                className="min-h-9 px-1 text-sm text-white/60 active:text-white"
              >
                专注
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              aria-label={`删除：${item.title}`}
              onClick={() => onRequestDelete(item.id)}
              className="min-h-9 px-1 text-sm text-[#F0A49A]/90 active:text-[#F0A49A]"
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------- per-item action card ----------
   Header (title + category dot + one deduped meta line), one row of
   three main actions （完成 navy solid / 星标置顶 / 编辑提醒）, a 延后
   chip group （明天/2天后/下周/以后）, and delete as small red text
   centered at the bottom — still
   through the confirmation card. */
function ItemMenu({
  item,
  categories,
  now,
  run,
  onCompleteFlash,
  onEdit,
  onRequestDelete,
  onClose,
}: {
  item: Item;
  categories: Category[];
  now: number;
  onCompleteFlash: (id: number) => void;
  onEdit: (id: number) => void;
  onRequestDelete: (id: number) => void;
  run: (fn: () => Promise<{ ok: boolean; message: string | null }>, doneMsg?: string) => void;
  onClose: () => void;
}) {
  const done = item.status === "done";
  const cat = categoryOf(categories, item.category);
  const overdue = !done && item.scheduledAt !== null && item.scheduledAt < startOfDay(now);
  /* One meta line, never repeated: 近期 · 明天 (not 近期·明天·明天） */
  const metaParts = done
    ? ["已完成", fmtSched(item.completedAt ?? item.updatedAt, now)]
    : [
        sectionLabel(item, now),
        item.scheduledAt !== null
          ? overdue
            ? relLabel(item.scheduledAt, now)
            : fmtSched(item.scheduledAt, now)
          : sectionOf(item, now) === "later"
            ? /* Action card: recorded date only, no 放了几天 repeat. */
              recordedLabel(item.createdAt)
            : "",
        reminderMeta(item),
        item.important ? "重要" : "",
        item.starred ? "星标置顶" : "",
        item.isCurrent ? "现在做这一件" : "",
      ];
  const meta = [...new Set(metaParts.filter(Boolean))].join(" · ");
  const pastYear =
    !done && item.scheduledAt !== null && sh(item.scheduledAt).y < sh(now).y;

  const doRun = (
    fn: () => Promise<{ ok: boolean; message: string | null }>,
    doneMsg?: string,
  ) => {
    run(fn, doneMsg);
    onClose();
  };
  const chip = (
    label: string,
    fn: () => Promise<{ ok: boolean; message: string | null }>,
    doneMsg: string,
    gold?: boolean,
  ) => (
    <button
      key={label}
      type="button"
      aria-label={`延后${label}：${item.title}`}
      onClick={() => doRun(fn, doneMsg)}
      className={`min-h-10 flex-1 whitespace-nowrap rounded-full px-2 text-sm active:opacity-70 ${
        gold
          ? "bg-[#FBF3DF] font-medium text-[#C9932B]"
          : "bg-[#F3F5F8] text-[#3A4353]"
      }`}
    >
      {label}
    </button>
  );

  return (
    <BottomSheet title={item.title} onClose={onClose}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 pb-1 pt-0.5">
        <span
          className="flex items-center gap-1.5 rounded-full py-[3px] pl-2 pr-2.5 text-xs font-medium text-[#3A4353]"
          style={{ background: `${cat.color}1A` }}
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ background: cat.color }}
          />
          {cat.name}
        </span>
        <span className={`mono text-[13px] ${overdue ? "font-medium text-[#D64545]" : "text-[#8A93A3]"}`}>
          {meta}
        </span>
      </div>

      {/* main actions: one row of three */}
      {done ? (
        <button
          type="button"
          aria-label={`恢复：${item.title}`}
          onClick={() =>
            doRun(
              () => api.completeItem({ id: item.id, done: false }),
              `已恢复：${item.title}`,
            )
          }
          className="mt-3 flex min-h-12 w-full items-center justify-center gap-1.5 rounded-full bg-[#101C3E] text-[15px] font-semibold text-white active:opacity-85"
        >
          <UndoIcon size={16} />
          恢复
        </button>
      ) : (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            aria-label={`完成：${item.title}`}
            onClick={() => {
              onCompleteFlash(item.id);
              doRun(
                () => api.completeItem({ id: item.id, done: true }),
                `已完成：${item.title}`,
              );
            }}
            className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#101C3E] text-[15px] font-semibold text-white active:opacity-85"
          >
            <CheckIcon size={15} />
            完成
          </button>
          <button
            type="button"
            aria-label={`${item.starred ? "取消置顶" : "星标置顶"}：${item.title}`}
            onClick={() => doRun(() => api.toggleStar({ id: item.id }))}
            className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#E7EBF1] bg-white text-[15px] text-[#161A22] active:bg-[#F3F5F8]"
          >
            <StarIcon size={15} />
            {item.starred ? "取消置顶" : "星标置顶"}
          </button>
          <button
            type="button"
            aria-label={`编辑提醒：${item.title}`}
            onClick={() => onEdit(item.id)}
            className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-[#E7EBF1] bg-white text-[15px] text-[#161A22] active:bg-[#F3F5F8]"
          >
            <BellIcon size={15} />
            编辑提醒
          </button>
        </div>
      )}
      {!done && (
        <>
          <p className="mb-2 mt-5 text-[11px] font-medium tracking-[0.18em] text-[#B6BECB]">
            延后
          </p>
          <div className="flex gap-2">
            {pastYear &&
              chip(
                "延到今年",
                () => api.snoozeItem({ id: item.id, kind: "thisYear" }),
                `已延到今年：${item.title}`,
                true,
              )}
            {(() => {
              const future =
                item.scheduledAt !== null &&
                item.scheduledAt > startOfDay(now) + DAY - 1;
              return (
                <>
                  {chip(
                    future ? "延1天" : "明天",
                    () => api.snoozeItem({ id: item.id, kind: "tomorrow" }),
                    future
                      ? `已延1天：${item.title}`
                      : `已延后到明天：${item.title}`,
                  )}
                  {chip(
                    future ? "延2天" : "2天后",
                    () => api.snoozeItem({ id: item.id, kind: "twoDays" }),
                    future
                      ? `已延2天：${item.title}`
                      : `已延后到 2 天后：${item.title}`,
                  )}
                  {chip(
                    future ? "延一周" : "下周",
                    () => api.snoozeItem({ id: item.id, kind: "nextWeek" }),
                    future
                      ? `已延一周：${item.title}`
                      : `已延后到下周：${item.title}`,
                  )}
                </>
              );
            })()}
            {item.pool !== "someday" &&
              chip(
                "以后",
                () => api.moveItem({ id: item.id, pool: "someday" }),
                `已移到以后：${item.title}`,
              )}
          </div>

        </>
      )}

      {/* Delete never fires from here: confirmation card first. */}
      <button
        type="button"
        aria-label={`删除：${item.title}`}
        onClick={() => {
          onClose();
          onRequestDelete(item.id);
        }}
        className="mx-auto mt-2 block min-h-10 px-4 text-sm font-medium text-[#D64545] active:opacity-60"
      >
        删除
      </button>
    </BottomSheet>
  );
}

/* ---------- edit reminder card: title, date, category, repeat —
   星标置顶只在操作卡，这里不重复 ---------- */
function EditSheet({
  item,
  categories,
  now,
  onClose,
  onSaved,
  onReclassified,
  onError,
}: {
  item: Item;
  categories: Category[];
  now: number;
  onClose: () => void;
  onSaved: (saved: Item) => void;
  onReclassified: () => void;
  onError: (e: unknown) => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [sched, setSched] = useState<number | null>(item.scheduledAt);
  const [repeat, setRepeat] = useState<Item["repeat"]>(item.repeat);
  /* 重要标记不在编辑卡里改（星标置顶只在操作卡）；保存时原样带回。 */
  const important = item.important;
  const [category, setCategory] = useState(item.category);
  const [titleError, setTitleError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reclassifying, setReclassifying] = useState(false);
  const [reclassifyNote, setReclassifyNote] = useState("");

  const reclassify = async () => {
    if (reclassifying) return;
    setReclassifying(true);
    setReclassifyNote("");
    try {
      const res = await api.reclassifyItem({
        id: item.id,
        title: title.trim() || item.title,
      });
      setCategory(res.item.category);
      setReclassifyNote(
        `已归到「${res.item.category}」（${res.method === "ai" ? "AI识别" : "关键词识别"}）`,
      );
      onReclassified();
    } catch (e) {
      onError(e);
    } finally {
      setReclassifying(false);
    }
  };

  const todayStart = startOfDay(now);
  const quickTimes: Array<{ label: string; value: number | null }> = [
    { label: "今天", value: todayStart + 9 * 3600_000 },
    { label: "明天", value: todayStart + DAY + 9 * 3600_000 },
    { label: "后天", value: todayStart + 2 * DAY + 9 * 3600_000 },
    { label: "下周", value: todayStart + 7 * DAY + 9 * 3600_000 },
    { label: "以后（不设日期）", value: null },
  ];
  const repeatOptions: Array<{ label: string; value: Item["repeat"] }> = [
    { label: "不重复", value: "none" },
    { label: "每天", value: "daily" },
    { label: "每周", value: "weekly" },
    { label: "每月", value: "monthly" },
  ];

  /* Same design language as the action card: hairline-border white
     chips (selected = blue tint), 11px tracked section labels like
     its 延后 heading, navy primary button like its 完成. */
  const chip = (selected: boolean) =>
    `h-[38px] rounded-full px-4 text-[13.5px] transition-all active:scale-[0.97] ${
      selected
        ? "bg-[#EEF4FF] font-medium text-[#2B6BFF] shadow-[inset_0_0_0_1px_#D3E2FF]"
        : "bg-white text-[#3A4353] shadow-[inset_0_0_0_1px_#E9EDF3] active:bg-[#F7F9FC]"
    }`;
  const labelCls =
    "mb-2 mt-5 block text-[11px] font-medium tracking-[0.22em] text-[#A6AEBD]";

  const save = async () => {
    if (!title.trim()) {
      setTitleError("标题不能为空，写一句要提醒的事。");
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      const { item: saved } = await api.updateItem({
        id: item.id,
        title: title.trim(),
        scheduledAt: sched,
        remindAdvanceMinutes: 0,
        repeat,
        important,
        category,
      });
      onSaved(saved);
    } catch (e) {
      onError(e);
      setSaving(false);
    }
  };

  return (
    <BottomSheet title="编辑提醒" onClose={onClose}>
      <label htmlFor="edit-title" className={`${labelCls} mt-2`}>
        要提醒的事
      </label>
      <input
        {...FIELDS.updateItem.title}
        id="edit-title"
        aria-label="要提醒的事"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setTitleError("");
        }}
        className="min-h-[50px] w-full rounded-[16px] border border-[#E9EDF3] bg-[#FAFBFC] px-4 text-[16px] font-medium text-[#161A22]"
      />
      {titleError && (
        <p role="alert" className="mt-1 text-sm text-[#D64545]">
          {titleError}
        </p>
      )}

      <p className={labelCls}>
        归到
        <span className="mono ml-2.5 text-[12.5px] font-normal tracking-normal text-[#2B6BFF]">
          {sched !== null ? fmtSched(sched, now) : "以后"}
        </span>
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="归到今天、近期还是以后">
        {quickTimes.map((q) => {
          /* Selected by calendar day, not exact stored instant: an
             item stored at another hour still lights its day chip. */
          const selected =
            q.value === null
              ? sched === null
              : sched !== null && startOfDay(sched) === startOfDay(q.value);
          return (
            <button
              key={q.label}
              type="button"
              aria-label={`归到：${q.label}`}
              aria-pressed={selected}
              onClick={() => {
                setSched(q.value);
                /* 以后（不设日期）与重复不能同时成立：选以后即取消重复，
                   不再保存时被悄悄改成明天。 */
                if (q.value === null) setRepeat("none");
              }}
              className={chip(selected)}
            >
              {q.label}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <label htmlFor="edit-time" className="shrink-0 text-[13px] tracking-wide text-[#8A93A3]">
          选日期
        </label>
        <span className="relative min-w-0 flex-1">
        <input
          id="edit-time"
          type="date"
          aria-label="选日期"
          value={
            sched !== null
              ? (() => {
                  const p = sh(sched);
                  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
                })()
              : ""
          }
          onChange={(e) => {
            const v = e.target.value ? new Date(`${e.target.value}T09:00:00+08:00`).getTime() : null;
            const next = v !== null && Number.isFinite(v) ? v : null;
            setSched(next);
            if (next === null) setRepeat("none");
          }}
          className={`mono min-h-[42px] w-full rounded-[14px] border border-[#E9EDF3] bg-[#FAFBFC] px-3.5 text-[13.5px] ${
            sched === null ? "text-transparent" : "text-[#161A22]"
          }`}
        />
        {sched === null && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-[13px] text-[#B6BECB]"
          >
            不设日期，点选具体日期
          </span>
        )}
        </span>
      </div>

      <div className="mb-2 mt-5 flex items-center justify-between">
        <p className="text-[11px] font-medium tracking-[0.22em] text-[#A6AEBD]">分类</p>
        <button
          type="button"
          aria-label="AI重新识别分类"
          disabled={reclassifying}
          onClick={() => void reclassify()}
          className="flex min-h-8 items-center gap-1 rounded-full bg-white px-2.5 text-[12px] font-medium text-[#2B6BFF] shadow-[inset_0_0_0_1px_#DCE7FB] active:opacity-80 disabled:opacity-50"
        >
          <Sparkle size={11} color="#2B6BFF" />
          {reclassifying ? "识别中…" : "AI重新识别"}
        </button>
      </div>
      <div>
        <CategoryPicker
          categories={categories}
          value={category}
          onChange={(v) => {
            setCategory(v);
            setReclassifyNote("");
          }}
        />
      </div>
      {reclassifyNote && (
        <p className="mt-2 text-[12.5px] text-[#2B6BFF]" role="status">
          {reclassifyNote}
        </p>
      )}

      <p className={labelCls}>重复</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="重复">
        {repeatOptions.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-label={`重复：${o.label}`}
            aria-pressed={repeat === o.value}
            onClick={() => {
              setRepeat(o.value);
              if (o.value !== "none" && sched === null) {
                setSched(todayStart + DAY + 9 * 3600_000);
              }
            }}
            className={chip(repeat === o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {repeat !== "none" && (
        <p className="mt-2 text-xs text-[#8A93A3]">
          完成一次不会消失，会自动排到下一次提醒。
        </p>
      )}


      <button
        type="button"
        aria-label="保存提醒"
        disabled={saving}
        onClick={() => void save()}
        className="mt-6 min-h-[50px] w-full rounded-full text-[15px] font-semibold tracking-[0.08em] text-white transition-all active:scale-[0.99] active:opacity-90 disabled:opacity-50"
        style={{
          background: "linear-gradient(180deg,#182A56 0%,#0B1730 100%)",
          boxShadow:
            "inset 0 0 0 1px rgba(217,201,145,0.45), inset 0 1px 0 rgba(255,255,255,0.14), 0 10px 24px rgba(11,23,48,0.26)",
        }}
      >
        {saving ? "保存中…" : "保存提醒"}
      </button>
    </BottomSheet>
  );
}

/* ---------- expanded capture: white bubbles + white input card ---------- */
function CaptureSheet({
  capture,
  setCapture,
  manual,
  setManual,
  manualPool,
  setManualPool,
  manualTime,
  setManualTime,
  categories,
  captureCategory,
  setCaptureCategory,
  plusOpen,
  setPlusOpen,
  plusActions,
  voiceNote,
  listening,
  submitting,
  captureRef,
  onClose,
  onBackdropClose,
  onVoice,
  onSubmit,
}: {
  capture: string;
  setCapture: (v: string) => void;
  manual: boolean;
  setManual: (v: boolean) => void;
  manualPool: ManualPool;
  setManualPool: (v: ManualPool) => void;
  manualTime: string;
  setManualTime: (v: string) => void;
  categories: Category[];
  captureCategory: string | null;
  setCaptureCategory: (v: string | null) => void;
  plusOpen: boolean;
  setPlusOpen: (v: boolean) => void;
  plusActions: Array<{ label: string; onClick: () => void }>;
  voiceNote: string;
  listening: boolean;
  submitting: boolean;
  captureRef: RefObject<HTMLTextAreaElement | null>;
  onClose: () => void;
  /* Blank tap outside the card: full exit (card + bubbles + keyboard). */
  onBackdropClose: () => void;
  onVoice: () => void;
  onSubmit: () => void;
}) {
  /* Card bottom follows the keyboard in real time, measured from the
     visual viewport — never a fixed bottom or dvh guess:
     - iOS overlays the keyboard: the layout viewport keeps its full
       height while vv shrinks, so keyboard height =
       innerHeight - vv.height - vv.offsetTop and the card's bottom
       sits 8px above it.
     - Android resizes the layout viewport instead: innerHeight itself
       shrinks (tracked against the tallest seen since mount), the
       viewport bottom already is the keyboard top, so offset is 8px.
     Keyboard closed: the card rests above the bottom menu (62px +
     safe area). vv resize/scroll + window resize keep it glued while
     the keyboard animates, opens, or closes. */
  const maxInnerRef = useRef(window.innerHeight);
  const measure = () => {
    maxInnerRef.current = Math.max(maxInnerRef.current, window.innerHeight);
    const vv = window.visualViewport;
    const vvH = vv ? vv.height : window.innerHeight;
    const vvKb = vv ? window.innerHeight - vv.height - vv.offsetTop : 0;
    const layoutKb = maxInnerRef.current - window.innerHeight;
    if (vvKb > 80) return { bottom: vvKb + 8, kb: true, vvH };
    if (layoutKb > 80) return { bottom: 8, kb: true, vvH };
    return { bottom: 62, kb: false, vvH };
  };
  const [anchor, setAnchor] = useState(measure);
  useEffect(() => {
    const update = () => setAnchor(measure());
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
    // measure reads only refs/window; listeners are installed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const kbOpen = anchor.kb;

  const hasText = capture.trim().length > 0;
  const poolDefs: Array<{ key: ManualPool; label: string }> = [
    { key: "today", label: "今天" },
    { key: "recent", label: "近期" },
    { key: "later", label: "以后" },
    { key: "undated", label: "未定时间" },
  ];

  return (
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-label="记下来，别忘了"
    >
      <button
        type="button"
        aria-label="关闭输入"
        onPointerDown={(e) => {
          /* Tap blank: exit input outright — keyboard, card and
             bubbles all go, whether or not anything was typed
             (用户). Pointerdown, not click: with the keyboard up the
             device eats the first outside tap just to drop the
             keyboard and the click never arrives, which left the
             card behind. preventDefault stops the focus shift; the
             explicit blur drops the keyboard. */
          e.preventDefault();
          captureRef.current?.blur();
          (document.activeElement as HTMLElement | null)?.blur();
          onBackdropClose();
        }}
        onClick={() => {
          /* Fallback for keyboard activation (no pointerdown); a
             pointer tap already closed on pointerdown, so its click
             lands on the dismiss shield, never here. */
          captureRef.current?.blur();
          (document.activeElement as HTMLElement | null)?.blur();
          onClose();
        }}
        className="absolute inset-0 h-full w-full bg-[#34383F]/55 backdrop-blur-[10px]"
      />
      {/* pointer-events-none: only the bubbles and the card take taps;
          every other spot in this strip (beside/between bubbles,
          side padding) is blank and falls through to the backdrop. */}
      <div
        className="pointer-events-none absolute inset-x-0"
        style={{
          bottom: anchor.bottom,
          transition: "bottom 0.28s cubic-bezier(0.22, 0.9, 0.3, 1)",
        }}
      >
        <div className={`mx-auto w-full max-w-[560px] px-3 ${kbOpen ? "" : "pb-safe"}`}>
          {/* suggestion bubbles above the card; hidden in manual mode
              (the taller form would push them off the top when the
              keyboard is up) */}
          {!manual && (
          <div className="mb-2.5 flex flex-col items-start gap-2 pl-1.5">
            {SUGGESTIONS.map((s, idx) => (
              <button
                key={s}
                type="button"
                aria-label={`填入：${s}`}
                onClick={() => {
                  setCapture(s);
                  captureRef.current?.focus();
                }}
                className="bubble-in pointer-events-auto flex min-h-10 items-center rounded-full bg-white px-4 text-[15px] text-[#3A4353] shadow-[0_4px_16px_rgba(22,26,34,0.14)] active:opacity-80"
                style={{ animationDelay: `${idx * 70}ms` }}
              >
                {s}
              </button>
            ))}
          </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit();
            }}
            className="sheet-up pointer-events-auto overflow-y-auto rounded-[34px] bg-white px-[18px] pb-3.5 pt-2 shadow-2xl"
            style={{ maxHeight: Math.max(260, anchor.vvH - (manual ? 90 : 190)) }}
          >
            <div aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-[#E3E8F0]" />
            <div className="mt-2 flex items-center gap-2">
              <h2 className="min-w-0 flex-1 whitespace-nowrap text-[17px] font-semibold text-[#161A22]">记下来，别忘了</h2>
              <button
                type="button"
                aria-label={manual ? "切回一句话模式" : "切换到手动添加"}
                aria-pressed={manual}
                onClick={() => setManual(!manual)}
                className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-[#E3E8F0] px-2.5 text-[13px] text-[#3A4353] active:bg-[#F3F5F8]"
              >
                <SwapIcon />
                {manual ? "一句话" : "手动添加"}
              </button>
              <button
                type="button"
                aria-label="关闭输入卡"
                onClick={onClose}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E3E8F0] text-[#8A93A3] active:bg-[#F3F5F8]"
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <textarea
              {...FIELDS.addItem.text}
              ref={captureRef}
              aria-label="说一句话，或打字"
              value={capture}
              onChange={(e) => setCapture(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSubmit();
                }
              }}
              placeholder="说一句话，或打字…"
              rows={1}
              onInput={(e) => {
                const el = e.currentTarget;
                el.style.height = "auto";
                el.style.height = `${Math.min(el.scrollHeight, 72)}px`;
              }}
              className="mt-1 w-full resize-none border-0 bg-transparent py-1 text-base leading-6 text-[#161A22] placeholder:text-[#A6AEBB]"
              style={{ boxShadow: "none" }}
            />

            {manual && (
              <div className="mt-1">
                <div className="flex flex-wrap gap-2" role="group" aria-label="放到今天、近期、以后还是未定">
                  {poolDefs.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      aria-label={`放到${p.label}`}
                      aria-pressed={manualPool === p.key}
                      onClick={() => setManualPool(p.key)}
                      className={`h-9 rounded-full px-3.5 text-sm transition-colors ${
                        manualPool === p.key
                          ? "bg-[#EAF1FF] font-medium text-[#2B6BFF]"
                          : "bg-[#F3F5F8] text-[#8A93A3] active:text-[#3A4353]"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-[13px] font-medium text-[#8A93A3]">
                  分类
                  {captureCategory === null && (
                    <span className="ml-1.5 font-normal">不选则 AI 自动识别（含自定义分类），可改</span>
                  )}
                </p>
                <div className="mt-1.5">
                  <CategoryPicker
                    categories={categories}
                    value={captureCategory ?? guessCategory(capture)}
                    onChange={setCaptureCategory}
                  />
                </div>
                {manualPool !== "undated" && (
                  <div className="mt-3 flex items-center gap-2">
                    <label htmlFor="manual-time" className="shrink-0 text-sm text-[#8A93A3]">
                      {manualPool === "recent" ? "日期（不选默认明天）" : "日期（可选）"}
                    </label>
                    <input
                      id="manual-time"
                      type="date"
                      aria-label="可选日期"
                      value={manualTime}
                      onChange={(e) => setManualTime(e.target.value)}
                      className="mono min-h-11 min-w-0 flex-1 rounded-full border border-[#E3E8F0] bg-[#F7F9FC] px-4 text-sm text-[#161A22]"
                    />
                    {manualTime && (
                      <button
                        type="button"
                        aria-label="清除日期"
                        onClick={() => setManualTime("")}
                        className="min-h-10 shrink-0 px-2 text-sm text-[#8A93A3] active:opacity-70"
                      >
                        清除
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {voiceNote && (
              <p role="status" className="mt-1 text-sm text-[#2B6BFF]">
                {voiceNote}
              </p>
            )}

            {plusOpen && (
              <div className="mt-2 overflow-hidden rounded-3xl bg-[#F7F9FC]">
                {plusActions.map((a) => (
                  <button
                    key={a.label}
                    type="button"
                    onClick={a.onClick}
                    className="block min-h-12 w-full px-5 text-left text-[15px] text-[#161A22] active:opacity-70"
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-1 flex items-center justify-end gap-2">
              <button
                type="button"
                aria-label={listening ? "正在听，再点停止" : "语音输入"}
                aria-pressed={listening}
                onClick={onVoice}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border ${
                  listening
                    ? "border-[#2B6BFF] bg-[#EAF1FF] text-[#2B6BFF]"
                    : "border-[#E3E8F0] bg-white text-[#3A4353] active:bg-[#F3F5F8]"
                }`}
              >
                <MicIcon size={18} />
              </button>
              <button
                type="button"
                aria-label="更多添加方式"
                aria-expanded={plusOpen}
                onClick={() => setPlusOpen(!plusOpen)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#E3E8F0] bg-white text-[#3A4353] active:bg-[#F3F5F8]"
              >
                <PlusIcon size={18} />
              </button>
              <button
                type="submit"
                aria-label="收进来"
                disabled={!hasText || submitting}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-colors ${
                  hasText && !submitting ? "bg-[#2B6BFF] active:opacity-85" : "bg-[#C9DBFF]"
                }`}
              >
                <ArrowUpIcon size={18} />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

/* ---------- focus mode: light page, white card, blue ring ---------- */
function FocusOverlay({
  item,
  onClose,
  onComplete,
  onCapture,
}: {
  item: Item;
  onClose: () => void;
  onComplete: () => void;
  onCapture: (text: string) => Promise<void>;
}) {
  const [minutes, setMinutes] = useState(25);
  const [remaining, setRemaining] = useState(25 * 60);
  const [running, setRunning] = useState(true);
  const [finished, setFinished] = useState(false);
  const [idea, setIdea] = useState("");
  const [ideaNote, setIdeaNote] = useState("");
  const [ideaSending, setIdeaSending] = useState(false);
  /* Same synchronous double-submit guard as the capture sheet. */
  const ideaSendingRef = useRef(false);
  const endRef = useRef(Date.now() + 25 * 60_000);

  useEffect(() => {
    if (!running || finished) return;
    const t = setInterval(() => {
      const left = Math.max(0, Math.round((endRef.current - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0) {
        setFinished(true);
        setRunning(false);
        try {
          navigator.vibrate?.([250, 120, 250, 120, 400]);
        } catch {
          /* visual signal still shows */
        }
      }
    }, 250);
    return () => clearInterval(t);
  }, [running, finished]);

  const pick = (m: number) => {
    setMinutes(m);
    setRemaining(m * 60);
    endRef.current = Date.now() + m * 60_000;
    setFinished(false);
    setRunning(true);
  };
  const togglePause = () => {
    if (running) {
      setRemaining(Math.max(0, Math.round((endRef.current - Date.now()) / 1000)));
      setRunning(false);
    } else {
      endRef.current = Date.now() + remaining * 1000;
      setRunning(true);
    }
  };
  const submitIdea = async (e: FormEvent) => {
    e.preventDefault();
    const text = idea.trim();
    if (!text || ideaSendingRef.current) return;
    ideaSendingRef.current = true;
    setIdeaSending(true);
    try {
      await onCapture(text);
      setIdea("");
      setIdeaNote("已收进「以后」，继续专注。");
    } catch {
      setIdeaNote("没收进去，再试一次。");
    } finally {
      ideaSendingRef.current = false;
      setIdeaSending(false);
    }
  };

  const mm = pad(Math.floor(remaining / 60));
  const ss = pad(remaining % 60);
  const progress = minutes > 0 ? remaining / (minutes * 60) : 0;
  const R = 104;
  const CIRC = 2 * Math.PI * R;

  return (
    <div
      role="dialog"
      aria-label={`专注：${item.title}`}
      className="fixed inset-0 z-50 overflow-y-auto bg-[#F3F5F8] text-[#161A22]"
    >
      <div className="mx-auto flex min-h-full w-full max-w-[560px] flex-col items-center px-4 pb-safe pt-safe">
        <p className="mt-12 text-xs tracking-[0.4em] text-[#8A93A3]">专注中</p>
        <h2 className="mt-3 break-words text-center text-[26px] font-semibold leading-snug">
          {item.title}
        </h2>

        <div className="mt-8 w-full rounded-[28px] bg-white px-5 py-8 shadow-[0_10px_32px_rgba(22,26,34,0.07)]">
          <div className={`relative mx-auto h-[240px] w-[240px] ${finished ? "focus-done" : ""}`}>
            <svg width="240" height="240" viewBox="0 0 240 240" aria-hidden="true" className="-rotate-90">
              <circle cx="120" cy="120" r={R} fill="none" stroke="#EDF1F7" strokeWidth="10" />
              <circle
                cx="120" cy="120" r={R} fill="none"
                stroke={finished ? "#2FA84F" : "#2B6BFF"} strokeWidth="10" strokeLinecap="round"
                strokeDasharray={CIRC}
                strokeDashoffset={CIRC * (1 - progress)}
                style={{ transition: "stroke-dashoffset 0.5s linear" }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span
                className="mono text-[56px] font-light leading-none tracking-tight text-[#161A22]"
                aria-label={`剩余 ${mm} 分 ${ss} 秒`}
              >
                {mm}:{ss}
              </span>
              <span className="mt-3 text-sm text-[#8A93A3]">
                {finished ? "时间到，做得好" : running ? "只做这一件" : "已暂停"}
              </span>
            </div>
          </div>

          <div className="mt-7 flex items-center justify-center gap-2" role="group" aria-label="专注时长">
            {[15, 25, 45].map((m) => (
              <button
                key={m}
                type="button"
                aria-label={`专注 ${m} 分钟`}
                aria-pressed={minutes === m}
                onClick={() => pick(m)}
                className={`mono min-h-11 rounded-full px-4 text-[15px] transition-colors ${
                  minutes === m
                    ? "bg-[#EAF1FF] font-semibold text-[#2B6BFF]"
                    : "text-[#8A93A3] active:text-[#161A22]"
                }`}
              >
                {m} 分钟
              </button>
            ))}
          </div>

          <div className="mt-5 flex items-center justify-center gap-3">
            {!finished && (
              <button
                type="button"
                onClick={togglePause}
                className="min-h-12 rounded-full bg-[#F3F5F8] px-6 text-[15px] text-[#3A4353] active:opacity-70"
              >
                {running ? "暂停" : "继续"}
              </button>
            )}
            <button
              type="button"
              onClick={onComplete}
              className="min-h-12 rounded-full bg-[#2B6BFF] px-7 text-[16px] font-medium text-white shadow-[0_6px_18px_rgba(43,107,255,0.32)] active:opacity-85"
            >
              标记完成
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-12 rounded-full px-4 text-[15px] text-[#8A93A3] active:opacity-70"
            >
              结束
            </button>
          </div>
        </div>

        <form onSubmit={submitIdea} className="mt-auto w-full pt-10">
          <div className="mb-3 flex h-14 items-center gap-2 rounded-full bg-white pl-5 pr-2 shadow-[0_10px_30px_rgba(22,26,34,0.12)]">
            <input
              aria-label="冒出新想法先收进来"
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="冒出新想法？先收进来…"
              className="min-w-0 flex-1 border-0 bg-transparent text-base text-[#161A22] placeholder:text-[#A6AEBB]"
              style={{ boxShadow: "none" }}
            />
            <button
              type="submit"
              aria-label="收进来"
              disabled={!idea.trim() || ideaSending}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white ${
                idea.trim() && !ideaSending ? "bg-[#2B6BFF] active:opacity-85" : "bg-[#C9DBFF]"
              }`}
            >
              <ArrowUpIcon />
            </button>
          </div>
          {ideaNote && (
            <p role="status" className="mb-3 text-center text-sm text-[#8A93A3]">
              {ideaNote}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
