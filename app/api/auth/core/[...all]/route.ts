import { toNextJsHandler } from "better-auth/next-js";
import { authEnabled, getAuthAsync } from "../../../../../lib/betterauth";
// XT-107：Better Auth 邮箱登录会话端点，挂在 /api/auth/core/*。
// 比上层 /api/[...path] catch-all 更具体，不拦截现有 /api/auth/config 与 /api/auth/logout。
// 未启用邮箱登录（无 secret）时返回 503，静态令牌模式行为完全不变。
// handler 延迟到首次请求创建：Next 构建会预加载路由模块收集配置，
// 顶层建实例会在无 secret 时抛错（连库、要密钥），延迟创建规避。
// 服务前必须先 await getAuthAsync() 跑建表迁移——否则 user/session/
// account/verification 表不存在，登录直接 SCHEMA_MISMATCH。
export const runtime = "nodejs";
let handlerPromise: Promise<ReturnType<typeof toNextJsHandler>> | null = null;
function getHandler(): Promise<ReturnType<typeof toNextJsHandler>> {
  if (!handlerPromise)
    handlerPromise = getAuthAsync().then(({ auth }) => toNextJsHandler(auth));
  return handlerPromise;
}
const notEnabled = () =>
  Response.json({ error: "邮箱登录未启用" }, { status: 503 });
export async function GET(request: Request) {
  if (!authEnabled()) return notEnabled();
  return (await getHandler()).GET(request);
}
export async function POST(request: Request) {
  if (!authEnabled()) return notEnabled();
  return (await getHandler()).POST(request);
}
export async function PATCH(request: Request) {
  if (!authEnabled()) return notEnabled();
  return (await getHandler()).PATCH(request);
}
export async function PUT(request: Request) {
  if (!authEnabled()) return notEnabled();
  return (await getHandler()).PUT(request);
}
export async function DELETE(request: Request) {
  if (!authEnabled()) return notEnabled();
  return (await getHandler()).DELETE(request);
}
