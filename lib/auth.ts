import { runtimeMode, productionAuth, productionEmail, validateProduction, dataDir } from "./runtime.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import {
  check,
  Failure,
  resolve,
  resolveMember,
  sessionIdentity,
  tokenIdentity,
  type Identity,
} from "./identity.ts";
import { store } from "./store.ts";
import {
  authEnabled,
  revokeSession as revokeAuthSession,
} from "./betterauth.ts";

// 生产邮箱使用本机 Better Auth 会话。生产环境始终拒绝旧版静态凭据。
export function authMode(): "supabase" | "local" {
  if (runtimeMode() === "production") return productionAuth() === "email" ? "local" : "supabase";
  if (runtimeMode() === "demo") return "local";
  return process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY
    ? "supabase"
    : "local";
}

export function clientConfig() {
  if (runtimeMode() === "demo") return { mode: "demo", url: "", anonKey: "" };
  if (runtimeMode() === "production") validateProduction();
  if (productionEmail()) return { mode: "email", url: "", anonKey: "" };
  return {
    mode: authMode(),
    url: (process.env.SUPABASE_URL ?? "").replace(/\/$/, ""),
    anonKey: process.env.SUPABASE_ANON_KEY ?? "",
  };
}

type Claims = {
  sub?: string;
  email?: string;
  exp?: number;
  iss?: string;
  jti?: string;
  role?: string;
  aud?: string;
  app_metadata?: { provider?: string };
};

function decodePayload(token: string): Claims {
  const part = token.split(".")[1];
  if (!part) throw new Error("缺少载荷");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Claims;
}

function invalid(message = "登录会话无效，请重新登录"): Failure {
  return new Failure(401, message);
}

// 验证 Supabase 访问令牌：HS256 签名、过期时间与签发方。
function verifyAccess(token: string): Claims {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret)
    throw new Failure(
      500,
      "Supabase 配置缺少 SUPABASE_JWT_SECRET，无法验证会话",
    );
  const parts = token.split(".");
  if (parts.length !== 3) throw invalid();
  try {
    const head = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8"),
    ) as { alg?: string };
    if (head.alg !== "HS256") throw invalid();
    const expected = createHmac("sha256", secret)
      .update(`${parts[0]}.${parts[1]}`)
      .digest();
    const given = Buffer.from(parts[2], "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      throw invalid();
    const claims = decodePayload(token);
    if (!claims.sub) throw invalid();
    if (
      runtimeMode() === "production" &&
      (claims.role !== "authenticated" ||
        claims.aud !== "authenticated" ||
        claims.app_metadata?.provider !== "google" ||
        !claims.email)
    )
      throw invalid();
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now())
      throw invalid("登录已过期，请重新登录");
    const issuer = `${clientConfig().url}/auth/v1`;
    if (claims.iss !== issuer) throw invalid();
    return claims;
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw invalid();
  }
}

// 退出后的会话立即失效：按 jti（无 jti 时按令牌摘要）记录撤销名单，随过期自动清理。
function sessionKey(token: string, claims: Claims) {
  return claims.jti || createHash("sha256").update(token).digest("hex");
}

function revoked(token: string, claims: Claims): boolean {
  const db = store();
  try {
    db.prepare("DELETE FROM revoked_sessions WHERE exp<?").run(
      Math.floor(Date.now() / 1000),
    );
    return !!db
      .prepare("SELECT jti FROM revoked_sessions WHERE jti=?")
      .get(sessionKey(token, claims));
  } finally {
    db.close();
  }
}

export function revokeSession(token: string) {
  let claims: Claims;
  try {
    claims = decodePayload(token);
  } catch {
    return false;
  }
  const db = store();
  try {
    db.prepare(
      "INSERT OR REPLACE INTO revoked_sessions(jti,exp) VALUES(?,?)",
    ).run(
      sessionKey(token, claims),
      typeof claims.exp === "number"
        ? claims.exp
        : Math.floor(Date.now() / 1000) + 3600,
    );
    return true;
  } finally {
    db.close();
  }
}

// 服务端从已验证会话取人：Supabase 模式验签并映射组织成员，演示模式沿用本地凭据。
// Bearer 先按摘要匹配个人令牌（每次调用重查成员角色与状态），未命中回落会话或成员凭据。
// XT-107：邮箱登录后工作台只带 HttpOnly 会话 Cookie，不带 Bearer。此时 token 为空、
// sessionToken 是 Cookie 值，查 session→user→members 映射回身份，与静态令牌等价。
export function authenticate(token: string, sessionToken?: string): Identity {
  if (token) {
    const viaToken = tokenIdentity(token);
    if (viaToken) return viaToken;
  }
  // 无 Bearer（或 Bearer 非个人令牌）时，尝试会话 Cookie：邮箱登录态
  if (sessionToken && (!token || !productionEmail())) {
    const viaSession = sessionIdentity(sessionToken);
    if (viaSession) return viaSession;
  }
  if (!token) throw new Failure(401, "缺少身份凭据，请先登录");
  if (authMode() !== "supabase") return resolve(token);
  const claims = verifyAccess(token);
  if (revoked(token, claims)) throw new Failure(401, "会话已退出，请重新登录");
  return resolveMember(claims.email ?? "");
}

// 组织管理接口放宽：Supabase 模式下已验证但未加入组织的用户可建组织、接受邀请。
export function authenticateAny(token: string): {
  identity: Identity | null;
  email: string | null;
} {
  if (authMode() !== "supabase")
    return { identity: resolve(token), email: null };
  const claims = verifyAccess(token);
  if (revoked(token, claims)) throw new Failure(401, "会话已退出，请重新登录");
  const email = (claims.email ?? "").trim().toLowerCase();
  try {
    return { identity: resolveMember(email), email: email || null };
  } catch (error) {
    if (error instanceof Failure && error.status === 403)
      return { identity: null, email: email || null };
    throw error;
  }
}

export async function handleAuth(
  path: string[],
  req: Request,
  // XT-107：会话 Cookie 值。邮箱登录态退出时要按它撤销会话，静态令牌态为空。
  sessionToken = "",
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (
    runtimeMode() === "demo" &&
    req.method === "POST" &&
    path.length === 2 &&
    path[1] === "demo"
  ) {
    check(req.headers.get("x-xteam-demo") === "1", 403, "仅限本机演示");
    const { role } = z
      .object({ role: z.enum(["tl", "lin", "chen", "review"]) })
      .strict()
      .parse(await req.json());
    const keys = JSON.parse(readFileSync(join(dataDir(), "keys.json"), "utf8"));
    return Response.json({ token: keys[role] }, { headers });
  }
  if (path.length === 2 && path[1] === "config" && req.method === "GET")
    return Response.json(clientConfig(), { headers });
  if (path.length === 2 && path[1] === "logout" && req.method === "POST") {
    const token =
      req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] || "";
    if (authMode() === "supabase" && token) {
      if (runtimeMode() === "production") verifyAccess(token);
      revokeSession(token);
    }
    // 邮箱登录态：撤销 Better Auth 会话（按会话 token），让旧 Cookie 立即失效。
    // 必须 await，否则响应先返回、会话还没删，旧 Cookie 仍可访问。
    if (sessionToken && authEnabled()) await revokeAuthSession(sessionToken);
    return Response.json({ ok: true }, { headers });
  }
  throw new Failure(404, "接口不存在");
}

const tokenIssue = z
  .object({
    purpose: z.string().trim().min(1).max(64).optional(),
    expires_in: z.number().int().min(60).max(2592000).optional(),
  })
  .strict();
const tokenRevoke = z.object({ id: z.string().trim().min(1).max(64) }).strict();

// 已登录成员（Supabase 会话、成员凭据或有效个人令牌）签发个人令牌：
// 明文只在签发响应出现一次，库中只存 SHA-256 摘要；列表与日志只含前缀掩码与元数据。
export function handleTokens(
  path: string[],
  method: string,
  token: string,
  body: unknown,
  // XT-107：会话 Cookie。邮箱登录态用 Bearer 为空、靠 Cookie 鉴权，
  // 也能在此申领个人 API Key 交给 Agent。
  sessionToken = "",
) {
  const me = authenticate(token, sessionToken);
  const db = store();
  try {
    if (method === "GET" && path.length === 1) {
      const tokens = db
        .prepare(
          "SELECT id,org,purpose,prefix,issued,expires,revoked FROM personal_tokens WHERE member=? ORDER BY issued DESC",
        )
        .all(me.id);
      return { ok: true, tokens };
    }
    if (method === "POST" && path.length === 1) {
      const input = tokenIssue.parse(body ?? {});
      const purpose = input.purpose ?? "cli";
      const id = randomBytes(12).toString("hex");
      const plaintext = `xt_${randomBytes(24).toString("hex")}`;
      const now = Math.floor(Date.now() / 1000);
      const expires = now + (input.expires_in ?? 30 * 24 * 3600);
      const prefix = plaintext.slice(0, 9);
      db.prepare(
        "INSERT INTO personal_tokens(id,member,org,hash,purpose,prefix,issued,expires) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        id,
        me.id,
        me.org,
        tokenHash(plaintext),
        purpose,
        prefix,
        now,
        expires,
      );
      return {
        ok: true,
        id,
        token: plaintext,
        purpose,
        org: me.org,
        prefix,
        expires,
      };
    }
    if (method === "POST" && path.length === 2 && path[1] === "revoke") {
      const input = tokenRevoke.parse(body);
      const row = db
        .prepare("SELECT member FROM personal_tokens WHERE id=?")
        .get(input.id) as { member: string } | undefined;
      check(row && row.member === me.id, 404, "令牌不存在");
      db.prepare("UPDATE personal_tokens SET revoked=1 WHERE id=?").run(
        input.id,
      );
      return { ok: true, id: input.id };
    }
    throw new Failure(404, "接口不存在");
  } finally {
    db.close();
  }
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
