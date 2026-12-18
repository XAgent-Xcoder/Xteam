import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatch } from "../lib/workflow.ts";
import { dispatch as org } from "../lib/org.ts";

// 每个用例独立临时目录并生成独立演示凭据，互不污染
function sandbox(t) {
  const root = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "project-default-"));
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

const spec = (project, assignee) => ({
  title: "登录",
  goal: "登录后返回应用",
  acceptance: "成功后显示账号",
  project,
  ...(assignee ? { assignee } : {}),
  priority: "P1",
  difficulty: "中等",
  days: 1,
  due: "2027-01-01",
});

test("同项目默认同人，TL 显式覆盖与按项目 ID 派发", async (t) => {
  const keys = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", keys[user], body);
  const govern = (body) => dispatch(["projects"], "POST", keys.tl, body);

  // 同一项目不带负责人派发：默认负责人一致（同项目默认同人）
  const first = post("tl", ["tasks"], spec("移动端"));
  const second = post("tl", ["tasks"], spec("移动端"));
  assert.equal(first.spec.assignee, "lin");
  assert.equal(second.spec.assignee, "lin");
  assert.equal(first.spec.projectId, "demo/移动端");
  assert.equal(second.spec.projectId, "demo/移动端");

  // 不同项目默认人不同
  assert.equal(post("tl", ["tasks"], spec("服务端")).spec.assignee, "chen");

  // TL 显式覆盖默认负责人
  const overridden = post("tl", ["tasks"], spec("移动端", "chen"));
  assert.equal(overridden.spec.assignee, "chen");
  assert.equal(overridden.spec.projectId, "demo/移动端");

  // 按稳定项目 ID 派发同样有效
  assert.equal(post("tl", ["tasks"], spec("demo/服务端")).spec.assignee, "chen");

  // 非 TL 不能派发或治理项目；未知项目编号被拒
  assert.throws(() => post("lin", ["tasks"], spec("移动端", "lin")), {
    status: 403,
  });
  assert.throws(
    () => dispatch(["projects"], "POST", keys.lin, { id: "demo/移动端" }),
    { status: 403 },
  );
  assert.throws(
    () => govern({ id: "demo/不存在", owner: "chen" }),
    { status: 404 },
  );
  assert.throws(
    () => govern({ id: "demo/服务端", owner: "review" }),
    { status: 400 },
  );
});

test("默认人离职后派发被拒并提示重新选择，不随机换人", async (t) => {
  const keys = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", keys[user], body);
  const manage = (user, path, body) => org(path, "POST", keys[user], body);

  // 移除移动端默认负责人 lin
  assert.deepEqual(
    manage("tl", ["members", "remove"], { org: "demo", member: "lin" }),
    { ok: true, org: "demo", member: "lin" },
  );

  // 不带负责人派发被拒：明确提示重新选择，绝不随机或静默换人
  assert.throws(() => post("tl", ["tasks"], spec("移动端")), {
    status: 400,
    message: "项目默认负责人已离职或已无开发权限，请重新选择负责人",
  });

  // TL 显式覆盖仍可派发给其他有效成员
  const overridden = post("tl", ["tasks"], spec("移动端", "chen"));
  assert.equal(overridden.spec.assignee, "chen");

  // 变更默认负责人后默认派发恢复，默认人换为 chen
  assert.deepEqual(
    post("tl", ["projects"], { id: "demo/移动端", owner: "chen" }).project,
    { id: "demo/移动端", name: "移动端", owner: "chen" },
  );
  assert.equal(post("tl", ["tasks"], spec("移动端")).spec.assignee, "chen");
});

test("修改默认人与改名不重写历史任务，项目 ID 保持稳定", async (t) => {
  const keys = sandbox(t);
  const post = (user, path, body) => dispatch(path, "POST", keys[user], body);
  const detail = (id) => dispatch(["tasks", String(id)], "GET", keys.tl, null);
  const govern = (body) => dispatch(["projects"], "POST", keys.tl, body);

  // 以默认负责人 lin 派发历史任务
  const legacy = post("tl", ["tasks"], spec("移动端"));
  assert.equal(legacy.spec.assignee, "lin");

  // 变更默认负责人：历史任务快照不变，新任务使用新默认人
  govern({ id: "demo/移动端", owner: "chen" });
  assert.equal(detail(legacy.id).spec.assignee, "lin");
  assert.equal(detail(legacy.id).spec.projectId, "demo/移动端");
  assert.equal(post("tl", ["tasks"], spec("移动端")).spec.assignee, "chen");

  // 改名：项目 ID 不变，按新名称派发归属同一项目
  govern({ id: "demo/移动端", name: "移动端 V2" });
  const renamed = post("tl", ["tasks"], spec("移动端 V2"));
  assert.equal(renamed.spec.assignee, "chen");
  assert.equal(renamed.spec.projectId, "demo/移动端");

  // 旧任务保留派发时的名称快照，项目 ID 归属不变
  const reread = detail(legacy.id);
  assert.equal(reread.spec.project, "移动端");
  assert.equal(reread.spec.projectId, "demo/移动端");

  // 旧名称已失效，重复名称被拒
  assert.throws(() => post("tl", ["tasks"], spec("移动端")), { status: 400 });
  assert.throws(
    () => govern({ id: "demo/服务端", name: "移动端 V2" }),
    { status: 409 },
  );
  assert.throws(() => post("tl", ["tasks"], spec("不存在的项目")), {
    status: 400,
  });
});

test("项目信息远端共享：全员可读、TL 可改、版本防覆盖", async (t) => {
  const keys = sandbox(t);
  const govern = (user, body) => dispatch(["projects"], "POST", keys[user], body);
  const read = (user) =>
    dispatch(["projects"], "GET", keys[user], null).find(
      (p) => p.id === "demo/移动端",
    );

  // 初始为空、版本 0；成员都能读到
  assert.equal(read("lin").info, "");
  assert.equal(read("lin").info_version, 0);

  // TL 写入项目信息：版本 +1，记录修改人
  const first = govern("tl", {
    id: "demo/移动端",
    info: "目标：Android 登录改造\n进度：Google 登录联调中",
    info_version: 0,
  });
  assert.equal(first.info.info_version, 1);
  assert.equal(first.info.info_by, "tl");
  assert.deepEqual(first.project, { id: "demo/移动端", name: "移动端", owner: "lin" });
  const seen = read("chen");
  assert.equal(seen.info, "目标：Android 登录改造\n进度：Google 登录联调中");
  assert.equal(seen.info_version, 1);

  // 旧版本提交（模拟另一位 TL 基于旧内容修改）被拒，内容不被覆盖
  assert.throws(
    () => govern("tl", { id: "demo/移动端", info: "覆盖", info_version: 0 }),
    { status: 409 },
  );
  // 缺版本号被拒
  assert.throws(() => govern("tl", { id: "demo/移动端", info: "无版本" }), {
    status: 400,
  });
  // 非 TL 不能改
  assert.throws(
    () => govern("lin", { id: "demo/移动端", info: "dev 改", info_version: 1 }),
    { status: 403 },
  );
  assert.equal(read("tl").info_version, 1);

  // 基于最新版本合并后提交成功；只改负责人不影响项目信息与版本
  govern("tl", { id: "demo/移动端", info: seen.info + "\n约定：仅 Android", info_version: 1 });
  govern("tl", { id: "demo/移动端", owner: "chen" });
  const last = read("lin");
  assert.equal(last.info_version, 2);
  assert.match(last.info, /约定：仅 Android/);
  assert.equal(last.owner, "chen");
});
