import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Xteam Skill 安装脚本（公开端点，免登录）。用法：
//   curl -fsSL https://<host>/skill/install | bash
// 脚本下载 /skill/xteam.tar.gz 后做全局安装：实体只放一份在
// ~/.local/share/xteam-skill/xteam，再为每个已装 harness 建符号链接
// （Claude Code ~/.claude/skills、Codex ~/.codex/skills、通用
// ~/.agents/skills，$XTEAM_SKILL_DIRS 可追加）。一份实体、处处可用，
// 重跑同一命令即升级，所有链接自动指向新版本，永远与服务器同步。
// 服务器在请求时把自己的 origin 注入脚本（从 Host + X-Forwarded-Proto 推断，
// 因为服务挂在 nginx HTTPS 反代后面），所以脚本里的下载地址永远与来源一致。
// 安装命令本身不含令牌：Token 由用户另行申领后经 XTEAM_TOKEN 环境变量提供。
const TEMPLATE = `#!/usr/bin/env bash
set -euo pipefail
origin="__ORIGIN__"
api="$origin/skill/xteam.tar.gz"

command -v curl >/dev/null 2>&1 || { echo "需要 curl" >&2; exit 1; }
command -v tar  >/dev/null 2>&1 || { echo "需要 tar"  >&2; exit 1; }

# 全局实体：所有 harness 共享这一份，升级只动这里
global="$HOME/.local/share/xteam-skill/xteam"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$api" -o "$tmp/xteam.tar.gz"
tar -xzf "$tmp/xteam.tar.gz" -C "$tmp"

rm -rf "$global"
mkdir -p "\$(dirname "$global")"
mv "$tmp/xteam" "$global"
echo "已安装全局 Skill → $global"

# 为每个已装 harness 建符号链接指向全局实体。已装判定：对应的配置目录
# 或命令存在才链接（OpenCode 目录名是单数 skill，其余都是 skills）；
# ~/.agents/skills 为通用约定目录，始终创建。XTEAM_SKILL_DIRS 可追加。
# 已有同名条目但不是软链接的旧拷贝先备份为 xteam.bak，再换软链
links=(
  "$HOME/.claude/skills"      # Claude Code
  "$HOME/.codex/skills"       # Codex CLI
  "$HOME/.qoder/skills"       # Qoder
  "$HOME/.config/opencode/skill" # OpenCode（单数 skill）
  "$HOME/.cursor/skills"      # Cursor
  "$HOME/.gemini/skills"      # Gemini CLI
  "$HOME/.agents/skills"      # 通用约定目录，始终创建
)
extra="\${XTEAM_SKILL_DIRS:-}"
if [ -n "$extra" ]; then IFS=':' read -ra extraDirs <<< "$extra"; links+=("\${extraDirs[@]}"); fi
for base in \${links[@]}; do
  if [ -d "\$(dirname "$base")" ] || [ "$base" = "$HOME/.agents/skills" ]; then
    mkdir -p "$base"
    if [ -e "$base/xteam" ] && [ ! -L "$base/xteam" ]; then
      mv "$base/xteam" "$base/xteam.bak"
      echo "已备份旧拷贝 → $base/xteam.bak"
    fi
    ln -sfn "$global" "$base/xteam"
    echo "已链接 → $base/xteam"
  fi
done

echo ""
echo "下一步：申领你的个人令牌并配置环境变量（令牌只经环境变量，不写进脚本或日志）"
echo "  1) 打开工作台「成员 → 个人令牌」签发，或直接 POST /api/tokens"
echo "  2) export XTEAM_TOKEN=<你的令牌>"
echo "  3) export XTEAM_BASE_URL=$origin"
`;

// 从请求头还原真实 origin：nginx 反代后 Host 是域名，协议在 X-Forwarded-Proto
function originOf(req: Request): string {
  const host = req.headers.get("host") ?? "localhost:3100";
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() ?? "http";
  return `${proto}://${host}`.replace(/\/$/, "");
}

export function GET(req: Request) {
  const body = TEMPLATE.replace("__ORIGIN__", originOf(req));
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/x-shellscript; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
