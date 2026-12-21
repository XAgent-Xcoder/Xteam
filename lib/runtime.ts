import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";

export type RuntimeMode = "demo" | "production" | "local";
export function runtimeMode(): RuntimeMode {
  const mode = process.env.XTEAM_MODE;
  if (mode === "demo" || mode === "production") return mode;
  // 仅源码开发和既有隔离单测保留旧本地模式。绕过启动器的生产构建不可静默降级。
  if ((!mode || mode === "local") && process.env.NODE_ENV !== "production")
    return "local";
  throw new Error("请使用 pnpm start:demo 或 pnpm start:prod 明确选择运行模式");
}

export function dataDir() {
  const mode = runtimeMode();
  if (mode === "demo") return resolve(".local/demo");
  if (mode === "local") return resolve(".local");
  const dir = process.env.XTEAM_DATA_DIR?.trim();
  if (!dir || !isAbsolute(dir))
    throw new Error("生产环境需要绝对路径 XTEAM_DATA_DIR");
  return resolve(dir);
}

export function validateProduction() {
  const env = process.env;
  for (const name of [
    "SUPABASE_URL",
    "SUPABASE_ANON_KEY",
    "SUPABASE_JWT_SECRET",
  ])
    if (env[name] !== env[name]?.trim())
      throw new Error(name + " 不能带有首尾空白");
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_ANON_KEY?.trim();
  const secret = env.SUPABASE_JWT_SECRET?.trim();
  if (
    !url ||
    !/^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(url) ||
    !URL.canParse(url)
  )
    throw new Error("需要 HTTPS 的 SUPABASE_URL");
  let anon = false;
  if (key?.split(".").length === 3) {
    try {
      anon =
        JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString())
          .role === "anon";
    } catch {}
  }
  if (!key || (!anon && !/^sb_publishable_[a-zA-Z0-9_-]{16,}$/.test(key)))
    throw new Error("SUPABASE_ANON_KEY 必须是公开的 anon 或 publishable key");
  if (!secret || secret.length < 32 || secret === key)
    throw new Error("需要独立的 SUPABASE_JWT_SECRET，至少 32 字符");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(env.XTEAM_OWNER_EMAIL?.trim() ?? ""))
    throw new Error("需要首位负责人的 XTEAM_OWNER_EMAIL");
  if (!env.XTEAM_ORG_NAME?.trim() || env.XTEAM_ORG_NAME.trim().length > 120)
    throw new Error("需要 XTEAM_ORG_NAME，最多 120 字");
  if (env.BETTER_AUTH_SECRET || env.XTEAM_EMAIL_AUTH === "1")
    throw new Error("生产模式不能混用本地邮箱认证");
}

export function validateStorage() {
  const mode = runtimeMode();
  if (mode === "local") return;
  const dir = realpathSync(dataDir());
  const root = realpathSync(".");
  if (mode === "production" && (dir === root || dir.startsWith(root + sep)))
    throw new Error("生产目录必须位于项目外");
  if (mode === "demo" && dir !== join(root, ".local", "demo"))
    throw new Error("演示目录不能指向其他位置");
  if (readFileSync(join(dir, ".xteam-mode"), "utf8").trim() !== mode)
    throw new Error("数据目录与当前运行模式不匹配");
  if (
    existsSync(join(dir, "team.json")) ||
    (mode === "production" && existsSync(join(dir, "keys.json")))
  )
    throw new Error("隔离目录不能包含旧团队配置或演示密钥");
}
