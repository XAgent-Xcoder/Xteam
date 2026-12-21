import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as orgDispatch } from "../lib/org.ts";

// XT-205 技术方案评审：开发者按需求版本提交方案、TL 审批；
// 组织开关 design_review_days（默认 0=不拦截）：N=0 时方案可用但不拦截 submit，
// N>0 时任务工期 T+N 达到门槛的任务（T 即任务快照的预计工期 spec.days，
// spec.days >= N 即拦截；工期未填写保守拦截）必须有与任务快照版本一致的
// approved 方案才能交付；方案退回保持开发中且 returns 不变；
// 快照版本变更后旧方案过期需重提；非 assignee 提交与非 TL/本人评审被拒；
// 派发不新增必填技术字段
const spec = {
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
};

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "design-test-"));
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

test("N=0 默认关闭：不拦截交付，方案功能仍可用（提交并批准）", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);

  // 默认设置返回 0（关闭）
  assert.deepEqual(
    dispatch(["settings"], "GET", keys.tl, null),
    { design_review_days: 0 },
  );

  // 不提交方案即可交付：submit 不被拦截
  const task = call("tl", [], { ...spec, assignee: "lin" });
  call("lin", [String(task.id), "claim"], { version: 0, note: "开始" });
  const done = call("lin", [String(task.id), "submit"], {
    version: 1,
    note: "直接交付",
    revision: "v1",
    tests: "回归通过",
  });
  assert.equal(done.stage, "验收中");

  // 方案功能本身可用：开发中任务提交方案并由 TL 批准
  const task2 = call("tl", [], { ...spec, assignee: "lin", title: "缓存" });
  call("lin", [String(task2.id), "claim"], { version: 0, note: "开始" });
  const d = call("lin", [String(task2.id), "design"], {
    version: 1,
    content: "采用本地缓存，命中后直读",
  });
  assert.equal(d.design_reviews.length, 1);
  assert.equal(d.design_reviews[0].status, "pending");
  assert.equal(d.design_reviews[0].author, "lin");
  assert.equal(d.design_reviews[0].version, null);
  const ok = call("tl", [String(task2.id), "design", "approve"], {
    version: 1,
    request: d.design_reviews[0].id,
    note: "方案可行",
  });
  assert.equal(ok.stage, "开发中");
  assert.equal(ok.returns, 0);
  assert.equal(ok.design_reviews[0].status, "approved");
  assert.equal(ok.design_reviews[0].reviewer, "tl");
});

test("T+2 开启：days<N 不拦截、days>=N 无 approved 方案 400、批准后放行、退回保持开发中且 returns 不变、非 assignee 与非 TL 被拒、派发不要求技术字段", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  const sys = (path, body) =>
    dispatch(path, body ? "POST" : "GET", keys.tl, body);
  const roles = (member, list) =>
    orgDispatch(["members", "roles"], "POST", keys.tl, {
      org: "demo",
      member,
      roles: list,
    });

  // 非 TL/admin 不能改组织设置
  assert.throws(
    () => dispatch(["settings"], "POST", keys.chen, { design_review_days: 2 }),
    { status: 403 },
  );
  assert.equal(sys(["settings"], { design_review_days: 2 }).design_review_days, 2);
  assert.deepEqual(sys(["settings"]), { design_review_days: 2 });

  // 派发不要求技术字段：与既有必填字段一致即可建单，未新增方案相关必填项
  const shortTask = call("tl", [], { ...spec, assignee: "lin" });

  // 工期 days=1 < N=2：不要求方案即可交付
  call("lin", [String(shortTask.id), "claim"], { version: 0, note: "开始" });
  const early = call("lin", [String(shortTask.id), "submit"], {
    version: 1,
    note: "小任务直接交付",
    revision: "v1",
    tests: "回归通过",
  });
  assert.equal(early.stage, "验收中");

  // 主流程任务：工期 days=2 >= N=2，达到 T+2 门槛
  const task = call("tl", [], { ...spec, assignee: "lin", days: 2, title: "方案门禁" });
  call("lin", [String(task.id), "claim"], { version: 0, note: "开始" });
  const tid = String(task.id);
  const detail = () => call("tl", [tid]);
  const submit = () =>
    call("lin", [tid, "submit"], {
      version: 1,
      note: "交付",
      revision: "v1",
      tests: "回归通过",
    });

  // 工期达到门槛且无方案：提交 400 并提示先提方案
  assert.throws(
    () => submit(),
    (e) => e.status === 400 && /任务工期 2 天达到 T\+2 门槛/.test(e.message),
  );

  // 非 assignee 提交方案被拒：其他开发者不可见（404），TL 非负责人（403）
  assert.throws(
    () => call("chen", [tid, "design"], { version: 1, content: "别人的方案" }),
    { status: 404 },
  );
  assert.throws(
    () => call("tl", [tid, "design"], { version: 1, content: "TL 代提" }),
    { status: 403 },
  );

  // 负责人提交方案：pending 落库，任务状态与版本不变
  let d = call("lin", [tid, "design"], {
    version: 1,
    content: "技术方案：复用既有登录态模块",
  });
  assert.equal(d.stage, "开发中");
  assert.equal(d.version, 1);
  assert.equal(d.design_reviews[0].status, "pending");

  // 非 TL/本人评审被拒：兼任 TL 的提交人不能评审本人方案（403），
  // 不可见的审核者（404）
  const firstDesId = d.design_reviews[0].id;
  roles("lin", ["dev", "tl"]);
  assert.throws(
    () => call("lin", [tid, "design", "approve"], { version: 1, request: firstDesId }),
    { status: 403 },
  );
  roles("lin", ["dev"]);
  assert.throws(
    () => call("review", [tid, "design", "approve"], { version: 1, request: firstDesId }),
    { status: 404 },
  );

  // TL 退回：任务保持在开发中，version 与 returns 均不变（方案退回 ≠ 交付打回）
  d = call("tl", [tid, "design", "reject"], {
    version: 1,
    request: firstDesId,
    note: "缺少异常路径说明",
  });
  assert.equal(d.stage, "开发中");
  assert.equal(d.version, 1);
  assert.equal(d.returns, 0);
  assert.equal(d.design_reviews[0].status, "rejected");
  assert.equal(d.design_reviews[0].reviewer, "tl");
  assert.equal(d.design_reviews[0].note, "缺少异常路径说明");
  assert.ok(d.design_reviews[0].reviewed_at);

  // 退回后仍不能交付，可按原版本重提方案
  assert.throws(() => submit(), { status: 400 });
  const resub = call("lin", [tid, "design"], {
    version: 1,
    content: "技术方案 v2：补充异常路径",
  });

  // TL 批准后放行：交付成功，打回数不变
  const passed = call("tl", [tid, "design", "approve"], {
    version: 1,
    request: resub.design_reviews.at(-1).id,
  });
  assert.equal(passed.design_reviews[1].status, "approved");
  const submitted = submit();
  assert.equal(submitted.stage, "验收中");
  assert.equal(submitted.returns, 0);
});

test("T+N 开启且工期未填写：保守拦截并注明工期未填写，补填工期低于门槛后放行", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  dispatch(["settings"], "POST", keys.tl, { design_review_days: 2 });

  const task = call("tl", [], { ...spec, assignee: "lin", title: "缺工期任务" });
  call("lin", [String(task.id), "claim"], { version: 0, note: "开始" });

  // 模拟工期缺失的历史快照（派发 schema 要求 days 必填，仅测试保守分支）
  const db = new DatabaseSync(".local/workflow.db");
  const row = db.prepare("SELECT spec FROM tasks WHERE id=?").get(task.id);
  const snapshot = JSON.parse(row.spec);
  delete snapshot.days;
  db.prepare("UPDATE tasks SET spec=? WHERE id=?").run(
    JSON.stringify(snapshot),
    task.id,
  );
  db.close();

  // days 缺失：同样要求方案，报错注明工期未填写
  assert.throws(
    () =>
      call("lin", [String(task.id), "submit"], {
        version: 1,
        note: "交付",
        revision: "v1",
        tests: "回归通过",
      }),
    (e) => e.status === 400 && /任务工期未填写/.test(e.message),
  );

  // 有 approved 方案后放行
  const subDes = call("lin", [String(task.id), "design"], {
    version: 1,
    content: "技术方案：直连 SDK",
  });
  call("tl", [String(task.id), "design", "approve"], {
    version: 1,
    request: subDes.design_reviews[0].id,
  });
  const done = call("lin", [String(task.id), "submit"], {
    version: 1,
    note: "交付",
    revision: "v1",
    tests: "回归通过",
  });
  assert.equal(done.stage, "验收中");
});

test("方案按版本：任务快照引用版本变更后旧方案过期，新 submit 需按新版本重提并获批", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(["tasks", ...path], body ? "POST" : "GET", keys[user], body);
  const sys = (path, body) =>
    dispatch(path, body ? "POST" : "GET", keys.tl, body);

  sys(["settings"], { design_review_days: 3 });

  // 创建需求并派发：任务快照固化 requirementVersion=1；工期 days=3 >= N=3
  // 达到 T+3 方案评审门槛
  const req = sys(["requirements"], {
    title: "登录",
    goal: "登录后返回应用",
    acceptance: "成功后显示账号",
    project: "移动端",
    priority: "P1",
    difficulty: "中等",
    days: 3,
    due: "2027-01-01",
  });
  const task = sys(["requirements", String(req.id), "publish"], {
    assignee: "lin",
  });
  const tid = String(task.id);
  call("lin", [tid, "claim"], { version: 0, note: "开始" });

  // 按快照版本 1 提交方案并获批
  let d = call("lin", [tid, "design"], {
    version: 1,
    content: "针对版本 1 的方案",
  });
  assert.equal(d.design_reviews[0].version, 1);
  assert.equal(d.design_reviews[0].stale, false);
  call("tl", [tid, "design", "approve"], {
    version: 1,
    request: d.design_reviews[0].id,
  });

  // TL 编辑需求生成版本 2；模拟任务快照引用版本变更（当前无改派接口，
  // 与既有测试一致直接改库），旧方案标注过期
  sys(["requirements", String(req.id), "versions"], { goal: "登录后回跳原页面" });
  const db = new DatabaseSync(".local/workflow.db");
  const row = db.prepare("SELECT spec FROM tasks WHERE id=?").get(task.id);
  const specSnapshot = JSON.parse(row.spec);
  specSnapshot.requirementVersion = 2;
  db.prepare("UPDATE tasks SET spec=? WHERE id=?").run(
    JSON.stringify(specSnapshot),
    task.id,
  );
  db.close();

  d = call("tl", [tid]);
  assert.equal(d.design_reviews[0].stale, true);
  assert.throws(
    () =>
      call("lin", [tid, "submit"], {
        version: 1,
        note: "交付",
        revision: "v1",
        tests: "回归通过",
      }),
    { status: 400 },
  );

  // 按新版本（快照引用的 requirementVersion=2）重提方案并获批后放行；
  // body 的 version 是任务版本，需求版本由快照缺省解析
  d = call("lin", [tid, "design"], {
    version: 1,
    content: "针对版本 2 的方案",
  });
  assert.equal(d.design_reviews[1].version, 2);
  call("tl", [tid, "design", "approve"], {
    version: 1,
    request: d.design_reviews[1].id,
    note: "按新版通过",
  });
  const done = call("lin", [tid, "submit"], {
    version: 1,
    note: "交付",
    revision: "v2",
    tests: "回归通过",
  });
  assert.equal(done.stage, "验收中");
  assert.equal(done.returns, 0);
});
