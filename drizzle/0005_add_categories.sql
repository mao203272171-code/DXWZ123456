ALTER TABLE items ADD COLUMN category text NOT NULL DEFAULT '其他';
--> statement-breakpoint
CREATE TABLE categories (
  id integer PRIMARY KEY AUTOINCREMENT,
  name text NOT NULL UNIQUE,
  color text NOT NULL,
  created_at integer NOT NULL
);
--> statement-breakpoint
-- One-time initial guess for existing rows (keyword match on title);
-- after this, category only changes when the user edits it.
UPDATE items SET category = CASE
  WHEN title LIKE '%洗脚%' OR title LIKE '%吃药%' OR title LIKE '%买药%' OR title LIKE '%药%' OR title LIKE '%游泳%' OR title LIKE '%运动%' OR title LIKE '%跑步%' OR title LIKE '%健身%' OR title LIKE '%医院%' OR title LIKE '%看病%' OR title LIKE '%体检%' OR title LIKE '%牙医%' OR title LIKE '%睡觉%' OR title LIKE '%喝水%' OR title LIKE '%疫苗%' OR title LIKE '%按摩%' OR title LIKE '%拉伸%' OR title LIKE '%瑜伽%' OR title LIKE '%体重%' OR title LIKE '%血压%' OR title LIKE '%血糖%' OR title LIKE '%泡脚%' OR title LIKE '%散步%' THEN '健康'
  WHEN title LIKE '%交报告%' OR title LIKE '%报告%' OR title LIKE '%开会%' OR title LIKE '%会议%' OR title LIKE '%客户%' OR title LIKE '%项目%' OR title LIKE '%汇报%' OR title LIKE '%PPT%' OR title LIKE '%ppt%' OR title LIKE '%邮件%' OR title LIKE '%合同%' OR title LIKE '%面试%' OR title LIKE '%述职%' OR title LIKE '%需求%' OR title LIKE '%上线%' OR title LIKE '%发布%' OR title LIKE '%工单%' OR title LIKE '%老板%' OR title LIKE '%同事%' OR title LIKE '%方案%' OR title LIKE '%加班%' OR title LIKE '%出差%' THEN '工作'
  WHEN title LIKE '%研究%' OR title LIKE '%学习%' OR title LIKE '%看书%' OR title LIKE '%阅读%' OR title LIKE '%课程%' OR title LIKE '%考试%' OR title LIKE '%单词%' OR title LIKE '%英语%' OR title LIKE '%教程%' OR title LIKE '%笔记%' OR title LIKE '%复习%' OR title LIKE '%作业%' OR title LIKE '%论文%' OR title LIKE '%读书%' OR title LIKE '%练字%' OR title LIKE '%背单词%' THEN '学习'
  WHEN title LIKE '%买菜%' OR title LIKE '%打扫%' OR title LIKE '%洗衣%' OR title LIKE '%做饭%' OR title LIKE '%快递%' OR title LIKE '%取件%' OR title LIKE '%搬家%' OR title LIKE '%修理%' OR title LIKE '%倒垃圾%' OR title LIKE '%超市%' OR title LIKE '%菜市场%' OR title LIKE '%旅行%' OR title LIKE '%机票%' OR title LIKE '%酒店%' OR title LIKE '%订票%' OR title LIKE '%理发%' THEN '生活'
  WHEN title LIKE '%缴费%' OR title LIKE '%账单%' OR title LIKE '%还款%' OR title LIKE '%信用卡%' OR title LIKE '%房租%' OR title LIKE '%水电%' OR title LIKE '%保险%' OR title LIKE '%基金%' OR title LIKE '%股票%' OR title LIKE '%理财%' OR title LIKE '%报销%' OR title LIKE '%发票%' OR title LIKE '%贷款%' OR title LIKE '%存款%' OR title LIKE '%工资%' OR title LIKE '%交税%' OR title LIKE '%买%' THEN '财务'
  ELSE '其他' END;
