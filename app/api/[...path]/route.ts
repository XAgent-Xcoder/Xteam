import { dispatch, failure } from "../../../lib/workflow";
import { dispatch as orgDispatch } from "../../../lib/org";
import { handleAuth, handleTokens } from "../../../lib/auth";
import { admissionDispatch } from "../../../lib/admission";
export const runtime = "nodejs";
async function handle(
  req: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const path = (await ctx.params).path;
  const token =
    req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] || "";
  // XT-107：邮箱登录态用 HttpOnly 会话 Cookie（better-auth.session_token），
  // 不带 Bearer。提取它透传给 authenticate，与个人令牌等价。
  const sessionToken =
    req.headers.get("cookie")?.match(/better-auth\.session_token=([^;]+)/)?.[1] ||
    "";
  try {
    if (path[0] === "auth") return await handleAuth(path, req, sessionToken);
    if (path[0] === "register" ||
        path[0] === "requests" ||
        path[0] === "decide" ||
        path[0] === "invite" ||
        path[0] === "forgot-password" ||
        path[0] === "set-password" ||
        path[0] === "outbox")
      return Response.json(
        await admissionDispatch(path, req.method, token, await req.json().catch(() => null), sessionToken),
        { headers: { "Cache-Control": "no-store" } },
      );
    const body =
      req.method === "POST" || req.method === "DELETE"
        ? await req.json().catch(() => null)
        : null;
    if (path[0] === "tokens")
      return Response.json(
        handleTokens(path, req.method, token, body, sessionToken),
        { headers: { "Cache-Control": "no-store" } },
      );
    if (["orgs", "invitations", "members"].includes(path[0]))
      return Response.json(
        orgDispatch(path, req.method, token, body, sessionToken),
        { headers: { "Cache-Control": "no-store" } },
      );
    // 附件下载返回原始文件字节，其余接口统一 JSON
    const result = dispatch(path, req.method, token, body, sessionToken);
    return result instanceof Response
      ? result
      : Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
