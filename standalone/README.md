# 独立运行说明
本项目原运行于 Muse 平台（@hatch/space-sdk 提供数据库/AI/身份）。
独立部署时：用 bun install 装依赖（bun.lock 锁定版本），按 schema.sql 建库，
把 server/src/actions.ts 的接口接到自己的 HTTP 服务，client 构建后静态托管，
邮件提醒接自己的 SMTP（见 .env.example）。详见根目录 README 复现步骤。
