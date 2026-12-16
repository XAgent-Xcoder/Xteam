import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatch } from "../lib/workflow.ts";

// 第二阶段：统一需求生命周期 + 交付项级业务去重 + 请求幂等 + 历史日报状态重建
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "lifecycle-"));
  process.chdir(dir);
  t.after(() => {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  writeFileSync(
    ".local/keys.json",
    JSON.stringify({
      tl: randomBytes(32).toString("hex"),
      lin: randomBytes(32).toString("hex"),
      chen: randomBytes(32).toString("hex"),
      review: randomBytes(32).toString("hex"),
    }),
    { mode: 0o600 },
  );
  const token = {
    aTl: "token-a-tl-0123456789abcdef",
    aLin: "token-a-lin-0123456789abcdef",
    aChen: "token-a-chen-0123456789abcdef",
    aReview: "token-a-review-0123456789abc",
    bTl: "token-b-tl-0123456789abcdef",
    bDev: "token-b-dev-0123456789abcdef",
  };
  writeFileSync(
    ".local/team.json",
    JSON.stringify({
      orgs: [
        {
          id: "alpha",
          name: "组织甲",
          projects: [
            { name: "移动端", owner: "a-lin" },
            { name: "服务端", owner: "a-chen" },
          ],
        },
        { id: "beta", name: "组织乙", projects: [{ name: "平台", owner: "b-dev" }] },
      ],
      members: [
        { id: "a-tl", name: "甲负责人", role: "tl", org: "alpha", token: token.aTl },
        { id: "a-lin", name: "甲移动", role: "dev", org: "alpha", token: token.aLin },
        { id: "a-chen", name: "甲服务", role: "dev", org: "alpha", token: token.aChen },
        { id: "a-review", name: "甲审核", role: "review", org: "alpha", token: token.aReview },
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl },
        { id: "b-dev", name: "乙开发", role: "dev", org: "beta", token: token.bDev },
      ],
    }),
  );
  return token;
}

const taskSpec = (over = {}) => ({
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "登录成功后回跳",
  project: "移动端",
  assignee: "a-lin",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
  ...over,
});

test("请求幂等：同 request_key 同内容返回原任务，不同内容 409，换 key 但同交付项仍被业务唯一性拦截", async (t) => {
  const token = sandbox(t);
  const post = (u, p, b) => dispatch(p, "POST", token[u], b);
  const list = (u) => dispatch(["tasks"], "GET", token[u], null).tasks;

  const req = post("aTl", ["requirements"], taskSpec({ goal: "登录后返回" }));

  // 第一次派发带 request_key
  const first = post("aTl", ["requirements", String(req.id), "publish"], {
    assignee: "a-lin",
    deliverable: "回跳",
    request_key: "k-1",
  });
  assert.equal(first.spec.deliverable, "回跳");
  assert.equal(list("aTl").length, 1);

  // 同 key、同内容重放：直接返回原任务，不再建单
  const replay = post("aTl", ["requirements", String(req.id), "publish"], {
    assignee: "a-lin",
    deliverable: "回跳",
    request_key: "k-1",
  });
  assert.equal(replay.id, first.id);
  assert.equal(list("aTl").length, 1);

  // 同 key、不同内容：409 冲突
  assert.throws(
    () =>
      post("aTl", ["requirements", String(req.id), "publish"], {
        assignee: "a-chen",
        deliverable: "回跳",
        request_key: "k-1",
      }),
    (e) => e.status === 409 && e.message.includes("请求幂等键"),
  );

  // 换一个 request_key 但同一交付项：仍被业务唯一性拦住（幂等不能替代业务唯一性）
  assert.throws(
    () =>
      post("aTl", ["requirements", String(req.id), "publish"], {
        assignee: "a-lin",
        deliverable: "回跳",
        request_key: "k-2",
      }),
    (e) => e.status === 409 && e.message.includes("请勿重复派发"),
  );

  // 请求键应在任务记录中不残留
  const db = new DatabaseSync(".local/workflow.db");
  const saved = JSON.parse(
    db.prepare("SELECT spec FROM tasks WHERE id=?").get(first.id).spec,
  );
  db.close();
  assert.equal("request_key" in saved, false);
});

test("需求生命周期：草稿可编辑生成新版本、可删除；派发后 stage=dispatched；草稿仅作者可见", async (t) => {
  const token = sandbox(t);
  const post = (u, p, b) => dispatch(p, "POST", token[u], b);
  const del = (u, p) => dispatch(p, "DELETE", token[u], null);
  const get = (u, p) => dispatch(p, "GET", token[u], null);

  // 作者（TL）建草稿
  const d = post("aTl", ["drafts"], { goal: "登录后返回应用" });
  assert.equal(d.task, null);
  const draftId = String(d.id);

  // 草稿仅作者可见：作者可读单条，需求列表对作者可见；对开发者不可见
  assert.equal(get("aTl", ["drafts"]).length, 1);
  assert.ok(get("aTl", ["drafts", draftId]).spec);
  assert.equal(get("aTl", ["requirements"]).filter((r) => r.id === d.id).length, 1);
  assert.equal(get("aLin", ["requirements"]).filter((r) => r.id === d.id).length, 0);
  // 他人不可读该草稿：非作者读到需求详情 404
  assert.throws(() => get("aLin", ["requirements", draftId]), { status: 404 });

  // 编辑草稿生成新版本（当前版本 v1 → v2），旧版本只读保留
  const edited = post("aTl", ["drafts", draftId], { acceptance: "成功回跳并保留会话" });
  assert.equal(edited.spec.acceptance, "成功回跳并保留会话");
  const detail = get("aTl", ["drafts", draftId]);
  assert.equal(detail.spec.acceptance, "成功回跳并保留会话");

  // 删除草稿：仅 draft 阶段、仅作者
  const d2 = post("aTl", ["drafts"], { goal: "可删除的草稿" });
  assert.deepEqual(del("aTl", ["drafts", String(d2.id)]), { ok: true, id: d2.id });
  assert.equal(get("aTl", ["drafts"]).filter((x) => x.id === d2.id).length, 0);

  // 派发草稿：写入需求冻结版本快照，并把需求置为 dispatched
  const task = post("aTl", ["drafts", draftId, "assign"], taskSpec());
  assert.equal(task.spec.requirement, d.id);
  assert.equal(task.spec.requirementVersion, 2);
  const reqs = get("aTl", ["requirements"]);
  const req = reqs.find((r) => r.id === d.id);
  assert.equal(req.stage, "dispatched");
});

test("历史日报按报告日重建状态：任务在报告日尚未完成，之后才验收，历史逾期数不被改写", async (t) => {
  const token = sandbox(t);
  const post = (u, p, b) => dispatch(p, "POST", token[u], b);

  // 建一个已过截止日、未完成的任务（派发当日即逾期）
  const task = post("aTl", ["tasks"], taskSpec({ due: "2020-01-01" }));
  post("aLin", ["tasks", String(task.id), "claim"], { version: 0, note: "领取" });
  post("aLin", ["tasks", String(task.id), "submit"], {
    version: 1,
    note: "交付",
    revision: "v1",
    tests: "通过",
  });
  post("aReview", ["tasks", String(task.id), "pass"], { version: 2, note: "初审" });

  // 把该任务的全部事件回拨到 30 天前，使报告日（20 天前）能看到“存在且未完成”
  const ymdOf = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = Date.now();
  const reportDay = ymdOf(new Date(now - 20 * 86400000));
  const backdate = (daysAgo) =>
    new Date(now - daysAgo * 86400000)
      .toISOString()
      .replace("T", " ")
      .slice(0, 19);
  const db = new DatabaseSync(".local/workflow.db");
  db.prepare("UPDATE events SET at=? WHERE task=?").run(backdate(30), task.id);
  db.close();

  // 查询 20 天前的日报：当时任务未完成且已过截止，应计入逾期
  const before = post("aTl", ["reports", "daily"], { date: reportDay, tz_offset: 0 });
  const overdueBefore = before.overdue.find((o) => o.task === task.id);
  assert.ok(overdueBefore, "报告日当时应计入逾期");

  // 现在完成验收
  post("aTl", ["tasks", String(task.id), "accept"], { version: 3, note: "验收" });

  // 重新查询同一天历史日报：按报告日状态重建，不因“后来完成”而消失
  const after = post("aTl", ["reports", "daily"], { date: reportDay, tz_offset: 0 });
  const overdueAfter = after.overdue.find((o) => o.task === task.id);
  assert.ok(overdueAfter, "历史日报应按报告日状态重建，不因之后完成而消失");
  assert.equal(overdueAfter.days_overdue, overdueBefore.days_overdue);
});