import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  lstatSync,
  readFileSync,
  realpathSync,
  accessSync,
  constants,
} from "node:fs";
import { join, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  runtimeMode,
  productionEmail,
  dataDir,
  validateProduction,
  validateStorage,
} from "../lib/runtime.ts";
import { syncCalendars } from "../lib/calendar-sync.ts";
import { store } from "../lib/store.ts";

const [mode, command] = process.argv.slice(2);
if (
  !["demo", "production", "local"].includes(mode) ||
  !["dev", "start", "adopt"].includes(command) ||
  (mode === "production" && command === "dev") ||
  (mode !== "production" && command === "adopt") ||
  (mode === "local" && command !== "dev")
)
  throw new Error("不支持的启动模式");
if (process.env.XTEAM_MODE && process.env.XTEAM_MODE !== mode)
  throw new Error("[Xteam] XTEAM_MODE 与启动命令冲突");
process.env.XTEAM_MODE = mode;
process.env.NODE_ENV = command === "dev" ? "development" : "production";
const port = process.env.PORT || (mode === "production" ? "3000" : "3100");
if (!/^\d+$/.test(port) || +port < 1 || +port > 65535)
  throw new Error("PORT 无效");
process.umask(0o077);

function bootstrap(fresh = false, snapshot) {
  const db = store();
  try {
    db.exec("BEGIN IMMEDIATE");
    const issuer = productionEmail()
      ? "email"
      : process.env.SUPABASE_URL.replace(/\/$/, "");
    const ownerEmail = process.env.XTEAM_OWNER_EMAIL.trim().toLowerCase();
    db.exec(
      "CREATE TABLE IF NOT EXISTS instance_config(id INTEGER PRIMARY KEY,issuer TEXT NOT NULL,org TEXT NOT NULL DEFAULT 'team',owner TEXT NOT NULL DEFAULT 'owner')",
    );
    const columns = db.prepare("PRAGMA table_info(instance_config)").all();
    if (!columns.some(({ name }) => name === "org"))
      db.exec(
        "ALTER TABLE instance_config ADD COLUMN org TEXT NOT NULL DEFAULT 'team'",
      );
    if (!columns.some(({ name }) => name === "owner"))
      db.exec(
        "ALTER TABLE instance_config ADD COLUMN owner TEXT NOT NULL DEFAULT 'owner'",
      );
    if (fresh) {
      db.prepare("INSERT INTO instance_config(id,issuer) VALUES(1,?)").run(
        issuer,
      );
      db.prepare("INSERT INTO organizations(id,name) VALUES('team',?)").run(
        process.env.XTEAM_ORG_NAME.trim(),
      );
      db.prepare("INSERT INTO members(id,name,email) VALUES('owner',?,?)").run(
        "团队负责人",
        ownerEmail,
      );
      db.prepare(
        "INSERT INTO memberships(member,org,roles) VALUES('owner','team',?)",
      ).run(JSON.stringify(["admin", "tl"]));
    }
    const organizations = db.prepare("SELECT id FROM organizations").all();
    if (organizations.length !== 1)
      throw new Error("生产实例必须恰好包含一个组织，不自动合并组织");
    const org = organizations[0].id;
    const owners = db
      .prepare(
        "SELECT m.id, ms.roles FROM members m JOIN memberships ms ON m.id=ms.member WHERE ms.org=? AND ms.status='active' AND lower(trim(m.email))=?",
      )
      .all(org, ownerEmail);
    if (owners.length !== 1 || !JSON.parse(owners[0].roles).includes("tl"))
      throw new Error("初始负责人邮箱必须唯一匹配当前组织内的启用 TL");
    const owner = owners[0].id;
    const existing = db
      .prepare("SELECT issuer,org,owner FROM instance_config WHERE id=1")
      .get();
    if (
      existing &&
      (existing.issuer !== issuer ||
        existing.org !== org ||
        existing.owner !== owner)
    )
      throw new Error("生产身份来源或初始负责人和已有数据库不一致");
    if (snapshot) {
      if (
        db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
        db.prepare("SELECT 1 FROM task_orgs WHERE org<>? LIMIT 1").get(org)
      )
        throw new Error("旧快照完整性或任务归属检查失败");
      for (const attachment of db
        .prepare("SELECT id,org,size FROM attachments")
        .iterate()) {
        const { id, size } = attachment;
        if (attachment.org !== org || !/^[a-f0-9]+$/.test(id))
          throw new Error("快照内附件标识或组织归属无效");
        const attOrg = org.replace(/[^a-zA-Z0-9._-]/g, "_");
        if (
          attOrg === "." ||
          attOrg === ".." ||
          !lstatSync(join(snapshot, "attachments", attOrg), {
            throwIfNoEntry: false,
          })?.isDirectory()
        )
          throw new Error("快照缺少附件目录或附件目录是符号链接");
        const file = lstatSync(join(snapshot, "attachments", attOrg, id), {
          throwIfNoEntry: false,
        });
        if (!file?.isFile() || file.nlink !== 1 || file.size !== size)
          throw new Error("快照附件缺失、大小不符或不是独立文件");
      }
      db.prepare(
        "INSERT OR IGNORE INTO task_orgs(task,org) SELECT id,? FROM tasks",
      ).run(org);
      if (!existing)
        db.prepare(
          "INSERT INTO instance_config(id,issuer,org,owner) VALUES(1,?,?,?)",
        ).run(issuer, org, owner);
    } else if (!existing) {
      throw new Error("缺少生产实例配置，请先接管并验证旧版快照");
    }
    db.exec("COMMIT");
    process.env.XTEAM_INSTANCE_ORG = org;
    process.env.XTEAM_INSTANCE_OWNER = owner;
  } finally {
    db.close();
  }
}

async function prepare() {
  if (runtimeMode() === "production") validateProduction();
  if (command === "start" && !existsSync(".next/BUILD_ID"))
    throw new Error("请先运行 pnpm build");
  if (mode === "local") return;
  const dir = dataDir();
  if (
    mode === "production" &&
    (dir === process.cwd() || dir.startsWith(process.cwd() + sep))
  )
    throw new Error("请将 XTEAM_DATA_DIR 放到项目外");
  if (command !== "adopt") mkdirSync(dir, { recursive: true, mode: 0o700 });
  const real = realpathSync(dir),
    root = realpathSync(".");
  if (
    mode === "production"
      ? real === root || real.startsWith(root + sep)
      : real !== join(root, ".local", "demo")
  )
    throw new Error("运行目录隔离检查失败");
  accessSync(dir, constants.R_OK | constants.W_OK);
  if (process.platform !== "win32" && lstatSync(dir).mode & 0o077)
    throw new Error("数据目录须为专用私有目录，权限 0700");
  const marker = join(dir, ".xteam-mode");
  const dbPath = join(dir, "workflow.db");
  if (command === "adopt") {
    if (!productionEmail())
      throw new Error("旧版邮箱快照只能由生产邮箱模式接管");
    const snapshotFlag = join(dir, ".xteam-local-snapshot");
    const flag = lstatSync(snapshotFlag, { throwIfNoEntry: false });
    const dbFile = lstatSync(dbPath, { throwIfNoEntry: false });
    const attachments = lstatSync(join(dir, "attachments"), {
      throwIfNoEntry: false,
    });
    if (
      !flag?.isFile() ||
      readFileSync(snapshotFlag, "utf8").trim() !== "local" ||
      !dbFile?.isFile() ||
      dbFile.nlink !== 1 ||
      (attachments && !attachments.isDirectory()) ||
      readdirSync(dir).some(
        (name) =>
          ![
            ".xteam-local-snapshot",
            "workflow.db",
            "attachments",
            "smtp.json",
          ].includes(name),
      )
    )
      throw new Error("只接受私有、独立且不含旧密钥或 SQLite 日志的旧版快照");
    bootstrap(false, dir);
    writeFileSync(marker, mode, { flag: "wx", mode: 0o600 });
    console.log("[Xteam] 旧版快照已接管，未启动服务");
    return;
  }
  const fresh = !existsSync(marker);
  if (fresh) {
    if (
      readdirSync(dir).some(
        (name) => !(productionEmail() && name === "smtp.json"),
      )
    )
      throw new Error("拒绝接管非空的未标记目录");
    writeFileSync(marker, mode, { flag: "wx", mode: 0o600 });
  }
  validateStorage();
  for (const name of ["workflow.db", "attachments", "keys.json"]) {
    const file = join(dir, name);
    if (existsSync(file) && lstatSync(file).isSymbolicLink())
      throw new Error("拒绝链接到其他数据目录");
  }
  if (mode === "production") {
    if (!fresh && !existsSync(dbPath))
      throw new Error("已有生产目录缺少数据库，请检查挂载或恢复备份");
    bootstrap(fresh);
    return;
  }
  // 环境文件可能由 Next 再次读取，明确覆盖所有外发渠道。
  Object.assign(process.env, {
    XTEAM_NOTIFY_CHANNEL: "inbox",
    XTEAM_NOTIFY_AUTO_SEND: "0",
    TELEGRAM_BOT_TOKEN: "",
    TELEGRAM_WEBHOOK_SECRET: "",
    RESEND_API_KEY: "",
    XTEAM_NOTIFY_WEBHOOK_URL: "",
  });
  const keyPath = join(dir, "keys.json");
  if (!existsSync(keyPath)) {
    const keys = Object.fromEntries(
      ["tl", "lin", "chen", "review"].map((id) => [
        id,
        randomBytes(32).toString("hex"),
      ]),
    );
    writeFileSync(keyPath, JSON.stringify(keys), { flag: "wx", mode: 0o600 });
  }
  if (!existsSync(join(dir, "workflow.db"))) await import("./seed-demo.mjs");
}

try {
  await prepare();
} catch (error) {
  console.error("[Xteam] 启动失败", error.message);
  process.exit(1);
}
if (command === "adopt") process.exit(0);
// 使用独立的启动器计时，避免 Next 多 worker 重复下载。离线不阻塞启动。
if (process.env.XTEAM_CALENDAR_SYNC !== "0" && mode !== "local") {
  async function updateCalendars() {
    try {
      const {failed} = await syncCalendars();
      if (failed.length) console.warn("[Xteam] 日历未更新，沿用缓存或内置规则", failed.join(", "));
    } catch {
      console.warn("[Xteam] 日历同步失败，保留原规则");
    }
  }
  void updateCalendars();
  setInterval(updateCalendars, 24 * 3600_000).unref();
}
const host = "127.0.0.1";
console.log("[Xteam]", mode, "http://" + host + ":" + port);
const next = fileURLToPath(
  new URL("../node_modules/next/dist/bin/next", import.meta.url),
);
const child = spawn(
  process.execPath,
  [
    next,
    command,
    ...(command === "dev" ? ["--webpack"] : []),
    "-H",
    host,
    "-p",
    port,
  ],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.once("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
