import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../lib/workflow.ts";

// XT-302 拆解与估时建议：按验收标准逐行拆出候选子任务（days 默认 1、难度缺省），
// 结合项目默认负责人与负载给依据，缺信息显式提问绝不猜测；
// 建议是纯数据可删改：不落任何表、不建任务、不产生事件或通知，
// 未获 TL 授权不派发——TL 删改后经既有 batches 端点才真正建单
const acceptance3 = ["登录成功回原页面", "取消登录可重试", "回跳参数不丢失"].join(
  "\n",
);

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "plan-test-"));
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

test("多条验收行逐条拆出候选，依据标注来源，建议可删改且服务端不缓存", async (t) => {
  const keys = sandbox(t);

  const req = asTL(keys, ["requirements"], {
    title: "登录回跳",
    goal: "登录后回跳原页面",
    acceptance: acceptance3,
    project: "移动端",
  });

  const plan = asTL(keys, ["requirements", String(req.id), "plan"], {});
  assert.equal(plan.requirement, req.id);
  assert.equal(plan.version, 1);
  assert.equal(plan.project.id, "demo/移动端");
  // 3 条验收行 → 3 个候选，字段缺省不猜测
  assert.equal(plan.candidates.length, 3);
  plan.candidates.forEach((c, i) => {
    assert.equal(c.index, i + 1);
    assert.equal(c.acceptance, acceptance3.split("\n")[i]);
    assert.equal(c.days, 1);
    // 建议负责人来自项目默认负责人，依据标注来源
    assert.equal(c.assignee, "lin");
    assert.ok(c.basis.split.includes(`第 ${i + 1} 行`));
    assert.ok(c.basis.days.includes("默认"));
    assert.ok(c.basis.assignee.includes("默认负责人"));
    assert.equal(c.basis.load, "建议负责人当前有 0 个未完成任务");
  });
  // 派发必填字段缺省与依赖/风险信息不足均显式提问
  for (const word of ["工期", "难度", "优先级", "截止", "依赖", "风险"])
    assert.ok(plan.questions.some((q) => q.includes(word)), word);

  // 建议可删改：TL 在返回结构上改字段（如 days=2、换负责人）后经 batches 提交即按
  // 修改值建单——服务端不缓存建议，再次获取 days 仍为默认 1。
  // 防重复派发（验收修复）生效后，同一需求版本只允许派发一项任务，
  // 候选拆分派发改为按独立任务提交，不重复引用同一需求版本
  const edited = plan.candidates.map((c, i) => ({
    title: c.title,
    goal: "登录后回跳原页面",
    acceptance: acceptance3,
    project: "移动端",
    priority: "P1",
    difficulty: "中等",
    days: i === 0 ? 2 : 1,
    due: "2027-01-01",
    ...(i === 1 ? { assignee: "chen" } : {}),
  }));
  const batch = asTL(keys, ["batches"], {
    batch_key: "plan-edit-1",
    items: edited,
  });
  assert.equal(batch.tasks.length, 3);
  assert.equal(batch.tasks[0].assignee, "lin");
  assert.equal(batch.tasks[1].assignee, "chen");
  const db = new DatabaseSync(".local/workflow.db");
  const day0 = JSON.parse(
    db.prepare("SELECT spec FROM tasks WHERE id=?").get(batch.tasks[0].id).spec,
  ).days;
  db.close();
  assert.equal(day0, 2);

  const plan2 = asTL(keys, ["requirements", String(req.id), "plan"], {});
  assert.equal(plan2.candidates[0].days, 1);
  // 负载结合：派发后建议负责人有未完成任务，依据与提问同步更新
  assert.equal(plan2.candidates[0].basis.load, "建议负责人当前有 2 个未完成任务");
  assert.ok(
    plan2.questions.some((q) => q.includes("负载") && q.includes("2")),
  );

  // 版本演进后按当前版本拆分，显式 version 可回看旧版本
  asTL(keys, ["requirements", String(req.id), "versions"], {
    acceptance: "只保留一条验收",
  });
  const plan3 = asTL(keys, ["requirements", String(req.id), "plan"], {});
  assert.equal(plan3.version, 2);
  assert.equal(plan3.candidates.length, 1);
  const planOld = asTL(
    keys,
    ["requirements", String(req.id), "plan"],
    { version: 1 },
  );
  assert.equal(planOld.version, 1);
  assert.equal(planOld.candidates.length, 3);
});

test("无验收或空验收只回提问不产候选，建议调用全程零写入", async (t) => {
  const keys = sandbox(t);

  const counts = () => {
    const db = new DatabaseSync(".local/workflow.db");
    const one = (sql) => db.prepare(sql).get().n;
    const out = {
      tasks: one("SELECT COUNT(*) AS n FROM tasks"),
      events: one("SELECT COUNT(*) AS n FROM events"),
      versions: one("SELECT COUNT(*) AS n FROM requirement_versions"),
    };
    db.close();
    return out;
  };

  const req = asTL(keys, ["requirements"], {
    goal: "只记目标",
    project: "移动端",
  });

  // 完全没有验收字段：只回提问
  const plan1 = asTL(keys, ["requirements", String(req.id), "plan"], {});
  assert.deepEqual(plan1.candidates, []);
  assert.ok(plan1.questions.some((q) => q.includes("验收")));

  // 验收为空白行同样不产候选（schema 不收空白验收，此分支经适配器直测）
  const { planBreakdown } = await import("../lib/plan.ts");
  const blank = planBreakdown({
    goal: "只记目标",
    acceptance: "  \n  ",
    assigneeSource: null,
    load: null,
  });
  assert.deepEqual(blank.candidates, []);
  assert.ok(blank.questions.some((q) => q.includes("验收")));

  const before = counts();
  const plan2 = asTL(keys, ["requirements", String(req.id), "plan"], {});
  assert.deepEqual(plan2.candidates, []);
  assert.ok(plan2.questions.some((q) => q.includes("验收")));

  // 零写入断言：需求行数不变、无任务、无事件（无派发无通知）
  assert.deepEqual(counts(), before);
});

test("未实现适配器返回 501，手动 batches 派发路径不受影响", async (t) => {
  const keys = sandbox(t);

  const req = asTL(keys, ["requirements"], {
    goal: "适配器失败",
    acceptance: "独立验收",
    project: "服务端",
  });

  process.env.XTEAM_PLAN_ADAPTER = "llm";
  try {
    assert.throws(
      () => asTL(keys, ["requirements", String(req.id), "plan"], {}),
      { status: 501 },
    );
  } finally {
    delete process.env.XTEAM_PLAN_ADAPTER;
  }

  // 失败可人工继续：TL 不依赖建议，直接经 batches 派发不受影响
  const batch = asTL(keys, ["batches"], {
    batch_key: "manual-after-501",
    items: [
      {
        requirement: req.id,
        title: "人工拆分",
        project: "服务端",
        priority: "P2",
        difficulty: "简单",
        days: 1,
        due: "2027-01-01",
      },
    ],
  });
  assert.equal(batch.tasks.length, 1);
  assert.equal(batch.tasks[0].assignee, "chen");
});

test("仅 TL 可获取建议；建议本身零事件零通知", async (t) => {
  const keys = sandbox(t);

  const req = asTL(keys, ["requirements"], {
    goal: "权限边界",
    acceptance: "验收一\n验收二",
    project: "移动端",
  });

  // 先派发一条任务给 lin：需求对其可见后才走到建议端点的 TL 校验
  asTL(keys, ["batches"], {
    batch_key: "plan-auth-1",
    items: [
      {
        requirement: req.id,
        title: "验收一",
        project: "移动端",
        priority: "P1",
        difficulty: "中等",
        days: 1,
        due: "2027-01-01",
      },
    ],
  });

  assert.throws(
    () =>
      dispatch(
        ["requirements", String(req.id), "plan"],
        "POST",
        keys.lin,
        {},
      ),
    { status: 403 },
  );
  // 不可见需求不泄露存在性：无关成员 404
  assert.throws(
    () =>
      dispatch(
        ["requirements", String(req.id), "plan"],
        "POST",
        keys.review,
        {},
      ),
    { status: 404 },
  );

  // TL 多次获取建议：全程事件与任务、版本数据不变（batches 派发的事件之外零新增，
  // 即建议本身不产生任何事件或通知）
  const counts = () => {
    const db = new DatabaseSync(".local/workflow.db");
    const one = (sql) => db.prepare(sql).get().n;
    const out = {
      tasks: one("SELECT COUNT(*) AS n FROM tasks"),
      events: one("SELECT COUNT(*) AS n FROM events"),
      versions: one("SELECT COUNT(*) AS n FROM requirement_versions"),
    };
    db.close();
    return out;
  };
  const before = counts();
  for (let i = 0; i < 3; i++)
    asTL(keys, ["requirements", String(req.id), "plan"], {});
  const after = counts();
  assert.deepEqual(after, before);
});
