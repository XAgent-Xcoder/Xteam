import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  lstatSync,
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
import { store } from "../lib/store.ts";

const [mode, command] = process.argv.slice(2);
if (
  !["demo", "production", "local"].includes(mode) ||
  !["dev", "start"].includes(command) ||
  (mode === "production" && command !== "start") ||
  (mode === "local" && command !== "dev")
)
  throw new Error("不支持的启动模式");
if (process.env.XTEAM_MODE && process.env.XTEAM_MODE !== mode)
  throw new Error("[Xteam] XTEAM_MODE 与启动命令冲突");
process.env.XTEAM_MODE = mode;
process.env.NODE_ENV = command === "start" ? "production" : "development";
const port = process.env.PORT || (mode === "production" ? "3000" : "3100");
if (!/^\d+$/.test(port) || +port < 1 || +port > 65535)
  throw new Error("PORT 无效");
process.umask(0o077);

function bootstrap() {
  const db = store();
  try {
    db.exec("BEGIN IMMEDIATE");
    const issuer = productionEmail()
      ? "email"
      : process.env.SUPABASE_URL.replace(/\/$/, "");
    const owner = process.env.XTEAM_OWNER_EMAIL.trim().toLowerCase();
    db.exec(
      "CREATE TABLE IF NOT EXISTS instance_config(id INTEGER PRIMARY KEY,issuer TEXT NOT NULL)",
    );
    if (!db.prepare("SELECT 1 FROM organizations LIMIT 1").get()) {
      db.prepare("INSERT INTO instance_config(id,issuer) VALUES(1,?)").run(
        issuer,
      );
      db.prepare("INSERT INTO organizations(id,name) VALUES('team',?)").run(
        process.env.XTEAM_ORG_NAME.trim(),
      );
      db.prepare("INSERT INTO members(id,name,email) VALUES('owner',?,?)").run(
        "团队负责人",
        process.env.XTEAM_OWNER_EMAIL.trim().toLowerCase(),
      );
      db.prepare(
        "INSERT INTO memberships(member,org,roles) VALUES('owner','team',?)",
      ).run(JSON.stringify(["admin", "tl"]));
    }
    if (
      db.prepare("SELECT issuer FROM instance_config WHERE id=1").get()
        ?.issuer !== issuer ||
      db.prepare("SELECT email FROM members WHERE id='owner'").get()?.email !==
        owner
    )
      throw new Error("生产身份来源或初始负责人和已有数据库不一致");
    db.exec("COMMIT");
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
  mkdirSync(dir, { recursive: true, mode: 0o700 });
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
    if (!fresh && !existsSync(join(dir, "workflow.db")))
      throw new Error("已有生产目录缺少数据库，请检查挂载或恢复备份");
    bootstrap();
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
