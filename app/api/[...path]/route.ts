import {
  runtimeMode,
  productionEmail,
  validateStorage,
  validateProduction,
} from "../../../lib/runtime";
import { dispatch, failure } from "../../../lib/workflow";
import { dispatch as orgDispatch } from "../../../lib/org";
import { sessionOf } from "../../../lib/betterauth";
import { handleAuth, handleTokens } from "../../../lib/auth";
import { admissionDispatch } from "../../../lib/admission";
import { flushAutoNotifications } from "../../../lib/notify";
import { getChannelPlugin } from "../../../lib/channels/registry";
import { channelActionBridge } from "../../../lib/channels/bridge";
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
  try {
    const mode = runtimeMode();
    const email = productionEmail();
    const cookies = req.headers.get("cookie") ?? "";
    const cookie = email
      ? cookies.match(
          /(?:^|;\s*)__Secure-better-auth\.session_token=([^;]+)/,
        )?.[1]
      : cookies.match(/(?:^|;\s*)better-auth\.session_token=([^;]+)/)?.[1];
    const sessionToken =
      email && cookie
        ? ((await sessionOf(cookie))?.token ?? "")
        : (cookie ?? "");
    if (mode !== "local") {
      validateStorage();
      if (mode === "production") validateProduction();
      if (email && (path[0] === "outbox" || path[0] === "invitations"))
        return Response.json({ error: "请使用邮箱邀请" }, { status: 404 });
      if (
        !email &&
        [
          "register",
          "requests",
          "decide",
          "invite",
          "forgot-password",
          "set-password",
          "outbox",
        ].includes(path[0])
      )
        return Response.json(
          { error: "当前模式未开放此入口" },
          { status: 404 },
        );
      if (mode === "demo") {
        const host = req.headers.get("host") ?? "";
        if (
          !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
          (req.headers.has("origin") &&
            req.headers.get("origin") !== "http://" + host)
        )
          return Response.json({ error: "演示服务仅限本机" }, { status: 403 });
        if (path[0] === "channels" && req.method !== "GET")
          return Response.json(
            { error: "演示模式不连接外部渠道" },
            { status: 403 },
          );
      }
    }
    if (path[0] === "auth") return await handleAuth(path, req, sessionToken);
    // 可插拔外部通知渠道交互 Webhook：/api/channels/{name}/webhook（平台无关转发）
    if (path[0] === "channels" && path.length === 3 && path[2] === "webhook") {
      const plugin = getChannelPlugin(path[1]);
      if (!plugin?.handleWebhook)
        return Response.json({ error: "渠道 Webhook 不存在" }, { status: 404 });
      const res = await plugin.handleWebhook(req, channelActionBridge);
      setImmediate(() => {
        void flushAutoNotifications().catch((err) => {
          console.error("[xteam:notify]", err);
        });
      });
      return res;
    }
    if (
      path[0] === "register" ||
      path[0] === "requests" ||
      path[0] === "decide" ||
      path[0] === "invite" ||
      path[0] === "forgot-password" ||
      path[0] === "set-password" ||
      path[0] === "outbox"
    )
      return Response.json(
        await admissionDispatch(
          path,
          req.method,
          token,
          await req.json().catch(() => null),
          sessionToken,
        ),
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
    // 写操作成功后异步触发真实外发渠道（email / webhook）自动投递，
    // 不阻塞当前请求响应，失败落库 failed 供通知台账重试
    if (
      (req.method === "POST" || req.method === "DELETE") &&
      path.join("/") !== "batches/preview"
    ) {
      setImmediate(() => {
        void flushAutoNotifications().catch((err) => {
          console.error("[xteam:notify]", err);
        });
      });
    }
    return result instanceof Response
      ? result
      : Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error);
  }
}
export { handle as GET, handle as POST, handle as DELETE };
