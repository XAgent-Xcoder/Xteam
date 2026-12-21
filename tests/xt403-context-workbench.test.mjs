import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

function sandbox(t) {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "xt403-test-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(cwd);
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

const baseReq = {
  title: "Google 登录与账号连接",
  goal: "支持 Google OAuth 登录后返回原页面",
  acceptance: "1. 授权成功回原页\n2. 取消后可重试",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 2,
  due: "2027-01-10",
};

test("S05 / G02：跨宿主恢复任务（唯一匹配返回冻结基线/阻塞/打回缺口/下一步；同名候选先区分；非本人零越权泄露）", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  // 创建需求 R-1（v1）并派发两个交付项：T-1 给 lin（客户端），T-2 给 chen（认证接口）
  const r1 = call("tl", "POST", ["requirements"], baseReq);
  const t1 = call("tl", "POST", ["requirements", String(r1.id), "publish"], {
    title: "登录页面与回跳",
    deliverable: "客户端页面",
    assignee: "lin",
  });
  const t2 = call("tl", "POST", ["requirements", String(r1.id), "publish"], {
    title: "OAuth 认证接口",
    deliverable: "服务端接口",
    assignee: "chen",
    project: "服务端",
  });

  // TL 随后把需求编辑到 v2（模拟提案演进），已派发任务仍执行 v1 基线
  call("tl", "POST", ["requirements", String(r1.id), "versions"], {
    goal: "支持 Google OAuth 登录回原页（新增游客合并提案）",
  });

  // lin 领取 T-1，上报环境阻塞，又提交过一轮被打回
  call("lin", "POST", ["tasks", String(t1.id), "claim"], {
    version: 0,
    note: "开始开发",
  });
  call("lin", "POST", ["tasks", String(t1.id), "progress"], {
    version: 1,
    done: "完成授权唤起",
    blocked: "测试环境回调白名单未开通",
  });
  call("lin", "POST", ["tasks", String(t1.id), "submit"], {
    version: 2,
    note: "首轮提测",
    revision: "rev-01",
    tests: "正向通过",
  });
  call("review", "POST", ["tasks", String(t1.id), "fail"], {
    version: 3,
    note: "缺少取消授权后的重试验证",
  });

  // 1. G02：lin 搜索 chen 的任务（"OAuth 认证接口" 或编号 T-2）必须 0 命中，绝不泄露他人任务
  const leakByTitle = call("lin", "GET", ["tasks", "resume", "OAuth"]);
  assert.equal(leakByTitle.status, "none");
  assert.deepEqual(leakByTitle.candidates, []);
  const leakById = call("lin", "GET", ["tasks", "resume", `T-${t2.id}`]);
  assert.equal(leakById.status, "none");

  // 切回 TL 搜索同一词 "OAuth" 可精确定位 T-2
  const tlFound = call("tl", "GET", ["tasks", "resume", "OAuth"]);
  assert.equal(tlFound.status, "matched");
  assert.equal(tlFound.task.id, t2.id);

  // 2. S05 唯一匹配恢复：lin 在新宿主说“继续登录页面”
  const resumed = call("lin", "GET", ["tasks", "resume", "登录页面"]);
  assert.equal(resumed.status, "matched");
  assert.equal(resumed.task.id, t1.id);
  // 执行基线仍为派发冻结版本，同时提示需求已有更新的编辑提案版本
  assert.equal(resumed.baseline.requirement, r1.id);
  assert.equal(resumed.baseline.executed_version, t1.spec.requirementVersion);
  assert.ok(
    resumed.baseline.latest_requirement_version > t1.spec.requirementVersion,
  );
  assert.equal(resumed.baseline.has_newer_proposal, true);
  assert.match(resumed.baseline.acceptance, /取消后可重试/);
  // 同时恢复开放阻塞、最近打回缺口与统一 next_step
  assert.equal(resumed.active_blocked?.blocked, "测试环境回调白名单未开通");
  assert.equal(resumed.last_return?.reason, "缺少取消授权后的重试验证");
  assert.equal(resumed.next_step.actor, "lin");

  // 3. S05 同名/多候选消歧：再给 lin 派一个同含“登录”关键词的任务 T-3
  const t3 = call("tl", "POST", ["tasks"], {
    ...baseReq,
    title: "登录异常埋点",
    assignee: "lin",
  });
  const ambig = call("lin", "GET", ["tasks", "resume", "登录"]);
  assert.equal(ambig.status, "ambiguous");
  assert.deepEqual(
    ambig.candidates.map((c) => c.id).sort((a, b) => a - b),
    [t1.id, t3.id],
  );
  // 候选列表轻量，不携带重型 history 数组
  assert.ok(!("history" in ambig.candidates[0]));
});

test("W01 / W02 / S11：工作台按身份聚合指标与待处理项，终验后实时联动，且 Skill 与 Web 看到完全一致的基线和下一步", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const r1 = call("tl", "POST", ["requirements"], baseReq);
  // T-1（lin，开发中+阻塞）
  const t1 = call("tl", "POST", ["requirements", String(r1.id), "publish"], {
    title: "登录页面与回跳",
    deliverable: "页面",
    assignee: "lin",
  });
  call("lin", "POST", ["tasks", String(t1.id), "claim"], { version: 0, note: "领取" });
  call("lin", "POST", ["tasks", String(t1.id), "progress"], {
    version: 1,
    blocked: "测试环境尚未开通",
  });

  // T-2（chen，开发中+申请改期）
  const t2 = call("tl", "POST", ["requirements", String(r1.id), "publish"], {
    title: "未读计数同步",
    deliverable: "计数",
    assignee: "chen",
    project: "服务端",
  });
  call("chen", "POST", ["tasks", String(t2.id), "claim"], { version: 0, note: "领取" });
  const sch = call("chen", "POST", ["tasks", String(t2.id), "schedule"], {
    version: 1,
    reason: "接口调整顺延",
    due: "2027-01-12",
  });
  const schReqId = sch.schedule_requests[0].id;

  // T-3（chen，验收中·已过初审待终验）
  const t3 = call("tl", "POST", ["requirements", String(r1.id), "publish"], {
    title: "推送去重验证",
    deliverable: "推送",
    assignee: "chen",
    project: "服务端",
  });
  call("chen", "POST", ["tasks", String(t3.id), "claim"], { version: 0, note: "领取" });
  const sub3 = call("chen", "POST", ["tasks", String(t3.id), "submit"], {
    version: 1,
    note: "提测",
    revision: "rev-3",
    tests: "全绿",
  });
  const sub3Id = sub3.submissions[0].id;
  call("review", "POST", ["tasks", String(t3.id), "pass"], {
    version: 2,
    note: "初审通过",
    submission: sub3Id,
  });

  // W01：TL 工作台核对指标（开发中 2，其中阻塞 1；验收中 1；已完成 0）与优先处理项
  const wbBefore = call("tl", "GET", ["workbench"]);
  assert.deepEqual(wbBefore.metrics, {
    todo: 0,
    in_progress: 2,
    blocked: 1,
    in_review: 1,
    done: 0,
  });
  assert.ok(wbBefore.priority_items.some((x) => x.task === t1.id && x.kind === "blocked"));
  assert.ok(
    wbBefore.priority_items.some(
      (x) => x.task === t2.id && x.kind === "schedule_request" && x.target_id === schReqId,
    ),
  );
  assert.ok(
    wbBefore.priority_items.some(
      (x) => x.task === t3.id && x.kind === "submission_accept" && x.target_id === sub3Id,
    ),
  );

  // 开发者视角工作台：lin 只看到自己的 1 项开发中（且阻塞 1），看不到 chen 的任务或审批
  const linWb = call("lin", "GET", ["workbench"]);
  assert.equal(linWb.metrics.in_progress, 1);
  assert.equal(linWb.metrics.in_review, 0);
  assert.equal(linWb.my_work.length, 1);
  assert.equal(linWb.my_work[0].id, t1.id);

  // 同一任务从 Web 详情（GET /tasks/{id}）与 Skill 恢复（GET /tasks/resume）看到的执行版本、责任人和下一步完全一致
  const webDetail = call("tl", "GET", ["tasks", String(t3.id)]);
  const skillResume = call("tl", "GET", ["tasks", "resume", `T-${t3.id}`]);
  assert.equal(webDetail.spec.requirementVersion, skillResume.baseline.executed_version);
  assert.equal(webDetail.spec.assignee, skillResume.task.assignee);
  assert.deepEqual(webDetail.next_step, skillResume.next_step);
  assert.equal(webDetail.next_step.action, "accept");

  // W02：TL 终验 T-3 后再查工作台 -> 验收中减 1（变 0），已完成加 1（变 1），阻塞仍为 1
  call("tl", "POST", ["tasks", String(t3.id), "accept"], {
    version: 3,
    note: "验收通过",
    submission: sub3Id,
  });
  const wbAfter = call("tl", "GET", ["workbench"]);
  assert.deepEqual(wbAfter.metrics, {
    todo: 0,
    in_progress: 2,
    blocked: 1,
    in_review: 0,
    done: 1,
  });
});

test("按需轻量列表（tasks/summary）：不携带全量 history 与 progress_reports 数组，降低 Agent Token 消耗", async (t) => {
  const keys = sandbox(t);
  const call = (user, method, path, body = null) =>
    dispatch(path, method, keys[user], body);

  const task = call("tl", "POST", ["tasks"], {
    ...baseReq,
    assignee: "lin",
  });
  call("lin", "POST", ["tasks", String(task.id), "claim"], { version: 0, note: "领取" });
  call("lin", "POST", ["tasks", String(task.id), "progress"], {
    version: 1,
    done: "步骤一",
    blocked: "等接口",
  });

  const light = call("lin", "GET", ["tasks", "summary"]);
  assert.equal(light.tasks.length, 1);
  const item = light.tasks[0];
  assert.equal(item.id, task.id);
  assert.equal(item.active_blocked?.blocked, "等接口");
  assert.ok(Array.isArray(item.allowed_actions));
  assert.ok(item.next_step);
  // 轻量摘要绝不携带重型历史数组
  assert.ok(!("history" in item));
  assert.ok(!("progress_reports" in item));
  assert.ok(!("submissions" in item));
});
