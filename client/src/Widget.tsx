import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId } from "./spaceTarget";
import { Glance, WidgetFrame, useWidgetSize } from "./widget-kit";

const OFF = 8 * 3600_000;
const DAY = 24 * 3600_000;
function startOfDay(ms: number) {
  const d = new Date(ms + OFF);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - OFF;
}
function rel(ms: number, now: number) {
  const diff = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff > 1) return `${diff}天后`;
  return `已逾期 ${-diff} 天`;
}

/* Widget = reminder glance: 今天别忘了 X 件 + the next item with its
   time and countdown. Focus is not the core, so it isn't here. */
export function Widget() {
  const size = useWidgetSize();
  const compact = size === "small" || size === "watch" || size === "watch_round";
  const query = useQuery({ queryKey: ["items"], queryFn: () => api.listItems({}) });
  const items = query.data?.items ?? [];
  const now = Date.now();
  const open = items.filter((i) => i.status === "open");
  const today = open
    .filter(
      (i) =>
        i.pool !== "someday" &&
        (i.scheduledAt !== null ? i.scheduledAt <= startOfDay(now) + DAY - 1 : i.pool === "today"),
    )
    .sort((a, b) => {
      const aOver = a.scheduledAt !== null && a.scheduledAt < startOfDay(now) ? 0 : 1;
      const bOver = b.scheduledAt !== null && b.scheduledAt < startOfDay(now) ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      if (a.important !== b.important) return a.important ? -1 : 1;
      return (a.scheduledAt ?? Number.MAX_SAFE_INTEGER) - (b.scheduledAt ?? Number.MAX_SAFE_INTEGER);
    });
  const next = today.find((i) => i.isCurrent) ?? today[0];
  const overdue = today.filter((i) => i.scheduledAt !== null && startOfDay(i.scheduledAt) < startOfDay(now)).length;
  const recentNext = open
    .filter(
      (i) =>
        i.pool !== "someday" &&
        i.scheduledAt !== null &&
        i.scheduledAt > startOfDay(now) + DAY - 1 &&
        i.scheduledAt <= startOfDay(now) + 8 * DAY - 1,
    )
    .sort((a, b) => (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0))[0];

  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        {query.isPending ? (
          <Glance label="今天别忘了" value="…" caption="正在打开" />
        ) : query.isError ? (
          <Glance label="今天别忘了" value="—" caption="没能打开，点开看看" />
        ) : next ? (
          <Glance
            label="今天别忘了"
            value={`${today.length} 件`}
            caption={
              <span style={{ display: "block", whiteSpace: "normal", wordBreak: "break-word", lineHeight: 1.3 }}>
                {compact
                  ? `${next.title} · 今天`
                  : `下一件：${next.title}${
                    next.scheduledAt !== null
                      ? ` · ${rel(next.scheduledAt, now)}`
                      : ""
                  }${next.repeat !== "none" ? ` · ${next.repeat === "daily" ? "每天" : next.repeat === "weekly" ? "每周" : "每月"}` : ""}${overdue > 0 ? ` · 逾期 ${overdue} 件` : ""}`}
              </span>
            }
            tone={overdue > 0 ? "alert" : undefined}
            rows={today
              .filter((i) => i.id !== next.id)
              .slice(0, 3)
              .map((i) => ({
                id: String(i.id),
                title: i.title,
                detail: i.scheduledAt !== null ? rel(i.scheduledAt, now) : undefined,
              }))}
          />
        ) : (
          <Glance
            label="今天别忘了"
            value="0 件"
            caption={
              <span style={{ display: "block", whiteSpace: "normal", wordBreak: "break-word", lineHeight: 1.3 }}>
                {recentNext && recentNext.scheduledAt !== null
                  ? compact
                    ? `近期 ${recentNext.title}`
                    : `近期：${recentNext.title} · ${rel(recentNext.scheduledAt, now)}`
                  : "打开记下来，别忘了"}
              </span>
            }
          />
        )}
      </div>
    </WidgetFrame>
  );
}
