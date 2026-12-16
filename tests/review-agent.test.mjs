import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../lib/workflow.ts";

// XT-303 独立 Agent 审核：按任务快照验收项逐条比对提交的 tests/evidence，
// 产出 covered/unverifiable + 依据 + 缺口，绝不猜测「大概通过」；
// 审核身份独立于交付身份（交付人不能调用）；建议是纯数据——零写入零事件，
// 不改 submission 状态，pass/fail 仍由独立审核人经既有端点手动确认；
// 指定非最新提交 409 不产出建议；未实现适配器 501 后手动审核不受影响
const acceptance2 = ["登录成功回原页面", "取消登录可重试"].join("\n");

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "review-agent-test-"));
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

const asTL = (keys, path, body) =>
  dispatch(path, body !== undefined ? "POST" : "GET", keys.tl, body);

// 建一个派发给 lin 的任务并领取：返回任务 ID（claim 后 version=1，状态开发中）
function setupTask(keys) {
  const req = asTL(keys, ["requirements"], {
    title: "登录回跳",
    goal: "登录后回跳原页面",
    acceptance: acceptance2,
    project: "移动端",
    priority: "P1",
    difficulty: "中等",
    days: 1,
    due: "2027-01-01",
  });
  const task = asTL(keys, ["requirements", String(req.id), "publish"], {
    assignee: "lin",
  });
  dispatch(["tasks", String(task.id), "claim"], "POST", keys.lin, {
    version: 0,
    note: "领取",
  });
  return task.id;
}

const subRow = (id) => {
  const db = new DatabaseSync(".local/workflow.db");
  const row = db
    .prepare("SELECT status,reviewer,acceptor FROM submissions WHERE id=?")
    .get(id);
  db.close();
  // node:sqlite 返回 null 原型对象，展开为普通对象便于 deepEqual
  return row ? { ...row } : row;
};

const eventCount = () => {
  const db = new DatabaseSync(".local/workflow.db");
  const n = db.prepare("SELECT COUNT(*) AS n FROM events").get().n;
  db.close();
  return n;
};

test("逐验收项比对 tests/evidence：命中出 covered+依据，证据缺失/纯链接/未命中一律 unverifiable+缺口", async (t) => {
  const keys = sandbox(t);
  const id = setupTask(keys);

  // 第 1 轮：tests 覆盖验收项 1，evidence 覆盖验收项 2 → 逐项 covered 且依据标注来源
  const r = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 1,
    revision: "feat: 回跳实现",
    note: "交付",
    tests: "登录成功回原页面：e2e 已通过",
    evidence: "实现说明：取消登录可重试，重试入口保留",
  });
  const sub1 = r.submissions.at(-1);
  const advice = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub1.id,
  });
  assert.equal(advice.task, id);
  assert.equal(advice.submission, sub1.id);
  assert.equal(advice.items.length, 2);
  assert.equal(advice.items[0].verdict, "covered");
  assert.ok(advice.items[0].basis.includes("tests"));
  assert.ok(advice.items[0].basis.includes("登录成功回原页面"));
  assert.equal(advice.items[1].verdict, "covered");
  assert.ok(advice.items[1].basis.includes("evidence"));
  // 全部覆盖时无缺口提问，但保留「建议不等于决定」的固定提示
  assert.ok(
    advice.questions.some((q) => q.includes("不等于审核决定")),
  );

  // 打回后第 2 轮：evidence 缺失 → 全部 unverifiable，绝不猜测「大概通过」
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 2, note: "初审打回", submission: sub1.id });
  const r2 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 3,
    revision: "feat: 回跳实现 v2",
    note: "交付",
    tests: "补充回归",
  });
  const sub2 = r2.submissions.at(-1);
  const advice2 = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub2.id,
  });
  advice2.items.forEach((item, i) => {
    assert.equal(item.verdict, "unverifiable");
    assert.equal(item.basis, null);
    assert.ok(item.gap.includes("证据不足"));
  });
  assert.ok(advice2.questions.some((q) => q.includes("证据不足")));

  // 打回后第 3 轮：evidence 仅为链接 → 链接不可读，全部待验证
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 4, note: "缺证据打回", submission: sub2.id });
  const r3 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 5,
    revision: "feat: 回跳实现 v3",
    note: "交付",
    tests: "登录成功回原页面：e2e 已通过",
    evidence: "https://ci.example.com/runs/123",
  });
  const sub3 = r3.submissions.at(-1);
  const advice3 = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub3.id,
  });
  advice3.items.forEach((item) => {
    assert.equal(item.verdict, "unverifiable");
    assert.ok(item.gap.includes("链接不可读"));
  });
  assert.ok(advice3.questions.some((q) => q.includes("链接不可读")));

  // 打回后第 4 轮：部分覆盖 → 未命中的验收项 unverifiable 并列入缺口
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 6, note: "链接不可读打回", submission: sub3.id });
  const r4 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 7,
    revision: "feat: 回跳实现 v4",
    note: "交付",
    tests: "登录成功回原页面：e2e 已通过",
    evidence: "实现说明：回跳在登录成功后触发",
  });
  const sub4 = r4.submissions.at(-1);
  const advice4 = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub4.id,
  });
  assert.equal(advice4.items[0].verdict, "covered");
  assert.equal(advice4.items[1].verdict, "unverifiable");
  assert.ok(advice4.items[1].gap.includes("未找到"));
  assert.ok(
    advice4.questions.some(
      (q) => q.includes("验收项 2") && q.includes("取消登录可重试"),
    ),
  );
});

test("审核身份独立于交付身份：交付人被拒；建议零写入零事件，pass/fail 仍需独立审核人手动", async (t) => {
  const keys = sandbox(t);
  const id = setupTask(keys);
  const r = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 1,
    revision: "feat: 回跳",
    note: "交付",
    tests: "登录成功回原页面：通过",
    evidence: "取消登录可重试：已自测",
  });
  const sub = r.submissions.at(-1);

  // 交付人（提交者 lin / 任务负责人）不能调用建议端点
  assert.throws(
    () =>
      dispatch(["tasks", String(id), "review-agent"], "POST", keys.lin, {
        submission: sub.id,
      }),
    { status: 403 },
  );
  // 无审核角色且非负责人的其他开发者连任务都不可见，不泄露存在性
  assert.throws(
    () =>
      dispatch(["tasks", String(id), "review-agent"], "POST", keys.chen, {
        submission: sub.id,
      }),
    { status: 404 },
  );

  // 独立审核角色可获取建议，但建议不改任何状态：submission 保持 submitted
  const before = eventCount();
  const advice = dispatch(
    ["tasks", String(id), "review-agent"],
    "POST",
    keys.review,
    { submission: sub.id },
  );
  assert.equal(advice.items[0].verdict, "covered");
  assert.deepEqual(subRow(sub.id), {
    status: "submitted",
    reviewer: null,
    acceptor: null,
  });
  assert.equal(eventCount(), before, "建议本身零事件零通知");

  // pass/fail 仍走既有独立审核端点由人确认，建议端点不提供任何裁决入口
  assert.throws(
    () =>
      dispatch(["tasks", String(id), "review-agent"], "POST", keys.review, {
        submission: sub.id,
        verdict: "pass",
      }),
    { name: "ZodError" },
  );
  const passed = dispatch(["tasks", String(id), "pass"], "POST", keys.review, {
    version: 2,
    note: "人工独立审核通过",
    submission: sub.id,
  });
  assert.deepEqual(subRow(sub.id), {
    status: "passed",
    reviewer: "review",
    acceptor: null,
  });
  assert.equal(passed.approved, 1);
});

test("迟到结果不覆盖新轮：指定非最新提交 409，不产出建议", async (t) => {
  const keys = sandbox(t);
  const id = setupTask(keys);
  const r1 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 1,
    revision: "v1",
    note: "交付",
    tests: "登录成功回原页面：通过",
  });
  const sub1 = r1.submissions.at(-1);
  // 最新一轮时可产出建议
  const advice = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub1.id,
  });
  assert.equal(advice.submission, sub1.id);

  // 打回后重提产生新轮：旧提交的建议请求按数据库最新状态 409，不产出对新轮的建议
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 2, note: "打回", submission: sub1.id });
  const r2 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 3,
    revision: "v2",
    note: "交付",
    tests: "登录成功回原页面：通过\n取消登录可重试：通过",
  });
  const sub2 = r2.submissions.at(-1);
  assert.notEqual(sub2.id, sub1.id);
  assert.throws(
    () =>
      asTL(keys, ["tasks", String(id), "review-agent"], {
        submission: sub1.id,
      }),
    { status: 409 },
  );
  // 不存在的提交 ID 404
  assert.throws(
    () => asTL(keys, ["tasks", String(id), "review-agent"], { submission: 9999 }),
    { status: 404 },
  );
});

test("未实现适配器 501：不落任何行，手动 pass/fail 不受影响", async (t) => {
  const keys = sandbox(t);
  const id = setupTask(keys);
  const r = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 1,
    revision: "feat: 回跳",
    note: "交付",
    tests: "登录成功回原页面：通过",
    evidence: "取消登录可重试：已自测",
  });
  const sub = r.submissions.at(-1);

  process.env.XTEAM_REVIEW_ADAPTER = "llm";
  try {
    assert.throws(
      () =>
        asTL(keys, ["tasks", String(id), "review-agent"], {
          submission: sub.id,
        }),
      { status: 501 },
    );
  } finally {
    delete process.env.XTEAM_REVIEW_ADAPTER;
  }

  // 适配器失败不落任何行：提交状态不变，可人工经既有端点继续审核
  assert.deepEqual(subRow(sub.id), {
    status: "submitted",
    reviewer: null,
    acceptor: null,
  });
  dispatch(["tasks", String(id), "pass"], "POST", keys.review, {
    version: 2,
    note: "适配器失败后人工独立审核通过",
    submission: sub.id,
  });
  assert.equal(subRow(sub.id).status, "passed");
});

test("失败表述不判覆盖：命中上下文含否定词或整份 tests 有全局失败结论一律 unverifiable，通过表述仍 covered", async (t) => {
  const keys = sandbox(t);
  const id = setupTask(keys);

  // 第 1 轮：tests 命中验收项 1 但同行写「测试失败」→ 命中不可判覆盖，gap 引用失败原文；
  // 整份 tests 出现「测试失败」全局失败结论 → 验收项 2 即使 evidence 干净命中也降级
  const r = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 1,
    revision: "feat: 回跳",
    note: "交付",
    tests: "登录回跳测试失败: 登录成功回原页面",
    evidence: "取消登录可重试：已自测通过",
  });
  const sub1 = r.submissions.at(-1);
  const advice = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub1.id,
  });
  assert.equal(advice.items[0].verdict, "unverifiable");
  assert.equal(advice.items[0].basis, null);
  assert.ok(advice.items[0].gap.includes("失败表述"));
  assert.ok(advice.items[0].gap.includes("登录回跳测试失败"));
  assert.ok(advice.items[0].gap.includes("不可据此判覆盖"));
  // 全局失败结论逐项降级：evidence 干净命中的验收项 2 同样 unverifiable
  assert.equal(advice.items[1].verdict, "unverifiable");
  assert.ok(advice.items[1].gap.includes("全局失败结论"));
  assert.ok(advice.items[1].gap.includes("登录回跳测试失败"));
  assert.ok(
    advice.questions.some(
      (q) => q.includes("全局失败结论") && q.includes("登录回跳测试失败"),
    ),
  );

  // 打回后第 2 轮：tests 改为通过措辞 → 恢复逐项 covered
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 2, note: "失败表述打回", submission: sub1.id });
  const r2 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 3,
    revision: "feat: 回跳 v2",
    note: "交付",
    tests: "登录回跳测试通过: 登录成功回原页面",
    evidence: "取消登录可重试：重试入口保留",
  });
  const sub2 = r2.submissions.at(-1);
  const advice2 = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub2.id,
  });
  assert.equal(advice2.items[0].verdict, "covered");
  assert.ok(advice2.items[0].basis.includes("tests"));
  assert.ok(advice2.items[0].basis.includes("登录成功回原页面"));
  assert.equal(advice2.items[1].verdict, "covered");
  assert.ok(advice2.items[1].basis.includes("evidence"));

  // 打回后第 3 轮：evidence 侧否定词同样降级——命中验收项 2 的行写 FAILED（英文也算）
  dispatch(["tasks", String(id), "fail"], "POST", keys.review, { version: 4, note: "复核打回", submission: sub2.id });
  const r3 = dispatch(["tasks", String(id), "submit"], "POST", keys.lin, {
    version: 5,
    revision: "feat: 回跳 v3",
    note: "交付",
    tests: "登录成功回原页面：已通过",
    evidence: "取消登录可重试: FAILED",
  });
  const sub3 = r3.submissions.at(-1);
  const advice3 = asTL(keys, ["tasks", String(id), "review-agent"], {
    submission: sub3.id,
  });
  assert.equal(advice3.items[0].verdict, "covered");
  assert.equal(advice3.items[1].verdict, "unverifiable");
  assert.ok(advice3.items[1].gap.includes("evidence"));
  assert.ok(advice3.items[1].gap.includes("失败表述"));
  assert.ok(advice3.items[1].gap.includes("FAILED"));
});
