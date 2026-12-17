# 已实现和验证

## 0 · 工程准备

- [x] [XT-001](TASKS.md#xt-001) 统一 pnpm · 2026-12-15。pnpm 10.33.2 固定于 packageManager 字段；锁文件导入并保留 74 个依赖版本；副本完成冻结安装、test、build、CLI 冒烟，正式目录复跑 test/build 通过；package-lock.json 移除（备份 /tmp/xteam-xt001-backup）。冷缓存冻结安装未在干净机器复核。
- [x] [XT-002](TASKS.md#xt-002) Git 基线 · 2026-12-15。确认项目及父目录无仓库后在根目录 git init（main 分支）；git check-ignore 验收命中 .local/keys.json、.env.local、node_modules、.next。首次提交 53b4ca3（58 文件，暂存前扫描无密钥，未推送）。
- [x] [XT-003](TASKS.md#xt-003) 开发入口与交接 · 2026-12-15。新会话视角验收接手路径通过；60 条 markdown 链接与锚点全部有效，旧编号映射目标齐全。无文档修复。
- [x] [XT-004](TASKS.md#xt-004) 需求与契约复核 · 2026-12-15。以登录回跳为例走查草稿→派发→返工→验收完成；现有与目标能力、工期/迁移/通知确认点及未定事项清单已记入 TASKS.md XT-004 交接行，另发现 4 处文档矛盾点待 TL 裁决。

## 1 · 团队身份与项目

- [x] [XT-101](TASKS.md#xt-101) 团队身份与数据库 · 2026-12-15。新增 lib/identity.ts 与 lib/store.ts,workflow.ts 保留业务校验并按组织过滤;tests/team.test.mjs 覆盖两组织同名项目互不可读、缺身份配置 401、跨组织操作被拒、删 team.json 回退后旧演示数据保留;pnpm test(2 文件)与 pnpm build 通过。人工浏览器验收与 Supabase 会话接入归 XT-102/103。
- [x] [XT-102](TASKS.md#xt-102) 注册登录与退出 · 2026-12-15。新增 lib/auth.ts(环境变量驱动,HS256 自行验签+撤销名单,按邮箱映射组织成员,未配置回落演示身份);app/page.tsx 接入 supabase-js(回跳保留原地址、INITIAL_SESSION 恢复、退出先撤销服务端会话、换账号整体重置);tests/auth.test.mjs 覆盖会话取人/过期/撤销/未加入组织 403/模式回落;pnpm test(3 文件)与 pnpm build 通过。真实 Supabase 凭据下的 OAuth 回跳与浏览器人工验收待做;仅支持 HS256 legacy secret。
- [x] [XT-103](TASKS.md#xt-103) 组织与权限 · 2026-12-15。成员生命周期落库(organizations/members/memberships/invitations,角色 admin/tl/dev/review 多角色);team.json 首次导入只补缺;已移除成员凭据立即失效;交付人不能 pass/fail/reject/accept 本人任务(workflow.ts:172);tests/org.test.mjs 覆盖过期邀请/移除失效/跨组织被拒/自审被拒;pnpm test(7 文件)与 pnpm build 通过。成员管理前端界面与多组织切换归 XT-106。
- [x] [XT-104](TASKS.md#xt-104) 项目默认负责人 · 2026-12-15。projects 表落库(稳定 ID、组织内唯一、默认负责人,组织 JSON 锚点只补缺迁移);派发按 ID/名称解析库内项目并固化 assignee+projectId 快照;默认人离职返回 400 提示重选不随机换人;TL 可显式覆盖;tests/project.test.mjs 覆盖默认同人/离职被拒/改默认人不重写历史/覆盖;pnpm test(13 用例)、build 与 CLI 冒烟通过。派发表单浏览器验收待做。
- [x] [XT-105](TASKS.md#xt-105) 个人令牌 · 2026-12-15。personal_tokens 表(仅存 SHA-256 摘要);签发一次性明文 xt_ 前缀,列表/日志断言不含明文;认证链 Bearer 先匹配令牌,撤销/过期 401,每次调用重查 membership 角色与状态,移除成员后令牌 403;strict 校验拒绝客户端带 roles;演示凭据回落兼容。tests/token.test.mjs 3 用例;pnpm test(13 用例)与 build 通过。前端签发界面与 team.py tokens 子命令待做。
- [x] [XT-106](TASKS.md#xt-106) 团队看板 · 2026-12-15。app/page.tsx 纯前端聚合改造:TL 视角成员负载与待审项角标、dev 默认本人任务可切换、切换组织整体重置不残留;窄屏延续现有媒体查询;tests/board.test.mjs 覆盖聚合一致性与越权被拒;pnpm test(17 用例)与 build 通过。浏览器人工验收待做。
- [x] [XT-201](TASKS.md#xt-201) 需求版本与附件 · 2026-12-15。requirements/requirement_versions/org_templates/attachments 四表;goal-only 快速入口保留,TL 编辑生成新版本旧版只读,发布事务内冻结版本号进任务快照,后续编辑不影响旧任务引用;附件存 .local/attachments,下载每次重校验(TL 或被派发成员)并防路径逃逸;tests/requirement.test.mjs 覆盖版本不覆盖旧依据/草稿私有/越权下载被拒/模板组织隔离;pnpm test(17 用例)与 build 通过。Web 编辑/模板/附件 UI 接线待做;需求重复派发暂无去重。
- [x] [XT-202](TASKS.md#xt-202) 拆分与批量派发 · 2026-12-15。POST /api/batches(仅 TL):batch_key 幂等(重复请求 200+replayed 返回既有映射不重建),逐项预校验汇总明细,任一无效整批 400 无半批写入,全部有效同一事务建单;每项支持需求版本引用或独立字段,assignee 缺省解析项目默认人;tests/batch.test.mjs 4 用例;pnpm test(21 用例)与 build 通过。Web 批量派发 UI 与 team.py 批次命令(归 XT-207)待做。
- [x] [XT-206](TASKS.md#xt-206) 逐轮交付与验收 · 2026-12-15。submissions 表按轮次记录提交/初审/终审并绑定提交 ID;非最新轮或已处理提交的迟到/重复审核 409;初审 fail 与 TL reject 各 returns+1,打回归零重提须重审;自审三层拒绝(任务层+提交人≠初审人≠终审人);旧任务无 submissions 行为不变;tests/submission.test.mjs 2 用例;pnpm test(23 用例)与 build 通过。详情 UI 逐轮展示与真实 Agent 联调待做。
- [x] [XT-203](TASKS.md#xt-203) 工期申请 · 2026-12-15。schedule_requests 表;assignee 申请(理由+新估时/新截止至少其一),TL 审批/驳回,申请人可撤回;同任务仅一个 pending(重复 409,撤回/驳回后可再申);仅 approve 按审批时最新 spec 写回并 version+1(事件含前后值);未审批/驳回/撤回保留原日期;旧申请再审批 409;days 上限默认 3 为常量,与 PRD"未强制"矛盾留 TL 裁决;tests/schedule.test.mjs 2 用例;pnpm test(25 用例)与 build 通过。申请/审批 Web UI 与真实联调待做。
- [x] [XT-204](TASKS.md#xt-204) 结构化进度 · 2026-12-15。progress_reports 表(done/next/blocked/eta/risk,只追加不改写);note 兼容且至少一项内容;显式拒绝通过 progress 改 days/due/status;view 返回 latest_progress+历史与 progress_updated;"未更新"=无记录或早于 3 天(组织时区留 XT-305 扩展点);解除阻塞=新增空 blocked 记录历史保留;tests/progress.test.mjs 2 用例;pnpm test(27 用例)与 build 通过。看板进度 UI、team.py 结构化参数(归 XT-207)与真实联调待做。
- [x] [XT-205](TASKS.md#xt-205) 技术方案评审 · 2026-12-15。design_reviews 表+org_settings.design_review_days(0–30,默认 0 关闭);N>0 时派发满 N 天的任务 submit 需与快照版本一致的 approved 方案否则 400;方案 reject 只改方案状态不动任务 version/returns(退回仍在开发中,打回数不变);版本变更方案 stale 需重提;TL 不能评审本人方案;派发不新增技术字段;tests/design.test.mjs 3 用例;pnpm test(37 用例)与 build 通过。Web 界面与快照版本变更业务化入口待做。
- [x] [XT-207](TASKS.md#xt-207) 共享 Skill 团队接入 · 2026-12-15。team.py 支持 XTEAM_BASE_URL(缺省本机);明文 http 远程地址发出请求前拒绝(回环豁免,拒绝内嵌凭据地址);显式禁用代理防 Bearer 被截流;写操作超时先 GET 回读输出 unconfirmed:true 退出码 3,不自动重发,批次用同一 batch_key 幂等重放;新增 tokens/requirements/batches 命令;tests/skill-remote.test.mjs 7 例、cli-smoke 与契约回放通过。两设备真实 HTTPS 联调归 XT-306。

## 3 · 自动化与试点

- [x] [XT-301](TASKS.md#xt-301) 需求标准化 · 2026-12-15。lib/generate.ts 规则式 mock 适配器(八类标签提取,只产候选字段,合法性由 Zod 统一校验,绝不猜测;XTEAM_GENERATE_ADAPTER 预留,未实现 501 走手动继续);POST /requirements/standardize 仅 TL,text 或附件(纯文本参与,指令不触发派发),字段级 safeParse 人工与模型共用,非法候选转提问,缺 goal 不建任何行;requirement_sources 表保留原文/来源/提问清单,GET 详情返回 source;标准化不写事件不发通知;tests/standardize.test.mjs 4 例;pnpm test(41 用例)与 build 通过。真实模型适配器与标准化 Web 入口待做。
- [x] [XT-302](TASKS.md#xt-302) 拆解与估时建议 · 2026-12-15。lib/plan.ts 规则式 mock 适配器:验收逐行拆候选(days 默认 1,缺字段只提问),候选带依据(split 来源行/assignee 来源/load 未完成任务数);POST /requirements/{id}/plan 仅 TL,可选 version,建议纯数据返回零落库零事件,服务端不缓存,TL 删改后经既有 publish/batches 才派发;tests/plan.test.mjs 4 例;pnpm test(45 用例)与 build 通过。Web/CLI 入口接线与真实适配器待做。
- [x] [XT-303](TASKS.md#xt-303) 独立 Agent 审核 · 2026-12-15。lib/review.ts 规则式 mock 适配器:按任务快照验收项逐项产出 covered/unverifiable+依据引用+缺口,证据缺失/纯链接/未命中一律 unverifiable 不猜测,XTEAM_REVIEW_ADAPTER 预留 501;POST /tasks/{id}/review-agent 绑定指定提交,仅 TL/独立审核角色可调且交付人 403,非最新轮 409,纯数据返回零落库零事件;tests/review-agent.test.mjs 4 例;pnpm test(49 用例)与 build 通过。真实模型联调与 Web/CLI 入口待做。
- [x] [XT-304](TASKS.md#xt-304) 派发与返工通知 · 2026-12-15。notifications 表(pending/sent/failed/skipped,attempts/last_error);publish 派发与 reject/fail 打回同事务落待发事件;POST /notifications/send 仅 TL:按 event_kind+recipient+channel 去重,发送前重查 membership 跳过已移除成员,失败不回滚已派任务,failed 可重试 attempts 递增;GET /notifications(TL,组织隔离)与 /notifications/inbox 模拟收件箱;payload 仅任务摘要无令牌;lib/notify.ts inbox 恒成功其余渠道模拟失败,真实渠道预留;tests/notify.test.mjs 5 例;pnpm test(54 用例)与 build 通过。真实 IM/邮件渠道与 Web/CLI 接线待做。
- [x] [XT-305](TASKS.md#xt-305) TL 日报 · 2026-12-15。POST /reports/daily 仅 TL:按组织时区(默认 UTC+8)自然日汇总状态变化/阻塞/临期/延期/未更新/待审,无进度标「无记录」不推测,跨午夜 UTC+8/UTC-5 双侧临界秒测试;报告纯数据实时计算不缓存,send:true 经 notifications 落 daily_report pending,幂等键 report:{org}:{date}:{recipient} 去重重跑不重复发送;可见范围按 task_orgs 组织隔离;tests/report.test.mjs 4 例;pnpm test(58 用例)与 build 通过。Web/CLI 入口、时区配置化与真实联调待做。
- [x] 第七轮 · 邮件渠道统一与 TL 角色包含 · 2026-12-17。Resend 统一发信:lib/notify.ts 新增 email 渠道走 Resend REST(同步 curl,与 webhook 同款零依赖),抽出 resendSend/resendEnabled 供业务通知与 XT-107 准入邮件共用;lib/workflow.ts send 循环按 row.recipient 查 members.email 动态分发,无邮箱成员置 skipped 注明「补全邮箱后重试」,不投兜底地址;lib/mailer.ts sendMail 优先级 Resend→SMTP→模拟收件箱,CID logo 转 data URI。TL⊃dev:validDev 放宽为「dev 或 tl」纯 admin 不可被派发,claim/progress/submit 角色改 [dev,tl],TL 执行开发动作仅能操作本人任务(403),工期/方案同样放宽。登录墙仅邮箱,凭据粘贴退出 UI。申请页死锁修复:admissionDispatch 公开端点(register/forgot/set-password)不再无条件调 authenticate,失效会话 Cookie 不再让匿名申请 401。成员管理台:「成员」弹窗升级为邀请+待审申请审核+改角色+移除,canManage 为 tl 或 admin;requireAdmin 改 requireMemberManager 同时接受 TL。Skill 全局分发:新增公开端点 /skill/install(注入 origin 的 bash 脚本)与 /skill/xteam.tar.gz(请求时打包),一份实体装 ~/.local/share/xteam-skill/xteam,为 Claude Code/Codex/Qoder/OpenCode/Cursor/Gemini CLI/通用目录建符号链接,重跑即升级;connect 弹窗两种安装方式(自己复制命令/把带域名话术交给 AI),顶栏 TL「用 Agent 派发任务」dev「用 Agent 领取任务」。tests/tl-includes-dev.test.mjs(4)+纯 TL 管理成员+invite roles+失效会话容忍(共新增 3 例);pnpm test 114/114、build、CLI 冒烟、无头 Chromium 14 项实测(桌面+窄屏)全过。Resend 真实投递、Skill 端点走 xteam.xcodex.vip 域名实测。真实 Agent 宿主加载后的自然语言联调与 XT-306 三宿主复测待做。详见 [TASKS 第七轮记录](TASKS.md#第七轮--邮件渠道统一与-TL-角色包含2026-12-17)。

## 0.1 本机演示 · 2026-12-14

- [x] Web 看板、派发和详情表单。app/page.tsx、app/style.css。生产构建和 TypeScript 检查通过，首页 HTTP 200。未进行浏览器逐项点击或视觉验收。
- [x] 任务接口、权限、四状态、打回记录、独立审核角色与 TL 确认。lib/workflow.ts、app/api/[...path]/route.ts。pnpm test 的集成用例通过，覆盖非法身份、越权、重复操作、证据缺失、旧初审失效、两次打回和完成后禁止更新。
- [x] 共享 Skill 和 Python 客户端。通过实际本机 HTTP 服务验证 list、get、claim、progress、submit，使用审核接口完成打回与重新验收。示例证据为模拟数据，未验证真实代码或外部 Agent 加载。

## Xteam · TL Agent 接入

- [x] skills/xteam 新增 TL 草稿、派发、任务查询、打回与验收操作。lib/workflow.ts 支持私有草稿、项目默认负责人和防重复派发。
- [x] 任务测试、生产构建和 python3 tests/cli-smoke.py 曾通过。最后一项需要 3100 端口空闲，在隔离目录验证草稿、派发和个人可见性。真实 Agent 自然语言联调待验收。

## 验证范围

历史记录对应单机演示。正式目录的包管理器迁移要按 [XT-001](TASKS.md#xt-001) 单独验收。上一轮仅验证了脚本与接口，真实宿主、多人身份、真实模型和通知仍见 [试点验收](PILOT.md)。后续完成项沿用 TODO 原链接，并附日期、版本和证据。
