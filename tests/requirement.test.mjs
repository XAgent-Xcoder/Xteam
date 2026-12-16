import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "requirement-"));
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

const spec = {
  title: "登录",
  acceptance: "成功后显示账号",
  project: "移动端",
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
};

test("goal-only 快速派发、发布冻结版本、编辑生成新版本且旧任务引用不变", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(path, body ? "POST" : "GET", keys[user], body);

  // 仅 TL 可创建需求（与旧草稿一致）；需求必须写明归属项目
  assert.throws(() => call("lin", ["requirements"], { goal: "禁止", project: "移动端" }), {
    status: 403,
  });
  const r = call("tl", ["requirements"], {
    goal: "登录后返回应用",
    project: "移动端",
  });
  assert.equal(r.version, 1);
  assert.equal(r.spec.goal, "登录后返回应用");

  // 未分配需求：dev 与 review 都看不到，TL 与作者可见
  assert.deepEqual(call("lin", ["requirements"]), []);
  assert.deepEqual(call("review", ["requirements"]), []);
  assert.equal(call("tl", ["requirements"]).length, 1);
  assert.throws(() => call("chen", ["requirements", String(r.id)]), {
    status: 404,
  });

  // 补全字段后发布：需求内容随派发一起固化，生成新版本 v2，任务快照引用 v2（P1-02）
  const task = call("tl", ["requirements", String(r.id), "publish"], spec);
  assert.equal(task.spec.requirement, r.id);
  assert.equal(task.spec.requirementVersion, 2);
  assert.equal(task.spec.assignee, "lin");
  // v2 记录的就是派发时实际内容，与任务快照一致（不再出现“任务内容 ≠ 版本内容”）
  const v2rec = call("tl", ["requirements", String(r.id)]).versions.find(
    (v) => v.version === 2,
  );
  assert.equal(v2rec.spec.goal, task.spec.goal);
  assert.equal(v2rec.spec.acceptance, task.spec.acceptance);

  // 发布后编辑产生新版本：旧版本只读保留，任务引用与字段快照不变
  const v3 = call("tl", ["requirements", String(r.id), "versions"], {
    goal: "修订后的目标",
  });
  assert.equal(v3.version, 3);
  const detail = call("tl", ["requirements", String(r.id)]);
  assert.equal(detail.current, 3);
  assert.equal(detail.versions.length, 3);
  assert.equal(detail.versions[0].spec.goal, "登录后返回应用");
  assert.equal(detail.versions[0].review, null);
  assert.equal(detail.versions[2].spec.goal, "修订后的目标");
  const taskDetail = call("tl", ["tasks", String(task.id)]);
  assert.equal(taskDetail.spec.requirementVersion, 2);
  assert.equal(taskDetail.spec.goal, "登录后返回应用");

  // 空编辑被拒
  assert.throws(() => call("tl", ["requirements", String(r.id), "versions"], {}), {
    status: 400,
  });

  // 评审标记：TL 或审核者可标记当前版本，dev 无权；不影响派发校验
  const marked = call("review", ["requirements", String(r.id), "review"], {
    approved: true,
    note: "评审通过",
  });
  assert.equal(marked.review, "approved");
  assert.equal(marked.version, 3);
  assert.throws(
    () => call("lin", ["requirements", String(r.id), "review"], { approved: false }),
    { status: 403 },
  );

  // 派发后：被派发的 dev 可见；审核者待任务进入验收中才可见
  assert.equal(call("lin", ["requirements"]).length, 1);
  assert.deepEqual(call("review", ["requirements"]), []);
  const act = (user, kind, version, extra = {}) =>
    call(user, ["tasks", String(task.id), kind], { version, note: "说明", ...extra });
  act("lin", "claim", 0);
  act("lin", "submit", 1, { revision: "v1", tests: "回归通过" });
  assert.equal(call("review", ["requirements"]).length, 1);
});

test("附件私有存储：上传落盘、派发后可下载、越权下载被拒", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(path, body ? "POST" : "GET", keys[user], body);

  const r = call("tl", ["requirements"], {
    goal: "带附件的需求",
    project: "移动端",
  });
  const att = call("tl", ["requirements", String(r.id), "attachments"], {
    name: "规格说明.txt",
    data: Buffer.from("机密内容").toString("base64"),
  });
  assert.equal(att.size, Buffer.byteLength("机密内容"));
  assert.ok(existsSync(join(".local", "attachments", "demo", att.id)));

  // 派发前：非 TL 下载被拒（每次下载重新校验访问权）
  assert.throws(() => call("lin", ["attachments", att.id]), { status: 403 });
  assert.throws(() => call("review", ["attachments", att.id]), { status: 403 });

  const task = call("tl", ["requirements", String(r.id), "publish"], spec);
  // 被派发成员可下载，内容一致；其他成员被拒
  const raw = dispatch(["attachments", att.id], "GET", keys.lin, null);
  assert.equal(raw.status, 200);
  assert.equal(await raw.text(), "机密内容");
  assert.throws(() => call("chen", ["attachments", att.id]), { status: 403 });

  // 非 TL 不能上传附件；未派发成员连需求都不可见（404）
  assert.throws(
    () =>
      call("lin", ["requirements", String(r.id), "attachments"], {
        name: "x.txt",
        data: "aGk=",
      }),
    { status: 403 },
  );

  // 附件列表：被派发成员可见元数据，未派发成员不可见需求本身
  assert.equal(
    call("lin", ["requirements", String(r.id), "attachments"]).length,
    1,
  );
  assert.throws(
    () => call("chen", ["requirements", String(r.id), "attachments"]),
    { status: 404 },
  );
  // 篡改的附件编号被拒
  assert.throws(() => call("tl", ["attachments", "../逃逸"]), { status: 404 });
  void task;
});

test("组织模板存取与组织隔离", async (t) => {
  const keys = sandbox(t);
  const call = (user, path = [], body) =>
    dispatch(path, body ? "POST" : "GET", keys[user], body);

  // 切换多组织模式：甲、乙两组织
  const token = {
    aTl: "token-a-tl-0123456789abcdef",
    aDev: "token-a-dev-0123456789abcdef",
    bTl: "token-b-tl-0123456789abcdef",
  };
  writeFileSync(
    ".local/team.json",
    JSON.stringify({
      orgs: [
        {
          id: "alpha",
          name: "组织甲",
          projects: [{ name: "移动端", owner: "a-dev" }],
        },
        { id: "beta", name: "组织乙", projects: [{ name: "移动端", owner: "b-tl" }] },
      ],
      members: [
        { id: "a-tl", name: "甲负责人", role: "tl", org: "alpha", token: token.aTl },
        { id: "a-dev", name: "甲开发", role: "dev", org: "alpha", token: token.aDev },
        { id: "b-tl", name: "乙负责人", role: "tl", org: "beta", token: token.bTl },
      ],
    }),
  );

  // 演示凭据在团队模式下失效
  assert.throws(() => call("tl", ["templates"]), { status: 401 });

  const post = (user, path = [], body) =>
    dispatch(path, body ? "POST" : "GET", token[user], body);

  // 组织甲存模板：仅 TL 可管理
  assert.throws(
    () => post("aDev", ["templates"], { name: "x", goal: "x" }),
    { status: 403 },
  );
  const saved = post("aTl", ["templates"], {
    name: "登录模板",
    goal: "登录后返回应用",
    priority: "P1",
  });
  assert.ok(saved.id);
  assert.equal(post("aTl", ["templates"]).length, 1);

  // 组织乙看不到组织甲的模板：列表与按编号读取均被拒
  assert.deepEqual(post("bTl", ["templates"]), []);
  assert.throws(() => post("bTl", ["templates", saved.id]), { status: 404 });

  // 从模板创建需求：字段来自模板，可被显式字段覆盖；归属项目必须写明
  const r = post("aTl", ["requirements"], {
    template: saved.id,
    title: "登录改造",
    project: "移动端",
  });
  assert.equal(r.version, 1);
  assert.equal(r.spec.goal, "登录后返回应用");
  assert.equal(r.spec.title, "登录改造");
  assert.equal(r.spec.priority, "P1");
  // 模板派发与组织隔离
  const task = post("aTl", ["requirements", String(r.id), "publish"], {
    ...spec,
    project: "移动端",
    assignee: "a-dev",
  });
  assert.equal(task.spec.assignee, "a-dev");
  assert.equal(post("aDev", ["requirements"]).length, 1);
  assert.deepEqual(post("bTl", ["requirements"]), []);
});
