# 注意力助手试用版 · 源码包

一句话随手记下怕忘的事，自动按「今天 / 近期 / 以后」整理，旧事项会重新浮现防沉底。
本包是**空的试用版**源码：不含任何个人事项、邮箱或数据库文件，初始数据为空。

## 目录

```
client/src/App.tsx        前端主界面（约 9470 行，星空 + 今天/近期/以后 + 待办/回顾/我的）
client/src/theme.css      主题样式
client/src/api.ts         前端调用后端的类型化 RPC 客户端
client/src/main.tsx       入口
client/src/Widget.tsx     小组件视图（可删，非核心）
client/src/widget-kit/    小组件基础库（可删，非核心）
server/src/actions.ts     后端全部接口（约 1534 行）
server/src/schema.ts      数据表定义（Drizzle ORM）
drizzle/*.sql             13 个数据库迁移（按编号顺序执行）
schema.sql                最终版四张表的建表 SQL（新建库直接用这个，不必跑迁移）
package.json / space.json 依赖与应用配置
灵光复现提示词.md          直接粘贴给灵光等 AI 建站工具的复现说明
```

## 技术栈

- 前端：React 19 + TypeScript + Tailwind CSS 4 + TanStack Query
- 后端：TypeScript actions（RPC 风格，每个接口一个函数）+ Drizzle ORM
- 数据库：SQLite（四张表，见 `schema.sql`）
- 时区：全部按 Asia/Shanghai（UTC+8）算日期边界

## 功能清单

- 一句话录入：自动解析中文时间（今天/明天/过两天/下周五/3天后等），自动归入今天/近期/以后
- 自动分类：生活/工作/地点/学习/健康/财务/其他，AI 语义归类 + 关键词兜底；可加自定义分类、拖动排序、同名合并
- 星空首页：事项即星（今天亮白四角星/近期蓝/以后淡金），可拖动、双指缩放，点空白进全屏星空
- 今天/近期/以后手风琴列表，默认只展开今天；逾期置顶标红
- 提醒：重复（每天/每周/每月）、提前提醒、延后（多档）、重要标记、页内提醒横幅（每天最多一次）
- 旧事项浮现：放久了的事项重新浮上来防沉底，可「继续放着」
- 左滑删除需确认；点事项行打开操作卡；··· 打开编辑提醒
- 待办页：按分类视角查看；回顾页：金星星空成就、年份星轨、徽章详情
- 底部菜单：首页/待办/回顾/我的；悬浮输入框随手记
- 邮箱提醒设置（到期/提前/每日汇总/逾期）与发送日志表——**注意：本包只有设置与待发队列逻辑，真正发信需要你自己的邮件服务**
- 多用户隔离：每行数据带 `owner_key`，不同打开者只看到自己的事项

## 后端接口（server/src/actions.ts）

listItems / addItem / updateItem / completeItem / setCurrent / moveItem /
snoozeItem / markBannerReminded / toggleStar / deleteItem / keepResurface /
rolloverTomorrow / addCategory / reclassifyItem / reorderCategories /
deleteCategory / getSettings / updateSettings / requestTestEmail /
listDueReminders / markEmailSent / getEmailLog

## 在灵光 / 其他平台复现

原版跑在 Muse 的 Space 平台上，依赖 `@hatch/space-sdk`（前端 RPC、后端
defineAction、数据库、AI 推理 `ctx.inference`、登录身份 `ctx.viewer`）。
在灵光等其他平台复现时，这几处要换成平台自己的能力：

1. **最省事**：把本包上传/粘贴给灵光，同时粘贴 `灵光复现提示词.md` 全文，
   让它照源码重建。App.tsx 和 actions.ts 是核心，务必整份给它。
2. **数据层**：用 `schema.sql` 建四张表（items/categories/settings/email_log）。
   平台若用云数据库，把字段一一对应即可；时间字段都是毫秒时间戳。
3. **接口层**：actions.ts 里每个 defineAction 改成平台的云函数/API 路由，
   入参校验（zod schema）和业务逻辑原样保留。
4. **AI 分类**：`ctx.inference.complete` 换成平台的 AI 调用；没有 AI 也能跑，
   代码里有关键词分类兜底（guessCategory）。
5. **多用户**：`ownerKey()` 换成平台的登录用户 ID；单人自用可固定为 "owner"。
6. **邮箱提醒**：需要自己的发信服务 + 定时任务扫 `listDueReminders` 的待发队列；
   不接也能用，其余功能不受影响。
7. **前端**：`api.ts` 的 RPC 客户端换成平台的请求方式；`SafeAreaTopScrim`、
   `useSpaceViewer`、widget-kit 是原平台专有件，可删或用普通 div 替代。

## 本地跑（仅供参考）

需要 Bun。`package.json` 里 `@hatch/space-sdk` 指向原平台本地路径，
离开原平台装不上——本地验证请先按上面第 1–7 步替换该依赖，
其余依赖（react/drizzle-orm/zod/tailwindcss 等）都是公开包。

## 说明

- 本包已剔除：数据库文件（app.db）、node_modules、构建产物、个人数据与邮箱。
- 源码注释里的个别设计决策标注保留了原意，方便复现时理解为什么这样做。
