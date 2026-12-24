import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { store } from "../lib/store.ts";
import { z } from "zod";

// 每个用例独立临时目录并生成独立团队配置，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "report-"));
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
  const token = {
    aTl: "token-a-tl-0123456789abcdef",
    aLin: "token-a-lin-0123456789abcdef",
    aChen: "token-a-chen-0123456789abcdef",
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
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl },
        { id: "b-dev", name: "乙开发", role: "dev", org: "beta", token: token.bDev },
      ],
    }),
  );
  return token;
}

const itemSpec = (over = {}) => ({
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "登录成功后回跳",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
  ...over,
});

test("日报按组织时区自然日切分，跨午夜事件归属正确且分类计数正确", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  const report = (body) => post("aTl", ["reports", "daily"], body);
  const [t1, t2] = post("aTl", ["batches"], {
    batch_key: "xt-report-1",
    items: [
      itemSpec(),
      itemSpec({ title: "接口加固", project: "服务端", assignee: "a-chen" }),
    ],
  }).tasks.map((x) => x.id);

  // 直接铺事件（at 为 UTC）。组织时区默认 UTC+8：报告日 2027-03-01 的本地
  // 00:00–24:00 对应 UTC [2027-02-28 16:00:00, 2027-03-01 16:00:00)。
  // 选用远离真实当前时间的日期，避免派发等真实时刻事件落入报告窗口
  const db = store();
  const ins = db.prepare(
    "INSERT INTO events(task,actor,kind,detail,at) VALUES(?,?,?,?,?)",
  );
  const ev = (task, actor, kind, at) =>
    ins.run(task, actor, kind, JSON.stringify({ note: kind }), at.replace("T", " "));
  ev(t1, "a-lin", "claim", "2027-02-28T15:59:59"); // 本地 02-28 23:59:59 → 归 02-28
  ev(t1, "a-lin", "submit", "2027-02-28T16:00:00"); // 本地 03-01 00:00:00 → 归 03-01
  ev(t2, "a-tl", "reject", "2027-03-01T07:30:00"); // 归 03-01
  ev(t1, "a-tl", "accept", "2027-03-01T15:59:59"); // 本地 23:59:59 → 归 03-01
  ev(t2, "a-chen", "claim", "2027-03-01T16:00:00"); // 本地 03-02 00:00:00 → 归 03-02
  db.close();

  const d1 = report({ date: "2027-03-01" });
  assert.equal(d1.org, "alpha");
  assert.equal(d1.tz_offset, 480);
  assert.deepEqual(d1.window, {
    from: "2027-02-28 16:00:00",
    to: "2027-03-01 16:00:00",
  });
  assert.deepEqual(d1.status_changes.by_kind, [
    { kind: "submit", count: 1 },
    { kind: "reject", count: 1 },
    { kind: "accept", count: 1 },
  ]);
  const submit = d1.status_changes.items.find((i) => i.kind === "submit");
  assert.equal(submit.actor, "a-lin");
  assert.equal(submit.recipient, "a-lin");
  assert.ok(!d1.status_changes.items.some((i) => i.kind === "claim"));
  // 跨午夜边界：UTC 16:00 前一秒与后一秒分属不同报告日
  assert.deepEqual(report({ date: "2027-02-28" }).status_changes.by_kind, [
    { kind: "claim", count: 1 },
  ]);
  assert.deepEqual(report({ date: "2027-03-02" }).status_changes.by_kind, [
    { kind: "claim", count: 1 },
  ]);
  // 时区参数改变归属：UTC-5 下 03-01 的窗口为 UTC [05:00, 次日 05:00)，
  // 03-01T16:00Z 的 claim 归 03-01，02-28T16:00Z 的 submit 归 02-28
  const dWest = report({ date: "2027-03-01", tz_offset: -300 });
  assert.deepEqual(dWest.window, {
    from: "2027-03-01 05:00:00",
    to: "2027-03-02 05:00:00",
  });
  assert.deepEqual(dWest.status_changes.by_kind, [
    { kind: "reject", count: 1 },
    { kind: "accept", count: 1 },
    { kind: "claim", count: 1 },
  ]);
});

test("阻塞、临期、延期、未更新与待审计数正确，缺失进度标注无记录不推测", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  // A：临期（due=报告日）且阻塞中
  const a = post("aTl", ["tasks"], itemSpec({ due: "2026-12-14", assignee: "a-lin", title: "阻塞任务" })).id;
  post("aLin", ["tasks", String(a), "claim"], { version: 0, note: "开始" });
  post("aLin", ["tasks", String(a), "progress"], {
    version: 1,
    note: "推进",
    blocked: "等待第三方接口",
  });
  // B：曾阻塞且显式解除（unblock: true），临期 due_in=1
  const b = post("aTl", ["tasks"], itemSpec({ due: "2026-12-15", assignee: "a-lin", title: "已解除阻塞" })).id;
  post("aLin", ["tasks", String(b), "claim"], { version: 0, note: "开始" });
  post("aLin", ["tasks", String(b), "progress"], { version: 1, note: "卡住", blocked: "缺测试环境" });
  post("aLin", ["tasks", String(b), "progress"], { version: 2, note: "已恢复", unblock: true });
  // C：仅有一条很久以前的进度 → 已过期；D：无任何进度 → 无记录
  const c = post("aTl", ["tasks"], itemSpec({ assignee: "a-chen", title: "过期进度" })).id;
  const d = post("aTl", ["tasks"], itemSpec({ assignee: "a-chen", title: "无记录任务" })).id;
  // E：已延期未完成
  const e = post("aTl", ["tasks"], itemSpec({ due: "2026-12-11", assignee: "a-chen", title: "延期任务" })).id;
  // F：提交待初审
  const f = post("aTl", ["tasks"], itemSpec({ assignee: "a-lin", title: "待初审" })).id;
  post("aLin", ["tasks", String(f), "claim"], { version: 0, note: "开始" });
  post("aLin", ["tasks", String(f), "submit"], {
    version: 1,
    note: "交付",
    revision: "r1",
    tests: "t1",
  });
  // 待审的工期申请与方案直接铺行（审批流转已有各自测试覆盖）
  const db = store();
  db.prepare("INSERT INTO progress_reports(task,reporter,note,created) VALUES(?,?,?,?)").run(
    c,
    "a-chen",
    "很久前的进度",
    "2026-01-01 00:00:00",
  );
  db.prepare(
    "INSERT INTO schedule_requests(task,org,actor,reason,before,status) VALUES(?,?,?,?,?,?)",
  ).run(f, "alpha", "a-lin", "希望顺延", JSON.stringify({ days: 1, due: "2026-12-14" }), "pending");
  db.prepare("INSERT INTO design_reviews(task,org,content,author,status) VALUES(?,?,?,?,?)").run(
    b,
    "alpha",
    "方案文本",
    "a-lin",
    "pending",
  );
  // 日报按报告窗口截断后，把派发事件与进度/提交/申请/方案的创建时间回拨进
  // 报告窗口（2026-12-14 UTC+8 为 UTC [12-13 16:00, 12-14 16:00)），使历史
  // 日报能看到这些数据；c 的进度保持 2026-01-01 以命中「已过期」
  db.prepare(
    "UPDATE events SET at='2026-12-14 08:00:00' WHERE kind IN ('assign','batch_assign')",
  ).run();
  db.prepare(
    "UPDATE progress_reports SET created='2026-12-14 09:00:00' WHERE created > '2026-12-14 16:00:00'",
  ).run();
  db.prepare("UPDATE submissions SET created='2026-12-14 10:00:00'").run();
  db.prepare("UPDATE schedule_requests SET created='2026-12-14 10:00:00'").run();
  db.prepare("UPDATE design_reviews SET created='2026-12-14 10:00:00'").run();
  db.close();

  const rep = post("aTl", ["reports", "daily"], { date: "2026-12-14" });
  // 阻塞：最新一条 blocked 非空才纳入；解除阻塞的 B 不出现
  assert.equal(rep.blocked.length, 1);
  assert.equal(rep.blocked[0].task, a);
  assert.equal(rep.blocked[0].blocked, "等待第三方接口");
  assert.equal(rep.blocked[0].assignee, "a-lin");
  // 临期：due 等于报告日 due_in=0，次日 due_in=1；延期：E 从周五到周一差 3 天
  assert.ok(rep.due_soon.some((x) => x.task === a && x.due_in === 0));
  assert.ok(rep.due_soon.some((x) => x.task === b && x.due_in === 1));
  assert.ok(rep.overdue.some((x) => x.task === e && x.days_overdue === 3));
  // 未更新：过期进度标注已过期，无记录任务如实标注且不编造字段
  const staleById = Object.fromEntries(rep.stale.map((s) => [s.task, s]));
  assert.equal(staleById[c].progress_state, "已过期");
  assert.equal(staleById[c].latest_progress.note, "很久前的进度");
  assert.equal(staleById[d].progress_state, "无记录");
  assert.equal(staleById[d].latest_progress, null);
  assert.ok(!("blocked" in staleById[d]));
  assert.ok(!("eta" in staleById[d]));
  // 待审：提交、工期申请、方案各一条
  assert.equal(rep.pending.counts.submissions, 1);
  assert.equal(rep.pending.counts.schedule_requests, 1);
  assert.equal(rep.pending.counts.design_reviews, 1);
  assert.equal(rep.pending.submissions[0].task, f);
  assert.equal(rep.pending.submissions[0].status, "submitted");
  // 阻塞与待审明细只含任务摘要，不含令牌等敏感信息
  assert.ok(!JSON.stringify(rep).includes("token-"));
});

test("重跑日报数据一致且发送幂等，同报告键不重复落通知行", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  post("aTl", ["tasks"], itemSpec({ assignee: "a-lin" }));
  const req = { date: "2026-12-14", send: true };
  const first = post("aTl", ["reports", "daily"], req);
  const second = post("aTl", ["reports", "daily"], req);
  // 重跑数据实时计算一致（generated_at 为生成时刻、delivery 为本次发送结果，除外比较）
  const strip = (r) => {
    const { generated_at, delivery, ...rest } = r;
    return rest;
  };
  assert.deepEqual(strip(first), strip(second));
  // 首次发送落一行 pending，重跑同键去重不重复落行
  assert.equal(first.delivery.queued, true);
  assert.equal(first.delivery.deduped, false);
  assert.equal(first.delivery.report_key, "report:alpha:2026-12-14:a-tl");
  assert.equal(second.delivery.queued, false);
  assert.equal(second.delivery.deduped, true);
  const rows = () => dispatch(["notifications"], "GET", token.aTl, null);
  let daily = rows().filter((r) => r.event_kind === "daily_report");
  assert.equal(daily.length, 1);
  assert.equal(daily[0].status, "pending");
  assert.equal(daily[0].recipient, "a-tl");
  assert.equal(daily[0].payload.report_key, "report:alpha:2026-12-14:a-tl");
  assert.equal(daily[0].payload.date, "2026-12-14");
  // 幂等键含接收人：指定他人接收时另行落行
  const other = post("aTl", ["reports", "daily"], {
    date: "2026-12-14",
    send: true,
    recipient: "a-lin",
  });
  assert.equal(other.delivery.queued, true);
  assert.equal(other.delivery.report_key, "report:alpha:2026-12-14:a-lin");
  daily = rows().filter((r) => r.event_kind === "daily_report");
  assert.equal(daily.length, 2);
  // 不发送（缺省）时零写入：不落任何日报通知行
  post("aTl", ["reports", "daily"], { date: "2026-12-15" });
  assert.equal(rows().filter((r) => r.event_kind === "daily_report").length, 2);
  // 不同报告日的日报是不同事件：两天的日报都要送达，不得因同人同渠道被去重跳过
  post("aTl", ["reports", "daily"], { date: "2026-12-15", send: true });
  const summary = post("aTl", ["notifications", "send"], {});
  // 派发通知 1 行 + 日报 3 行（12-14 两位接收人、12-15 一位）全部送达
  assert.deepEqual(summary, { ok: true, total: 4, sent: 4, skipped: 0, failed: 0 });
  assert.deepEqual(
    dispatch(["notifications", "inbox"], "GET", token.aTl, null)
      .map((n) => n.payload.date)
      .sort(),
    ["2026-12-14", "2026-12-15"],
  );
});

test("查询任务创建之前的日期：该任务完全不出现，不包含未发生数据", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  // 今天派发并产生阻塞、临期与待审数据，再查任务创建之前的报告日
  const a = post("aTl", ["tasks"], itemSpec({ due: "2026-12-14", assignee: "a-lin", title: "不应出现的任务" })).id;
  post("aLin", ["tasks", String(a), "claim"], { version: 0, note: "开始" });
  post("aLin", ["tasks", String(a), "progress"], {
    version: 1,
    note: "推进",
    blocked: "等待联调环境",
  });
  post("aLin", ["tasks", String(a), "submit"], {
    version: 2,
    note: "交付",
    revision: "r1",
    tests: "t1",
  });
  // 报告日早于任务派发：任务整体排除，blocked/临期/延期/未更新/待审均为空，
  // 窗口内也没有任何状态变化
  const rep = post("aTl", ["reports", "daily"], { date: "2026-01-01" });
  assert.equal(rep.status_changes.total, 0);
  assert.deepEqual(rep.blocked, []);
  assert.deepEqual(rep.due_soon, []);
  assert.deepEqual(rep.overdue, []);
  assert.deepEqual(rep.stale, []);
  assert.equal(rep.pending.counts.submissions, 0);
  assert.equal(rep.pending.counts.schedule_requests, 0);
  assert.equal(rep.pending.counts.design_reviews, 0);
  assert.deepEqual(rep.pending.submissions, []);
  assert.ok(!JSON.stringify(rep).includes("不应出现的任务"));
});

test("非 TL 403，跨组织数据不出现，非法参数 400", async (t) => {
  const token = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", token[user], body);
  post("bTl", ["tasks"], itemSpec({ project: "平台", assignee: "b-dev", title: "乙组织任务" }));
  post("aTl", ["tasks"], itemSpec({ assignee: "a-lin", title: "甲组织任务" }));
  // 日报按窗口截断后需回拨派发事件，使任务在报告日（2026-12-14）已存在
  const db = store();
  db.prepare(
    "UPDATE events SET at='2026-12-14 08:00:00' WHERE kind IN ('assign','batch_assign')",
  ).run();
  db.close();
  const rep = post("aTl", ["reports", "daily"], { date: "2026-12-14" });
  const dump = JSON.stringify(rep);
  assert.ok(dump.includes("甲组织任务"));
  assert.ok(!dump.includes("乙组织任务"));
  assert.ok(!dump.includes("beta"));
  // 权限：仅 TL 可生成日报与请求发送
  assert.throws(() => post("aLin", ["reports", "daily"], { date: "2026-12-14" }), {
    status: 403,
  });
  assert.throws(
    () => post("aLin", ["reports", "daily"], { date: "2026-12-14", send: true }),
    { status: 403 },
  );
  // 校验：非法日期与未知字段经 Zod strict 校验拒绝（路由层转 400），
  // 不存在的接收人 400
  assert.throws(() => post("aTl", ["reports", "daily"], { date: "2026-12-14-坏" }), (e) => e instanceof z.ZodError);
  assert.throws(() => post("aTl", ["reports", "daily"], { date: "2026-12-14", extra: 1 }), (e) => e instanceof z.ZodError);
  assert.throws(
    () =>
      post("aTl", ["reports", "daily"], {
        date: "2026-12-14",
        send: true,
        recipient: "ghost",
      }),
    { status: 400 },
  );
});
