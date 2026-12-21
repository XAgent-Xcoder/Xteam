# Xteam 开发入口

接手时先读 [README](README.md) 确认运行条件，再查 [待办](docs/TODO.md) 和 [已验证范围](docs/DONE.md)。用户指定任务时优先进入相应详情。没有指定时先核对 XT-001 的依赖管理现状，不能仅因 pnpm test 能执行就宣布迁移完成。核对后按 [接手目标](docs/TODO.md) 分流。接手 2.0 时先读 [XT-401 的首个协作场景](docs/TASKS.md#xt-401)，从用户意图、Skill 操作到服务端回读说明差距。不要把旧版验收清单当作全部新工作的前置条件。

## 开工与边界

1. 使用 Evoxis 做项目治理。若宿主未发现它，按本文继续。产品内 [Xteam Skill](skills/xteam/SKILL.md) 供团队操作业务，开发本项目不需要把 Evoxis 打包进产品。
2. 核实所在目录、Git 状态和已有差异。若尚无 Git，记录文件基线，初始化工作归 XT-002。保留无关改动，不自动提交或推送。
3. 对照 [业务规则](docs/PRD.md)、[现行契约](docs/ARCHITECTURE.md) 和 [决策记录](docs/adr/README.md)。重要变更写明兼容性、回退、对已有任务的影响。仅在认领时填写真实负责人、版本和下一步。
4. TL 与开发者都可使用 Agent。派发对象始终是人。TL 定义目标和验收，工程方案归开发者。权限和状态校验放在服务端。不要让开发者代替独立审核或 TL。
5. 不读取或提交真实令牌、数据库、原始客户附件。使用隔离测试数据。不得把单机演示服务直接开放到公网。

## 改动与验证

| 改动 | 先读 | 验证 |
|---|---|---|
| 权限与状态 | lib/workflow.ts、tests/workflow.test.mjs | pnpm test，补越权、过期版本、重试反例 |
| Web 或 API | app/page.tsx、app/api/[...path]/route.ts | pnpm build，手测受影响角色和窄屏 |
| 协作协议 | skills/xteam/SKILL.md、scripts/team.py（相对 Skill 目录） | 先构建，确认 3100 空闲，再运行 python3 tests/cli-smoke.py |
| 文档 | 对应任务、接口和命令 | 校验编号、链接、标题锚点，并对照代码复核 |

真实 Agent 联调与 CLI 冒烟分别记录。测试不得覆盖正在运行的开发服务。用户要求跳过测试时注明未运行。

## 交接

[任务详情](docs/TASKS.md) 是执行记录。开发中补充责任人、基线、实际变化、验证证据、未验证项和下一步。验收达标后只将索引行从 TODO 移入 DONE，详情路径和编号保持不变。开发、自动测试、人工验收和发布分别报告。未通过验收的事项仍留在 TODO。旧 01–07 已映射到 XT 编号，不重复派单。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
