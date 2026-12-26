// 注意力助手 actions: one-line capture with Chinese time parsing, four pools
// (today / inbox / someday / done), daily top-3 stars, resurfacing old items.
// All day boundaries are Asia/Shanghai (UTC+8, no DST).

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gte, isNull } from "drizzle-orm";
import * as schema from "./schema";

/* Trial copy shared with friends: every row belongs to whoever
   opened the space, so one friend never sees another's items,
   categories, settings or mail log. A named connection is keyed by
   its verified museId (also when the owner's Muse acts for them);
   the owner is "owner"; a share-link guest has no identity, so all
   link guests share the "guest" bucket. */
function ownerKey(ctx: Ctx): string {
  const v = ctx.viewer;
  if (!v) return "owner";
  if (v.source === "peer") return `peer:${v.museId}`;
  if (v.source === "local") return v.onBehalfOf ? `peer:${v.onBehalfOf.museId}` : "owner";
  return "guest";
}

const OFF = 8 * 3600_000;

function shParts(ms: number) {
  const d = new Date(ms + OFF);
  return {
    y: d.getUTCFullYear(),
    mo: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    dow: d.getUTCDay(),
  };
}
function wall(y: number, mo: number, d: number, h: number, mi: number): number {
  return Date.UTC(y, mo, d, h, mi) - OFF;
}
function startOfToday(now: number): number {
  const p = shParts(now);
  return wall(p.y, p.mo, p.d, 0, 0);
}
function endOfToday(now: number): number {
  return startOfToday(now) + 24 * 3600_000 - 1;
}
function dayAt(now: number, offset: number, h: number, mi: number): number {
  const p = shParts(now);
  return wall(p.y, p.mo, p.d + offset, h, mi);
}

const CN: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
function numVal(s: string): number | null {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s === "十") return 10;
  const tenIdx = s.indexOf("十");
  if (tenIdx >= 0) {
    const tens = tenIdx === 0 ? 1 : (CN[s[tenIdx - 1] ?? ""] ?? 0);
    const ones = tenIdx === s.length - 1 ? 0 : (CN[s[tenIdx + 1] ?? ""] ?? 0);
    return tens * 10 + ones;
  }
  return CN[s] ?? null;
}
const NUM = "(\\d{1,2}|[一二两三四五六七八九十]{1,3})";

type Pool = "today" | "inbox" | "someday";
export type Repeat = "none" | "daily" | "weekly" | "monthly";

/* ---------- categories: presets in code, custom ones in the DB ----------
   首页 is the time view （今天/近期/以后）; 待办 is the category view.
   A category is guessed once from keywords when an item is created
   (and once for pre-existing rows in the migration); after that it
   only changes when the user picks another one. */
export const PRESET_CATEGORIES = [
  { name: "生活", color: "#F08A4B" },
  { name: "工作", color: "#2B6BFF" },
  { name: "地点", color: "#0E9594" },
  { name: "学习", color: "#6D5DF6" },
  { name: "健康", color: "#1E9E6A" },
  { name: "财务", color: "#C9932B" },
  { name: "其他", color: "#8A93A3" },
] as const;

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
export function guessCategory(text: string): string {
  for (const [name, keywords] of CATEGORY_KEYWORDS) {
    if (keywords.some((k) => text.includes(k))) return name;
  }
  return "其他";
}

/* ---------- AI category recognition (presets + custom categories) ----------
   One-line capture auto-classifies across ALL categories, custom ones
   included, by meaning — a custom 「孩子」 catches 接娃/家长会， a custom
   「股票」 catches 加仓/看盘. The model runs server-side via
   ctx.inference; when it is unavailable (or the keyword table already
   settles a preset and no custom category exists), an expanded
   synonym table answers instead and the method is reported honestly
   ("ai" vs "keyword") so the page never pretends. */
export type CategoryMethod = "ai" | "keyword" | "picked";
type CategoryInfo = { id: string; name: string; color: string; custom: boolean };

const CUSTOM_SYNONYMS: Record<string, string[]> = {
  地点: [],
  旅行: [],
  旅游: [],
  出行: [],
  孩子: ["接娃", "送娃", "家长会", "幼儿园", "托班", "奶粉", "尿不湿", "孩子", "宝宝", "儿子", "女儿", "辅导作业", "补习", "兴趣班", "学校", "老师"],
  娃: ["接娃", "送娃", "家长会", "幼儿园", "孩子", "宝宝"],
  宝宝: ["奶粉", "尿不湿", "宝宝", "婴儿", "辅食"],
  育儿: ["接娃", "家长会", "幼儿园", "奶粉", "孩子", "宝宝"],
  股票: ["加仓", "减仓", "看盘", "涨停", "跌停", "持仓", "清仓", "买入", "卖出", "股票", "仓位", "止盈", "止损", "K线", "红利", "估值"],
  投资: ["加仓", "减仓", "看盘", "持仓", "股票", "基金", "ETF", "etf", "理财", "仓位", "止盈", "止损"],
  基金: ["基金", "定投", "加仓", "净值", "赎回"],
  宠物: ["喂猫", "遛狗", "猫粮", "狗粮", "宠物", "铲屎", "兽医", "猫砂"],
  猫: ["喂猫", "猫粮", "猫砂", "铲屎"],
  狗: ["遛狗", "狗粮"],
  汽车: ["保养", "加油", "洗车", "停车", "年检", "车险", "轮胎", "充电桩", "违章"],
  房子: ["房贷", "装修", "物业", "租房", "买房", "卖房", "家具", "家电"],
  装修: ["装修", "家具", "家电", "瓷砖", "油漆", "全屋定制"],
  健身: ["健身", "跑步", "游泳", "瑜伽", "拉伸", "私教", "撸铁"],
  读书: ["看书", "阅读", "读书", "小说", "书单"],
  游戏: ["游戏", "上分", "排位", "副本", "抽卡"],
  朋友: ["聚餐", "聚会", "朋友", "请客", "生日"],
  家人: ["爸妈", "父母", "妈妈", "爸爸", "回家看看", "家庭聚餐"],
  购物: ["买", "下单", "购物车", "快递", "退货"],
  美食: ["餐厅", "火锅", "烧烤", "探店", "好吃的"],
};
/** Synonym words for a (custom) category name: its own name plus the
    table entries whose key appears in the name (孩子教育 → 孩子）. */
function synonymsFor(name: string): string[] {
  const words = new Set<string>([name]);
  for (const [key, list] of Object.entries(CUSTOM_SYNONYMS)) {
    if (name.includes(key) || key.includes(name)) {
      if (list.length === 0) {
        // 地点/旅行/旅游/出行 reuse the preset place keyword table.
        for (const k of CATEGORY_KEYWORDS[0]?.[1] ?? []) words.add(k);
      }
      for (const w of list) words.add(w);
    }
  }
  return [...words];
}
function synonymMatch(text: string, categories: CategoryInfo[]): string | null {
  for (const c of categories) {
    if (!c.custom) continue;
    if (synonymsFor(c.name).some((w) => w.length > 0 && text.includes(w))) return c.name;
  }
  return null;
}

async function aiClassify(ctx: Ctx, text: string, names: string[]): Promise<string | null> {
  try {
    const res = await ctx.inference.complete(
      [
        `把这件待办事项归到最合适的一个分类，只能从分类列表里选一个。`,
        `分类列表：${names.join("、")}`,
        `事项：「${text}」`,
        `按语义判断，不要只看字面：地名、城市、出行旅行归地点类分类（如「贵州」「去大理」）；接娃、家长会、幼儿园归孩子类分类；加仓、看盘、涨停归股票/投资类分类。自定义分类和预设分类同等考虑，语义更贴合的优先。实在拿不准就选「其他」。`,
      ].join("\n"),
      { schema: z.object({ category: z.string() }), timeout_secs: 8 },
    );
    return names.includes(res.category) ? res.category : null;
  } catch {
    return null;
  }
}

/** Classify one item across presets + customs. Fast path: no custom
    categories and the keyword table hits a preset — no model call.
    Otherwise the model decides; synonyms/keywords are the fallback. */
async function classifyCategory(
  ctx: Ctx,
  text: string,
  categories: CategoryInfo[],
): Promise<{ category: string; method: "ai" | "keyword" }> {
  const keyword = guessCategory(text);
  const hasCustom = categories.some((c) => c.custom);
  if (!hasCustom && keyword !== "其他") return { category: keyword, method: "keyword" };
  const ai = await aiClassify(ctx, text, categories.map((c) => c.name));
  if (ai) return { category: ai, method: "ai" };
  return { category: synonymMatch(text, categories) ?? keyword, method: "keyword" };
}

/** Which of these existing items belong to a newly created category?
    Model batch first, synonym table as the honest fallback. */
async function scanForCategory(
  ctx: Ctx,
  name: string,
  rows: Array<{ id: number; title: string }>,
): Promise<{ ids: number[]; method: "ai" | "keyword" }> {
  if (rows.length === 0) return { ids: [], method: "keyword" };
  try {
    const list = rows.slice(0, 200).map((r) => `${r.id}. ${r.title}`).join("\n");
    const res = await ctx.inference.complete(
      [
        `下面是一些待办事项。挑出语义上明确属于「${name}」这个分类的事项编号。`,
        `按语义判断：例如分类「地点」包含地名城市（如「贵州」）；分类「孩子」包含接娃、家长会；分类「股票」包含加仓、看盘。`,
        `拿不准的不要选，只选明确属于的。`,
        list,
      ].join("\n"),
      { schema: z.object({ ids: z.array(z.number()) }), timeout_secs: 30 },
    );
    const valid = new Set(rows.map((r) => r.id));
    return { ids: res.ids.filter((id) => valid.has(id)), method: "ai" };
  } catch {
    const words = synonymsFor(name);
    return {
      ids: rows.filter((r) => words.some((w) => w.length > 0 && r.title.includes(w))).map((r) => r.id),
      method: "keyword",
    };
  }
}

/** Next occurrence of a repeating reminder: at least one period past
    `scheduledAt` (completing early still moves to the next round), and
    strictly after `now` (a long-overdue repeat jumps to its next slot). */
export function nextRepeatAt(scheduledAt: number, repeat: Repeat, now: number): number {
  const step = (ms: number): number => {
    if (repeat === "daily") return ms + 24 * 3600_000;
    if (repeat === "weekly") return ms + 7 * 24 * 3600_000;
    if (repeat === "monthly") {
      const p = shParts(ms);
      const mo = p.mo + 1;
      const y = p.y + Math.floor(mo / 12);
      const m = ((mo % 12) + 12) % 12;
      const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      return wall(y, m, Math.min(p.d, daysInMonth), p.h, p.mi);
    }
    return ms;
  };
  let next = step(scheduledAt);
  let guard = 0;
  while (next <= now && guard < 400) {
    guard += 1;
    next = step(next);
  }
  return next;
}

export function parseCapture(rawInput: string, now: number): {
  title: string;
  pool: Pool;
  scheduledAt: number | null;
  remindAdvanceMinutes: number;
  repeat: Repeat;
  important: boolean;
  category: string;
} {
  const raw = rawInput.trim();
  const removals: Array<[number, number]> = [];
  let scheduledAt: number | null = null;
  let dayOffset: number | null = null;
  let defaultHour = 9;
  let eveningDay = false;
  let hour: number | null = null;
  let minute = 0;
  let remindAdvanceMinutes = 0;
  let repeat: Repeat = "none";
  let repeatWeekday: number | null = null;
  let repeatMonthDay: number | null = null;
  let explicitDay = false;

  // Important marker: 「重要：…」/「紧急 …」 pins the item with a star.
  const importantMatch = raw.match(/^(重要|紧急)[：:，,\s]*/);
  const important = importantMatch !== null;
  if (importantMatch && importantMatch[0]) {
    removals.push([0, importantMatch[0].length]);
  }

  // Advance reminder: 提前15分钟 / 提前半小时 / 提前1小时 / 提前1天
  const adv = raw.match(new RegExp(`提前\\s*(半|${NUM.slice(1, -1)})\\s*(分钟|小时|天)`));
  if (adv && adv[0]) {
    const n = adv[1] === "半" ? 0.5 : numVal(adv[1] ?? "");
    if (n !== null) {
      remindAdvanceMinutes = Math.round(
        n * (adv[2] === "天" ? 24 * 60 : adv[2] === "小时" ? 60 : 1),
      );
      removals.push([adv.index ?? 0, (adv.index ?? 0) + adv[0].length]);
    }
  }

  // Repeat: 每天/每晚 · 每周一/每星期三 · 每月1号
  const dowMapEarly: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
  const repDaily = raw.match(/每天|每日|每晚|每早/);
  const repWeekly = raw.match(/每(?:周|星期)([一二三四五六日天])?/);
  const repMonthly = raw.match(/每月\s*(\d{1,2})?\s*[号日]?/);
  if (repDaily && repDaily[0]) {
    repeat = "daily";
    if (repDaily[0] === "每晚") { defaultHour = 20; eveningDay = true; }
    if (repDaily[0] === "每早") defaultHour = 8;
    removals.push([repDaily.index ?? 0, (repDaily.index ?? 0) + repDaily[0].length]);
  } else if (repWeekly && repWeekly[0]) {
    repeat = "weekly";
    if (repWeekly[1]) repeatWeekday = dowMapEarly[repWeekly[1]] ?? null;
    removals.push([repWeekly.index ?? 0, (repWeekly.index ?? 0) + repWeekly[0].length]);
  } else if (repMonthly && repMonthly[0]) {
    repeat = "monthly";
    if (repMonthly[1]) repeatMonthDay = parseInt(repMonthly[1], 10);
    removals.push([repMonthly.index ?? 0, (repMonthly.index ?? 0) + repMonthly[0].length]);
  }
  // Absolute year phrase (2027年 / 2027年3月 / 明年5月1日): lands the item
  // on that year's star-sky page.
  let absolute: { y: number; mo: number; d: number } | null = null;

  const somedayKw = /(以后|有空|想学|想去|someday|将来|某天|有机会|闲下来|空了再)/i.test(raw);

  // Relative: 30分钟后 / 2小时后 / 半小时后
  const rel = raw.match(new RegExp(`(半|${NUM.slice(1, -1)})\\s*(分钟|小时)后`));
  if (rel && rel[0]) {
    const n = rel[1] === "半" ? 0.5 : numVal(rel[1] ?? "");
    if (n !== null) {
      scheduledAt = now + Math.round(n * (rel[2] === "小时" ? 3600_000 : 60_000));
      removals.push([rel.index ?? 0, (rel.index ?? 0) + rel[0].length]);
    }
  }

  if (scheduledAt === null) {
    // Day words
    const dowMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const todayDow = shParts(now).dow;
    const dayPatterns: Array<
      [
        RegExp,
        () => void,
        (
          | "nextWeek"
          | "weekday"
          | "relDays"
          | "relWeeks"
          | "monthsLater"
          | "nextMonth"
          | "monthEnd"
          | "weekend"
          | "nextWeekend"
          | "nextNextWeek"
        )?,
      ]
    > = [
      /* 下周末/下下周 must precede the plain 下周 pattern, or 下周末
         parses as 下周 and leaves a stray 「末」 in the title. */
      [/下个?周末/, () => { dayOffset = 7; defaultHour = 9; }, "nextWeekend"],
      [/(?:这|本)?个?周末/, () => { dayOffset = 0; defaultHour = 9; }, "weekend"],
      [
        /下下(?:周|星期)([一二三四五六日天])?/,
        () => { dayOffset = 14; defaultHour = 9; },
        "nextNextWeek",
      ],
      /* 下个月（5号/底） and 月底 land on a concrete date next/this
         month; X个月后 / 半个月后 count months from today. */
      [/下个?月(?:底|(\d{1,2})\s*[号日])?/, () => { defaultHour = 9; }, "nextMonth"],
      /* (?:这个?|本)?月底， not (?:这个月|本月)?月底： the latter only
         strips 月底 out of 这个月底/本月底， leaving 这/本 in the title. */
      [/(?:这个?|本)?月底/, () => { defaultHour = 9; }, "monthEnd"],
      [/半个?月后/, () => { dayOffset = 15; defaultHour = 9; }],
      [new RegExp(`${NUM}\\s*个月后`), () => { defaultHour = 9; }, "monthsLater"],
      /* 一周后 / 两周后 / 过三周 = 7×N days. */
      [
        new RegExp(`(?:过\\s*)?${NUM}\\s*(?:周|星期)后|过\\s*${NUM}\\s*(?:周|星期)`),
        () => { dayOffset = 7; defaultHour = 9; },
        "relWeeks",
      ],
      /* 这两天 ≈ 2 天后， 这几天 ≈ 3 天后 (both land in 近期). */
      [/这两三?天/, () => { dayOffset = 2; defaultHour = 9; }],
      [/这几天/, () => { dayOffset = 3; defaultHour = 9; }],
      /* 过两天 = 2 天后， 过几天 ≈ 3 天后 (both land in 近期), plus
         the general X天后 / 过一周 forms. Groups: 1 = 几 or the
         过X天 number's outer capture, 2 = its inner NUM, 3 = the
         X天后 number, 4 = 过一周. */
      [
        new RegExp(`过\\s*(几|${NUM})\\s*天|${NUM}\\s*天后|过\\s*(一|1)\\s*(?:周|星期)`),
        () => { dayOffset = 3; defaultHour = 9; },
        "relDays",
      ],
      [/大后天/, () => { dayOffset = 3; defaultHour = 9; }],
      [/后天/, () => { dayOffset = 2; defaultHour = 9; }],
      [/明早|明天早上|明天上午/, () => { dayOffset = 1; defaultHour = 8; }],
      [/明晚|明天晚上/, () => { dayOffset = 1; defaultHour = 20; eveningDay = true; }],
      [/明天/, () => { dayOffset = 1; defaultHour = 9; }],
      [/今晚/, () => { dayOffset = 0; defaultHour = 20; eveningDay = true; }],
      [/今早|今天早上|今天上午/, () => { dayOffset = 0; defaultHour = 9; }],
      [/今天/, () => { dayOffset = 0; defaultHour = 21; }],
      [
        /下(?:周|星期)([一二三四五六日天])?/,
        () => {
          // filled below via match groups; placeholder replaced after match
          dayOffset = 7;
          defaultHour = 9;
        },
        "nextWeek",
      ],
      [
        /(?:周|星期)([一二三四五六日天])/,
        () => {
          dayOffset = 0;
          defaultHour = 9;
        },
        "weekday",
      ],
    ];
    const yearMatch = raw.match(
      /(20\d{2})\s*年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?)?|明年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?)?|今年(?:\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?)?/,
    );
    if (yearMatch && yearMatch[0]) {
      const y = yearMatch[1]
        ? parseInt(yearMatch[1], 10)
        : shParts(now).y + (yearMatch[0].startsWith("明年") ? 1 : 0);
      const moRaw = yearMatch[2] ?? yearMatch[4] ?? yearMatch[6];
      const dRaw = yearMatch[3] ?? yearMatch[5] ?? yearMatch[7];
      const mo = moRaw ? parseInt(moRaw, 10) : 1;
      const d = dRaw ? parseInt(dRaw, 10) : 1;
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
        absolute = { y, mo: mo - 1, d: Math.min(d, dim) };
        removals.push([yearMatch.index ?? 0, (yearMatch.index ?? 0) + yearMatch[0].length]);
      }
    }
    /* Bare month-day (1月5号): this year when still ahead, next year
       once it has passed. Digit before 月 keeps 每月5号 (repeat) and
       下个月5号 (nextMonth pattern below) out of this branch. */
    if (!absolute && repeat === "none") {
      const md = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[号日]/);
      if (md && md[0] && md[1] && md[2]) {
        const mo = parseInt(md[1], 10);
        const d = parseInt(md[2], 10);
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
          const p = shParts(now);
          let y = p.y;
          const dim = (yy: number) => new Date(Date.UTC(yy, mo, 0)).getUTCDate();
          if (wall(y, mo - 1, Math.min(d, dim(y)), 9, 0) < startOfToday(now)) y += 1;
          absolute = { y, mo: mo - 1, d: Math.min(d, dim(y)) };
          removals.push([md.index ?? 0, (md.index ?? 0) + md[0].length]);
        }
      }
    }
    if (!absolute && repeat === "none") for (const [re, apply, kind] of dayPatterns) {
      const m = raw.match(re);
      if (!m || !m[0]) continue;
      explicitDay = true;
      apply();
      if (kind === "nextWeek") {
        // Next calendar week: days to next Monday + target's offset from Monday.
        const target = m[1] ? (dowMap[m[1]] ?? 1) : 1;
        const daysToNextMon = ((8 - todayDow) % 7) || 7;
        const targetOffset = (target + 6) % 7;
        dayOffset = daysToNextMon + targetOffset;
      } else if (kind === "weekday" && m[1]) {
        const target = dowMap[m[1]] ?? todayDow;
        dayOffset = (target - todayDow + 7) % 7;
      } else if (kind === "relDays") {
        if (m[4]) dayOffset = 7;
        else if (m[1] === "几") dayOffset = 3;
        else {
          const n = numVal(m[2] ?? m[3] ?? "");
          dayOffset = n !== null && n >= 1 ? Math.min(n, 365) : 3;
        }
      } else if (kind === "relWeeks") {
        const n = numVal(m[1] ?? m[2] ?? "");
        dayOffset = n !== null && n >= 1 ? Math.min(n, 52) * 7 : 7;
      } else if (kind === "weekend") {
        // This Saturday; on Sunday the weekend is still today.
        dayOffset = todayDow === 0 ? 0 : 6 - todayDow;
      } else if (kind === "nextWeekend") {
        const daysToNextMon = ((8 - todayDow) % 7) || 7;
        dayOffset = daysToNextMon + 5;
      } else if (kind === "nextNextWeek") {
        const target = m[1] ? (dowMap[m[1]] ?? 1) : 1;
        const daysToNextMon = ((8 - todayDow) % 7) || 7;
        dayOffset = daysToNextMon + 7 + ((target + 6) % 7);
      } else if (kind === "monthsLater" || kind === "nextMonth" || kind === "monthEnd") {
        const p = shParts(now);
        const addMonths = kind === "monthsLater" ? Math.min(numVal(m[1] ?? "") ?? 1, 24) : kind === "nextMonth" ? 1 : 0;
        const moTotal = p.mo + addMonths;
        const y = p.y + Math.floor(moTotal / 12);
        const mo = ((moTotal % 12) + 12) % 12;
        const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
        let d = Math.min(p.d, dim);
        if (kind === "monthEnd" || (kind === "nextMonth" && m[0].includes("底"))) d = dim;
        else if (kind === "nextMonth" && m[1]) d = Math.min(parseInt(m[1], 10), dim);
        absolute = { y, mo, d };
      }
      removals.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
      break;
    }

    // Clock time: 下午3点 / 晚上八点半 / 10点15分 / 14:30
    const colon = raw.match(/(\d{1,2})[:：](\d{2})/);
    const clock = raw.match(
      new RegExp(`(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\\s*${NUM}\\s*(?:点|时(?!间))(半|${NUM}\\s*分?)?`),
    );
    if (colon && colon[0]) {
      hour = parseInt(colon[1] ?? "0", 10);
      minute = parseInt(colon[2] ?? "0", 10);
      removals.push([colon.index ?? 0, (colon.index ?? 0) + colon[0].length]);
    } else if (clock && clock[0] && clock[2]) {
      const period = clock[1] ?? "";
      let h = numVal(clock[2]);
      if (h !== null) {
        if ((period === "下午" || period === "傍晚") && h < 12) h += 12;
        if ((period === "晚上" || period === "夜里") && h < 12) h += 12;
        if (period === "晚上" && h === 12) h = 0;
        if (period === "中午" && h < 12) h += 12;
        if ((period === "上午" || period === "早上" || period === "早晨") && h === 12) h = 0;
        hour = h;
        if (clock[3] === "半") minute = 30;
        else if (clock[4]) minute = numVal(clock[4]) ?? 0;
        removals.push([clock.index ?? 0, (clock.index ?? 0) + clock[0].length]);
      }
    }

    if (eveningDay && hour !== null && hour < 12) hour += 12;
    if (absolute) {
      scheduledAt = wall(absolute.y, absolute.mo, absolute.d, hour ?? 9, hour !== null ? minute : 0);
    } else if (repeat === "weekly") {
      const todayDow = shParts(now).dow;
      const offset =
        repeatWeekday !== null ? (repeatWeekday - todayDow + 7) % 7 : 0;
      scheduledAt = dayAt(now, offset, hour ?? defaultHour, hour !== null ? minute : 0);
    } else if (repeat === "monthly") {
      const p = shParts(now);
      const d = Math.min(repeatMonthDay ?? p.d, 31);
      const daysInMonth = new Date(Date.UTC(p.y, p.mo + 1, 0)).getUTCDate();
      scheduledAt = wall(p.y, p.mo, Math.min(d, daysInMonth), hour ?? defaultHour, hour !== null ? minute : 0);
    } else if (dayOffset !== null) {
      scheduledAt = dayAt(now, dayOffset, hour ?? defaultHour, hour !== null ? minute : 0);
    } else if (hour !== null) {
      scheduledAt = dayAt(now, 0, hour, minute);
    } else if (repeat === "daily") {
      scheduledAt = dayAt(now, 0, defaultHour, 0);
    }
    // A repeating reminder whose time today already passed starts at its
    // next occurrence instead of landing overdue.
    if (repeat !== "none" && scheduledAt !== null && scheduledAt <= now && !explicitDay) {
      scheduledAt = nextRepeatAt(scheduledAt, repeat, now);
    }
  }

  // Title: strip time words, keep the meaning.
  let title = raw;
  const spans = removals.sort((a, b) => a[0] - b[0]);
  let cut = "";
  let pos = 0;
  for (const [a, b] of spans) {
    if (a > pos) cut += raw.slice(pos, a);
    pos = Math.max(pos, b);
  }
  cut += raw.slice(pos);
  title = cut;
  title = title.replace(/以后|有空|将来|某天|有机会|闲下来|空了再/g, "");
  title = title.replace(/^[\s，。：:、·-]+|[\s，。：:、·-]+$/g, "").replace(/^的/, "").trim();
  // 「明早9点提醒我交报告」→ 交报告 (only the leading 提醒我 is scaffolding).
  title = title.replace(/^提醒(我|一下我?)/, "").replace(/^[\s，。：:、·-]+/, "").trim();
  if (!title) title = raw;

  /* No clock times: a spoken 几点 is ignored, only the date classifies
     （今天/近期/以后）. Stored at 09:00 of that date; never displayed. */
  if (scheduledAt !== null) {
    scheduledAt = startOfToday(scheduledAt) + 9 * 3600_000;
  }
  remindAdvanceMinutes = 0;
  let pool: Pool;
  if (scheduledAt !== null) pool = scheduledAt <= endOfToday(now) ? "today" : "inbox";
  else pool = somedayKw ? "someday" : "inbox";
  return { title, pool, scheduledAt, remindAdvanceMinutes, repeat, important, category: guessCategory(title) };
}

const itemSchema = z.object({
  id: z.number(),
  title: z.string(),
  raw: z.string(),
  pool: z.enum(["today", "inbox", "someday"]),
  status: z.enum(["open", "done"]),
  scheduledAt: z.number().nullable(),
  starred: z.boolean(),
  isCurrent: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().nullable(),
  lastSurfacedAt: z.number().nullable(),
  remindAdvanceMinutes: z.number(),
  repeat: z.enum(["none", "daily", "weekly", "monthly"]),
  important: z.boolean(),
  lastCompletedAt: z.number().nullable(),
  category: z.string(),
  // Start-of-day the reminder banner last showed; null = never.
  bannerRemindedAt: z.number().nullable(),
});
const categorySchema = z.object({
  // Stable identity for grouping/keys: preset:<name> or custom:<row id>.
  // Names are unique across presets+customs (enforced on add + in DB),
  // so an item's category name always resolves to exactly one id.
  id: z.string(),
  name: z.string(),
  color: z.string(),
  custom: z.boolean(),
});
type ItemRow = typeof schema.items.$inferSelect;
function serialize(r: ItemRow): z.infer<typeof itemSchema> {
  return {
    id: r.id,
    title: r.title,
    raw: r.raw,
    pool: r.pool,
    status: r.status,
    scheduledAt: r.scheduledAt,
    starred: r.starred === 1,
    isCurrent: r.isCurrent === 1,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    completedAt: r.completedAt,
    lastSurfacedAt: r.lastSurfacedAt,
    remindAdvanceMinutes: r.remindAdvanceMinutes,
    repeat: r.repeat,
    important: r.important === 1,
    lastCompletedAt: r.lastCompletedAt,
    category: r.category,
    bannerRemindedAt: r.bannerRemindedAt,
  };
}
function fmtNext(ms: number): string {
  const p = shParts(ms);
  const diff = Math.round((startOfToday(ms) - startOfToday(Date.now())) / (24 * 3600_000));
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff >= 2 && diff <= 7) return `${diff}天后`;
  return `${p.mo + 1}月${p.d}日`;
}
function isTodayDerived(r: ItemRow, now: number): boolean {
  if (r.status !== "open" || r.pool === "someday") return false;
  if (r.scheduledAt !== null) return r.scheduledAt <= endOfToday(now);
  return r.pool === "today";
}

const okResponse = z.object({ ok: z.boolean(), message: z.string().nullable() });

/* ---------- email reminder settings + log ----------
   Actual sending is done by a Muse scheduled task: it calls
   listDueReminders, sends via the Muse mailbox, then markEmailSent.
   The page only queues (test mail) and shows the log honestly. */
const settingsSchema = z.object({
  email: z.string(),
  dueEmail: z.boolean(),
  advanceEmail: z.boolean(),
  dailySummary: z.boolean(),
  summaryTime: z.string(),
  overdueEmail: z.boolean(),
  defaultAdvanceMinutes: z.number(),
  defaultSnooze: z.enum(["hour", "tonight", "tomorrowMorning", "tomorrow"]),
  lastYearTipYear: z.number(),
});
type SettingsRow = typeof schema.settings.$inferSelect;
function serializeSettings(r: SettingsRow): z.infer<typeof settingsSchema> {
  return {
    email: r.email,
    dueEmail: r.dueEmail === 1,
    advanceEmail: r.advanceEmail === 1,
    dailySummary: r.dailySummary === 1,
    summaryTime: r.summaryTime,
    overdueEmail: r.overdueEmail === 1,
    defaultAdvanceMinutes: r.defaultAdvanceMinutes,
    defaultSnooze: r.defaultSnooze,
    lastYearTipYear: r.lastYearTipYear,
  };
}
async function ensureSettings(ctx: Ctx, key: string): Promise<SettingsRow> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.ownerKey, key));
  if (row) return row;
  const [created] = await db
    .insert(schema.settings)
    .values({ ownerKey: key, updatedAt: Date.now() })
    .returning();
  if (!created) throw new Error("设置初始化失败");
  return created;
}
const emailLogSchema = z.object({
  id: z.number(),
  kind: z.enum(["test", "due", "advance", "overdue", "daily"]),
  itemId: z.number().nullable(),
  subject: z.string(),
  status: z.enum(["pending", "sent", "failed"]),
  createdAt: z.number(),
  sentAt: z.number().nullable(),
});

async function loadCategories(ctx: Ctx, key: string): Promise<CategoryInfo[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.categories).where(eq(schema.categories.ownerKey, key)).orderBy(asc(schema.categories.createdAt));
  /* Dedupe by name, preset wins: a custom category created before a
     preset of the same name existed (e.g. 地点） merges into the
     preset — its items already carry that name, so they land in the
     preset group exactly once. Migration 0008 removes such rows;
     this keeps the list unique even if one slips through. */
  const seen = new Set<string>();
  const all: CategoryInfo[] = [];
  for (const c of [
    ...PRESET_CATEGORIES.map((c) => ({
      id: `preset:${c.name}`,
      name: c.name,
      color: c.color,
      custom: false,
    })),
    ...rows.map((r) => ({
      id: `custom:${r.id}`,
      name: r.name,
      color: r.color,
      custom: true,
    })),
  ]) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    all.push(c);
  }
  /* User drag order (settings.category_order): named categories first
     in that order, anything not named (e.g. a just-added custom)
     appended in default order. Every surface reads this list, so
     chips/groups/pickers/review all follow the same order. */
  const [prefs] = await db.select().from(schema.settings).where(eq(schema.settings.ownerKey, key));
  let order: string[] = [];
  try {
    const parsed: unknown = JSON.parse(prefs?.categoryOrder || "[]");
    if (Array.isArray(parsed)) order = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    order = [];
  }
  if (order.length === 0) return all;
  const rank = new Map(order.map((name, i) => [name, i]));
  return [...all].sort(
    (a, b) => (rank.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.name) ?? Number.MAX_SAFE_INTEGER),
  );
}
/** A user-picked category must exist; a stale pick falls back to 其他. */
async function validCategory(ctx: Ctx, key: string, name: string | undefined, fallback: string): Promise<string> {
  if (!name) return fallback;
  const all = await loadCategories(ctx, key);
  return all.some((c) => c.name === name) ? name : "其他";
}

export const Actions = {
  listItems: defineAction({
    description: "列出注意力助手的全部事项与分类（预设+自定义）。",
    request: z.object({}),
    response: z.object({
      items: z.array(itemSchema),
      categories: z.array(categorySchema),
      now: z.number(),
    }),
    async handler(ctx) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.items).where(eq(schema.items.ownerKey, key)).orderBy(asc(schema.items.createdAt));
      return { items: rows.map(serialize), categories: await loadCategories(ctx, key), now: Date.now() };
    },
  }),

  addItem: defineAction({
    description: "一句话收进一件事，自动解析中文时间、提前提醒与重复，并归入今天/收件箱/以后想做。",
    request: z.object({
      text: z.string().trim().min(1, "先写一句话再收进来").max(200),
      forceInbox: z.boolean().default(false),
      // Manual mode: user picked the pool (and optionally a time) themselves;
      // the one-line auto-parse path stays unchanged when these are absent.
      pool: z.enum(["today", "inbox", "someday"]).optional(),
      scheduledAt: z.number().int().nullable().optional(),
      remindAdvanceMinutes: z.number().int().min(0).max(10080).optional(),
      repeat: z.enum(["none", "daily", "weekly", "monthly"]).optional(),
      important: z.boolean().optional(),
      // Picked category; absent = AI-recognize across presets + customs.
      category: z.string().trim().min(1).max(20).optional(),
    }),
    response: z.object({
      item: itemSchema,
      // How the category was decided, so the page can label it honestly.
      categoryMethod: z.enum(["ai", "keyword", "picked"]),
    }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      let parsed: {
        title: string;
        pool: Pool;
        scheduledAt: number | null;
        remindAdvanceMinutes: number;
        repeat: Repeat;
        important: boolean;
        category: string;
      };
      if (args.pool) {
        let sched = args.scheduledAt ?? null;
        let pool: Pool = args.pool;
        const repeat = args.repeat ?? "none";
        if (repeat !== "none" && sched === null) {
          sched = dayAt(now, 1, 9, 0);
          pool = "inbox";
        } else if (pool === "someday") {
          sched = null;
        } else if (sched !== null) {
          // A chosen time decides today vs inbox so the item is always visible.
          pool = sched <= endOfToday(now) ? "today" : "inbox";
        }
        parsed = {
          title: args.text.trim(),
          pool,
          scheduledAt: sched,
          remindAdvanceMinutes: args.remindAdvanceMinutes ?? 0,
          repeat,
          important: args.important ?? false,
          category: guessCategory(args.text.trim()),
        };
      } else if (args.forceInbox) {
        parsed = {
          title: args.text.trim(),
          pool: "inbox" as Pool,
          scheduledAt: null,
          remindAdvanceMinutes: 0,
          repeat: "none" as Repeat,
          important: false,
          category: guessCategory(args.text.trim()),
        };
      } else {
        parsed = parseCapture(args.text, now);
      }
      if (parsed.scheduledAt !== null) {
        parsed.scheduledAt = startOfToday(parsed.scheduledAt) + 9 * 3600_000;
      }
      parsed.remindAdvanceMinutes = 0;
      let categoryMethod: CategoryMethod = "picked";
      let categoryManual = 1;
      if (args.category) {
        parsed.category = await validCategory(ctx, key, args.category, parsed.category);
      } else if (args.forceInbox) {
        /* Focus-mode idea capture: keyword only, never wait on a model. */
        categoryMethod = "keyword";
        categoryManual = 0;
      } else {
        const classified = await classifyCategory(ctx, parsed.title, await loadCategories(ctx, key));
        parsed.category = classified.category;
        categoryMethod = classified.method;
        categoryManual = 0;
      }
      /* Idempotency net: one tap once produced two identical records
         (a double-fired submit / retried request reaching the server
         twice). An identical open item created moments ago is that
         same tap arriving again — return it instead of inserting a
         twin. Deliberately re-recording the same words later (past
         the window) still creates a new item. */
      const [twin] = await db
        .select()
        .from(schema.items)
        .where(
          and(
            eq(schema.items.ownerKey, key),
            eq(schema.items.raw, args.text.trim()),
            eq(schema.items.title, parsed.title),
            eq(schema.items.pool, parsed.pool),
            eq(schema.items.status, "open"),
            parsed.scheduledAt === null
              ? isNull(schema.items.scheduledAt)
              : eq(schema.items.scheduledAt, parsed.scheduledAt),
            gte(schema.items.createdAt, now - 30_000),
          ),
        )
        .orderBy(asc(schema.items.id))
        .limit(1);
      if (twin) {
        ctx.invalidateQueries();
        return { item: serialize(twin), categoryMethod };
      }
      const [row] = await db
        .insert(schema.items)
        .values({
          ownerKey: key,
          title: parsed.title,
          raw: args.text.trim(),
          pool: parsed.pool,
          status: "open",
          scheduledAt: parsed.scheduledAt,
          starred: 0,
          isCurrent: 0,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
          lastSurfacedAt: null,
          remindAdvanceMinutes: parsed.remindAdvanceMinutes,
          repeat: parsed.repeat,
          important: parsed.important ? 1 : 0,
          lastCompletedAt: null,
          category: parsed.category,
          categoryManual,
        })
        .returning();
      if (!row) throw new Error("收进失败，请再试一次");
      ctx.invalidateQueries();
      return { item: serialize(row), categoryMethod };
    },
  }),

  updateItem: defineAction({
    description: "编辑一件待办的标题、提醒时间、提前提醒、重复与重要标记。",
    request: z.object({
      id: z.number().int(),
      title: z.string().trim().min(1, "标题不能为空").max(200),
      scheduledAt: z.number().int().nullable(),
      remindAdvanceMinutes: z.number().int().min(0).max(10080),
      repeat: z.enum(["none", "daily", "weekly", "monthly"]),
      important: z.boolean(),
      category: z.string().trim().min(1).max(20).optional(),
    }),
    response: z.object({ item: itemSchema }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!row) throw new Error("这件事已经不在了");
      let sched =
        args.scheduledAt !== null
          ? startOfToday(args.scheduledAt) + 9 * 3600_000
          : null;
      // A repeating reminder always needs a next time to repeat from.
      if (args.repeat !== "none" && sched === null) sched = dayAt(now, 1, 9, 0);
      const pool: Pool =
        sched !== null
          ? sched <= endOfToday(now)
            ? "today"
            : "inbox"
          : row.pool === "someday"
            ? "someday"
            : "inbox";
      // Absent category keeps the stored one — never re-guessed.
      // A changed pick is the user's own: mark it manual so later
      // auto-recognition scans never overwrite it.
      const nextCategory = await validCategory(ctx, key, args.category, row.category);
      const [updated] = await db
        .update(schema.items)
        .set({
          title: args.title.trim(),
          scheduledAt: sched,
          pool,
          remindAdvanceMinutes: 0,
          repeat: args.repeat,
          emailRemindedAt: null,
          emailOverdueAt: null,
          important: args.important ? 1 : 0,
          category: nextCategory,
          categoryManual: nextCategory !== row.category ? 1 : row.categoryManual,
          updatedAt: now,
        })
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)))
        .returning();
      if (!updated) throw new Error("保存失败，请再试一次");
      ctx.invalidateQueries();
      return { item: serialize(updated) };
    },
  }),

  completeItem: defineAction({
    description: "把一件事标记完成（重复待办自动排到下一次），或从已完成恢复回来。",
    request: z.object({ id: z.number().int(), done: z.boolean() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const [existing] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!existing) return { ok: false, message: "这件事已经不在了" };
      if (args.done) {
        const row = existing;
        if (row && row.repeat !== "none" && row.scheduledAt !== null) {
          // Repeating to-do: completing once schedules the next round
          // instead of disappearing into 已完成.
          const next = nextRepeatAt(row.scheduledAt, row.repeat, now);
          await db
            .update(schema.items)
            .set({
              status: "open",
              scheduledAt: next,
              pool: next <= endOfToday(now) ? "today" : "inbox",
              completedAt: null,
              lastCompletedAt: now,
              emailRemindedAt: null,
              emailOverdueAt: null,
              isCurrent: 0,
              starred: 0,
              updatedAt: now,
            })
            .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
          ctx.invalidateQueries();
          return { ok: true, message: `已完成，下次 ${fmtNext(next)} 提醒` };
        }
        await db
          .update(schema.items)
          .set({
            status: "done",
            completedAt: now,
            lastCompletedAt: now,
            isCurrent: 0,
            starred: 0,
            updatedAt: now,
          })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      } else {
        const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
        /* 恢复到今天 means today: a future-dated completion restored
           with its old date landed back in 近期/以后, not today. */
        const sched =
          row?.scheduledAt !== null &&
          row?.scheduledAt !== undefined &&
          row.scheduledAt >= startOfToday(now) &&
          row.scheduledAt <= endOfToday(now)
            ? row.scheduledAt
            : dayAt(now, 0, 9, 0);
        await db
          .update(schema.items)
          .set({ status: "open", completedAt: null, pool: "today", scheduledAt: sched, updatedAt: now })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      }
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  setCurrent: defineAction({
    description: "把一件事设为「现在只做这一件」（id 为空则取消）。",
    request: z.object({ id: z.number().int().nullable() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const rows = await db.select().from(schema.items).where(eq(schema.items.ownerKey, key));
      for (const r of rows) {
        if (r.isCurrent === 1 && r.id !== args.id) {
          await db.update(schema.items).set({ isCurrent: 0, updatedAt: now }).where(and(eq(schema.items.id, r.id), eq(schema.items.ownerKey, key)));
        }
      }
      if (args.id !== null) {
        const row = rows.find((r) => r.id === args.id);
        if (!row) return { ok: false, message: "这件事已经不在了" };
        /* Focusing a future item must not erase its date. */
        const sched = row.scheduledAt;
        const pool: Pool =
          sched !== null
            ? sched <= endOfToday(now)
              ? "today"
              : "inbox"
            : "today";
        await db
          .update(schema.items)
          .set({ isCurrent: 1, pool, scheduledAt: sched, status: "open", updatedAt: now })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      }
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  moveItem: defineAction({
    description: "把一件事移到今天、收件箱或以后想做。",
    request: z.object({ id: z.number().int(), pool: z.enum(["today", "inbox", "someday"]) }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!row) return { ok: false, message: "这件事已经不在了" };
      if (args.pool === "today") {
        const sched =
          row.scheduledAt !== null &&
          row.scheduledAt >= startOfToday(now) &&
          row.scheduledAt <= endOfToday(now)
            ? row.scheduledAt
            : dayAt(now, 0, 9, 0);
        await db
          .update(schema.items)
          .set({ pool: "today", scheduledAt: sched, status: "open", completedAt: null, updatedAt: now })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      } else if (args.pool === "inbox") {
        await db
          .update(schema.items)
          .set({ pool: "inbox", scheduledAt: null, starred: 0, isCurrent: 0, status: "open", completedAt: null, updatedAt: now })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      } else {
        await db
          .update(schema.items)
          .set({
            pool: "someday",
            scheduledAt: null,
            repeat: "none",
            starred: 0,
            isCurrent: 0,
            status: "open",
            completedAt: null,
            lastSurfacedAt: now,
            updatedAt: now,
          })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      }
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  snoozeItem: defineAction({
    description: "把一件事延后 1 小时、到今晚、明早、明天、2 天后、下周，或把去年的事延到今年（今天同一时间）。",
    request: z.object({
      id: z.number().int(),
      kind: z.enum(["hour", "tonight", "tomorrowMorning", "tomorrow", "twoDays", "nextWeek", "thisYear"]),
    }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!row) return { ok: false, message: "这件事已经不在了" };
      let sched: number;
      if (args.kind === "hour") {
        const base = row.scheduledAt !== null && row.scheduledAt > now ? row.scheduledAt : now;
        sched = base + 3600_000;
      } else if (args.kind === "tonight") {
        const tonight = dayAt(now, 0, 20, 0);
        sched = tonight > now ? tonight : now + 3600_000;
      } else if (args.kind === "tomorrowMorning") {
        sched = dayAt(now, 1, 9, 0);
      } else if (args.kind === "tomorrow" || args.kind === "twoDays") {
        /* 延后 means later: a future-dated item moves days past its
           own date, never pulled earlier to tomorrow. */
        const days = args.kind === "tomorrow" ? 1 : 2;
        const base =
          row.scheduledAt !== null
            ? Math.max(startOfToday(row.scheduledAt), startOfToday(now))
            : startOfToday(now);
        sched = base + days * 24 * 3600_000 + 9 * 3600_000;
      } else if (args.kind === "thisYear") {
        /* Cross-year carry-over: a past-year item lands today at its
           original time of day (tomorrow if that time already passed),
           back in the current year's sky as a normal star. */
        const p = row.scheduledAt !== null ? shParts(row.scheduledAt) : { h: 9, mi: 0 };
        const todaySame = dayAt(now, 0, p.h, p.mi);
        sched = todaySame > now ? todaySame : dayAt(now, 1, p.h, p.mi);
      } else {
        const base = row.scheduledAt !== null && row.scheduledAt > now ? row.scheduledAt : dayAt(now, 0, 9, 0);
        sched = base + 7 * 24 * 3600_000;
      }
      await db
        .update(schema.items)
        .set({
          scheduledAt: sched,
          pool: sched <= endOfToday(now) ? "today" : "inbox",
          emailRemindedAt: null,
          emailOverdueAt: null,
          starred: 0,
          isCurrent: 0,
          updatedAt: now,
        })
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  markBannerReminded: defineAction({
    description: "记录这件事的提醒横幅今天已显示过，今天不再重复弹出，明天未完成再提醒。",
    request: z.object({ id: z.number().int() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!row) return { ok: false, message: "这件事已经不在了" };
      const today = startOfToday(now);
      if (row.bannerRemindedAt === null || startOfToday(row.bannerRemindedAt) < today) {
        // Record the day only — updatedAt stays untouched so being
        // reminded never looks like an edit. No invalidateQueries:
        // the page pins the banner it is showing and guards re-pops
        // itself; the record matters on the next page open.
        await db
          .update(schema.items)
          .set({ bannerRemindedAt: today })
          .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      }
      return { ok: true, message: null };
    },
  }),

  toggleStar: defineAction({
    description: "把一件事星标置顶（各段/分类/星空优先显示）或取消置顶；不改变它的日期与归属。",
    request: z.object({ id: z.number().int() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const rows = await db.select().from(schema.items).where(eq(schema.items.ownerKey, key));
      const row = rows.find((r) => r.id === args.id);
      if (!row) return { ok: false, message: "这件事已经不在了" };
      if (row.status === "done") {
        return { ok: false, message: "已完成的事不能星标置顶，先恢复再置顶" };
      }
      if (row.starred === 1) {
        await db.update(schema.items).set({ starred: 0, updatedAt: now }).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
        ctx.invalidateQueries();
        return { ok: true, message: null };
      }
      /* 星标置顶 only pins: date and pool stay exactly as they are,
         so a later item pins inside 以后 instead of jumping to today. */
      await db
        .update(schema.items)
        .set({ starred: 1, status: "open", updatedAt: now })
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  deleteItem: defineAction({
    description: "删除一件事。",
    request: z.object({ id: z.number().int() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const gone = await db
        .delete(schema.items)
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)))
        .returning({ id: schema.items.id });
      ctx.invalidateQueries();
      return gone.length > 0
        ? { ok: true, message: null }
        : { ok: false, message: "这件事已经不在了" };
    },
  }),

  keepResurface: defineAction({
    description: "「捞一件」里选择继续放着，更新它的浮现时间，换下一条旧事项浮现。",
    request: z.object({ id: z.number().int() }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      await db
        .update(schema.items)
        .set({ lastSurfacedAt: now, updatedAt: now })
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  rolloverTomorrow: defineAction({
    description: "晚间收尾：把今天未完成的事全部顺延到明天。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), count: z.number() }),
    async handler(ctx) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const rows = await db.select().from(schema.items).where(eq(schema.items.ownerKey, key));
      const pending = rows.filter((r) => isTodayDerived(r, now));
      for (const r of pending) {
        let sched: number;
        if (r.scheduledAt !== null) {
          const p = shParts(r.scheduledAt);
          sched = dayAt(now, 1, p.h, p.mi);
        } else {
          sched = dayAt(now, 1, 9, 0);
        }
        await db
          .update(schema.items)
          .set({ scheduledAt: sched, pool: "inbox", starred: 0, isCurrent: 0, updatedAt: now })
          .where(and(eq(schema.items.id, r.id), eq(schema.items.ownerKey, key)));
      }
      ctx.invalidateQueries();
      return { ok: true, count: pending.length };
    },
  }),

  addCategory: defineAction({
    description: "新增一个自定义分类（名称+颜色），并自动扫描「其他」里符合的事项迁入新分类（手动改过的不动）。",
    request: z.object({
      name: z.string().trim().min(1, "先给分类起个名字").max(8, "分类名最多 8 个字"),
      color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "颜色格式不对"),
    }),
    response: z.object({
      category: categorySchema,
      movedCount: z.number(),
      method: z.enum(["ai", "keyword"]),
    }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const name = args.name.trim();
      const existing = await loadCategories(ctx, key);
      if (existing.some((c) => c.name === name)) {
        throw new Error(`已有这个分类「${name}」，不用重复添加`);
      }
      const [row] = await db
        .insert(schema.categories)
        .values({ ownerKey: key, name, color: args.color, createdAt: Date.now() })
        .returning();
      if (!row) throw new Error("添加分类失败，请再试一次");
      /* Scan 「其他」 for items that belong to the new category.
         Items the user categorised by hand are never moved. */
      const candidates = (
        await db.select().from(schema.items).where(and(eq(schema.items.category, "其他"), eq(schema.items.ownerKey, key)))
      ).filter((r) => r.categoryManual === 0);
      const scan = await scanForCategory(
        ctx,
        name,
        candidates.map((r) => ({ id: r.id, title: r.title })),
      );
      for (const id of scan.ids) {
        await db
          .update(schema.items)
          .set({ category: name, updatedAt: Date.now() })
          .where(and(eq(schema.items.id, id), eq(schema.items.ownerKey, key)));
      }
      ctx.invalidateQueries();
      return {
        category: { id: `custom:${row.id}`, name: row.name, color: row.color, custom: true },
        movedCount: scan.ids.length,
        method: scan.method,
      };
    },
  }),

  reclassifyItem: defineAction({
    description: "对单件事项重新 AI 识别分类（预设+自定义都考虑），识别不了时用关键词兜底并如实标注方式。",
    request: z.object({
      id: z.number().int(),
      // Classify by this title (edit card's unsaved title) when given.
      title: z.string().trim().min(1).max(200).optional(),
    }),
    response: z.object({
      item: itemSchema,
      method: z.enum(["ai", "keyword"]),
    }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.items).where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)));
      if (!row) throw new Error("这件事已经不在了");
      const classified = await classifyCategory(
        ctx,
        args.title?.trim() || row.title,
        await loadCategories(ctx, key),
      );
      const [updated] = await db
        .update(schema.items)
        .set({ category: classified.category, categoryManual: 0, updatedAt: Date.now() })
        .where(and(eq(schema.items.id, args.id), eq(schema.items.ownerKey, key)))
        .returning();
      if (!updated) throw new Error("重新识别失败，请再试一次");
      ctx.invalidateQueries();
      return { item: serialize(updated), method: classified.method };
    },
  }),

  reorderCategories: defineAction({
    description: "保存分类的拖动顺序（预设和自定义都能排），待办/编辑/回顾都按这个顺序显示。",
    request: z.object({
      names: z.array(z.string().trim().min(1).max(20)).max(60),
    }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const all = await loadCategories(ctx, key);
      const known = new Set(all.map((c) => c.name));
      const names = [...new Set(args.names)].filter((n) => known.has(n));
      await ensureSettings(ctx, key);
      await db
        .update(schema.settings)
        .set({ categoryOrder: JSON.stringify(names), updatedAt: Date.now() })
        .where(eq(schema.settings.ownerKey, key));
      ctx.invalidateQueries();
      return { ok: true, message: null };
    },
  }),

  deleteCategory: defineAction({
    description: "删除一个自定义分类，它下面的事项归到「其他」。",
    request: z.object({ name: z.string().trim().min(1).max(20) }),
    response: okResponse,
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      if (PRESET_CATEGORIES.some((c) => c.name === args.name)) {
        return { ok: false, message: "预设分类不能删除" };
      }
      const [row] = await db
        .select()
        .from(schema.categories)
        .where(and(eq(schema.categories.name, args.name), eq(schema.categories.ownerKey, key)));
      if (!row) return { ok: false, message: "这个分类已经不在了" };
      const moved = await db
        .update(schema.items)
        .set({ category: "其他", categoryManual: 0, updatedAt: Date.now() })
        .where(and(eq(schema.items.category, args.name), eq(schema.items.ownerKey, key)))
        .returning({ id: schema.items.id });
      await db.delete(schema.categories).where(and(eq(schema.categories.id, row.id), eq(schema.categories.ownerKey, key)));
      ctx.invalidateQueries();
      return {
        ok: true,
        message: moved.length > 0 ? `已删除「${args.name}」，${moved.length} 件归到「其他」` : `已删除「${args.name}」`,
      };
    },
  }),

  getSettings: defineAction({
    description: "读取邮箱提醒与提醒偏好设置（收件邮箱、开关、汇总时间、默认提前/延后）。",
    request: z.object({}),
    response: z.object({ settings: settingsSchema }),
    async handler(ctx) {
      const key = ownerKey(ctx);
      const row = await ensureSettings(ctx, key);
      return { settings: serializeSettings(row) };
    },
  }),

  updateSettings: defineAction({
    description: "保存邮箱提醒与提醒偏好设置（只更新传入的字段）。",
    request: z.object({
      // Empty string clears the address; anything else must be an email.
      email: z
        .string()
        .trim()
        .max(120)
        .refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "邮箱格式不对")
        .optional(),
      dueEmail: z.boolean().optional(),
      advanceEmail: z.boolean().optional(),
      dailySummary: z.boolean().optional(),
      summaryTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "时间格式应为 HH:MM")
        .optional(),
      overdueEmail: z.boolean().optional(),
      defaultAdvanceMinutes: z.number().int().min(0).max(10080).optional(),
      defaultSnooze: z.enum(["hour", "tonight", "tomorrowMorning", "tomorrow"]).optional(),
      lastYearTipYear: z.number().int().min(0).max(9999).optional(),
    }),
    response: z.object({ settings: settingsSchema }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const existing = await ensureSettings(ctx, key);
      const nextEmail = args.email !== undefined ? args.email : existing.email;
      if (args.dailySummary && !nextEmail) {
        throw new Error("先填收件邮箱，再开启每日汇总");
      }
      const patch: Partial<SettingsRow> = { updatedAt: Date.now() };
      if (args.email !== undefined) patch.email = args.email;
      if (args.dueEmail !== undefined) patch.dueEmail = args.dueEmail ? 1 : 0;
      if (args.advanceEmail !== undefined) patch.advanceEmail = args.advanceEmail ? 1 : 0;
      if (args.dailySummary !== undefined) patch.dailySummary = args.dailySummary ? 1 : 0;
      if (args.summaryTime !== undefined) patch.summaryTime = args.summaryTime;
      if (args.overdueEmail !== undefined) patch.overdueEmail = args.overdueEmail ? 1 : 0;
      if (args.defaultAdvanceMinutes !== undefined)
        patch.defaultAdvanceMinutes = args.defaultAdvanceMinutes;
      if (args.defaultSnooze !== undefined) patch.defaultSnooze = args.defaultSnooze;
      if (args.lastYearTipYear !== undefined)
        patch.lastYearTipYear = args.lastYearTipYear;
      const [row] = await db
        .update(schema.settings)
        .set(patch)
        .where(eq(schema.settings.ownerKey, key))
        .returning();
      if (!row) throw new Error("保存设置失败，请再试一次");
      ctx.invalidateQueries();
      return { settings: serializeSettings(row) };
    },
  }),

  requestTestEmail: defineAction({
    description: "把一封测试邮件放入发送队列，日志里显示待发送，实际由 Muse 定时任务发出。",
    request: z.object({}),
    response: z.object({ log: emailLogSchema }),
    async handler(ctx) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const prefs = await ensureSettings(ctx, key);
      if (!prefs.email) throw new Error("先填收件邮箱，再发测试邮件");
      /* One pending test mail at a time: repeated taps used to queue
         duplicates that later burned the daily send quota. */
      const pending = await db
        .select()
        .from(schema.emailLog)
        .where(and(eq(schema.emailLog.status, "pending"), eq(schema.emailLog.ownerKey, key)))
        .orderBy(asc(schema.emailLog.createdAt));
      const existingTest = pending.find((l) => l.kind === "test");
      if (existingTest) return { log: existingTest };
      const [row] = await db
        .insert(schema.emailLog)
        .values({
          ownerKey: key,
          kind: "test",
          itemId: null,
          subject: `【注意力助手】测试邮件 · 提醒会发到 ${prefs.email}`,
          status: "pending",
          createdAt: Date.now(),
          sentAt: null,
        })
        .returning();
      if (!row) throw new Error("入队失败，请再试一次");
      ctx.invalidateQueries();
      return { log: row };
    },
  }),

  listDueReminders: defineAction({
    description:
      "列出待发送队列与每日早晨汇总清单（今天+近期，逾期一并包含），供 Muse 定时任务发信。不再到点/提前发。",
    request: z.object({}),
    response: z.object({
      settings: settingsSchema,
      now: z.number(),
      due: z.array(
        z.object({
          item: itemSchema,
          kind: z.enum(["advance", "due", "overdue"]),
          triggerAt: z.number(),
        }),
      ),
      pendingLogs: z.array(emailLogSchema),
      daily: z.object({
        today: z.array(itemSchema),
        recent: z.array(itemSchema),
      }),
    }),
    async handler(ctx) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const prefs = await ensureSettings(ctx, key);
      const rows = await db.select().from(schema.items).where(eq(schema.items.ownerKey, key)).orderBy(asc(schema.items.createdAt));
      /* Date-only reminders: no due/advance/overdue emails; the
         morning summary (daily.today, which includes overdue) is
         the only reminder mail. */
      const due: Array<{
        item: z.infer<typeof itemSchema>;
        kind: "advance" | "due" | "overdue";
        triggerAt: number;
      }> = [];
      const pendingLogs = await db
        .select()
        .from(schema.emailLog)
        .where(and(eq(schema.emailLog.status, "pending"), eq(schema.emailLog.ownerKey, key)))
        .orderBy(asc(schema.emailLog.createdAt));
      const today = rows.filter((r) => isTodayDerived(r, now)).map(serialize);
      const recent = rows
        .filter(
          (r) =>
            r.status === "open" &&
            r.pool !== "someday" &&
            r.scheduledAt !== null &&
            r.scheduledAt > endOfToday(now) &&
            r.scheduledAt <= startOfToday(now) + 8 * 24 * 3600_000 - 1,
        )
        .sort((a, b) => (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0))
        .map(serialize);
      return {
        settings: serializeSettings(prefs),
        now,
        due,
        pendingLogs,
        daily: { today, recent },
      };
    },
  }),

  markEmailSent: defineAction({
    description: "标记一封提醒邮件已发送（写发送日志并防重复），或更新队列日志状态。",
    request: z.object({
      logId: z.number().int().optional(),
      itemId: z.number().int().nullable().optional(),
      kind: z.enum(["test", "due", "advance", "overdue", "daily"]),
      subject: z.string().trim().min(1).max(200),
      status: z.enum(["sent", "failed"]).default("sent"),
    }),
    response: z.object({ log: emailLogSchema }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      let log: typeof schema.emailLog.$inferSelect | undefined;
      if (args.logId !== undefined) {
        const [row] = await db
          .update(schema.emailLog)
          .set({
            status: args.status,
            subject: args.subject,
            sentAt: args.status === "sent" ? now : null,
          })
          .where(and(eq(schema.emailLog.id, args.logId), eq(schema.emailLog.ownerKey, key)))
          .returning();
        log = row;
      }
      if (!log && args.logId !== undefined) {
        throw new Error("这封队列邮件已经不在了");
      }
      if (!log) {
        const [row] = await db
          .insert(schema.emailLog)
          .values({
            ownerKey: key,
            kind: args.kind,
            itemId: args.itemId ?? null,
            subject: args.subject,
            status: args.status,
            createdAt: now,
            sentAt: args.status === "sent" ? now : null,
          })
          .returning();
        log = row;
      }
      if (!log) throw new Error("记录发送失败");
      if (args.status === "sent" && args.itemId) {
        if (args.kind === "overdue") {
          await db
            .update(schema.items)
            .set({ emailOverdueAt: now, emailRemindedAt: now, updatedAt: now })
            .where(and(eq(schema.items.id, args.itemId), eq(schema.items.ownerKey, key)));
        } else if (args.kind === "due" || args.kind === "advance") {
          await db
            .update(schema.items)
            .set({ emailRemindedAt: now, updatedAt: now })
            .where(and(eq(schema.items.id, args.itemId), eq(schema.items.ownerKey, key)));
        }
      }
      ctx.invalidateQueries();
      return { log };
    },
  }),

  getEmailLog: defineAction({
    description: "读取最近的提醒邮件发送记录（时间、主题、状态）。",
    request: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
    response: z.object({ logs: z.array(emailLogSchema) }),
    async handler(ctx, args) {
      const key = ownerKey(ctx);
      const db = ctx.db<typeof schema>();
      const logs = await db
        .select()
        .from(schema.emailLog)
        .where(eq(schema.emailLog.ownerKey, key))
        .orderBy(desc(schema.emailLog.createdAt))
        .limit(args.limit);
      return { logs };
    },
  }),
} satisfies ActionsModule;
