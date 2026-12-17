import { NextResponse } from "next/server";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Xteam Skill 打包下载（公开端点，免登录）。请求时现场把 skills/xteam 打成
// tar.gz，保留 xteam/ 前缀——安装脚本用 --strip-components=1 解开一层。
// Skill 内容是纯标准库 Python（scripts/team.py）与 Markdown（SKILL.md、
// references/），无构建步骤，直接从源码目录打包即与服务器同版本。
export function GET() {
  const here = dirname(fileURLToPath(import.meta.url));
  // 仓库根 = app/skill/xteam.tar.gz 的上三级（→ app/skill → app → 仓库根）
  const repoRoot = resolve(here, "../../..");
  let data: Buffer;
  try {
    data = execFileSync("tar", ["-czf", "-", "xteam"], {
      cwd: resolve(repoRoot, "skills"),
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    console.error("打包 Xteam Skill 失败", error);
    return new NextResponse("打包失败，请稍后重试", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": 'attachment; filename="xteam.tar.gz"',
      "Cache-Control": "no-store",
    },
  });
}
