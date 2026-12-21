import {join} from "node:path";
import {dataDir, productionEmail, validateProduction, validateStorage, runtimeMode} from "./runtime.ts";
import { DatabaseSync } from "node:sqlite";
import { betterAuth, type BetterAuthOptions } from "better-auth";

// XT-107：Better Auth 只承担「密码存储、校验、重置、Web 会话」四件事。
// 准入（谁可以注册、谁能被批准）、组织角色、任务权限、审计与个人令牌仍归 Xteam。
//
// 数据库：直接复用项目现有的 node:sqlite DatabaseSync 实例——Better Auth 内置
// NodeSqliteDialect 支持，无需 better-sqlite3 或额外 ORM。为避开现有
// store() 每次请求新建连接的行为，这里按数据库路径缓存一个单例；Better Auth
// 只在需要时才初始化（懒加载），静态令牌路径完全不触碰它。
//
// 关键约束（实测）：
// 1. 关闭公开注册 emailAndPassword.disableSignUp —— 成员只能经 TL 批准开通，
//    公开调用 signUpEmail 一律被拒。
// 2. 服务端开通成员必须 createUser + createAccount(providerId='credential')。
//    只 updatePassword 不写 account 行，登录会「User not found」。
// 3. secret/baseURL 来自环境变量；secret 缺失时明确报错，不生成弱默认值。



type Auth = ReturnType<typeof betterAuth<BetterAuthOptions>>;
let cached: { auth: Auth; db: DatabaseSync } | null = null;
let migrationsRun = false;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || value.length < 32)
    throw new Error(
      `${name} 未配置或过短（至少 32 字符）。邮箱登录需要它签发会话；` +
        `未使用邮箱登录时可不配置。`,
    );
  return value;
}

// 是否需要启用 Better Auth：显式开关或已配置密钥。默认关闭，
// 保证既有演示/静态令牌模式零行为变化（回退语义见 ARCHITECTURE）。
export function authEnabled(): boolean {
  if (runtimeMode() !== "local") return productionEmail();
  return (
    process.env.XTEAM_EMAIL_AUTH === "1" ||
    !!process.env.BETTER_AUTH_SECRET?.trim()
  );
}

// 同步创建/复用 Better Auth 实例与连接，不跑迁移。供路由 handler 顶层调用
// （toNextJsHandler 只需要 auth 实例）。首次创建时才连库，无 secret 时报错。
export function ensureAuth(): Auth {
  if (cached?.auth) return cached.auth;
  if (productionEmail()) { validateProduction(); validateStorage(); }
  const db = new DatabaseSync(join(dataDir(), "workflow.db"));
  db.exec("PRAGMA busy_timeout=3000;");
  const baseURL = process.env.BETTER_AUTH_URL?.trim().replace(/\/$/, "") || "http://localhost:3100";
  // 信任同源 + localhost/127.0.0.1 变体：Better Auth 默认只认 baseURL 的 origin，
  // 用 IP 打开登录页时凭证校验前就被 403「Invalid origin」挡住。本地演示允许
  // localhost 与 127.0.0.1、任意端口，远程仍由部署者显式设 BETTER_AUTH_URL。
  const trustedOrigins = productionEmail() ? [new URL(baseURL).origin] : [
    baseURL,
    "http://localhost:3100",
    "http://127.0.0.1:3100",
    "http://[::1]:3100",
  ];
  const options: BetterAuthOptions = {
    secret: requiredEnv("BETTER_AUTH_SECRET"),
    baseURL,
    basePath: "/api/auth/core",
    trustedOrigins,
    emailAndPassword: {
      enabled: true,
      // 关闭公开注册：成员只能经 TL 批准后由服务端开通
      disableSignUp: true,
    },
    database: db,
  };
  const auth = betterAuth(options);
  cached = { auth, db };
  return auth;
}

// 取（并按需初始化）Better Auth 实例并完成迁移。业务函数用这个 async 入口：
// 与 ensureAuth 共享同一实例和连接，迁移只做一次。
export function getAuthAsync(): Promise<{ auth: Auth; db: DatabaseSync }> {
  if (cached && migrationsRun) return Promise.resolve(cached);
  const auth = ensureAuth();
  return auth.$context.then(async (ctx) => {
    if (!migrationsRun) {
      await ctx.runMigrations();
      migrationsRun = true;
    }
    return cached!;
  });
}

// 仅测试用：重置单例，使每个用例可选择独立数据库
export function _resetAuthForTest() {
  cached?.db.close();
  cached = null;
  migrationsRun = false;
}

// ---------- 高阶操作（TL 批准开通、设密、校验、会话管理） ----------
// 这些函数只封装 Better Auth，不做业务决策（审批谁、分配什么角色仍归 lib/admission）。
// 方法名与返回形状均按 @better-auth/core@1.7.30 的 internalAdapter 实测。

// TL 批准成员后，由服务端为邮箱开通 Better Auth 账号（此时尚无密码，
// 等成员用一次性链接首次设密）。返回 Better Auth 用户 id。
// 重复开通同一邮箱返回既有 id，不产生第二份身份。
export async function provisionUser(args: {
  name: string;
  email: string;
}): Promise<string> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  const existing = await ctx.internalAdapter.findUserByEmail(args.email);
  if (existing) return existing.user.id;
  const user = await ctx.internalAdapter.createUser(
    {
      name: args.name,
      email: args.email,
      emailVerified: false,
    },
    // 服务端由 TL 批准后开通，属于管理员 provisioning，方法标记为 admin
    { method: "admin" },
  );
  return user.id;
}

// 更新 Better Auth 账号的显示名。受邀者首次设密时填的名字用在这里；
// 申请批准后设密的成员已在审批时落名，不需要再改。
export async function updateUserName(args: {
  userId: string;
  name: string;
}): Promise<void> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  await ctx.internalAdapter.updateUser(args.userId, { name: args.name });
}

// 为已开通账号写入/覆写密码。凭据行的 providerId 恒为 'credential'、
// accountId 即 userId——这是 Better Auth 邮箱密码登录的凭据行，
// 只写 user 表密码登录会查不到。
export async function setCredential(args: {
  userId: string;
  password: string;
}): Promise<void> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  const hashed = await ctx.password.hash(args.password);
  const credential = await ctx.internalAdapter.findCredentialAccount(args.userId);
  if (credential) {
    await ctx.internalAdapter.updateAccount(credential.id, { password: hashed });
  } else {
    await ctx.internalAdapter.createAccount({
      userId: args.userId,
      providerId: "credential",
      accountId: args.userId,
      password: hashed,
    });
  }
}

// 校验邮箱 + 密码，返回 Better Auth 用户 id；失败返回 null。不区分邮箱不存在
// 与密码错误，调用方统一返回 401，避免泄露账号是否存在。
export async function verifyCredential(args: {
  email: string;
  password: string;
}): Promise<string | null> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  // 必须带 includeAccounts 才能拿到凭据行，否则 accounts 是空数组
  const found = await ctx.internalAdapter.findUserByEmail(args.email, {
    includeAccounts: true,
  });
  if (!found) return null;
  const credential = found.accounts.find(
    (a) => a.providerId === "credential" && a.password,
  );
  if (!credential) return null;
  const ok = await ctx.password.verify({
    password: args.password,
    hash: credential.password,
  });
  return ok ? found.user.id : null;
}

// 用会话 token 换取会话（Better Auth 公开 API）。Web 登录态识别走这里，
// 命中后由调用方把 user.id 映射回 Xteam member。无效/过期 token 返回 null。
// token 参数是 cookie 里 better-auth.session_token 的值。
export async function sessionOf(sessionToken: string): Promise<{
  token: string;
  userId: string;
  expiresAt: Date;
  user: { id: string; name?: string | null; email?: string | null };
} | null> {
  const { auth } = await getAuthAsync();
  // Better Auth 默认会话 cookie 名；我们不覆盖它
  const res = await auth.api.getSession({
    headers: new Headers({
      cookie: (productionEmail() ? "__Secure-" : "") + "better-auth.session_token=" + sessionToken,
    }),
  });
  if (!res?.session) return null;
  return {
    token: res.session.token,
    userId: res.session.userId,
    expiresAt: res.session.expiresAt,
    user: res.user as { id: string; name?: string | null; email?: string | null },
  };
}

// 撤销单个会话（退出 Web 登录）。Cookie 里的 token 是「原始 token.签名」，
// 库内只存原始 token；取点号之前的部分再删，删不掉会导致旧 Cookie 仍可访问。
export async function revokeSession(cookieToken: string): Promise<void> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  const raw = decodeURIComponent(cookieToken.split(".")[0]);
  await ctx.internalAdapter.deleteSession(raw);
}

// 按用户撤销全部会话（移除成员时让 Web 会话立即失效；个人令牌由 admission 同步撤销）。
export async function revokeAllSessions(userId: string): Promise<number> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  const sessions = await ctx.internalAdapter.listSessions(userId);
  for (const s of sessions) await ctx.internalAdapter.deleteSession(s.token);
  return sessions.length;
}

// 按 Better Auth 用户 id 反查邮箱（用于把会话里的 userId 映射回 Xteam member）。
export async function emailOf(userId: string): Promise<string | null> {
  const { auth } = await getAuthAsync();
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.findUserById(userId);
  return user?.email ?? null;
}