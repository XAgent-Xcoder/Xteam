import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addBusinessDays,
  chinaTodayIso,
  isWeekendIso,
} from "../lib/workday.ts";
import { dispatch } from "../lib/workflow.ts";

function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "xteam-workday-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  const keys = Object.fromEntries(
    ["tl", "lin", "chen", "review"].map((id) => [
      id,
      randomBytes(32).toString("hex"),
    ]),
  );
  writeFileSync(".local/keys.json", JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

test("工作日计算：周五 T+1 为下周一，跳过周六与周日", () => {
  // 2026-12-18 为周五，12-19 周六，12-20 周日，12-21 周一
  assert.equal(isWeekendIso("2026-12-18"), false);
  assert.equal(isWeekendIso("2026-12-19"), true);
  assert.equal(isWeekendIso("2026-12-20"), true);
  assert.equal(isWeekendIso("2026-12-21"), false);

  assert.equal(addBusinessDays("2026-12-18", 0), "2026-12-18");
  assert.equal(addBusinessDays("2026-12-18", 1), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-18", 2), "2026-12-22");
  assert.equal(addBusinessDays("2026-12-18", 3), "2026-12-23");

  // 周四 T+1=周五，T+2=下周一，T+3=下周二
  assert.equal(addBusinessDays("2026-12-17", 1), "2026-12-18");
  assert.equal(addBusinessDays("2026-12-17", 2), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-17", 3), "2026-12-22");

  // 周六/周日派发：先顺延至下周一作为首个工作日，再加 N 个工作日
  assert.equal(addBusinessDays("2026-12-19", 0), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-19", 1), "2026-12-22");
  assert.equal(addBusinessDays("2026-12-20", 0), "2026-12-21");
  assert.equal(addBusinessDays("2026-12-20", 1), "2026-12-22");

  // 跨年且跨周末：2026-12-31（周四）+ 2 个工作日 -> 2027-01-04（周一）
  assert.equal(addBusinessDays("2026-12-31", 2), "2027-01-04");
});

test("服务端派发省略 due 时按工作日自动计算截止日（跳过周末），显式 due 保持原值", (t) => {
  const keys = sandbox(t);
  const call = (who, path, body) =>
    dispatch(path, body ? "POST" : "GET", keys[who], body);

  // 单项派发省略 due：自动按中国时区今日 + days 个工作日计算，结果绝不是周末
  const t1 = call("tl", ["tasks"], {
    title: "自动工作日截止测试",
    goal: "验证省略 due 时跳过周末",
    acceptance: "due 为工作日",
    project: "移动端",
    assignee: "lin",
    priority: "P1",
    difficulty: "中等",
    days: 1,
  });
  const expected1 = addBusinessDays(chinaTodayIso(), 1);
  assert.equal(t1.spec.due, expected1);
  assert.equal(isWeekendIso(t1.spec.due), false);

  // 批量派发省略 due：同样按工作日自动计算
  const batch = call("tl", ["batches"], {
    batch_key: "workday-batch-1",
    items: [
      {
        title: "批量工作日截止测试",
        goal: "批量省略 due 跳过周末",
        acceptance: "due 为工作日",
        project: "服务端",
        assignee: "chen",
        priority: "P1",
        difficulty: "复杂",
        days: 2,
      },
    ],
  });
  const expected2 = addBusinessDays(chinaTodayIso(), 2);
  const batchTask = call("tl", ["tasks", String(batch.tasks[0].id)]);
  assert.equal(batchTask.spec.due, expected2);
  assert.equal(isWeekendIso(batchTask.spec.due), false);

  // TL 显式指定 due 时按 TL 指定的日期原样保留
  const tExplicit = call("tl", ["tasks"], {
    title: "显式截止日测试",
    goal: "验证显式 due 不被覆盖",
    acceptance: "保持 2027-01-15",
    project: "移动端",
    assignee: "lin",
    priority: "P2",
    difficulty: "简单",
    days: 0,
    due: "2027-01-15",
  });
  assert.equal(tExplicit.spec.due, "2027-01-15");
});
