import { dispatch, failure } from "../../../lib/workflow";
import { dispatch as orgDispatch } from "../../../lib/org";
import { handleAuth, handleTokens } from "../../../lib/auth";
export const runtime = "nodejs";
async function handle(
  req: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const path = (await ctx.params).path;
  const token =
    req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] || "";
  try {
    if (path[0] === "auth") return handleAuth(path, req);
    const body =
      req.method === "POST" || req.method === "DELETE" ? await req.json().catch(() => null) : null;
    if (path[0] === "tokens")
      return Response.json(handleTokens(path, req.method, token, body), {
        headers: { "Cache-Control": "no-store" },
      });
    if (["orgs", "invitations", "members"].includes(path[0]))
      return Response.json(orgDispatch(path, req.method, token, body), {
        headers: { "Cache-Control": "no-store" },
      });
    // 附件下载返回原始文件字节，其余接口统一 JSON
    const result = dispatch(path, req.method, token, body);
    return result instanceof Response
      ? result
      : Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
