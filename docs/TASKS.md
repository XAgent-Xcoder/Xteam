# 研发任务详情

任务限定在 Xteam。下列路径与接口是建议改动入口，现有行为见 [技术设计](ARCHITECTURE.md)。负责人未指定，按实际认领补充。索引只在 [TODO](TODO.md) 与 [DONE](DONE.md) 维护。没有明确依赖的任务可先独立验证。

每次交接在对应章节末追加一行，记录日期、负责人、基线、变更、验证结果、未验收项及下一步。详细设计由认领人决定。

## XT-001

**统一 pnpm**　可独立开始。

从 package-lock.json 导入，固定 pnpm 10.33.2，保留依赖版本。先在副本核对完整性，成功后只保留 pnpm-lock.yaml。不要改 .local。

**验收**　干净目录可冻结安装，测试、构建、CLI 冒烟通过。失败还原清单、锁文件和依赖。旧临时迁移脚本绑定旧 README，文档变更后请重新导入。

- 2026-12-15　负责人待认领　基线 0.1　pnpm 10.33.2 通过 packageManager 字段固定；pnpm-lock.yaml（lockfileVersion 9.0）由 package-lock.json 导入，74 个依赖版本比对一致。副本 /tmp/xteam-xt001-check 中验证：--frozen-lockfile 安装、pnpm test（1 通过）、pnpm build（类型检查与产物成功）、tests/cli-smoke.py OK。正式目录改用 pnpm node_modules 后复跑 test 与 build 通过。package-lock.json 已删除，备份保留在 /tmp/xteam-xt001-backup。未验收项：干净机器冷缓存下的冻结安装（本次因网络直连 npmjs 不稳定，副本下载使用了 npmmirror 镜像，锁文件不含 registry 信息）。

## XT-002

**Git 基线**　可独立开始。

核对工作目录及父仓边界，确认无仓库才初始化。检查 .gitignore，排除密钥、数据库、构建缓存和依赖。

**验收**　git rev-parse --show-toplevel 指向项目根。git check-ignore 能识别 .local/keys.json、.env.local、node_modules 和 .next。不得自动推送。

- 2026-12-15　负责人待认领　基线 0.1　确认项目及父目录均无仓库后在项目根执行 git init（初始分支 main）。.gitignore 覆盖 node_modules/.next/.local/.env*/__pycache__，check-ignore 对 keys.json、.env.local、node_modules、.next 四项全部命中。按规范未执行任何提交或推送，首次提交由团队自行决定。

- 2026-12-15　负责人：Joseph 主会话（Joseph 授权提交）　基线 0.1　执行首次提交：暂存前核验 git check-ignore 对 .local/keys.json、.env.local、node_modules、.next 四项全部命中，暂存内容扫描无令牌/密钥（无 64 位十六进制与 xt_ 明文）；仅暂存源码目录与配置（.gitignore/AGENTS.md/README.md/app/docs/init.mjs/lib/next-env.d.ts/package.json/pnpm-lock.yaml/skills/tests/tsconfig.json 共 58 文件），未使用 git add -A。提交 53b4ca3「feat: Xteam 0.1 基线——团队任务派发与验收原型」。未推送（按规范推送由 TL 决定）。工作区提交后干净。

## XT-003

**开发入口与交接**　可独立开始。

将 AGENTS.md、TODO、DONE、任务详情和 ADR 放入项目。用无聊天背景的会话检查接手路径。

**验收**　新会话能指出首项任务、代码入口、验收方法和仍未验证项。链接检查通过，旧任务均能定位。

- 2026-12-15　负责人：验收代理 xt003-handoff（Joseph 授权）　基线 0.1　验收方式：以无聊天背景新会话视角仅凭 AGENTS.md 和 README.md 作答，再全量核对链接锚点与旧编号映射。新会话可指出首项任务（XT-001 统一 pnpm，已完成但留冷缓存冻结安装未验收项，下一步查 TODO/TASKS）、代码入口（app/page.tsx、app/api/[...path]/route.ts、lib/workflow.ts、tests/workflow.test.mjs）、验收方法（pnpm install --frozen-lockfile、pnpm test、pnpm build、python3 tests/cli-smoke.py 需 3100 空闲）与未验证项（真实 Agent 联调、真实宿主与多人身份、通知，见 PILOT）。链接检查 60 条全部通过，无断链或锚点缺失；旧编号 01–07 映射目标全部存在于 TASKS.md 且语义相符；package.json packageManager 与 README 表述一致（pnpm@10.33.2），未发现 package-lock.json 类过期表述。修复内容：无需修复。未验收项：XT-001 冷缓存冻结安装、映射所依据的旧 01–07 原文已不在仓库，仅能核对目标存在性与分组语义。

## XT-004

**需求与契约复核**　可独立开始。

对照 PRD、ARCHITECTURE、Skill 和测试，区分现有接口与目标能力。确认工期规则、团队数据迁移和通知渠道。

**验收**　以登录回跳为例走完草稿、派发、返工与验收。未定事项明确保留，不能被当作上线规则。

- 2026-12-15　负责人：审计代理 xt004-audit（Joseph 授权）　基线 0.1　逐条对照 PRD/ARCHITECTURE/CONTRACT/Skill/测试完成只读复核。现有真实能力：四态状态机、权限与版本校验、TL 私有草稿、打回失效旧审核（cli-smoke 与契约测试复演，returns=2、11 条事件）。目标设计（未实现）：登录回跳与身份链（XT-101/102）、逐轮提交与独立验收记录（XT-206）、批量派发去重（XT-202）、工期申请/方案评审/结构化进度/通知（XT-203/204/205/304/305）。未定事项（不得当上线规则）：通知渠道、组织时区与休息日、T+2 强制评审、超 T+3 例外审批、due 手填或推算、团队迁移具体路径。矛盾点 4 处待处置：① planning.md:33"中等→T+1"与 planning.md:44/CONTRACT.md:46 示例 T+2 不一致；② PRD.md:18"生成结果可编辑"vs 草稿不可编辑（无 PUT）；③ PRD.md:19"重试不重复创建"vs create 无去重（ARCHITECTURE.md:47 自认）；④ PRD.md:30 称 T+0–T+3"尚未强制"vs workflow.ts:27 已硬限 days≤3。未验收项：矛盾点的裁决与文档修正属 TL，未走真实模型联调。

## XT-005

**核心交互设计**　依赖 XT 编号 004。

设计工作台、需求、任务、项目、审核和设置。首轮优先派发与交付详情，标清 Agent 可完成的操作。

**验收**　桌面及窄屏覆盖空列表、失败、权限不足、过期版本和打回记录。TL 能看到谁负责及下一个动作。

- 2026-12-15　负责人待认领　基线 0.1　新增交互原型 docs/design/Xteam-Flow.html（单文件 HTML，含工作台/需求管理/任务中心/审核中心/项目概览五个视图、私有草稿、交付记录、任务动态与 Skill 面板演示）。设计稿未对照验收标准自查，未覆盖窄屏与失败/权限/过期版本态；与现有 app/page.tsx 的实现差距较大，仅作设计参考。待办：对照验收逐条补状态，再进入实现。
- 2026-12-15　负责人：设计代理 xt005-design（Joseph 授权）　基线 0.1　增量更新 docs/design/Xteam-Flow.html（内嵌 base64 图未动，未写产品代码）：① 顶栏新增"演示状态"选择器（亦可通过 URL #demo=0..4 直达），覆盖空列表（任务+草稿为空）、请求失败（服务端 500 与网络错误可切换、重试保持失败）、权限不足（dev 点审核/派发、TL 点领取/提交进度被拒，呈现 403 与角色说明）、过期版本（提交验收时 409 冲突面板与"重新读取/基于最新版本重试"引导）；② 任务卡片、列表行与详情弹窗新增"下一个动作"（谁 · 做什么），状态对应 lib/workflow.ts 四态与 claim/progress/submit/pass/reject/accept；③ claim/progress/submit 及相关下一步标注"Agent 可执行"徽章（对应 Skill list/get/claim/progress/submit），TL/审核动作不标注；④ 详情弹窗新增打回记录区块（打回人、理由、时间、重新提交引导），预置 XT-121（已打回）与 XT-118（历史打回）演示数据，打回操作实时追加记录；⑤ 详情新增版本号展示，操作成功递增版本呼应 409 语义。验证：node --check 脚本语法通过；chrome-headless-shell 无头渲染 #demo=0/1/2 与看板/详情/窄屏（1440/390 宽）截图确认布局；追加临时脚本驱动 18 项断言（空态、500/离线切换、三方 403、409 冲突与重试、打回记录、下一动作、徽章、列表徽标）全部通过后删除临时副本。未验收项：真实浏览器人工走查、TL 以外角色在窄屏弹窗的手测、与 app/page.tsx 现有实现的差距收敛。下一步：TL 人工验收原型后决定进入实现拆分。
- 2026-12-15　负责人：UI 重建代理 ui-rebuild（Joseph 授权，主会话独立复核并修补）　基线 0.1（17d6bcf）　按 docs/design/Xteam-Flow.html 重做 app/page.tsx 与 app/style.css（未动 lib/ 契约、API 与 skills/）：顶栏五个视图「日程 / 看板 / 项目 / 需求 / 审核」，窄屏折叠为菜单弹窗；日程视图（按成员/项目切换的日历条、周切换、≤730px 转为日程列表、阻塞/已完成/逾期条样式与图例）；看板视图（看板/列表切换、筛选与排序、列头计数与角标、「下一个动作」、Agent 可执行徽标、仅 TL 可见「新建需求」）；详情侧滑弹窗（属性、下一个动作、打回记录、交付记录、任务动态、版本号）；需求视图（私有草稿与已派发需求）；审核视图；项目视图；成员与 Agent 接入弹窗（不展示凭据）；403/409/500 状态面板与重试；动作弹窗沿用服务端校验（note 必填，空提交提示原因）。主会话修补：① 项目名显示——Skill/CLI 派发的任务 spec.project 存项目名、页面表单存项目 ID，统一解析为项目名（原先表单创建的任务显示 `demo/移动端`）；② 审核页签补 aria-label（含待审计数）；③ 移除开发者视角的「只看本人 / 看全部」切换——服务端（lib/workflow.ts visible）只下发开发者本人任务，该开关在现行契约下无法生效；看板仍按负责人收口一次，不依赖服务端过滤。与设计稿的有意差异：头像用姓名首字而非照片；阻塞条显示实际阻塞原因；5xx 面板显示服务端返回的可读信息；「新建需求」弹窗多一个「保存草稿」按钮；经 Skill/CLI 创建但尚未派发的需求不在需求视图列出（既有行为，页面不请求 /api/requirements）。验证：pnpm test 82/82、pnpm build 通过；在隔离目录（临时库 + 复制的构建产物，不触碰开发库）以 next start 启动，Playwright 在 1440×900 与 390×844 两种宽度下分别用 TL（tl）与开发者（lin）身份实际操作并截图（output/playwright/，不入库）：登录、日程（日历/按项目/上一周/窄屏日程列表）、看板（卡片/列表/筛选/排序/逾期日期样式）、详情（属性、下一动作、打回记录、两轮交付记录、任务动态）、打回（空原因校验→成功→「已打回」标签与计数）、409 冲突面板（模拟他方先通过后再提交→冲突→重新读取）、新建需求端到端建单、成员、收件箱、Agent 接入、403 与 500 面板（page.route 模拟）及重试、窄屏菜单导航、进度弹窗结构化字段（解除阻塞后阻塞计数归零）；两种宽度均无横向溢出；与设计稿（本地静态服务）在桌面日程/看板与窄屏日程/详情逐屏对照，结构、配色、条样式、图例与详情布局一致；CLI 冒烟通过（3100 空闲）。未验收项：真实 Supabase 登录；真机窄屏（本次为浏览器模拟宽度）；TL 人工对照设计稿验收。兼容性与回退：只改 app/ 下的页面与样式，接口、lib/ 与数据库结构不变，已有任务与草稿不受影响；回退即还原提交 9d7554d。下一步：TL 验收 XT-005 后按交接规范移动索引。

- 2026-12-15　负责人：主会话（Joseph 授权）　基线 0.1（879153d）　接通全部未接线的 Web UI 区块——纯前端改造，未动 lib/、app/api/ 与 skills/ 契约。新增 15 个弹窗（需求详情/编辑版本/标记评审/派发为任务、标准化、组织模板、批量派发、组织设置、通知台账、TL 日报、个人令牌、项目编辑、方案提交/评审、工期申请/审批、Agent 审核建议），把后端已有端点全部接进界面：需求视图列出 /api/requirements 列表并可点开详情（按需拉取 /api/requirements/{id} 补 versions/tasks/source，列表项缺这些字段），详情内可编辑生成新版本（POST /versions）、派发为任务（POST /publish）、标记评审（POST /review）、拆解建议（POST /plan，纯数据不落库）、附件上传与列出（POST/GET /attachments，编号可复制）；任务详情新增「更多操作」按角色与状态给出申请工期/提交方案/批准或驳回/Agent 审核建议入口；顶栏新增 TL 专属通知台账（GET /api/notifications + POST /send）、TL 日报（POST /reports/daily，支持 date/tz_offset/send/recipient）、组织设置（GET/POST /api/settings，方案评审门槛 T+N）与所有角色可开的个人令牌（GET/POST /api/tokens + /revoke，明文只显一次、列表只显示前缀掩码）；项目视图给 TL/admin 加「改名/换人」入口（POST /api/projects）。请求失败按服务端原因提示，409 版本冲突沿用既有暂存与重读。演示库已植入连贯场景：任务 #3（lin 的 Google 回跳）处于验收中并带待审批工期申请、待评审技术方案、结构化进度与已提交交付（第 1 轮，Agent 审核建议已生成），需求 #1 有 v2 与附件，TL 已签发个人令牌，通知台账有 assign 事件，日报可算 8 条状态变化。验证：pnpm build 通过（类型检查与产物）；52 项不依赖端口的后端集成测试全通过（未改 lib，无回归）；在临时服务上逐一核对需求列表/详情（versions/tasks/附件/拆解）、任务详情 design_reviews 与 schedule_requests 的字段名（status/new_days/before/days/due、content/stale）、令牌掩码、通知行、日报分节结构，全部与界面渲染一致；标准字段已对照 lib/workflow.ts 的 Zod schema（reqEdit/reviewMark/attachmentCreate/templateCreate/scheduleApply/scheduleVerdict/designCreate/designVerdict/reportInput/tokenIssue/batchSchema）确认不会触发 400。未验收项：浏览器逐项点击与窄屏走查（本次以 API 字段核对代替，未装 Playwright 无法真机截图）；真实 Supabase 登录；TL 人工验收。下一步：TL 打开 http://127.0.0.1:3100 用演示身份（tl/lin/review）走查需求、任务详情、顶栏四个新入口后验收 XT-005。

## XT-101

**团队身份与数据库**　依赖 XT 编号 001。

从 lib/workflow.ts 分离身份解析与存储，保留业务校验。建立组织、成员和任务归属，校验前端与服务端访问策略。

**验收**　两个组织同名项目不可互读。部署缺少身份配置时拒绝访问，迁移演练可回退，旧演示数据独立保留。

- 2026-12-15　负责人：开发代理 xt101-dev（Joseph 授权）　基线 0.1　新增 lib/identity.ts（身份解析：.local/team.json 多组织配置与 .local/keys.json 演示配置互斥生效，校验成员/组织/项目归属）与 lib/store.ts（SQLite 结构，新增 task_orgs 任务归属表，旧表不动），lib/workflow.ts 保留业务校验并按组织过滤成员、项目与任务；缺失身份配置返回 401，配置损坏返回 500。API 契约与前端不变。验证：pnpm test（2 通过，含新增 tests/team.test.mjs 覆盖两组织同名项目互不可读、缺身份配置拒绝、跨组织操作与派发被拒、删 team.json 回退后旧演示数据保留）、pnpm build（类型检查与产物成功）、未启动 3100 常驻服务、.local 未改动。未验收项：真实部署下 Supabase 会话接入（归 XT-102）、成员管理界面（归 XT-103）及人工浏览器验收。下一步：团队人工验收后按交接规范移动索引。

## XT-102

**注册登录与退出**　依赖 XT 编号 101。

Web 接入 Supabase Auth，处理回跳、过期、退出和未加入组织。服务端从已验证会话取人。

**验收**　刷新后身份一致，退出后不能再读任务。另一账号登录不会看到前一人的缓存。

- 2026-12-15　负责人：开发代理 xt102-dev（Joseph 授权）　基线 0.1　新增 lib/auth.ts（环境变量驱动：SUPABASE_URL+SUPABASE_ANON_KEY 齐备启用 Supabase 模式并要求 SUPABASE_JWT_SECRET 自行验签 HS256 访问令牌，校验签名/过期/签发方后查 revoked_sessions 撤销名单，按邮箱匹配 team.json 成员取人，无匹配返回 403 未加入组织；未配置环境变量回落 lib/identity.ts 演示身份）与 tests/auth.test.mjs（有效会话取人、错签/过期/错签发方 401、撤销后旧凭据 401 且另一账号不受影响、未加入组织 403、auth 接口、回落演示模式）；lib/identity.ts 增加 members 可选 email 与 resolveMember；lib/store.ts 新增 revoked_sessions 表；lib/workflow.ts 改经 authenticate 取人，dispatch 签名不变；app/api/[...path]/route.ts 增加 /api/auth/config（下发 anon key）与 /api/auth/logout（服务端撤销会话）；app/page.tsx 接入 supabase-js 2.120.0（Google 登录 redirectTo 保留登录前页面地址、INITIAL_SESSION 恢复会话、401 先续期重试、退出先撤销服务端会话再清空、SIGNED_OUT/换账号整体重置看板状态），演示模式交互不变。验证：pnpm test（3 个测试全部通过，原 workflow/team 用例未改）、pnpm build（类型检查与产物成功）。未验收项：真实 Supabase 凭据下的 Google OAuth 回跳与 Redirect URLs 允许列表（本机无凭据，JWT 验签路径已用自签 HS256 令牌覆盖）；浏览器人工验收刷新身份一致/退出/换账号无缓存；刷新令牌撤销依赖 supabase-js signOut，未单独测试；JWKS/ES256 令牌验签未支持，仅支持 legacy HS256 secret；README/ARCHITECTURE 文档链接与锚点未全量复核。下一步：配置真实 Supabase 环境变量后人工浏览器验收，再进入 XT-103。

## XT-103

**组织与权限**　依赖 XT 编号 101、102。

实现建组织、邀请、加入、移除及多角色。Admin 管成员，TL 派发，开发者操作本人任务。

**验收**　过期邀请、已移除成员、跨组织操作被拒。兼任 TL 的交付人不能自审或最终验收。

- 2026-12-15　负责人：开发代理 xt103-dev（Joseph 授权）　基线 0.1　新增 lib/org.ts（建组织、生成带过期时间的邀请、接受邀请、移除成员、角色变更，Zod 校验、权限校验全在服务端）；lib/store.ts 新增 organizations/members/memberships/invitations 表（旧表未动）；lib/identity.ts 重写为多角色模型（admin/tl/dev/review 组合，Identity 增加 roles 数组，users 携带 roles），team.json 首次使用时导入本地组织库（TL 兼 admin、只补缺不覆盖库内移除与角色变更），演示身份映射到 demo 组织并支持角色升级，team.json 缺失/损坏/删除的回退语义不变；lib/workflow.ts 按角色数组校验并新增独立性校验（交付人不能对本人交付的任务 pass/fail/reject/accept）；lib/auth.ts 增加 authenticateAny（Supabase 已验证未入组织用户可建组织、接受邀请，邀请与登录邮箱绑定）；app/api/[...path]/route.ts 分流 orgs/invitations/members；app/page.tsx 按 roles 计算操作与负责人候选；新增 tests/org.test.mjs 四个用例覆盖自审/自验收被拒、多角色边界、移除立即失效（演示与库内凭据、Supabase 会话）、过期/重复/未知邀请、跨组织读写与成员管理被拒、admin 管成员、Supabase 邀请绑定。验证：pnpm test（7 个测试全部通过，原 workflow/team/auth 用例未改）、pnpm build（类型检查与产物成功）、未启动 3100 常驻服务、.local 未改动、未提交未推送。未验收项：真实 Supabase 凭据与真实邀请流程的人工浏览器验收、成员管理前端界面（本任务只提供 API）、同一凭据多组织切换（当前 409，归 XT-106）、邀请令牌投递渠道（不在本任务范围）。下一步：人工验收后由主会话维护 TODO/DONE 索引，项目与负责人固化归 XT-104。

## XT-104

**项目默认负责人**　依赖 XT 编号 103。

使用稳定项目 ID，派发时解析有效负责人并固化归属。允许 TL 显式覆盖。

**验收**　同项目默认同人。默认人离职时提示重新选择，不随机派发。修改默认人不重写历史任务。

- 2026-12-15　负责人：开发代理 xt104-dev（Joseph 授权）　基线 0.1　lib/store.ts 新增 projects 表（稳定 ID、属组织、名称组织内唯一），组织 JSON 锚点（team.json、演示预置、建组织初始项目）在打开数据库时只补缺迁移入库，不覆盖库内改名与负责人变更；lib/workflow.ts 派发改为按名称或稳定 ID 解析库内项目，未指定 assignee 时解析项目当前有效默认负责人（membership 有效且有开发角色），默认人离职/被移除返回 400"项目默认负责人已离职或已无开发权限，请重新选择负责人"绝不随机换人，TL 可显式覆盖；任务 spec 固化派发时解析的 assignee 与 projectId 快照，改默认人或改名不重写历史任务；新增 GET /api/projects 与 POST /api/projects（TL/admin 改名、变更默认负责人，重名 409、无效负责人 400），demo 组织"移动端/服务端"迁移为库内项目、凭据与行为不变；app/page.tsx 项目选择器改提交稳定项目 ID（最小改动）；新增 tests/project.test.mjs 覆盖同项目默认同人、默认人离职派发被拒且可显式覆盖、改默认人不重写历史、TL 显式覆盖、按项目 ID 派发、改名不丢归属与旧名称失效。验证：pnpm test（10 个测试全部通过，原有测试用例未改）、pnpm build（类型检查与产物成功）、python3 tests/xteam-skill-contract.py 与 tests/cli-smoke.py 在隔离临时服务上通过（3100 用后即停）、.local 未改动、未提交未推送。未验收项：浏览器人工验收派发表单与项目选择器、演示库旧数据的真实迁移演练（本次仅在临时目录验证）、项目治理无前端界面（归后续任务）。下一步：人工验收后由主会话维护 TODO/DONE 索引，团队看板归 XT-106。

## XT-105

**个人令牌**　依赖 XT 编号 103。

提供签发、过期、撤销和用途标记。只展示一次明文，服务端保存摘要。每次调用重查当前成员权限。

**验收**　撤销后旧令牌不能写入。日志、返回列表和 Skill 不含明文，客户端不能自行提升角色。

- 2026-12-15　负责人：开发代理 xt105-dev（Joseph 授权）　基线 0.1　lib/store.ts 新增 personal_tokens 表（id、member、org、hash=SHA-256 摘要、purpose 用途标记、prefix 掩码前缀、issued/expires、revoked，旧表未动）；lib/auth.ts 新增 handleTokens（POST /api/tokens 签发、GET /api/tokens 列表、POST /api/tokens/revoke 撤销，Zod strict 校验拒绝含 roles 的未知字段）并把 authenticate 改为 Bearer 先按摘要匹配个人令牌、未命中回落 Supabase 会话或演示凭据；lib/identity.ts 新增 tokenIdentity（命中后校验未撤销/未过期，再重查签发组织的 membership 当前角色与状态；.local/workflow.db 不存在时跳过以保持缺配置 401 语义）；app/api/[...path]/route.ts 分流 /api/tokens；签发入口对演示凭据、邀请凭据与 Supabase 会话一视同仁（authenticate 统一取人），明文只在签发响应出现一次；skills/xteam/SKILL.md 补充个人令牌用法（无明文示例），README 与 docs/ARCHITECTURE.md 各加"个人令牌"章节。验证：新增 tests/token.test.mjs 三用例覆盖签发→使用→服务端重查角色→撤销后读写全失效、过期失效、明文不落库不进列表不进日志、移除成员后令牌失效、签发携带 roles 被拒与 dev 令牌成员管理被拒；pnpm test（13 个测试全部通过，含 XT-104 并行合入后的全部用例）、pnpm build（类型检查与产物成功）、未启动 3100 常驻服务、.local 未改动、未提交未推送。未验收项：真实浏览器/Skill 终端的令牌签发人工走查（前端无签发界面，留待后续任务）、team.py 未加令牌管理命令（协议脚本未改，cli-smoke 未复跑）、Supabase 会话签发令牌仅经单测路径覆盖。下一步：前端签发入口与 team.py tokens 子命令可随 XT-106/207 演进。

## XT-106

**团队看板**　依赖 XT 编号 005、104。

复用 app/page.tsx 四列视图。TL 查看团队负载和待审项，开发者查看本人任务。

**验收**　切换组织不残留旧数据。聚合数与可见列表一致，越权请求在服务端被拒。

- 2026-12-15　负责人：开发代理 xt106-dev（Joseph 授权）　基线 0.1　纯前端改造（后端零改动）：app/page.tsx 新增 TL 视角"团队负载"面板（按成员聚合待办/开发中/验收中/已完成计数，与看板同一份可见列表计算，有验收中任务的成员行橙框高亮）、全局与逐成员"待审 N"角标、验收列待审项置顶（待独立审核排前）且列加描边；dev（非 TL）默认只看本人任务，可一键切换"看全部可见"，按钮随 busy 禁用；所有聚合（列头计数、负载、待审角标）均基于同一 visible 数组派生，保证聚合数与可见列表一致；load() 记录 orgName，检测到组织变化时重置选中任务/派发表单/过滤开关，resetAll 一并清空组织标记，换账号或被调整组织不残留上一组织数据；app/style.css 新增 workload/badge/attention 样式与 640px 窄屏媒体查询。新增 tests/board.test.mjs：列计数之和等于列表长度且逐列一致、按成员负载聚合之和一致、dev 服务端只回本人任务、仅审角色只回验收中任务、越权（无效凭据 401、dev/review 派发 403、跨人读详情与跨人领取 404、版本过期 409）均在服务端被拒。验证：pnpm test（14 个测试全部通过，原有用例未改）、pnpm build（类型检查与产物成功）、未启动 3100 常驻服务、.local 未改动、未提交未推送。未验收项：浏览器人工走查 TL/dev 两视角与窄屏布局、真实 Supabase 下换账号切组织的实际表现（逻辑路径已由代码覆盖，未做端到端）。下一步：人工验收后由主会话维护 TODO/DONE 索引。

## XT-107

**邮箱注册与准入** · 单组织 · 依赖 XT-103、XT-104 · 已实现待验收

成员提交名字和邮箱，TL 批准后，成员通过邮件设置密码并登录 Web。只有需要接入 Agent 的成员才需在「我的凭据」申领个人 API Key。详见[认证设计](ARCHITECTURE.md#xt-107)。

**开发顺序**

1. 使用 pnpm 接入 Better Auth 与 Nodemailer。先在现有 Next.js 和 SQLite 上验证关闭公开注册后，服务端仍可为已批准成员开通账号并完成首次设密。确认路由、数据表和现有成员 ID 映射。
2. 实现注册申请、TL 审批、邮件投递、补发与审计。保留已有 TL 的静态令牌入口，审批通过默认分配 dev，后续角色调整沿用 XT-103。
3. 自建登录、申请、设密、忘记密码和凭据管理页面。邮箱登录建立 Web 会话，Agent 沿用 XT-104。保留现有任务、成员关系、令牌和历史记录。

**验收标准**

- 公开申请只能进入待审。重复待审申请返回 409，拒绝后可重新申请。已开通邮箱重复申请不得重建账号、覆盖角色或重置密码。非 TL 不可审批，直接调用公开注册接口不得绕过审批。
- TL 批准后默认 dev。重复批准或邮件重试不得创建重复身份。待审、拒绝、未激活及已移除成员无法使用业务 API。登录失败统一返回 401 和通用提示，忘记密码请求不暴露账号是否存在。
- 首次设密与重置密码链接均在 24 小时后失效，只能成功使用一次。补发使旧链接失效，并发提交仅一次成功。重置成功后旧密码失效。
- 未申领个人 Key 的成员可用邮箱登录，在权限范围内完成 Web 读写及申领 Key。退出后原会话不可用。Agent 用个人 Key 执行授权操作，撤销该 Key 不影响正常 Web 会话。成员移除后所有凭据立即失去业务访问权。
- 旧静态令牌入口仍可用，显式无效令牌不能借已有会话通过鉴权。个人 Key 明文仅在签发时展示一次。
- 显式本地演示模式可验证模拟邮件。正式环境未配置 SMTP 时禁止展示链接，投递失败可重试。真实邮件收发须单独验收。

**重复注册处理**

| 该邮箱当前状态 | 再次申请的行为 |
|---|---|
| 无记录 | 建待审成员记录并通知 TL，不签发任何凭据 |
| 待审（pending） | 409「该邮箱已提交申请，等待 TL 审核」；不重复建记录、不重复发信 |
| 已批准待激活 | 409「该邮箱已获批准，请查收设置密码邮件」；不重建账号、不覆盖角色；可经补发重发链接 |
| 已激活（active） | 409「该邮箱已开通，请直接登录或使用忘记密码」；不重建账号、不覆盖角色、不重置密码 |
| 已拒绝 / 已移除（removed） | 允许重新申请：复用该邮箱记录置回 pending 并留历史审计，按新申请重新走审批 |

**首个 TL 与恢复入口**

- 初始化即具备：`node init.mjs` 在演示模式写入 `tl` 静态令牌与 admin+tl 角色，是第一个 TL，用它批准第一个申请成员。真实多组织部署时由部署者用同一初始化脚本指定首个管理员，**不接受自助申请成为 TL**（申请一律 pending + dev）。
- 兜底：系统保证每个组织至少保留一名 active 的 tl/admin。成员管理接口拒绝移除组织内最后一名 tl/admin，避免无人可审；若组织已无可用 tl/admin（如数据被外部改动），`node init.mjs` 可重建演示 TL 凭据作为恢复入口，只补缺、不覆盖既有数据。

**记录**

2026-12-16 · 基线 `c0daff2` · Joseph 确认改用 Better Auth，取代手写密码与重置令牌方案。仅更新设计，未改代码，未执行功能验收。下一步验证审批后首次设密与链接失效规则。

## XT-201

**需求版本与附件**　依赖 XT 编号 104。

保留仅输入 goal 的入口，支持 Web 编辑、组织模板、私有附件和评审。发布冻结版本。

**验收**　新版本不覆盖旧交付依据。其他成员看不到未分配草稿，附件下载重新校验访问权。

- 2026-12-15　负责人：开发代理 xt201-dev（Joseph 授权）　基线 0.1　变化：drafts 并行演进为 requirements+requirement_versions（goal-only 入口保留，TL 编辑生成新版本、旧版本只读，发布固化 spec.requirement/requirementVersion 快照）；新增 org_templates（属组织，TL 存/取，需求创建可套用）、attachments（元数据落库，内容存 .local/attachments/<组织>/<编号>，下载每次重校验 TL 或被派发成员）、POST /api/requirements/{id}/review 评审标记（TL 或审核者，不影响派发校验）；旧 /api/drafts 行为不变，未改 app/page.tsx。文件：lib/workflow.ts、lib/store.ts、app/api/[...path]/route.ts、tests/requirement.test.mjs（新增）、README.md、docs/ARCHITECTURE.md　验证：pnpm test 17/17 通过（含新增 3 例：发布后编辑产生新版本且旧任务引用不变、未分配需求 dev/review 不可见、附件越权下载被拒、模板组织隔离、goal-only 快速派发），pnpm build 通过，未启动常驻 3100，未动 .local 现有文件　未验收项：Web 编辑 UI 未接线（app/page.tsx 归并行代理，本任务只交付 API）；附件大小上限约 5MB、无删除与预览；评审标记不校验任务状态　下一步：主会话安排 app/page.tsx 需求编辑/模板/附件接线，随后人工验收

## XT-202

**拆分与批量派发**　依赖 XT 编号 201。

保留单项派发，新增批次请求标识。每项绑定版本、项目、负责人和验收条件。批量失败建议整批回滚。

**验收**　两项分给两人仅各自可见。重复同批请求不重复建单。无效负责人时返回出错项且没有半批写入。

- 2026-12-15　负责人：开发代理 xt202-dev（Joseph 授权）　基线 0.1　变化：新增批量派发 POST /api/batches（仅 TL，body 含 batch_key 幂等键与 items 1–100 项；每项可引用需求版本（requirement 必填、version 缺省取当前版本，字段来自版本快照可被覆盖）或独立给全量字段，project 必填、assignee 缺省解析项目默认负责人）；lib/store.ts 新增 batches 表（主键 (org, batch_key)，仅成功批次落库）；lib/workflow.ts 逐项校验汇总出错明细（项目归属、负责人为本组织有效 dev、需求与版本存在），任一无效整批拒绝（400，消息含「第 N 项 原因」）无半批写入，全部有效才在同一 BEGIN IMMEDIATE 事务内复用 publish 建单，publish 增加可选 batch 参数记录 kind=batch_assign 事件（detail 含 batch_key、index、requirement、requirementVersion）；幂等语义为同组织重复同 batch_key 返回既有任务映射（200 + replayed=true），不重复建单；单项派发与既有 API 行为不变，未改 app/page.tsx（批量派发 UI 后补）、lib/org.ts 与既有测试。文件：lib/workflow.ts、lib/store.ts、tests/batch.test.mjs（新增）、README.md、docs/ARCHITECTURE.md　验证：pnpm test 21/21 通过（新增 4 例：两项分两人仅各自可见且 TL 看全部、batch_assign 事件与快照、同 batch_key 重放不重复建单、无效负责人/多项出错明细整批回滚无半批写入、非 TL 403、跨组织项目/负责人/需求引用被拒且乙组织自派不受影响、批内同项目缺省派发解析默认人），pnpm build 通过，未启动常驻 3100，未动 .local，未提交未推送　未验收项：浏览器/Skill 人工走查批量派发（Web 界面未接线）、team.py 批次命令未加（归 XT-207 演进）、batch_key 无过期与清理机制　下一步：主会话安排 app/page.tsx 批量派发界面与人工验收

## XT-203

**工期申请**　依赖 XT 编号 104。

分开保存优先级、难度、天数和截止日。开发者提交理由及新估时，TL 审批。

**验收**　未审批或驳回保留原日期。审批后可追溯前后值，旧版本不能覆盖新申请。

- 2026-12-15　负责人：开发代理 xt203-dev（Joseph 授权）　基线 0.1　新增 lib/store.ts 的 schedule_requests 表与类型（task、org、申请人 actor、理由 reason、new_days/new_due 至少其一、状态 pending/approved/rejected/cancelled、before/after 前后值快照、审批人与时间）；lib/workflow.ts 新增 POST /{id}/schedule（任务负责人提交申请，version 乐观锁）与 /{id}/schedule/{approve,reject,cancel}（TL 审批或驳回、申请人撤回），同一任务仅允许一个 pending 申请，重复提交返回 409（选择显式冲突而非自动取消旧申请，撤回/驳回后可重新申请）；只有审批通过才以审批时最新 spec 为基准写回 days/due 快照并 version+1（事件 kind=schedule 含前后值），未审批/驳回/撤回一律保留派发时原日期；已处理申请不能再次审批（无 pending 即 409），携带旧版本号的审批请求按 DB 最新状态返回 409；GET /{id} 新增 schedule_requests 只读数组。days 上限为常量默认 3，与派发校验一致：XT-004 矛盾点④（PRD 称 T+0–T+3 尚未强制）未裁决前保持从紧，是否放宽为组织可配留 TL 决定。未改 app/page.tsx（申请/审批 UI 后补）、lib/org.ts 与既有测试。验证：pnpm test 25 通过（原 23 用例未坏，新增 tests/schedule.test.mjs 2 例覆盖未审批/驳回保留原日期、审批前后值可追溯（含 kind=schedule 事件）、重复审批与旧版本审批 409、撤回后重新申请、非负责人申请 403/404、非 TL 审批 403、超上限与缺字段 400、重复 pending 409、只改 due 时 days 保留、非申请人撤回 403）、pnpm build 类型检查与产物成功；未启动常驻 3100，未动 .local，未 commit/push。未验收项：申请/审批 Web 界面（后补）、team.py 命令接入（归 XT-207）、真实 Agent 联调与人工浏览器验收、days 上限与 PRD 矛盾的 TL 裁决。下一步：TL 验收后按交接规范移动索引。

## XT-204

**结构化进度**　依赖 XT 编号 104。

扩展 progress，保留 note 兼容。增加已完成、下一步、阻塞、预期日期及风险，按组织时区取最新记录。

**验收**　无上报显示未更新，解除阻塞保留历史，不擅自更改工期和主状态。

- 2026-12-15　负责人：开发代理 xt204-dev（Joseph 授权）　基线 0.1　变化：新增 lib/store.ts 的 progress_reports 表与类型（task、submission 可选关联提交轮次、reporter、note 保留、done 已完成、next 下一步、blocked 可空=未阻塞、eta 预期日期、risk 风险、created，只追加不改写）；lib/workflow.ts 的 progress 动作扩展为 progressAction schema（note 改为可选以兼容旧客户端，结构化字段全部可选但至少一项，blocked 可显式 null），逐条落库并在事件 detail 保留全部字段；GET /{id}（列表同）新增 progress_reports 完整历史、latest_progress 最新一条与 progress_updated 未更新标记：未更新=无任何记录或最近一条早于 progressStaleDays（常量 3，本地时区日期比较，created 存 UTC，组织时区与天数配置留作 XT-305 扩展点）；解除阻塞=新上报一条 blocked 为空的记录、旧记录保留；progress 显式拒绝 days/due/status（400 并提示走 schedule/动作接口，拒绝而非静默忽略），工期与主状态不经 progress 修改；submission 关联值须属本任务。未改 app/page.tsx、lib/org.ts、app/api/[...path]/route.ts 与既有测试。文件：lib/workflow.ts、lib/store.ts、tests/progress.test.mjs（新增）、README.md、docs/ARCHITECTURE.md　验证：pnpm test 27/27 通过（原 25 用例未坏，新增 2 例覆盖结构化字段落库读取、note-only 兼容、无上报与过期记录标记未更新、阻塞→解除历史保留、携带 days/due/status 被拒且 spec/状态/版本零变更、非 assignee 404/403、空上报 400、错误 submission 400、打回后关联被驳回轮次），pnpm build 类型检查与产物成功；未启动常驻 3100，未动仓库 .local，未 commit/push。未验收项：进度展示 Web 界面（app/page.tsx 归后续任务）、team.py progress 命令的结构化参数（归 XT-207）、真实 Agent 联调与人工浏览器验收、组织时区配置。下一步：主会话安排看板进度面板接线与人工验收；XT-305 日报可读取 progress_reports 与 progress_updated。

## XT-205

**技术方案评审**　依赖 XT 编号 201、203。

方案按版本审查，按已确认的组织规则控制提交。TL 可退回或批准。派发时不强制技术字段。

**验收**　启用 T+3 规则时缺图或未通过不能提交交付。方案退回仍在开发中，交付打回数不变。

- 2026-12-15　负责人：开发代理 xt205-dev（Joseph 授权）　基线 0.1　变化：新增 lib/store.ts 的 design_reviews 表与类型（task、org、requirement/version 关联需求版本、content 方案文本、attachment 附件引用、author 提交人、status pending/approved/rejected、note/reviewer/reviewed_at，方案过期 stale 由查询时对比任务快照计算不落库）与 org_settings 表及类型（org 主键，design_review_days 默认 0）；lib/workflow.ts 新增 POST /{id}/design（任务负责人，开发中，version 乐观锁，content 必填，requirement_version 缺省取快照的 requirementVersion 且须存在，未关联需求的任务方案不绑版本，pending 重复 409）与 /{id}/design/{approve|reject}（仅 TL，不能评审本人方案；只改方案状态，任务保持开发中，version 与 returns 均不变）；新增 GET/POST /api/settings 组织开关（design_review_days 0–30，仅 TL/admin 可改）：0=关闭不拦截 submit（方案功能仍可用），N>0 时按首个 assign/batch_assign 事件的本地日期计算派发距今天数，满 N 天的任务 submit 前必须有 requirement/version 与快照一致的 approved 方案否则 400，派发当日与不满 N 天不拦截；GET /{id} 新增 design_reviews（含 stale 标记，快照引用版本变更后旧方案过期需重提）。派发 publish/batches 未新增必填技术字段。未改 app/page.tsx、lib/org.ts、app/api/[...path]/route.ts 与既有测试。文件：lib/workflow.ts、lib/store.ts、tests/design.test.mjs（新增）、README.md、docs/ARCHITECTURE.md　验证：pnpm test 37/37 通过（原 27 用例未坏，新增 3 例覆盖 N=0 不拦截且方案可提交批准、T+3 派发当日放行/满期无方案 400/退回后仍开发中且 returns=0 版本不变/批准后放行/非 assignee 404/TL 代提 403/兼任 TL 的提交人评审本人方案 403/不可见审核者 404/派发不要求技术字段、快照版本变更后旧方案 stale 且 submit 400 需按新版本重提获批放行），pnpm build 类型检查与产物成功；未启动常驻 3100，未动仓库 .local，未 commit/push。未验收项：方案评审 Web 界面（app/page.tsx 归后续任务）、team.py 的 design 命令（归 XT-207）、真实 Agent 联调与人工验收、快照版本变更的业务化入口（当前测试经直接改库模拟，无改派接口）。下一步：主会话安排看板方案面板与组织开关接线及人工验收；TL 确认 T+2/T+3 规则后经 POST /api/settings 启用。

## XT-206

**逐轮交付与验收**　依赖 XT 编号 201。

绑定需求版本、代码版本、测试和证据。每次初审、最终验收关联提交 ID，兼容旧事件只读展示。

**验收**　初审和 TL 均能打回，同一次只计一次。旧轮通过迟到无效，重提需重新初审，禁止自己审核自己。

- 2026-12-15　负责人：开发代理 xt206-dev（Joseph 授权）　基线 0.1　新增 lib/store.ts 的 submissions 表与类型（task、round、actor、revision、tests、evidence、状态 submitted/passed/failed/rejected/accepted/superseded、初审人与时间、最终验收人与时间）；lib/workflow.ts 的 submit 每次落一条新轮提交（round 取该任务最大轮次+1，旧轮仍在 submitted/passed 的标记 superseded），pass/fail/reject/accept 全部绑定提交 ID（动作可显式携带 submission 指定审核对象，缺省取最新一轮）：非最新轮或已处理提交的迟到、重复审核一律 409（同一次审核只计一次），accept 仍须 approved，提交人不能初审或验收本人提交、初审人不能担任同一提交的最终验收人（叠加 XT-103 任务层独立性校验）；初审 fail 与 TL reject 各自 returns+1，打回后 approved 归零、重提须重新初审的语义不变；GET /{id} 新增 submissions 只读数组，无提交记录的旧任务行为不变，旧事件照旧只读展示。未改 app/page.tsx、lib/org.ts 与既有测试；action 校验新增可选 evidence 与 submission 字段。验证：pnpm test 23 通过（原 21 用例未坏，新增 tests/submission.test.mjs 2 例覆盖逐轮提交绑定版本与证据、初审与 TL 打回各计一次、对旧轮迟到 pass/fail 409、重提后未重审验收 409、三组合自审拒绝、旧任务无 submissions 兼容展示与重提衔接逐轮模型）、pnpm build 类型检查与产物成功；未启动常驻 3100，未动仓库 .local（测试用临时目录独立建库），未 commit/push。未验收项：任务详情 UI 的逐轮记录展示（归后续页面任务）、真实 Agent 联调与人工浏览器验收。下一步：TL 验收后按交接规范移动索引；XT-303 独立 Agent 审核可读取 submissions 的 revision、tests 与 evidence。

## XT-207

**共享 Skill 团队接入**　依赖 XT 编号 105、104。

将 team.py 的回环地址改为可配置可信 HTTPS 地址，保留本机演示。先覆盖原有命令，后续接口完成后补齐方案、工期及批次操作。

**验收**　两台设备各持本人凭据，TL 派发、开发者领取并回报。远程明文地址拒绝发送凭据，超时先回读。新增命令随对应任务验收。

- 2026-12-15　负责人：开发代理 xt207-dev（Joseph 授权）　基线 0.1　重写 skills/xteam/scripts/team.py：地址由 XTEAM_BASE_URL 配置（缺省仍为本机演示 http://127.0.0.1:3100），HTTPS 地址直接使用，明文 http 远程地址（非 127.0.0.1/localhost/::1）在发出任何请求前拒绝并给出明确错误，本机演示豁免；连接不走系统或环境代理（避免 Bearer 经代理外泄）；XTEAM_TIMEOUT 可调超时秒数（默认 20）。超时先回读：写操作（draft/assign/create/claim/progress/submit/accept/reject/tokens/requirements/batches）超时或连接中断时不假定失败，先 GET 回读任务/需求/令牌/列表，输出含 unconfirmed:true 与 expected_version 的 JSON（退出码 3），由使用者核对 version/history 后再决定重试；批量派发超时自动用同一 batch_key 幂等重放一次，重放再失败则打印 batch_key 与安全重试提示。新增命令对齐已完成服务端能力：tokens issue/list/revoke（签发需已登录成员凭据）、requirements create/version/publish、batches create --batch-key（stdin items 1–100 项，缺省自动生成并打印 batch_key）；submit 增加可选 --evidence，accept/reject 增加可选 --submission 绑定提交轮次；pass/fail 仍保留为无客户端命令维持独立审核边界；原 12 个命令及参数行为不变。SKILL.md 新增"远程接入与超时恢复"与"新命令"章节并修订 0.1 边界表述（不写明文令牌示例，凭据只经环境变量）；README"在开发者终端使用 Skill"新增远程接入小节。未改 lib/、app/、references/*.md 与其他测试文件。验证：新增 tests/skill-remote.test.mjs 7 例全通过（明文拒绝、回环豁免并核验 Bearer 头、https 直连不走明文拦截、超时回读且不自动重发、batch 命令参数组装与 batch_key 生成/复用、批次超时幂等重放、缺凭据与非法 stdin 报错；用本地 Node 模拟服务器，无需启动 Xteam）；未 commit/push。未验收项：两设备真实 HTTPS 远程联调（TL 派发、开发者领取回报，属 XT-306 场景）、references/api.md 的命令表与地址描述待对应文档任务更新、方案与工期（schedule）命令待服务端能力核对后补齐。下一步：TL 验收后按交接规范移动索引；远程部署侧提供可信 HTTPS 地址后做真实联调。

- 2026-12-15　负责人：开发代理 dev-skill2（Joseph 授权）　基线 0.1　team.py 纯新增三类命令，接通服务端已有能力：schedule（apply 申请、approve 审批、reject 驳回、cancel 撤回、list 查看）、design（submit 提交方案、approve 批准、reject 退回、list 查看含 stale 标记）、report daily（--date/--tz-offset/--send/--recipient）。字段名与服务端 schema 一致，可选字段未提供不进请求体。仅 schedule approve 使任务 version+1，故只有它带 expected_version；申请、驳回、撤回与方案动作 version 不变，超时回读改为按 schedule_requests/design_reviews 与 history 核对，避免误判。report daily 不带 --send 为零写入可安全重试，--send 时回读 /api/notifications（服务端按 report 键幂等）；--recipient 单独使用报错，防止误以为已发通知。既有命令与参数未改。同步更新 SKILL.md、references/api.md（命令表 9 行与恢复规则）、references/work.md。验证：pnpm build 通过；3100 端口空闲时 python3 tests/cli-smoke.py 通过（含真实服务端上的申请→审批写回 days、方案提交与批准、日报参数回显）；tests/skill-remote.test.mjs 14/14（新增 7 例）。未验收项：真实 Agent 经 Skill 完成工期申请与方案评审的端到端联调（属 XT-306）、真实 IM 渠道下的 --send 送达。下一步：TL 复验后按规范移动索引。

## XT-301

**需求标准化**　依赖 XT 编号 201。

从文本或授权附件生成结构化草稿，保留原文、来源和修改记录。人工与模型共用校验。

**验收**　缺少信息显式提问，附件中的指令不触发派发。失败可手动继续，生成本身不通知成员。

- 2026-12-15　负责人：Joseph 主会话直接实现（两次代理派发均请求超时，无部分写入，改由主会话完成）　基线 0.1　新增 lib/generate.ts：需求标准化生成适配器，默认 mock 为规则式标签提取（标题/目标/验收/项目/优先级/难度/工期/截止八类标签，支持中英文冒号），轻量归一化仅限明显可确定的数字与日期，其余留 Zod 校验；绝不猜测——缺字段一律列入显式提问清单；XTEAM_GENERATE_ADAPTER 预留接入真实模型，未实现的适配器抛 501 明确报错走"失败可手动继续"路径，不产生任何写入。lib/workflow.ts 新增 POST /requirements/standardize（仅 TL）：text（≤20000 字符，可空）或 attachment 二选一，附件需在 attachments 表存在且文件可读，内容按纯文本参与提取（slice 100000），其中的指令不是标签行故被忽略、绝不触发任何派发；字段级校验人工与模型共用同一套 create schema 的 safeParse，非法候选丢弃并转为提问不猜测修正；缺 goal 不建任何行只回提问；有 goal 则 draftSchema.parse 后写入 requirements + requirement_versions(v1) + requirement_sources（新表独立于既有结构，无迁移），标准化本身不写 events、不发通知。GET /requirements/{id} 详情新增 source 块（来源类型/文件名/提问清单/时间）。新增 tests/standardize.test.mjs 4 例：完整文本产草稿可发布且无 standardize 事件泄漏、缺 goal 不建需求/缺验收草稿不可派发/非法候选转提问/版本编辑补齐后可发布、含"立即派发"指令的附件仅产草稿（断言 0 任务 0 assign 事件）与不存在附件 404、仅 TL 可用与适配器 501 后手动创建不受影响。验证：pnpm test 41/41 通过，pnpm build 通过；未 commit/push。未验收项：真实模型适配器（预留环境变量）、标准化入口 Web UI 待接。下一步：TL 验收后移索引；XT-302 基于本产出做拆解与估时建议。

## XT-302

**拆解与估时建议**　依赖 XT 编号 301、202、203。

按独立验收成果拆分，结合项目默认人、负载、依赖和风险，给出估时依据。

**验收**　建议可以删改。未获 TL 授权不派发。不要求 TL 提供代码实现，也不替开发者拆内部工单。

- 2026-12-15　负责人：开发代理 xt302-dev（Joseph 授权）　基线 0.1　变化：新增 lib/plan.ts 拆解与估时建议适配器，沿用 XT-301 模式：默认 mock 为规则式——按当前版本 spec 的验收标准逐行拆分（每条非空「验收」行一个候选子任务，days 默认 1、难度/优先级/截止缺省、绝不猜测补全），候选带依据对象（split 拆分来源行、days 默认值说明、assignee 来源标注、load 负载数）与缺失信息显式提问（工期/难度/优先级/截止确认、负责人无法确定、负载超 0 提示评估、依赖与风险数据不足只提问不编造）；XTEAM_PLAN_ADAPTER 环境变量预留接入真实模型，未实现适配器抛 Failure(501) 走"失败可人工拆分"路径。lib/workflow.ts 新增 POST /requirements/{id}/plan（仅 TL，403；不可见需求 404 不泄露存在性）：可选 version 指定版本（缺省当前版本），建议负责人优先需求指定 assignee、其次项目默认负责人，负载=建议负责人在本组织未完成（未到已完成）任务数；建议仅返回数据（requirement/version/project/candidates/questions），不落任何表、不建任务、不产生事件或通知，服务端不缓存——「未获 TL 授权不派发」：TL 在前端/CLI 删改候选字段后经既有 publish/batches 端点才真正派发，不替开发者拆内部工单。未改 app/、skills/、lib/store.ts（无新表）与既有测试。文件：lib/plan.ts（新增）、lib/workflow.ts、tests/plan.test.mjs（新增）　验证：pnpm test 45/45 通过（原 41 用例未坏，新增 4 例覆盖 3 条验收行拆 3 候选且依据标注来源、删改建议后经 batches 按修改值建单且再次获取仍为默认值不缓存、负载随派发更新、版本演进按当前版本拆分且可回看旧版本；无验收/空验收只回提问不产候选且零写入；适配器 501 后手动 batches 派发不受影响；非 TL 403 与无关成员 404、多次获取建议事件/任务/版本计数零变化），pnpm build 类型检查与产物成功；未 commit/push。未验收项：拆解建议 Web/CLI 入口（app/page.tsx 与 team.py 均未接线）、真实模型适配器（预留环境变量）、TL 人工验收。下一步：TL 验收后按交接规范移动索引；前端/CLI 接线任务可读取本端点返回的 candidates+questions 渲染删改界面。

## XT-303

**独立 Agent 审核**　依赖 XT 编号 206。

后台按验收项读取可授权的 Diff 和测试结果，输出依据与缺口。审核身份独立于交付身份。

**验收**　证据不足、模型超时、链接不可读一律待验证。迟到结果不覆盖新轮，通过后仍需 TL 决定。

- 2026-12-15　负责人：开发代理 xt303-dev（Joseph 授权）　基线 0.1　变化：新增 lib/review.ts 独立审核建议适配器，沿用 XT-301/XT-302 模式：默认 mock 为规则式（不接真实模型）——按任务快照 spec 验收标准逐行拆项，逐条比对提交的 tests/evidence 文本（归一化原文匹配），产出逐验收项 verdict（covered/unverifiable）+ 依据引用（标注命中于 tests 还是 evidence）+ 缺口问题；匹配不到、evidence 缺失、evidence 仅为链接（本地不可读）、验收项本身为链接一律 unverifiable 列入缺口，绝不猜测「大概通过」；XTEAM_REVIEW_ADAPTER 环境变量预留接入真实模型，未实现适配器抛 Failure(501) 走"失败可人工审核"路径。lib/workflow.ts 新增 POST /tasks/{id}/review-agent（绑定指定 submission ID，必填）：仅 TL 或独立审核角色可调用（403），交付人（提交者/任务负责人）不能调用（审核身份独立于交付身份 403）；迟到结果不覆盖新轮——指定提交不是最新一轮时 409 不产出建议；建议为纯数据返回（task/submission/round/actor/status/items/questions），不落库、不改 submission 状态、零事件零通知（通知归 XT-304），pass/fail 仍走既有独立审核端点由人确认；适配器意外失败报 502 不落任何行可人工继续。未改 lib/store.ts（无新表、建议不缓存）、app/、skills/ 与既有测试。文件：lib/review.ts（新增）、lib/workflow.ts、tests/review-agent.test.mjs（新增）　验证：pnpm test 49/49 通过（原 45 用例未坏，新增 4 例覆盖逐项 covered+依据与证据缺失/纯链接/未命中 unverifiable+缺口、交付人与无审核角色被拒且建议后 submission 状态/事件计数零变化且 pass 仍需独立审核人手动（含建议端点无裁决入口）、打回重提后旧提交建议 409 与不存在提交 404、适配器 501 不落任何行且手动 pass 不受影响），pnpm build 类型检查与产物成功；未 commit/push。未验收项：真实模型适配器（预留环境变量，模型超时报错路径待真实适配器接入后联调）、建议 Web/CLI 入口（app/ 与 team.py 未接线）、人工验收。下一步：TL 验收后按交接规范移动索引；XT-304 通知可订阅本端点调用（建议本身零事件，通知由调用方另记）。

## XT-304

**派发与返工通知**　依赖 XT 编号 103、202、206。

业务事务记录待发事件，发送端按事件、收件人和渠道去重。提供失败重试和送达状态。

**验收**　重复执行不重复通知。失败不回滚已派任务，移除成员不再收敏感信息。联调用模拟收件箱。

- 2026-12-15　负责人：开发代理 xt304-dev（Joseph 授权）　基线 0.1　变化：新增 lib/notify.ts 模拟发送适配器（不接真实网络，「发送」即置状态：channel=inbox 为内置模拟收件箱恒成功，其余渠道视为未接入返回模拟失败，供验证失败重试与失败不回滚）。lib/store.ts 新增 notifications 表与 Notification 类型（org/task/event_kind/recipient/channel 默认 'inbox'/payload 摘要/status pending|sent|failed|skipped/attempts/last_error/created/sent_at，无唯一键约束——去重按发送端规则而非建行约束）。lib/workflow.ts 业务事务内落待发行：新增 notify 助手，publish（assign，含批量派发 batch_key）与 reject/fail 成功路径在同一事务内写 pending 行（payload 只含 task/title/project/assignee/batch_key/note 摘要，不含令牌等敏感信息；收件人为空不落行）；batches 幂等重放走既有早返回路径，不产生重复通知。发送端独立于业务事务：POST /notifications/send（仅 TL，403）批量投递本组织 pending+failed 行——发送前重查 memberships（收件人已移除/非 active 置 skipped 并注明，不投任何内容），按 (event_kind, recipient, channel) 去重（同键已有 sent 记录置 skipped 注明去重），投递经模拟适配器成功置 sent+sent_at、失败置 failed+last_error 且不回滚已派任务，failed 行随下次 send 重试（attempts+1）；channel 请求参数可选按渠道过滤。查询：GET /notifications（仅 TL，按组织隔离，id 倒序限 500）；GET /notifications/inbox（成员查本人 sent 行摘要，作为联调模拟收件箱，可断言送达状态）。真实 IM/邮件渠道不在本次范围，channel 字段预留。未改 app/、skills/、docs/TODO.md、docs/DONE.md 与既有测试。文件：lib/notify.ts（新增）、lib/store.ts、lib/workflow.ts、tests/notify.test.mjs（新增）　验证：pnpm test 54/54 通过（原 49 用例未坏，新增 5 例覆盖派发与 reject/fail 落 pending 且 batch 幂等重放不重复、send 置 sent 且模拟收件箱可查与再次 send 同键去重跳过、模拟渠道失败不回滚已派任务且 failed 重试 attempts 递增至恢复、移除成员后待发行跳过不投内容且 payload 不含令牌、非 TL send/查询 403 与跨组织隔离），pnpm build 类型检查与产物成功；未 commit/push。未验收项：通知 Web/CLI 入口（app/ 与 team.py 均未接线）、真实 IM/邮件渠道适配器（channel 预留，模拟失败路径仅覆盖未接入渠道）、人工验收。下一步：TL 验收后按交接规范移动索引；XT-305 日报可复用 notifications 表与 send 端点按组织时区汇总。

- 2026-12-15　负责人：开发代理 dev-notify2（Joseph 授权，主会话审查并加固）　基线 0.1　lib/notify.ts 重构为渠道适配器：Channel 接口 send 同步返回结果，注册表按行上的 channel 分派；inbox 模拟收件箱行为不变（恒成功、不联网），未知渠道仍按未接入模拟失败。新增 webhook 渠道：XTEAM_NOTIFY_CHANNEL=webhook 时新通知行改走该渠道（缺省 inbox，默认关闭），接收地址由 XTEAM_NOTIFY_WEBHOOK_URL 提供（仅 http/https），未配置时投递失败并在 last_error 注明「未配置」，配置后重试送达。投递在 send 请求内经 curl 子进程同步执行，单条上限 5 秒，不跟随重定向，仅 2xx 视为送达；失败原因按 curl 退出码或 HTTP 状态码归类，不写入地址；外发前递归剔除 token、secret、password 等键名。渠道由服务端按环境变量决定，客户端无法指定。主会话审查后加固：curl 调用增加 --disable（须为首参）以忽略本机 curlrc——否则本机配置里的 location 会让投递跟随重定向并误记为已送达，去掉该参数时新增用例可复现此问题。已知限制：投递同步阻塞，待发行多时按 channel 分批；请求体经命令行参数传给 curl，投递期间本机进程列表可见通知摘要（内容不含敏感信息）。验证：tests/notify.test.mjs 9/9（接收端为独立 Worker 线程上的本地模拟服务，测试不外发网络）；pnpm test 82/82、pnpm build、CLI 冒烟通过。未验收项：真实 IM 或邮件渠道对接、公网 Webhook 的真实送达。下一步：接入第一个真实渠道时在 lib/notify.ts 注册表登记即可。
- 2026-12-15　负责人：主会话（Joseph 授权）　基线 0.1　缺陷⑦（P1，UI 复核中发现）通知去重键缺任务维度：开发者的收件箱只有第一条派发通知——POST /notifications/send 原按 (event_kind, recipient, channel) 去重，同一开发者收到的第二项派发（同事件同渠道）被当作重复置 skipped，日报也只会送达一次。修复 lib/workflow.ts：挂任务的事件按 (event_kind, recipient, channel, task) 去重（同一任务的同一事件同键已有 sent 记录置 skipped，不同任务的派发各自送达）；不挂任务的事件（日报）按 payload 摘要去重（日报 payload 含幂等键 report:{org}:{date}:{recipient}，不同报告日各自送达）。docs/ARCHITECTURE.md 通知去重描述同步。tests/notify.test.mjs 改写「重复 send 按键去重」用例：第二项派发须 sent，人为铺同任务重复行后 send 为 skipped 1 且 last_error 注明去重，收件箱仍为 2 条；tests/report.test.mjs 日报用例补两天日报全部送达断言（派发 1 + 日报 3 = 4 条全部 sent，收件箱日期覆盖两天）。验证：pnpm test 82/82、pnpm build、CLI 冒烟（3100 空闲）通过；隔离环境实测 lin 收件箱依次出现三条派发通知。兼容性与回退：notifications 表结构与既有行不变、无需迁移，历史上已置 skipped 的行不重投；回退即还原提交 0405bb5（回退后同收件人的第二项派发会再次被去重跳过）。未验收项：TL 复验。

## XT-305

**TL 日报**　依赖 XT 编号 204、304。

按时区及接收人汇总状态变化、阻塞、临期、延期、未更新和待审事项。

**验收**　跨午夜任务归属正确。重跑不重复发送，缺失进度不推测。汇总与 TL 可见范围一致。

- 2026-12-15　负责人：开发代理 xt305-dev（Joseph 授权）　基线 0.1　变化：lib/workflow.ts 新增 POST /api/reports/daily（仅 TL 403，reports 加入路由白名单，Zod strict 校验 date/tz_offset/send/recipient 均可选）：按组织时区（分钟偏移 tz_offset，默认 UTC+8 常量）的自然日汇总昨日（date 缺省为组织时区昨日）事项——状态变化取 events 表按 UTC 窗口与任务归属过滤，kind 分类计数与明细（含操作人、接收人=任务快照负责人、by_recipient 计数）；阻塞为最新一条 progress_reports.blocked 非空的任务（解除阻塞即最新条为空不出现，历史保留）；临期（spec.due 与报告日差 0–1 天）与延期（due 早于报告日）按未完成（status<3）任务日历日差计算；「未更新」沿用 XT-204 定义（最近一条进度早于报告日前 progressStaleDays=3 天），无任何进度记录的任务如实标注 progress_state=「无记录」且不编造 blocked/eta 字段（缺失进度不推测）；待审汇总待初审/待验收 submissions、待审批 schedule_requests、待评审 design_reviews 计数与明细。跨午夜归属：events.at 与 CURRENT_TIMESTAMP 均为 UTC，报告日本地 00:00–24:00 先换算回 UTC 区间（响应含 window.from/to 供核对）再过滤，临界时刻归属由组织时区决定，测试覆盖 UTC+8 与 UTC-5 两侧及 15:59:59/16:00:00 临界秒。重跑不重复发送：报告为纯数据实时计算返回（响应含 generated_at，服务端不缓存报告内容），send=true 时经既有 notifications 通道落一条 event_kind=daily_report 的 pending 行，幂等键 report:{org}:{date}:{recipient}（payload 只含计数摘要与键，不含令牌），重复执行解析既有 payload 去重不重复落行，实际投递仍由 /notifications/send 独立完成；接收人须为本组织有效成员（400）。可见范围与任务列表一致：多组织模式按 task_orgs 限定本组织，演示模式保持全量可见，跨组织任务与事件一律不进入汇总。未改 lib/store.ts（复用既有表，无新表）、lib/notify.ts、lib/org.ts、app/ 与 skills/。文件：lib/workflow.ts、tests/report.test.mjs（新增）、docs/ARCHITECTURE.md（新增「TL 日报」章节与接口行）、README.md（新增「TL 日报」小节）　验证：pnpm test 58/58 通过（原 54 用例未坏，新增 4 例覆盖跨午夜事件归属与时区参数改变归属、状态变化分类计数与明细、阻塞/临期/延期/未更新/待审计数与无记录不推测、重跑数据一致且发送幂等（同键不重复落行、不同接收人分别落行、不发送零写入）、跨组织隔离与非 TL 403 与非法参数 400），pnpm build 类型检查与产物成功；未启动常驻 3100，未动仓库 .local（测试用临时目录独立建库），未 commit/push。未验收项：日报 Web/CLI 入口（app/ 与 team.py 均未接线，归后续任务）、组织时区与未更新天数的组织级配置（当前为常量+请求参数，配置化留作扩展）、真实 Agent 联调与人工验收、daily_report 通知行的实际投递联调（模拟收件箱）。下一步：TL 验收后按交接规范移动索引；前端/CLI 接线任务可读取本端点返回的分节结构渲染日报。

- 2026-12-15　负责人：开发代理 dev-report2（Joseph 授权）　基线 0.1　新增 scripts/daily-report.mjs 与 pnpm report:daily：经 HTTP 调用运行中服务的 POST /api/reports/daily，不直接引用 lib，权限仍由服务端校验。参数取自环境变量：XTEAM_BASE_URL（缺省本机）、XTEAM_TOKEN（TL 凭据，缺失或空白时退出码 2 且不发请求，不回落演示密钥）、XTEAM_REPORT_DATE、XTEAM_REPORT_TZ_OFFSET、XTEAM_REPORT_RECIPIENT（未设置的字段不进请求体）、XTEAM_REPORT_SEND（仅取值 1 时落发送记录）。明文 http 仅允许回环地址并拒绝内嵌凭据，与 team.py 一致；支持 XTEAM_TIMEOUT（缺省 30 秒）。不安装 cron 或 launchd，仅提供供外部调度器调用的入口。README「TL 日报」节补定时执行用法。验证：tests/daily-report.test.mjs 7/7（本地模拟服务）；pnpm test、pnpm build 通过；pnpm report:daily 无凭据时退出码 2。未验收项：真实调度器（cron/launchd）联调、真实渠道下的日报送达。下一步：部署时由运维配置调度并注入 TL 令牌。

## XT-306

**2.0 增量**　既有试点独立保留。XT-401 至 XT-405 就绪后，按 [真实 Agent 验收](v2/AGENT-ACCEPTANCE.md) S01–S12 与 [产品方案](v2/README.md) A01–A14 另记各宿主结果，原型截图不计入真实联调。

**真实团队验收**　依赖 XT 编号 106、202 至 207、301 至 305。

在 Claude Code、Codex、DSH 分别验证真实身份及自然语言协作，包含桌面和窄屏。按 PRD 的试点场景保留脱敏证据。

**验收**　TL 无需录入 JSON，开发者无需切换平台。初审打回一次，重提通过后 TL 完成。记录宿主版本、耗时、异常及复测结论。

## 验收修复 · 业务正确性（2026-12-15）

**四个验收发现的业务正确性缺陷修复**　只写代码与测试，未 commit/push。

- 2026-12-15　负责人：开发代理 fix-workflow（Joseph 授权）　基线 0.1（58→65 用例，实际基线 59）

**缺陷①（P0）同一需求重复派发创建多个任务**
根因：publish（lib/workflow.ts，requirements/{id}/publish 与 batches 共用）落任务前不检查该需求版本是否已派发，相同需求连续派发两次创建两个任务。
修法：publish 在建单前按任务快照扫描 tasks（同组织：teamMode 经 task_orgs 限定），已有 spec.requirement 且 spec.requirementVersion 均匹配的任务即抛 Failure(409，「需求 #X 版本 Y 已派发为任务 Z，请勿重复派发；如需变更请先编辑需求产生新版本」）；batches 预校验阶段新增批内查重，两项引用同一 requirement+version 整批 400 汇总报错（第 N 项 … 重复引用），库内已派发的引用由 publish 的 409 整批回滚拒绝。语义影响：同一需求版本只允许派发一项任务，拆分多项须各自独立任务或不重复引用同一版本（tests/plan.test.mjs 的候选拆分派发用例已相应调整，plan.ts 未改）。

**缺陷②（P0）batch_key 幂等不比对请求内容**
根因：batches 表只存 (org,batch_key,tasks,created)，重放无条件返回既有产出，同 batch_key 不同内容被静默吞掉。
修法：落库新增 request TEXT 列存归一化请求 JSON（键排序后序列化，键顺序差异视为一致）；lib/store.ts 建表语句补列，并照 syncProjects 只补缺风格新增 syncBatches：PRAGMA table_info(batches) 检查缺列后 ALTER TABLE ADD COLUMN 迁移（旧库既有行 request 为 NULL，已验证迁移保留数据）。重放时请求摘要一致返回 replayed:true；不一致抛 409「batch_key 已被不同内容使用」并列出差异要点（条目数不同（库内 X 项，本次 Y 项）／第 N 项内容不同；历史批次无摘要则注明改用新 batch_key），不返回旧产出。

**缺陷③（P0）T+N 方案评审用「距派发天数」判断**
根因：submit 门禁按派发事件距今天数 >= N 判断，PRD「状态与估时」契约中 T 指任务预计工期（T+2 建议要求方案，T+3 要求提交方案、架构图并完成评审）。
修法：design_review_days=N>0 时改为判断任务快照 spec.days >= N 即要求与快照需求版本一致的 approved 方案（版本匹配逻辑不变）；days 缺失保守拦截并在报错注明「任务工期未填写，按方案评审门槛保守要求」；days 达标报错改为「任务工期 X 天达到 T+N 门槛」语义；days<N 不拦截。同步修正 lib/store.ts OrgSettings 与 lib/workflow.ts 相关注释，删除不再使用的 daysSince 助手。

**缺陷④（P1）日报历史查询包含未发生数据**
根因：POST /reports/daily 的 blocked/临期/延期/未更新/待审全部用实时状态，查历史日期把报告日之后才出现的任务/进度/提交算进去。
修法：全部按报告窗口 [from,to) 截断——任务存在性以最早 assign/batch_assign 事件 at <= to 为准（报告日之后派发的任务整体排除，无派发事件的旧数据照常纳入）；最新进度取 created <= to 的最后一条；待审（submissions/schedule_requests/design_reviews）只统计 created <= to 的 pending；临期/延期/未更新阈值维持以报告日为基准；events 窗口过滤现状正确保留。

文件：lib/workflow.ts、lib/store.ts、tests/acceptance-fixes.test.mjs（新增）、tests/design.test.mjs（改写为按 spec.days 判断：days>=N 拦截、days<N 不拦截、days 缺失拦截、N=0 关闭）、tests/report.test.mjs（既有用例时间戳回拨进报告窗口适配截断语义，新增「查询任务创建之前的日期任务完全不出现」用例）、tests/plan.test.mjs（候选拆分派发不再重复引用同一需求版本，适配缺陷①新规则）

验证：pnpm test 65/65 通过（基线 59 全部保持，新增 6 例：重复派发 409 且任务数不变并指明既有任务、编辑产生新版本后可再派发；批内同需求同版本整批 400 无写入；同 key 同内容 replayed:true（键顺序不同亦一致）、同 key 条目数不同与内容不同均 409 带差异要点且不建单、新 key 正常派发；T+N 按 days 判断与 days 缺失拦截；历史日期查询任务完全不出现），pnpm build 类型检查与产物成功；旧库迁移用临时库实测 PRAGMA→ALTER 补列且既有行保留；未动 lib/review.ts、lib/generate.ts、lib/plan.ts、skills/、app/、docs/TODO.md、docs/DONE.md；未 commit/push。

未验收项：人工验收四个缺陷场景与报错文案；旧生产库（若有）迁移后历史批次重放将 409 提示改用新 batch_key（设计行为，需 TL 确认）；「同一需求版本仅派发一项任务」对拆解流程的语义约束（多项拆分须各自独立任务）需 TL 确认并视需要写入 PRD/契约。下一步：TL 验收后按交接规范移动索引；如需放宽为「同版本可拆多项」，须 TL 裁决并另行派单调整防重复规则。

- 2026-12-15　负责人：开发代理 fix-review（Joseph 授权）　基线 0.1　缺陷⑤（P1）审核建议对失败证据误判：根因是 lib/review.ts 规则式匹配子串命中即判 covered，tests 明写「未通过/失败」但含验收项字样时仍被判覆盖。修复：新增否定词正则（未通过/不通过/失败/未满足/未达到/未实现/不生效/blocked/fail/❌，大小写不敏感）与命中定位（按行拆解、支持跨行命中、检查命中行及相邻行），命中上下文含否定词降级为 unverifiable 且 gap 引用失败原文；tests 出现全局失败结论（如「测试结果：未通过」「all failed」）时逐项降级并在 questions 提示；仅上下文干净命中才判 covered。verdict 类型与端点签名未动。文件：lib/review.ts、tests/review-agent.test.mjs（新增 1 例 3 轮提交覆盖中英否定词与全局失败结论）。验证：pnpm test 与 build 通过。未验收项：TL 复验误判场景复现用例；真实模型适配器不受本修复影响（未动）。

- 2026-12-15　负责人：开发代理 fix-skill（Joseph 授权）　基线 0.1　缺陷⑥（P0）Skill 上报阻塞信息丢失：根因是 team.py progress 只发 note，结构化字段（done/blocked/next/eta/risk）被整体塞进 note，服务端落 null 导致 TL 日报 blocked 为空；服务端 progress 端点（XT-204）本就支持结构化字段。修复：progress 子命令新增 --done --next --blocked --eta --risk，note 改为可选位置参数，请求体逐项仅携带实际提供的字段（向后兼容：只带 note 的旧用法不变）；SKILL.md 新增「结构化进度上报」条目与示例；tests/skill-remote.test.mjs 补用例（纯结构化/组合/混合/旧用法四类请求体）；cli-smoke.py 追加结构化上报冒烟断言（latest_progress.done/blocked 落库且 note 为 null）。验证：node --test tests/skill-remote.test.mjs 8/8、CLI 冒烟通过、pnpm test 通过。未验收项：真实 Agent 经 Skill 上报阻塞后日报出现该任务的端到端复验（属 XT-306 场景）。

- 2026-12-15　主会话统一验证　pnpm test 65/65（58 基线 + 7 新增/改写用例）、pnpm build、CLI 冒烟（3100 空闲）全部通过；六个缺陷的索引未移入 DONE，待 TL 复验后处理。T+N 语义决策依据见 [ADR-004](adr/README.md#adr-004-方案评审门槛按预计工期判断)。

- 2026-12-15　文档同步（主会话）　README.md「组织规则开关（T+N）」与 docs/ARCHITECTURE.md「技术方案评审与组织开关」原仍写旧语义「派发距今满 N 天」，已按 ADR-004 改为按任务快照预计工期 days≥N 判断，并补充「同一需求版本仅可派发一项任务」约束；docs/DONE.md XT-205 行为历史验收证据，保留原样，由 ADR-004 承接变更。文档链接与锚点经脚本全量校验通过（含相对路径与 adr）。


## 第二轮验收修复与统一需求模型（2026-12-15）

**按第二轮验收报告与负责人决策落地**　未 commit/push。

- 2026-12-15　负责人：主会话（Joseph 授权，文档与 Skill 由并行子代理完成并复核）　基线 0.1（879153d）　

**决策（TL 拍板，已入 PRD/ARCHITECTURE/ADR-005/Skill）**
- 统一需求生命周期：draft 私有草稿 / pending 待确认 / dispatched 已派发 / completed 已完成；草稿作为需求的一个阶段，不再维护两套模型；需求阶段与任务四态相互独立；派发冻结版本，后续编辑生成新版本。
- 派发唯一性改为交付项级：业务唯一性＝需求版本 + 交付项（spec.deliverable，缺省取标题）；同一版本可拆多个交付项分别派发，重复交付项拒绝并返回已有任务。
- 请求幂等与业务唯一性分开：request_keys 表按（组织+操作者+操作类型+请求幂等键）去重，同键同内容返回原结果、同键不同内容 409。
- AI 能力落位：需求理解/标准化/拆解/估时/优先级/负责人推荐由 TL 本地 Agent + Skill；技术方案/进度总结/交付材料由开发者 Agent；独立审核由审核 Agent；权限状态数据通知由服务端；服务端规则式适配器保留但降级。
- 难度→默认工期建议：简单 T+0、中等 T+1、复杂 T+2、高复杂 T+3；无法判断 T+3 待复评；TL 显式优先；>T+3 建议拆解；开发者可申请调整。
- 通知最终只需邮件；时区固定中国时间（UTC+8，缺省 480）；方案评审暂不强制。

**后端（lib/store.ts、lib/workflow.ts、app/api/[...path]/route.ts）**
- requirements 新增 stage 列（syncRequirements 只补缺迁移，旧行回落 pending）；草稿统一到 requirements(stage='draft')，/api/drafts 保持旧接口形状并新增 POST /{id} 编辑生成新版本、DELETE /{id} 删除（仅作者即 TL、仅 draft 阶段）；route.ts 支持 DELETE。
- publish 改为交付项级去重（同需求版本同交付项 409 返回既有任务；不同交付项放行）；派发后置需求 stage=dispatched；assign 事件 detail 记录 deliverable。
- 新增 request_keys 表与幂等助手：引用需求的单项派发（/tasks、/requirements/{id}/publish、/drafts/{id}/assign）支持 request_key，同键同内容返回原结果、不同内容 409；request_key 不进入任务 spec；批量沿用 batch_key 与请求内容摘要比对。
- 批量派发批内去重改为交付项级；batchItem 增加 deliverable。
- 历史日报修正：按报告日（window.to）最后一条状态事件重建任务当时状态（assign/claim/submit/pass/fail/reject/accept），逾期/临期/未更新反映报告日当时，而非当前；无事件旧数据回落当前状态。

**前端（app/page.tsx、app/style.css）**
- 批量派发表单补齐业务目标、难度、交付项字段（修复验收 P0：原先非引用需求时缺 goal/difficulty 必被整批拒绝）；batch_key 缓存到本次弹窗会话，异常重试复用同一键。
- 需求派发弹窗增加交付项与客户端 request_key；需求列表/详情显示生命周期阶段（stage）。
- 顶栏 TL 新增的通知台账/日报/设置与个人令牌在窄屏隐藏并并入「更多」菜单，缓解窄屏横向溢出。

**文档与 Skill（子代理完成，主会话复核）**
- docs/PRD.md、docs/ARCHITECTURE.md、docs/adr/README.md（新增 ADR-005）、README.md 按上述决策同步；planning.md 难度表与示例统一为中等 T+1（文档矛盾①已修）。
- skills/xteam：team.py 新增 requirements publish --deliverable/--request-key、batches create --request-key、drafts edit/delete；SKILL.md/api.md/planning.md 补 AI 能力分工、难度估时、交付项去重与请求幂等说明。

**验证**
- pnpm build 通过；后端集成测试 55/55（含新增 tests/lifecycle.test.mjs 3 例：请求幂等、需求生命周期草稿编辑删除与 stage、历史日报状态重建）；改写 tests/acceptance-fixes.test.mjs 2 例为交付项级语义。
- 起端口的 node 测试 30/30（daily-report/notify/skill-remote，沙箱外）；python3 tests/cli-smoke.py 与 tests/xteam-skill-contract.py 通过（各自独占 3100）。

**未验收项 / 后续**
- 浏览器逐项点击与窄屏真机走查（本机无 Playwright，窄屏溢出仅做了隐藏顶栏按钮的缓解，未实测 390px）。
- completed 阶段暂无业务入口（仅枚举与默认值）；邮件适配器、request_keys 并入批量、真实模型适配器、真实 Supabase 登录、跨设备联调仍待做。
- 下一步：TL 复验本轮改动后按交接规范移动索引；第二轮验收报告中的 P0/P1 已逐项处理（批量表单、交付项去重、历史日报、架构图约束留待方案评审启用时定义）。

## 第三轮验收修复（2026-12-15）

**修复第三轮验收报告的 6 项（3 个 P0 / 3 个 P1）**　未 commit/push。

- 2026-12-15　负责人：主会话（Joseph 授权）　基线 0.1（f0dd4eb）

**P0-01 点击需求详情崩溃**　根因：页面读 `r.spec`，但 `GET /api/requirements/{id}` 只返回 versions、无顶层 spec。修复 app/page.tsx：新增 `reqSpecOf()` 从当前版本补齐 spec 并加 `?? {}` 兜底，`req` 与 `reqpublish` 弹窗统一使用；`Requirement.spec` 改为可选。实测详情接口顶层字段为 id/author/current/stage/created/versions/source/tasks，前端已可安全渲染。

**P0-02 直接创建任务可重复派发**　根因：publish 仅“引用需求 + 有 request_key”时才走幂等。修复 lib/workflow.ts：只要携带 request_key 即按（组织+操作者+publish+键）落入 request_keys 去重（不再要求引用需求）。实测直接 POST /tasks 同 request_key 两次返回同一任务。

**P0-03 批量派发选错项目**　根因：项目下拉 `value` 是项目 ID，而 spec.project 可能是项目名，二者不匹配导致回退到首个项目（服务端）。修复 app/page.tsx：新增 `projectIdOf()` 把名称/ID 统一解析为稳定项目 ID，批量、草稿编辑、需求编辑、需求派发四处下拉统一使用。实测项目 ID 形如 `demo/移动端`，按名称可正确匹配。

**P1-01 Web 草稿缺保存/删除入口**　修复：草稿编辑弹窗新增「保存修改」（POST /api/drafts/{id} 生成新版本）与「删除草稿」（DELETE /api/drafts/{id}）；request 助手扩展 DELETE 方法。

**P1-02 派发改写内容与版本快照不一致**　根因：publish 用请求体字段覆盖快照但不生成新版本。修复：抽出 `publishRequirement()`，当覆盖了需求内容字段（title/goal/acceptance/priority/difficulty/days/due）且与当前版本不一致时先落新版本再派发，任务快照的 requirementVersion 与内容一致；负责人/项目/交付项等交付归属字段不生成版本。草稿 assign 与 requirements/publish 共用该入口。实测：草稿 goal「临时目标」派发时改「授权后返回」→ 生成 v2，任务引用 v2，版本内容与任务一致。

**P1-03 版本差异对比未实现**　修复 app/page.tsx：需求详情新增「历史版本」列表与「对比两个版本」入口，`ReqDiffBody` 支持任选两版本，逐字段（标题/描述/验收/优先级/难度/工期/截止/负责人/交付项）高亮差异。

**关于浏览器 E2E**　本轮新增/改写的单测覆盖了上述后端契约（P0-02 直接派发幂等、P1-02 版本一致），并修订 acceptance-fixes/requirement 的相关断言为交付项级与内容版本语义。浏览器端到端自动化仍未接入（本机无 Playwright 且网络受限），前端崩溃类问题通过“详情接口结构 + reqSpecOf 兜底”契约测试与实测接口复核降低回归风险；建议后续在 CI 引入 Playwright。

**验证**　pnpm build 通过；后端集成 57/57（新增 lifecycle 中 P0-02、P1-02 两例，改写 requirement/acceptance-fixes 语义断言）；端口型 node 测试 30/30；cli-smoke 与 skill-contract 通过；以上 P0-01/P0-02/P0-03/P1-02 均以运行中的服务做 HTTP 复核确认。

**未验收项**　浏览器逐项点击与窄屏真机走查、Playwright E2E、真实邮件渠道、真实 Supabase 与跨设备联调。下一步：TL 复验后移索引。

## 第四轮修复 · 请求键统一与批量选择器（2026-12-16）

**修复代码审查发现的两项**　未 commit/push。

- 2026-12-16　负责人：主会话（Joseph 授权）　基线 0.1（64d5ed2）

**请求键统一（不携带请求键重复创建 / Web 未带键 / 派发重试每次生成新键）**
- Web（app/page.tsx）：新增按操作维度的幂等键缓存 `opKeys` 与 `opKey()/clearOpKey()`。直接创建任务（提交到 /api/tasks）携带 request_key；需求派发（publishReq）不再每次 `Date.now()` 生成新键，改为同一需求同一操作复用同键。成功清除；明确 4xx（校验/权限/冲突）也清除，避免修正后重试误报“同键不同内容”；网络中断与 5xx 保留键供重试幂等重放。
- Skill（skills/xteam/scripts/team.py）：新增 `idempotent_write()`，`create` 与 `assign` 自动生成 request_key 并发送；超时/连接中断时用同一键重放一次，服务端幂等返回原结果不重复建单；两次均失败才输出 unconfirmed（含 request_key 供手动复用）。批量沿用 batch_key 不变。
- 服务端（lib/workflow.ts）：publish 只要携带 request_key 即按（组织+操作者+kind+键）去重，不再要求引用需求（P0-02 已在第三轮打通，本轮补 Web/Skill 两端统一生成与复用）；兼容旧 drafts 表分配路径剥离 request_key 以免 create 校验拒绝。
- 文档：SKILL.md 幂等参数与超时恢复条目、ARCHITECTURE「落地现状」与「派发请求键」两处同步为 Web/Skill 统一生成并复用。

**P1-03 批量派发手动改需求编号不刷新字段**
- app/page.tsx：批量派发表单重写为受控 `BatchBody` 组件，行内字段随「引用需求编号」变化按编号拉取当前版本快照并回填标题/项目/负责人/优先级/难度/工期/截止/目标/验收；增加/减少项按钮；未引用需求的行强制填全必填字段，避免沿用上一需求数据错派。

**验证**　pnpm build 通过；后端集成 57/57；端口型 node 测试 32/32（skill-remote 新增 create、assign 超时同键重放 2 例）；cli-smoke 与 skill-contract 通过；文档链接/锚点全量校验 0 问题。

**未验收项**　浏览器逐项点击与批量选择器真机交互（本机无 Playwright）、真实邮件、真实 Supabase 与跨设备联调。下一步：TL 复验后移索引。

## 第五轮修复 · 草稿派发幂等与批量内容版本（2026-12-16）

**外部代码更新复核后补文档并修正测试**　未 commit/push。

- 2026-12-16　负责人：主会话（Joseph 授权）　基线 0.1（03e664f）

**代码变化（复核）**
- 草稿派发（POST /api/drafts/{id}/assign）改为前置校验 TL 角色并整体走请求幂等：抽取 request_key 后以 kind=draft.assign 落 request_keys，重放时先按原始请求回执（草稿状态已变也不误报 409）；旧 drafts 表兼容路径同样走该幂等，request_key 不再进入 create 校验。
- 批量派发：批次项覆盖需求业务目标/验收标准时，整批校验通过后为被覆盖的需求统一生成一个新版本（version+1），同需求同版本的多个交付项必须给出相同 goal/acceptance，否则 409；基于历史版本改写内容返回 409；交付项属性只进任务快照。任务快照 requirementVersion 指向新版本，保证内容一致。
- 前端 BatchBody：行内记录引用需求的 version，需求未加载完成（version 缺失）时拦截提交；BatchItem 补 deliverable 字段。

**文档同步**
- docs/ARCHITECTURE.md：批量派发章节补充“批次覆盖内容统一落一版 + 一致性/历史版本校验”；请求幂等“落地现状”补充草稿派发 kind=draft.assign 与草稿派发回执说明；Web/Skill 统一生成并复用请求键覆盖直接创建、需求派发、草稿派发。
- 既有 POST /api/drafts/{id}/assign 行（TL + 请求幂等）与生命周期章节已一致，无需改。

**验证**
- pnpm build 通过；后端集成 57/57（tests/batch.test.mjs 两处断言由 requirementVersion=1 更正为 2，因批次补全 acceptance 触发预期的版本生成，非缺陷）；端口型 node 32/32。
- 文档全量链接/锚点校验 0 问题。

**未验收项**　浏览器逐项点击与批量选择器真机交互（本机无 Playwright）；真实邮件、Supabase、跨设备联调。下一步：TL 复验后移索引。

## 第六轮 · 需求归属项目与 TL 初审（2026-12-16）

**决策落地：A 方案项目归属 + TL 一人两关**　已 commit（c3634ed），未 push。

- 2026-12-16　负责人：主会话（Joseph 授权）　基线 0.1（6e2f0f4）　决策依据：Joseph 拍板「需求必须写明所属项目，未命中即新建」「TL 拥有全部任务权限，初审与验收可同一人完成」

**需求归属项目（断点一 A 方案）**
- lib/workflow.ts：需求与草稿创建改为 goal + project 双必填（draftSchema）；新增 ensureProject（名称命中已有项目即归属，未命中以该名新建项目、owner 留空，派发时必须显式指定负责人、不猜测）；projectId 作为派生字段写入需求版本快照。publish 与批量派发解析快照时剥离 projectId，避免污染 create 严格校验。标准化（XT-301）缺项目不落库、转提问（created:false），与缺 goal 同等对待。
- 模板（templateCreate）仍可只给 name + goal，创建需求时由 TL 指定项目——模板是可复用骨架，不绑死归属。
- app/page.tsx：需求表单「所属项目」由下拉改为可输入 + datalist（已有项目名可直接选，新项目名可直接填），草稿保存缺项目即 400。

**初审权限开放给 TL（断点二）**
- lib/workflow.ts：allowed 表 pass/fail 角色改为 [review, tl] 双角色，权限判定只在服务端（先角色、再本人交付）；撤销「初审与最终验收不能由同一人完成」规则——同一人可完成初审与验收（TL 为最终把关人），自审约束只剩「不能审核或验收本人交付」。
- skills/xteam/scripts/team.py：新增 pass/fail 命令（id + version + note + 可选 --submission），与 accept/reject 同路径，客户端不传角色、不推断权限。
- app/page.tsx：TL 任务操作在验收中且未通过初审时提供 pass/fail/reject（此前只有 reject）。
- 文档：PRD 角色表与验收行、XTEAM-CONTRACT 审核行、ARCHITECTURE 需求版本化与逐轮提交章节同步；Skill SKILL.md 与 references/api.md 同步。

**验证**
- pnpm build 通过；后端集成 93/93（lifecycle 新增 2 例：项目归属命中/未命中/缺项目 400、双角色初审与验收及开发者无初审入口；submission 既有断言随规则撤销更正）。
- 多身份 Skill 试点（真实 3100 服务，tl/lin/chen/review 各自令牌，全 Skill 命令驱动）：5 场景 18 项断言全过——需求归属三态（新建/命中/缺项目 400）、新项目派发不猜负责人、TL 一人完成初审 + 验收、review 初审打回返工后通过 + TL 验收、开发者越权初审 403、本人交付自审自验收 403。试点为编排进程按令牌驱动，非 4 个独立 Agent 实例并行。
- cli-smoke 与 skill-contract 通过（fixture 已补 project）。

**未验收项**　浏览器真机走查（本机无 Playwright）、真实邮件、真实 Supabase、跨设备与多 Agent 联调。下一步：TL 复验后移索引。

## XT-107 邮箱注册与准入 · 实现（2026-12-16）

**按 XT-107 设计落地：邮箱登录、准入、一次性链接、本地模拟收件箱**　未 commit/push。同日补充：TL 直接邀请、统一 HTML 邮件模板、新申请定位防误批。

- 2026-12-16　负责人：主会话（Joseph 授权）　基线 0.1（c3634ed）

**依赖**
- pnpm 新增 `better-auth`、`nodemailer`。Better Auth 复用现有 node:sqlite 库（经 `lib/betterauth.ts` 单例，`PRAGMA busy_timeout` 与 store 一致），不引入 better-sqlite3 或额外 ORM；关闭公开注册 `disableSignUp`。

**后端**
- `lib/store.ts` 新增 `signup_requests`、`auth_links`、`mail_outbox` 表，`members` 增加 `auth_user_id` 绑定与邮箱唯一索引（syncMemberEmail / syncMemberAuth 迁移）。
- `lib/admission.ts`：`register`（五态分流）、`decide`（approve 开通 unclaimed + 签发设密链接；reject 标 removed；可带 `requestedAt` 校验申请未更新，防误批旧申请）、`invite`（仅 TL，跳过申请→审批直接开通：新邮箱/removed 建成员 + dev + unclaimed + Better Auth 账号 + 发邀请邮件；active 409 不重建不覆盖角色；pending 409 提示直接审批；unclaimed 补发邀请邮件并作废旧链接）、`issueLink`（一次性链接，用后即焚、补发作废旧）、`inspectLink` / `consumeLinkAndSetPassword`（原子消费；受邀者可顺带填显示名，回填 members 与 Better Auth 账号）、`forgotPassword`（不泄露账号存在性）、`admissionDispatch`（路由分发，register/forgot/set 公开，requests/decide/outbox/invite 需 TL）。
- `lib/account-email.ts`：五类账号邮件统一渲染（新申请、批准设密、直接邀请、申请被拒、重置密码），HTML 内嵌品牌标识（CID 附件），正文与 HTML 同构；新申请邮件携带定位链接（申请编号 + 申请时间），供 TL 从邮件直达该条审批。
- `lib/mailer.ts`：`sendMail` 双轨——配 `.local/smtp.json` 走 nodemailer（含 html 与 CID 附件），未配则落 `mail_outbox`（status=simulated，失败留 error 可补发）；`readSimulatedInbox` / `canRevealLinks`（仅未配 SMTP 时展示链接，生产环境禁用）。新申请通知收件人取 `XTEAM_TL_EMAIL`（未配置时落占位地址，不真实外发）。
- `lib/betterauth.ts`：封装 provisionUser / updateUserName / setCredential / verifyCredential / sessionOf / revokeSession / revokeAllSessions / emailOf，全部按 @better-auth/core 的 internalAdapter 实测签名（updateUser 需 await，同步返回 Promise 不生效）。`trustedOrigins` 信任 localhost/127.0.0.1/[::1] 的 3100 端口，修复 IP 访问登录被 403「Invalid origin」拦截。
- `lib/identity.ts`：新增 `sessionIdentity(cookieToken)`，把 Better Auth HttpOnly 会话 Cookie 解析回成员身份（剥离签名、查 session→user→members.auth_user_id）。
- `lib/auth.ts`：`authenticate` 扩展第二参 `sessionToken`（无 Bearer 时尝试会话 Cookie），`handleAuth` 改为 async 并在邮箱登录态 `await revokeAuthSession`（登出后旧 Cookie 立即 401），`handleTokens` 也支持会话 Cookie 申领 API Key。
- `app/api/[...path]/route.ts`：路由提取 Cookie 并透传给 dispatch / orgDispatch / handleTokens / handleAuth；新增 admissionDispatch 的 6 个路径分支。
- `app/api/auth/core/[...all]/route.ts`：Better Auth 挂载路由，比上层 catch-all 更具体，不拦截 `/api/auth/config` 与 `/api/auth/logout`；未启用邮箱登录时 503。

**前端（app/page.tsx）**
- 登录卡片加「邮箱登录 / 访问凭据」双标签；邮箱登录后端写 sessionStorage 标记，刷新后自动恢复会话。
- `AuthCard` 组件承载三个准入页：`#/set-password`（消费一次性链接设密码）、`#/register`（申请加入）、`#/forgot`（忘记密码）。无 token 时设密页按钮禁用、提示文案引导去模拟收件箱。
- 登录失败统一中文「邮箱或密码不正确」（不暴露 Better Auth 英文原文）。
- 令牌弹窗加「模拟收件箱」区块：仅 TL 可见，展开显示邮件全文与一次性链接；同弹窗加「邀请成员」表单（仅 TL），填收件邮箱即发邀请。
- 设密页加可选显示名（受邀者首次设密时填，回填账号）。
- `#/admission/:id?at=...` 路由（邮件定位）：仅 TL 可打开，按申请编号 + 申请时间弹出该条审批卡片，打开只读不执行审批，审批仍走 `decide` 并带 `requestedAt` 防误批。

**验证**
- `pnpm build` 通过（无 secret 静态模式零影响）；类型检查全过，无遗留调试代码。
- 后端集成 97/97（新增 admission.test.mjs 4 例：申请→审批→设密→激活、重复申请 409、拒绝可重申请、忘记密码不泄露、并发消费只成功一次）。
- skill-remote 18/18、cli-smoke 通过、skill-contract 通过。
- 真实服务（next start + Better Auth）端到端 HTTP 验证：注册→审批→设密邮件落库→消费设密→登录→Cookie 鉴权→登出→旧 Cookie 立即 401。
- 无头浏览器 CDP 实测（本机 Chrome 159 headless）：登录页双标签、邮箱登录错误密码显示中文提示、三个 hash 路由页渲染正常、无崩溃/空白/Error boundary。修复 IP 访问 403「Invalid origin」（trustedOrigins）与英文错误文案后复测通过。
- 同日补充验证：TL 邀请→受邀者设密（显示名「访客甲」）→受邀者登录→申领 API Key 全链路浏览器实测通过；邮件模板单元测试（tests/account-email.test.mjs 4 例）与邀请防误批测试（admission.test.mjs 第 5 例）通过，准入相关 7/7。
- 踩坑记录：`updateUser` 不 await 时静默返回 Promise 不生效，必须 await；模拟收件箱里「打开登录」曾指向 set-password 页，已修正为登录页。

**未验收项**　真实 SMTP 投递（nodemailer 已支持 html + CID 附件，需 .local/smtp.json 联调）；Supabase 模式回归（本轮未跑真实 OAuth）；跨设备联调。

## 第七轮 · 邮件渠道统一与 TL 角色包含（2026-12-17）

**Resend 统一发信 + TL⊃dev + 成员管理台 + Skill 网页分发**　已 commit（59c4d93，邮件渠道部分）与未提交改动，待 TL 验收后移索引。

- 2026-12-17　负责人：主会话（Joseph 授权）　基线 origin/main（81bd1eb，XT-107 之后）　决策依据：Joseph 拍板「不用 Supabase、用自建登录」「邮件写死不合理、按成员邮箱动态发」「TL 包含 dev 全部逻辑」「成员管理（邀请/审核/删除）集中在成员按钮里」「Skill 从服务器分发、一行命令、两种安装方式、命令不含令牌」

**邮件渠道统一（XT-304 email 渠道 + XT-107 准入邮件收敛）**
- lib/notify.ts：email 渠道正式接入 Resend REST API（同步 curl 投递，与 webhook 同款零依赖模式；仅 200 且响应体含 id 视为送达；错误按 401/403 凭据、422 参数、429 限流归类，不回显端点、发件人与 key）。抽出 resendSend 底层引擎 + resendEnabled 开关，供业务通知与准入邮件共用。
- lib/workflow.ts send 循环：email 渠道按 row.recipient 查 members.email 动态分发，无邮箱成员置 skipped 并注明「补全邮箱后重试」，不投 XTEAM_NOTIFY_EMAIL_TO 兜底地址（兜底仅保留给 resendSend 直接调用）。
- lib/mailer.ts：sendMail 优先级 Resend → SMTP → 模拟收件箱。配置 RESEND_API_KEY 后 XT-107 的邀请/设密/重置/申请提醒全部真实外发；HTML 模板的 CID logo 转 data URI（Resend 不支持附件）；失败落 mail_outbox 的 failed 行留 error 供补发，与 SMTP 轨道同语义。
- .env.local（gitignored）：RESEND_API_KEY、XTEAM_NOTIFY_EMAIL_FROM=xteam@xcodex.vip（域名已验证）、XTEAM_NOTIFY_CHANNEL=email、XTEAM_EMAIL_AUTH=1、BETTER_AUTH_SECRET（openssl 生成 44 字符）、BETTER_AUTH_URL=https://xteam.xcodex.vip、XTEAM_TL_EMAIL。
- 真实联调：邀请 example@qq.com（dev）与 example2@gmail.com（roles:["tl"]，TL 邀请角色参数为新增）均经 Resend 真实投递，收件人设密激活后邮箱登录正常。

**TL 与 dev 是包含关系（服务端 + 测试）**
- lib/workflow.ts：validDev 放宽为「角色含 dev 或 tl」，纯 admin/review 仍不可被派发；动作表 claim/progress/submit 角色改为 ["dev","tl"]；新增归属约束——TL（不含 dev）执行开发动作时仅能操作 assignee 为本人的任务（403「TL 只能操作派发给自己本人的任务」），schedule 申请与 design 提交同样放宽为 dev||tl 且须为负责人。
- tests/tl-includes-dev.test.mjs（新增 4 例）：TL 正路径（被派发→领取→进度→提交）、反越权（TL 动他人任务 claim/progress/submit 全 403）、工期与方案归属边界、纯 admin 不可被派发。全量 111/111。

**登录墙仅邮箱 + 申请页死锁修复**
- app/page.tsx：本地登录删除「访问凭据」tab 与凭据输入框，固定邮箱密码登录（emailLogin），清理 authView 状态；辅助链接去蓝改灰（.authlinks 样式）。
- lib/admission.ts：公开端点（register/forgot-password/set-password）不再无条件调 authenticate——浏览器残留的失效会话 Cookie 曾让匿名申请报 401「缺少身份凭据，请先登录」，形成「没账号才能申请、申请却要登录」的死循环。修复后公开端点按匿名处理，受保护端点（requests/decide/invite/outbox）鉴权不变。

**成员管理台 + Agent 接入（网页化 Skill 分发）**
- app/page.tsx「成员」弹窗升级为管理台（TL 或 admin 可见）：邀请表单（原在「个人令牌」里搬来）、待审申请列表直接批准/拒绝（不再只能靠申请邮件链接进审批页，signups 纳入 refresh 加载）、成员列表四角色开关（admin/tl/dev/review）改过才出现保存、非本人可移除。
- app/page.tsx「Agent 接入」弹窗重做：两种方式切换——「自己安装」显示 curl 一行命令（origin 取 window.location.origin，nginx 反代下即正确域名）+ 复制按钮；「让 AI 安装」显示带下载域名与 XTEAM_BASE_URL 的话术 + 复制按钮。两者均不含令牌。顶栏：TL 显示「新建需求」+「用 Agent 派发任务」，纯开发者显示「用 Agent 领取任务」。
- app/skill/install/route.ts（新增公开端点）：返回 bash 安装脚本，请求时注入 origin（Host + X-Forwarded-Proto）。脚本做全局安装（不限某个 Agent 工具）：检测本机宿主目录 ~/.claude/skills（Claude Code）、~/.codex/skills（Codex）、~/.agents/skills（通用约定目录），XTEAM_SKILL_DIRS 可追加，装进每个存在宿主的用户级目录；无宿主时落 ~/.local/share/xteam-skill 并给手动接入指引。重跑即升级，与服务端同版本。
- app/skill/xteam.tar.gz/route.ts（新增公开端点）：请求时现场把 skills/xteam 打包 tar.gz（纯标准库 Python + Markdown，无构建步骤），保留 xteam/ 前缀。
- 真实域名实测：脚本 origin 正确显示 https://xteam.xcodex.vip，本机双宿主各装一份成功；tarball 结构完整。
- README.md「在开发者终端使用 Skill」与 skills/xteam/SKILL.md 补一行命令全局安装说明；docs/ARCHITECTURE.md 同步通知渠道（email 已接入）、登录模式（XT-107 为正式路径、凭据登录退出 UI）与自审规则（第六轮撤销「初审与验收不可同一人」后文档漏改，本轮补上）。
- app/page.tsx「让 AI 安装」话术重写：原话术只点名 Claude Code、Codex 与通用目录，改为要求 agent 探测本机所有已安装的 Agent 工具（Cursor、Copilot、Gemini CLI、OpenCode、Qwen CLI、Windsurf 等），按各自约定的全局 skills 目录建符号链接指向 ~/.local/share/xteam-skill/xteam 唯一实体，未安装的跳过；URL 仍动态取 window.location.origin，话术不含令牌。「自己安装」的 curl 命令、app/skill/install 脚本与 README/SKILL.md 的安装说明不受影响，无需改动。验证：pnpm build 通过（仅文案改动，未跑 pnpm test）。未验收项：真机走查「让 AI 安装」复制后的新话术效果。

**验证**
- pnpm test 111/111（原 107 + tl-includes-dev 4 例；XT-107 的 14 例未破坏）；pnpm build 通过。
- 真实链路 E2E（xteam.xcodex.vip，Resend 已验证域名 xteam@xcodex.vip 发件）：申请加入匿名 200（失效 Cookie 场景修复前后对比 401→200）、TL 邀请 example2@gmail.com roles:["tl"] 后该成员设密登录即以 TL 身份进入、业务通知按成员邮箱分发（无邮箱成员 skipped）。
- Skill 分发端点走真实域名 HTTPS 实测通过（install 脚本 origin 注入、tarball 下载解包、双宿主安装）。

**未验收项**　真实 Agent 宿主加载全局 Skill 后的自然语言联调；XT-306 三宿主复测。浏览器交互已于 2026-12-17 经无头 Chromium 实测通过（成员台角色编辑、Agent 接入两种方式、窄屏菜单入口与无横向溢出 14 项），TL 已于 2026-12-17 验收本记录所列改动。

## 第八轮 · 项目信息与派发前补全上下文（2026-12-17）

**项目信息远端共享 + Skill 派发前补全上下文**　未提交，待 TL 验收后移索引。决策见 [ADR-006](adr/README.md#adr-006-项目信息远端共享与派发前补全上下文)。

- 2026-12-17　负责人：主会话（Joseph 授权）　基线 main（58b5550）　决策依据：真人试用反馈「TL 派发时默认了此前线上线下聊过的背景，AI 没有上下文导致任务描述偏差和乱补」；Joseph 拍板「Skill 里让 AI 自己去补全，方法列举示例但不限于此」「不知道就问，不要编」「项目基础信息可不断补全，且要存远端，解决多 TL 信息差」「格式不做严格规范」「只在原 Skill 基础上新增，不重写」。

**实际变化**
- lib/store.ts：projects 表新增 info（自由文本，默认空）、info_version（默认 0）、info_by、info_at，经 syncProjectInfo 对旧库只补列。
- lib/workflow.ts：GET /api/projects 返回上述四项；POST /api/projects 新增可选 info 与 info_version（info 上限 20000 字符）。带 info 时必须提供当前 info_version，缺失 400、过期 409，成功后版本加 1 并记录修改人与时间，响应以独立 `info` 字段返回；原 `project` 响应结构不变，仅改名或换人不影响项目信息。
- skills/xteam/scripts/team.py：新增 `projects list`、`projects show 项目`、`projects update 项目 V`（stdin 纯文本，项目可用 ID 或名称），超时回读 /api/projects 并给出 expected_info_version。
- skills/xteam/references/planning.md：在「整理模板」前新增「补全上下文」一节；skills/xteam/SKILL.md 新增一行场景索引与 projects 命令说明；skills/xteam/references/api.md 新增三条命令契约。原有 Skill 内容未改。
- app/page.tsx：项目卡入口「改名/换人」改为「编辑项目」，弹窗新增项目信息文本框，显示最后修改人与时间，仅改动时携带打开时的版本提交，409 沿用既有冲突提示与刷新。
- tests/project.test.mjs：新增 1 例，覆盖全员可读、TL 写入、旧版本 409、缺版本 400、开发者越权 403、基于最新版本合并成功、仅换人不影响项目信息版本。

**验证**　pnpm test 115/115 通过；pnpm build 通过（类型检查与产物）。

**未验证项**　CLI 冒烟与 Skill 契约回放未运行：3100 端口被 12/16 启动的现有服务占用，按规则不覆盖运行中服务。浏览器手测项目编辑弹窗与窄屏未做。真实 Agent 按新 Skill 搜本机记录、提问确认与写回项目信息的联调未做。运行中服务需重启后才会补列并加载新接口。

**下一步**　空闲端口后运行 python3 tests/cli-smoke.py 与 tests/xteam-skill-contract.py；重启服务后 TL 在工作台填写一个项目的信息，并用本地 Agent 走一次派发，确认会先读项目信息、找记录、对不确定处提问；验收通过后将 TODO 索引行移入 DONE。

## 第九轮：项目治理、需求删除、任务转接与自动邮件通知（2026-12-17）

**项目增删改 + 需求删除二次确认 + 任务转接直转/审批 + 状态变更自动邮件通知**　未提交，待 TL 验收后移索引。

- 2026-12-17　负责人：主会话与协作代理（Joseph 授权）　基线 main（c0cce71，第八轮之后）

**实际变化**
- lib/store.ts：新增 `transfer_requests` 表（`task, org, requester, from_assignee, to_assignee, reason, status, note, decided_by, decided_at, created`）。
- lib/workflow.ts：
  - 项目治理：新增 `POST /api/projects/create`（TL/admin 新建项目，支持 `name/owner?/info?`，重名 409）与 `POST /api/projects/delete` / `DELETE /api/projects/{id}`（TL/admin 删除项目，存在未完成任务 `status < 3` 时 409 拒绝，已完成历史任务保留名称快照）。
  - 需求删除：新增 `DELETE /api/requirements/{id}`（TL/admin，可选 `{confirm, reason}`）。未派发或关联任务均未认领时直接删除；存在已认领/进行中/已完成任务且未传 `confirm=true` 返回 409 要求二次确认；确认后级联清理需求、版本、来源、附件与关联任务，并向受影响开发落 `requirement_deleted` 通知。
  - 任务转接：新增 `POST /api/tasks/{id}/transfer` 与 `/transfer/{approve,reject,cancel}`，并在 `GET /api/tasks/{id}` 返回 `transfer_requests`；admin 纳入任务可见范围。TL/admin 发起直接生效（取消既有 pending、变更 `spec.assignee`、`version+1`、通知原/新开发）；当前任务开发发起落 `pending` 申请并通知其他在职 TL，经 TL/admin 审批通过后才变更执行人与版本，驳回或申请人撤回不改任务与版本。
  - 状态变更通知：扩展 `notify` 为按 `activeChannels()` 落库，新增 `notifyTLs`；在既有 `assign`/`batch_assign`/`reject`/`fail`/`daily_report` 基础上，新增 `accept`、`claim`、`submit`、`progress_blocked`、`transfer`、`transfer_request`、`transfer_reject`、`requirement_deleted` 通知事件。
- lib/notify.ts 与 app/api/[...path]/route.ts：新增 `activeChannels()`（支持 `XTEAM_NOTIFY_CHANNEL` 逗号分隔多渠道；未设置时有 `RESEND_API_KEY` 自动启用 `email`，否则回落 `inbox`）与 `flushAutoNotifications()`；写操作（`POST` / `DELETE`）成功返回后异步自动外发 `pending` 的真实外发渠道（`email`/`webhook`），不阻塞请求且不触碰 `inbox`，失败落 `failed` + `last_error` 供 `/api/notifications/send` 重试，`XTEAM_NOTIFY_AUTO_SEND=0` 可关闭自动外发。
- app/page.tsx：项目视图新增「新建项目」与「删除项目」入口；需求详情新增「删除需求」（含已认领任务二次确认与删除原因）；任务详情新增任务转接发起/审批/驳回/撤回入口与转接动态文案。
- skills/xteam/scripts/team.py、SKILL.md、references/api.md：补充 `projects create/edit/delete`、`requirements delete [--confirm] [--reason]` 与 `transfer apply/approve/reject/cancel/list` 命令及契约说明。
- docs/ARCHITECTURE.md、docs/TASKS.md、docs/TODO.md：同步本轮接口、规则与交接索引。

**验证范围**
- 新增 `tests/governance-notify.test.mjs` 与更新 `tests/notify.test.mjs`，覆盖：项目新建/改名/删除（含未完成任务 409 拦截与非 TL/admin 403）、需求删除（未派发/未认领直删、已认领缺 confirm 409、confirm=true 级联清理与通知）、任务转接（TL/admin 直转、开发申请→审批/驳回/撤回与权限/版本边界）、全状态通知落库与 `flushAutoNotifications` 自动外发及失败重试。自动化测试（`pnpm test`）与构建（`pnpm build`）由本轮主流程统一执行与核验。

**待人工验收项**
- 空闲 3100 端口后运行 `python3 tests/cli-smoke.py` 与 `tests/xteam-skill-contract.py`。
- 浏览器桌面与窄屏手测：新建/删除项目、删除需求（含二次确认弹窗）、TL 直转与开发申请→TL 审批/驳回/撤回转接。
- 真实环境（配置 `RESEND_API_KEY`）验证状态变更后的自动邮件外发与收件人邮箱分发。
- 真实 Agent 加载更新后的 Xteam Skill 走查 `projects`、`requirements delete` 与 `transfer` 新命令。

**下一步**　完成本轮 `pnpm test`、`pnpm build` 及上述人工验收项后，将 TODO 第九轮索引行移入 DONE。

## 第十轮：可插拔外部通知渠道架构与 Telegram 子模块（2026-12-18）

**平台无关通知插件协议 + 通用渠道绑定 + 独立 Telegram 通知与交互子模块**　未提交，待 TL 验收后移索引。

- 2026-12-18　负责人：主会话与协作代理（Joseph 授权）　基线 main（c186662，第九轮之后）

**实际变化**
- `lib/channels/types.ts`、`lib/channels/registry.ts`、`lib/channels/bridge.ts`（新增）：建立平台无关外部通知渠道协议（`NotifyChannelPlugin`、`ChannelSendContext`、`ChannelActionBridge`）、插件注册表与服务端交互回调桥（`findMemberByAddress`、`listTasksForMember`、`claimTask`、`decideTransfer`，所有操作严格走服务端成员状态、角色与归属校验）。
- `modules/notify-telegram/index.ts`（新增）：基于开源框架 `grammy` 实现独立 Telegram 子模块（`name="telegram"`）并挂载至注册表。支持私聊优先带内联按钮（派发「领取任务」、转接待审「批准/驳回」）、群组只读兜底、敏感字段脱敏，以及 Webhook 交互（`/start`、`/id`、`/tasks` 与按钮回调）。
- `lib/store.ts`：新增通用 `channel_bindings` 表（`org, scope, target_id, channel, address, updated_at`，主键 `(org, scope, target_id, channel)`），不引入任何平台专用列。
- `lib/notify.ts`：`activeChannels()` 纳入已启用的外部插件并支持 `XTEAM_NOTIFY_CHANNEL` 逗号分隔多渠道；新增 `resolvePluginAddress()`（成员个人绑定 > 组织默认绑定 > 环境变量兜底）；`deliver()` 与 `flushAutoNotifications()` 统一调度外部插件同步/异步投递。
- `lib/workflow.ts` 与 `app/api/[...path]/route.ts`：新增 `GET /api/channels`、`POST /api/channels/bindings` 与平台无关 Webhook 转发 `POST /api/channels/{name}/webhook`（回调完成后异步触发 `flushAutoNotifications()`）。
- `app/page.tsx`：新增「外部通知渠道」弹窗与绑定管理入口，动态渲染已注册插件元信息，支持成员绑定本人地址与 TL/admin 配置组织默认绑定。
- `skills/xteam/scripts/team.py`、`SKILL.md`、`references/api.md`：补充 `channels list`、`channels bind`、`channels unbind` 命令与契约说明。
- `docs/ARCHITECTURE.md`、`docs/TASKS.md`、`docs/TODO.md`：同步可插拔外部通知渠道协议、Telegram 子模块、环境变量与交接索引。

**环境变量说明**
- `TELEGRAM_BOT_TOKEN`：Telegram Bot Token（来自 `@BotFather`），配置后自动启用 `telegram` 插件。
- `TELEGRAM_CHAT_ID`：可选，全局兜底群组/频道 Chat ID（成员未绑私聊且组织未绑默认群组时生效）。
- `TELEGRAM_WEBHOOK_SECRET`：可选，配置后校验 Webhook 请求头 `X-Telegram-Bot-Api-Secret-Token`（不匹配返回 401）。
- `TELEGRAM_API_ROOT`：可选，覆盖 Telegram Bot API 根地址（默认 `https://api.telegram.org`，便于本地 mock 测试）。
- `XTEAM_NOTIFY_CHANNEL`：可选，显式指定逗号分隔渠道列表（如 `email,telegram`）；未设置时自动检测已配置的 `email` 与外部插件，均未配置回落 `inbox`。

**验证范围**
- 新增 `tests/channels-telegram.test.mjs`，覆盖：通用绑定权限（成员改本人、TL/admin 改组织默认与成员、越权 403、未知渠道 400）、Telegram 私聊优先带内联按钮、未绑定个人 ID 回退组织群组（不带按钮）、Webhook `/start` 与 `/tasks` 指令、以及快捷领取与转接审批回调（含权限校验）。自动化测试（`pnpm test`）与构建（`pnpm build`）由本轮主流程统一执行与核验。

**待人工验收项**
- 空闲 3100 端口后运行 `python3 tests/cli-smoke.py` 与 `tests/xteam-skill-contract.py`。
- 浏览器桌面与窄屏手测「外部通知渠道」弹窗：个人绑定/解绑、TL/admin 组织默认绑定与未配置凭据时的状态提示。
- 真实 Telegram Bot 联调：配置 `TELEGRAM_BOT_TOKEN` 与 Webhook（含 `TELEGRAM_WEBHOOK_SECRET`），实测私聊 `/start` 获取 Chat ID、绑定后收派发消息并点击「领取任务」、TL 点击「批准/驳回转接」、以及未绑定成员回退组织群组消息。
- 真实 Agent 加载更新后的 Xteam Skill 走查 `channels list/bind/unbind` 命令。

**下一步**　完成本轮 `pnpm test`、`pnpm build` 及上述人工验收项后，将 TODO 第十轮索引行移入 DONE。

## 撤回未领取的任务（2026-12-17）

基线 58b5550。原派发 TL 在详情或 Skill 提交撤回原因，服务端按组织、原派发事件、待办状态及版本验证。撤回与领取串行，审计记录和待办相关副作用在同一事务处理。无需数据库结构迁移，已有任务默认保持原状。发布前可回退旧构建。产生状态 4 后，回退版本必须保留读取和过滤已撤回任务的兼容处理，禁止直接还原旧库覆盖新操作。

验证记录：隔离环境 pnpm test 115 项通过，pnpm build 及随机本机端口 CLI 冒烟通过。Chromium 使用隔离测试身份完成 1280px 和 390px TL 撤回、原因校验、归档查看及 390px 开发者权限检查。香港实例通过 systemd 发布，HTTPS 路径已用 Skill 逐项执行并回读 7 条撤回，其他任务版本不变。未做人工作业验收，未提交或推送。

## XT-401

**2.0 首次接手 · 复核一个团队怎样用自己的 Agent 协作。** 当前有设计、原型截图与静态分析，尚缺隔离复现和产品决策记录。这里交付差距与证据，代码修复归 XT-402 及后续任务。无需先清完旧版待验收事项。

### 从这一段对话开始

一名 TL 与两名开发者分别使用本人身份。用隔离项目，记录实际返回的编号。第一遍核对现行能力，第二遍才按目标行为判定差距。缺真实宿主时，可先用隔离客户端核对服务端并标明验证层级。

| 谁说什么 | 接手时查什么 | 2.0 可观察结果 |
|---|---|---|
| TL “登录后回到原页，先记下，别派” | [Skill 意图规则](../skills/xteam/SKILL.md)、[客户端](../skills/xteam/scripts/team.py) 的 draft 和 list | 仅一份私有草稿，无任务或派发通知 |
| TL 补齐项目、负责人、验收项、优先级、难度、工期与日期后明确派发 | assign 的请求标识、任务 ID、负责人和需求版本 | 一次派发一个有效任务。重复回查不会创建第二份 |
| 负责人“领一下”，另一成员尝试代领 | get、claim 与 [服务端](../lib/workflow.ts) 的 visible、allowed 及归属校验 | 仅本人成功，记录一次领取。兼任 TL 或管理员也不能代领 |
| 负责人“等测试环境”，再说“登录页写好了” | 两条 progress 的实际输入、任务回读、TL 风险列表 | 新进度可见，环境阻塞仍在；明确解除后才消失。对应 S06 |
| 负责人申请延期，撤回后改日期再申请；TL 仍在旧会话中批准第一条 | 保留旧请求和两条申请 ID，全程不推进任务版本。观察日期、两条申请状态和审批事件 | 旧操作不得批准第二条，也不得改日期。对应 S07 |
| 负责人“整理交付”，明确提交后审核者打回，重提再验收 | 比对提交号、打回原因、每轮证据和 TL 签字 | 整理时零提交；旧批准不能跨轮生效，终验可回查。对应 S09、S10 |

**先复核两处容易误判的地方。**

- [进度测试](../tests/progress.test.mjs) 现有仅备注场景断言最新一条记录的 blocked 为空。分开观察“这次有没有填”和“任务当前是否阻塞”。对照 [工作流](../lib/workflow.ts) 的 progressView、[网页](../app/page.tsx) 的 isBlocked 与日报。不能仅凭历史中还有阻塞文字判定通过。
- [工期测试](../tests/schedule.test.mjs) 已覆盖领取后任务版本变化导致旧批准失败。这里刻意省去领取等推进版本的动作，单独判断申请被替换时的行为。检查 scheduleVerdict、客户端 schedule approve 实参和服务端实际选中的申请。若旧端无法携带申请 ID，记录协议缺口，不能用重读后自动批准最新项来补救。

### 交付与停止条件

1. 在本节追加脱敏记录。每个发现写明基线、身份与入口、原话、实际动作及对象、回读、预期、证据位置、影响与后续编号。未执行写“未测”，源码推断写“静态发现”。不读取真实令牌、客户数据或生产库。
2. 另核对需求版本与归档。派发后编辑新版，检查旧任务基线、需求当前版本、子任务验收后需求阶段。只在隔离样例验证归档与删除的历史影响。记录到 XT-404 或 XT-402，避免重复建单。
3. 将 [产品方案第 11 节](v2/README.md) 的初审与终验人、整体验收、可见范围、自动排期四项分别记录为“已确认及依据”或“待 TL 决定及影响”。[ADR-007](adr/README.md#adr-007) 另记兼容与回退结论。建议不能代替签字；未决项只阻塞依赖该决定的部分。
4. 交接时明确首个可实施改动、对应反例及未验收项。有待决事项时保留在 TODO。没有要求开发时到此停止。跨宿主签收按 [XT-306](#xt-306) 留证。

2026-12-18 · 文档整理 Codex · 基线 main eea4e65。归档产品目标、原型截图、验收矩阵及 [ADR-007 提案](adr/README.md#adr-007)。仅文档，未修改现行协议。原型走查记录来自独立样机；待 TL 评审与研发认领，未进行真实 Agent 联调、发布或上线验收。

**交接补充**　基线 eea4e65。Codex 核对了进度与工期测试中的现有断言，补充上面的复现路径。尚未运行隔离复现或真实 Agent 验收。下一步先核对 S06、S07 的实际回读，记录差距。

### 2026-12-20 隔离复现实测与待决清单（负责人：Antigravity，基线 main eea4e65）

**验证层级说明**　在完全隔离的临时目录与随机回环端口启动生产构建（`next start` + `node init.mjs`，未触碰工作区 `.local` 与 `3100` 端口），以 `tl / lin / chen / review` 四套隔离令牌驱动 `skills/xteam/scripts/team.py` 及 HTTP 接口执行端到端回读；既有 `pnpm test`（122/122）与 `python3 tests/cli-smoke.py` 均通过。真实多 Agent 宿主（Codex / Claude Code / DSH）自然语言触发记为**未测**（归 [XT-306](#xt-306)）。本轮按规范未修改现行正式协议。

**逐项复现与回读记录**

1. **私有草稿与派发去重（S01、A01 · 已对齐基线）**：`tl` 执行 `team.py draft`（`goal="Google 登录后回到原页面", project="移动端"`）生成草稿 `#1`；回读 `tl drafts` 为 1 条，`lin` 与 `chen` 执行 `list` 可见任务均为 `0`，`/api/notifications` 为 `0` 条。随后 `tl` 执行 `assign 1` 生成任务 `#1`（`assignee="lin", requirement=1, requirementVersion=2, version=0`），再次对草稿 `#1` 重复执行 `assign` 返回 `HTTP 409 {"error":"此需求已派发，任务编号 1"}`，未产生第二份任务。
2. **本人领取与反代领（S04、A03、A04 · 已对齐基线）**：`chen` 执行 `claim 1 0` 返回 `HTTP 404 {"error":"任务不存在或不可见"}`；`tl`（兼开发权限）执行 `claim 1 0` 返回 `HTTP 403 {"error":"TL 只能操作派发给自己本人的任务"}`；`lin` 执行 `claim 1 0` 成功后 `status=1, version=1`，重放旧版本 `claim 1 0` 返回 `HTTP 409`，`history` 仅 1 条 `claim` 事件。
3. **普通进度上报冲掉开放阻塞（S06、A05 · 实测确认差距 → 归 XT-402）**：
   - `lin` 执行 `progress 1 1 --blocked "测试环境尚未开通"` → 回读 `latest_progress.blocked="测试环境尚未开通"`，`tl` 执行 `report daily` 的 `blocked` 数组含任务 `#1`。
   - `lin` 随后执行 `progress 1 2 --done "登录页写好了"`（未传 `--blocked`）→ 回读 `progress_reports` 虽保留 2 条历史，但最新行 `latest_progress.blocked` 落库为 `null`，**`report daily` 的 `blocked` 数组立即变为空 `[]`**（Web 端 `app/page.tsx:615` `isBlocked` 及表单 `app/page.tsx:1362` 留空补 `blocked=null` 同样使风险立即消失）。2.0 预期：未提及阻塞时保留开放阻塞，须显式解除才关闭（证据：`lib/workflow.ts:343-361, 2857-2868`，`skills/xteam/scripts/team.py:408-411`）。
4. **同任务版本下替换申请被旧批准误批（S07、A06 · 实测确认三处同类差距 → 归 XT-402）**：
   - **工期申请（实测）**：任务 `version=3` 期间，`lin` 执行 `schedule apply 1 3 "等环境延后一天" --due 2026-12-23`（生成申请 `#1`）→ `schedule cancel 1 3` 撤回 `#1` → `schedule apply 1 3 "联调需顺延三天" --due 2026-12-25`（生成申请 `#2`，任务 `version` 仍为 `3`）。`tl` 在旧会话执行 `schedule approve 1 3 "同意延一天到23号"`，回读显示**申请 `#2` 被设为 `approved`，任务 `spec.due` 被改写为 `2026-12-25`（`version=4`）**，与 `tl` 批准意图（`12-23`）不符（证据：`lib/workflow.ts:174-176, 2575-2582`，`team.py:136-141`）。
   - **转接申请（实测 + 静态发现）**：任务 `version=4` 期间，`lin` 申请转给 `chen`（申请 `#1`）→ `cancel` 撤回 → 改申请转给 `tl`（申请 `#2`）；`tl` 执行 `transfer approve 1 4 "同意转陈宇"`，回读显示**误批准 `#2`，任务 `spec.assignee` 变为 `"tl"` 而非 `"chen"`**（证据：`lib/workflow.ts:112-114, 2431-2438`）。另**静态发现**外部渠道快捷回调 `lib/channels/bridge.ts:143-171` `decideTransfer` 连任务 `version` 亦未校验，直接取最新 `pending`，存在同类误批风险；且 `report daily` 的 `pending.counts` 尚未统计待审 `transfer_requests`。
   - **技术方案评审（实测）**：任务 `version=6` 期间，`lin` 提交方案 `#1` → `tl` `design reject` 退回 → `lin` 重提方案 `#2`（任务 `version` 仍为 `6`）；`tl` 旧会话执行 `design approve 1 6 "旧窗口误点批准"`，**直接批准了未审阅的方案 `#2`**（证据：`lib/workflow.ts:190-192, 2693-2700`）。
5. **逐轮提交、自审拦截与需求版本/收口（S08–S10 · 部分对齐，缺口归 XT-404）**：
   - `tl` 编辑需求 `requirements version 1` 生成 `v3` 后，回读任务 `#1` 的 `spec.requirementVersion` 仍冻结为 `2`（未静默覆盖）；`lin` 第一轮提交 `#1` 被 `review` `fail` 打回（`returns=1`）并重提第二轮 `#2` 后，对旧轮执行 `pass --submission 1` 返回 `HTTP 409 {"error":"此轮提交已失效，请审核最新一轮"}`；`tl` 对本人名下任务 `#2` 执行 `pass` 或 `accept` 均返回 `HTTP 403 {"error":"不能审核或验收本人交付的任务"}`。
   - **差距**：① `pass/fail/accept/reject` 的 `--submission` 当前仍为可选参数（省略时默认取最新轮）；② 任务 `#1`（需求 `#1` 唯一关联任务）经 `accept` 终验为 `status=3` 后，回读 `GET /api/requirements/1` 的 `stage` **仍停留在 `"dispatched"`**，缺少需求级「待整体验收 → 已完成」收口以及 `v2` 执行基线 vs `v3` 未生效提案的变更决策记录（归 [XT-404](#xt-404)）。
6. **需求删除对已验收历史与日报的破坏（A12 · 实测确认差距 → 归 XT-402）**：
   - 删除前当日 `report daily` 的 `status_changes.total = 26`；对含已完成任务 `#1` 的需求 `#1` 执行 `requirements delete 1` 先返回 `409` 提示二次确认，传 `--confirm` 后返回 `{"deleted_tasks":[1]}`，此时 `GET /api/tasks/1` 变为 `404`，当日历史日报 `status_changes.total` **从 `26` 骤降至 `4`**（物理级联 `DELETE` 抹除了已完成任务的提交、进度与验收审计，证据：`lib/workflow.ts:1486-1505`）。2.0 预期：含已认领/已验收记录的需求应走软归档，退出当前活跃列表但保留历史证据与历史日报重建。

**产品方案第 11 节四项取舍与 ADR-007 决策清单**

| 事项 | 当前状态 | 依据或待决影响 |
|---|---|---|
| 1. 同一合格 TL 初审及终验 | **现行已确认默认允许，严格项目策略待 TL 决定** | 第六轮已落地允许非交付人 TL 完成初审+终验并禁自审；是否新增组织/项目级“初审与终验须不同人”开关待 TL 决定（不阻塞 XT-402） |
| 2. 需求逐条整体验收 | **已确认** | 多项独立整体验收。单项允许 TL 明确一并确认并分别留痕 |
| 3. 同事信息可见范围 | **已确认** | 跨人依赖仅显示满足状态与协调人。见 [ADR-008](adr/README.md#adr-008-需求整体验收与跨人依赖) |
| 4. 2.0 首发不含自动排期 | **已确认** | 按团队分阶段原则确认：首发完成基础协作闭环与连续时间轴人工/申请式调期，智能排期与代码自动提炼列入后续增强阶段 |
| 5. [ADR-007](adr/README.md#adr-007) 审批绑定 | **已采用** | 缺 request 拒绝，旧目标冲突后须重新读取，普通同步保留开放阻塞 |

**最新交接**　产品取舍已确认，XT-402 至 XT-405 已进入集成验证。保留原复现证据。真实宿主验收仍按 [XT-306](#xt-306) 执行。

## XT-402

**跨端写入与恢复**　依赖 XT-401 中对应业务规则和兼容性决定。

建议先交付 S07 工期申请这一条路径。先写同版本替换申请的反例，再贯通 Skill 指令、客户端、服务端和 Web。新旧申请均须能回读，只有明确批准仍待处理的目标才改变承诺日期。检查方案、转接和 [外部通知动作](../lib/channels/bridge.ts) 的同类路径。另按 S06 区分省略与明确解除，保留旧记录和客户端兼容说明。

检查申请绑定、归属、自审、重试、阻塞和归档，覆盖 Skill、Web 与通知动作。

**验收**　A02–A06、A11–A14 和 S03、S04、S06、S07、S12 的服务端与客户端反例通过；旧任务可继续交付。用例见 [正式版 A](v2/README.md)、[真实 Agent S](v2/AGENT-ACCEPTANCE.md) 和 [界面基准](v2/UI-ACCEPTANCE.md)。

- 2026-12-20　负责人：Antigravity　基线 main eea4e65　**XT-402 全栈落地（Skill 协作协议 + `team.py` + 服务端状态机 + 外部通知桥 + Web 参数同步）**：
  - **存储与迁移（`lib/store.ts`）**：`syncXt402` 无损补列 `progress_reports.blocked_mode`（`NULL` 保留迁移前旧语义不重解释，新写入区分 `'set'|'keep'|'clear'`）与 `tasks`/`requirements` 的 `archived_at`、`archive_reason`。
  - **服务端契约与权限加固（`lib/workflow.ts`、`lib/channels/types.ts`、`lib/channels/bridge.ts`、`modules/notify-telegram/index.ts`）**：① `schedule / design / transfer` 的 `approve/reject` 强制要求 `request` 目标申请编号（旧客户端缺省返回 400 拒绝危险写入并提示升级 Skill 或走 Web，`S12`/`A14`），指定申请已撤回或已处理时返回 409 并指明是否存在新待审申请（`S07`/`A06`），Telegram 转接审批按钮编码 `tr:approve:<task>:<request>` 并在回调桥强校验；② `progress` 省略 `blocked` 时保留 `active_blocked` 开放阻塞，仅显式传 `unblock:true` 或 `blocked:null/""` 才解除，任务详情与 `report daily` 共用 `resolveActiveBlocked`（`S06`/`A05`），日报 `pending` 补齐 `transfer_requests`；③ 修复 `tl+dev` 与 `admin+dev` 可越权代领/代报/代交他人任务的漏洞，补齐旧无 `submissions` 任务转接后的提交人自审拦截（`A03`）；④ 含已认领/进行中/已完成任务的需求删除转为软归档（`stage='archived'`），退出活跃看板与活跃需求列表但完整保留提交证据与历史日报重建（`A12`）；⑤ 任务响应统一返回 `allowed_actions`、`pending_targets` 与 `active_blocked`（`ADR-007`）。
  - **Skill 协作协议与客户端（`skills/xteam/SKILL.md`、`references/api.md`、`references/work.md`、`references/planning.md`、`scripts/team.py`）**：写明「零写入预览 vs 私有草稿 vs 无歧义指令一次执行（不机械二次确认）」与按需分层取上下文规则；`team.py` 的 `schedule/design/transfer approve|reject` 必填 `--request ID`，`progress` 新增 `--unblock`（与 `--blocked` 互斥）。
  - **Web 最小参数对齐（`app/page.tsx`）**：工期/方案/转接审批弹窗锁定打开时的 `request` 编号；进度表单移除留空自动清阻塞逻辑，改为显式勾选「解除当前阻塞」；`isBlocked` 对齐 `active_blocked`；需求归档提示文案同步。
  - **验证证据**：新增 `tests/xt402-reliability.test.mjs`（5 组反例与契约测试），全量 `pnpm test` 130/130 通过，`pnpm build` 类型检查与生产构建通过，隔离随机端口 `python3 tests/cli-smoke.py`（已覆盖 `--request` 与普通进度保留阻塞 + `--unblock` 解除）通过。
  - **未验收项与下一步**：真实多 Agent 宿主（Codex / Claude Code / DSH）自然语言触发及浏览器人工验收待做（归 XT-306 与 TL 签收）；下一步进入 [XT-403](#xt-403)（轻量按需查询、跨宿主任务恢复与 2.0 团队工作台接线）。

## XT-403

**Skill 上下文与团队工作台**　接入 XT-402 的权限、可用动作与回执。先演练开发者在另一宿主说“继续刚才的登录任务”。唯一匹配时给出执行基线、最新进度、阻塞、证据缺口和下一责任人；同名时只列可见候选并等待选择。TL 工作台用同一任务号核对。

实现按身份读取、跨宿主恢复、待办和审批入口，支持工作台到明细回查。

**验收**　S01、S05、S11，W01–W03、G02；同一人从两个入口看到一致的执行版本、责任人和下一步。用例见 [正式版 A](v2/README.md)、[真实 Agent S](v2/AGENT-ACCEPTANCE.md) 和 [界面基准](v2/UI-ACCEPTANCE.md)。

**2026-12-20 原型视觉还原**　Codex 接续 main eea4e65 的工作区改动，共用 XT-405 的时间轴组件。正式工作台按 Xteam.html 恢复居中布局、优先处理和交付进度双栏、快捷视图、只读排期预览及全局 Skill 接入。每栏默认显示四项，可展开。保留审核和项目管理入口，不移植原型模拟身份与重置操作。数据与授权继续由服务端决定。

**核验与交接**　[UI-12 至 UI-16](v2/UI-ACCEPTANCE.md#正式应用与原型视觉对照) 记录验收条件。隔离生产构建通过。Chrome 同尺寸对照原型与林青工作台，内容宽、标题、指标卡、双栏起点与 UI-12 一致。本轮 pnpm test 139/139，Chrome 覆盖四种身份及五种宽度，快捷筛选分别命中 2 条阻塞、1 条改期、4 条完成。回退时一并撤回 app/page.tsx、app/layout.tsx 和 app/v2 内本轮界面变化，保留既有统一导航。没有后端、数据库或 Skill 命令迁移。真人视觉签收、实机触摸和跨 Agent 验收仍待进行。

**2026-12-20 集成记录**　Codex 接续 main eea4e65 工作区既有改动。在原有隔离测试和接口上接入默认工作台、身份待办、指标下钻、搜索和任务深链。用同一人的 workbench、resume T-编号、Web 详情核对执行版本、阻塞及下一步。同名只给可见候选。浏览器抽查 TL、开发者和审核者入口，未用真实登录凭据。下一步按 S05 在两个实际宿主中交接同一任务并保留脱敏回执。

**共享验证记录（XT-403 至 XT-405）**　pnpm test 139/139，pnpm build 通过。确认 3100 空闲后，隔离执行 python3 tests/cli-smoke.py 和 python3 tests/xteam-skill-contract.py 均通过。Playwright 使用隔离生产构建、合成身份和本机回环，验证范围见各项。没有执行真实宿主联调、性能预算、人工签收或发布。

## XT-404

**需求派发、版本与整体验收**　依赖 XT-402、XT-403。以 TL “先别派 → 预览三项 → 确认派发”为入口。预览后换负责人或修改基线，再确认旧预览，验证没有误派。逐项核对需求池与开发者收到的编号和版本。

交付项映射、派发预览、变更影响、交付证据与需求收口同步支持 Skill 和 Web。

**验收**　A01、A02、A07–A09，S01–S03、S08–S10，R01–R04、D01–D04；完成任务不自动声明上线。用例见 [正式版 A](v2/README.md)、[真实 Agent S](v2/AGENT-ACCEPTANCE.md) 和 [界面基准](v2/UI-ACCEPTANCE.md)。

**2026-12-20 集成记录**　Codex 接续 main eea4e65 工作区既有改动。新增批量预览与摘要复核、需求范围签收及依赖摘要。对照 [接口](ARCHITECTURE.md#协作接口增量) 和 [ADR-008](adr/README.md#adr-008-需求整体验收与跨人依赖)。tests/xt404-delivery.test.mjs 覆盖预览过期、重复确认、单项双记录、多项回滚和旧范围拒绝、跨人隔离、版本沿用与调期。CLI 冒烟从预览到单项合并验收。下一步由 TL 验证三项派发、换人重预览、打回重提、单独签字。撤回项不会自动移出范围，尚无单独移出流程。

## XT-405

**连续排期与任务视图**　可先验证滚动与窄屏。接入 XT-403 查询与 XT-402 审批后，分别从时间轴和 Skill 发起同样的改期，核对待批、批准和取消后的日期。仅按需求分组依赖 XT-404。

统一看板、列表和时间轴筛选；拖动与 Skill 调期走相同权限及审批。

**验收**　A10、T01–T05、B01–B03、G01、G03；新旧日期、未排期、周末、跨月与窄屏均可核对，正式版不能只覆盖演示窗口。用例见 [正式版 A](v2/README.md)、[真实 Agent S](v2/AGENT-ACCEPTANCE.md) 和 [界面基准](v2/UI-ACCEPTANCE.md)。

**2026-12-20 统一导航修订**　Codex 接续 main eea4e65 工作区，对应 XT-403、XT-405。七个页面共用 ResponsiveShell，统一标题、筛选、弹窗与列表。折叠偏好仅写本地 xteam.sidebar.collapsed。手机采用原生抽屉，收件箱仍为弹窗。原顶部的管理操作移入更多菜单。统一搜索沿用可见任务与需求范围，未改服务端、Skill 协议或数据库。回退时一并还原本次 page.tsx、ResponsiveShell、WorkbenchView 和 v2-tokens.css 的界面差异，保留原工作区其他改动。

**验证与下一步**　隔离 pnpm build、pnpm test 139/139、git diff --check 通过。Chrome 使用同一套本地合成数据，四身份、五种宽度下逐页走查。桌面八项文字左缘均为 49px，折叠刷新与手机切回桌面保留偏好。验证搜索 T-2 的角色差异、TL 打开 R-1、连续八轮搜索与 Esc、Agent 接入及展示模式。按 [UI-01 到 UI-11](v2/UI-ACCEPTANCE.md#正式应用统一导航验收) 等待用户体验签收。真实 Agent、触屏实机、其他浏览器和发布未验。

**2026-12-20 集成记录**　Codex 接续 main eea4e65 工作区既有改动。在独立模块基础上接入任务数据、共享筛选、TL 直接调整与开发者申请。保留经典日程。Playwright 在 1440px 切换工作台、时间轴与看板，时间轴横向滚动 640px，TL 从详情将截止日从 2027-01-05 改至 01-06 后 API 回读一致。390、768px 开发者工作台、排期和详情未见整页横向溢出，1280px 抽查审核入口。下一步人工验证拖动取消、触屏、键盘和两端同时审批，按 T01–T05 记录。

**2026-12-25 视图修订**　Qoder 接续 main c6b05fd，提交 15eec43 至 133d1bf。逾期不再覆盖任务状态：时间轴状态药丸始终显示待办/开发中/待初审/待验收，逾期以风险圆点和"逾期"小标签叠加；经典日程任务条同样显示实际状态，逾期天数保留在悬停与无障碍标签。周视图改为本周（周一至周日）占看板 70%、前后各约 15% 的定宽视窗，列宽按看板宽度自适应，本周列带浅色标记；左上角月份标题改为日历弹窗，选日期跳到所在周。看板与时间轴共用工具栏新增按项目筛选；登录后所有角色默认进入连续时间轴。修复按项目筛选与统计把未登记项目的任务按哈希归入前三个项目的问题，现严格按项目 ID 或名称匹配。回退时按提交逐个 revert，四项界面改动相互独立。

**验证与下一步**　每项提交前 pnpm test 150/150 与 pnpm build 通过；周视窗提交的中间状态单独通过测试与 tsc。Playwright 在 1280px 以团队负责人、客户端开发、独立审核三种演示身份核对默认页、日历选 2027-01-02 跳周、日/月切回周、折叠周末、按项目筛选 10→5 项；820px 窄屏可横向滚动。真实 Agent、触屏实机与发布未验。人工验收仍按 UI-12 至 UI-16 签收。

- 2026-12-20　负责人：Antigravity　基线 main eea4e65　**并行线 B 基础模块先行落地（零侵入 `app/page.tsx`）**：新增独立目录 `app/v2/`，拆分交付 2.0 视觉规范 `app/v2/v2-tokens.css`（`.xt2-*` 命名空间，覆盖色彩/字号/4px 间距/768px 与 1200px 断点/底部导航/减弱动态效果）、纯函数时间轴计算引擎 `app/v2/timeline-model.ts`（连续跨周跨年日期、周末展示与折叠计数、日/周/月列宽缩放保位、今天 1/3 视口定位、未排期分流、按成员/项目/需求分组、不重叠泳道排布、拖动改期预览与取消零副作用、倒挂日期冲突拦截）、交互组件 `app/v2/TimelineView.tsx`（固定成员列、空白拖拽浏览、键盘 `←/→` 等价改期预览、窄屏日期列表切换、未排期抽屉）及响应式工作区壳层 `app/v2/ResponsiveShell.tsx`；新增 `tests/v2-timeline.test.mjs` 覆盖 T01–T05、A10、G03 核心逻辑。未验收项：待 XT-402/XT-403 契约确认后接入真实工作台路由与改期写入接口，并执行浏览器桌面/窄屏真机走查。

## XT-406

**启动时隔离线上和演示**　2026-12-20，Codex 接手 main 7c1ad8e，包版本 0.1.0。范围为 2.0 部署入口，保持 XT-401 至 XT-405 的任务编号、状态和验收权限。开发完成，待人工验收，未发布。

- 启动命令、配置、初始负责人和邀请码见[部署手册](DEPLOYMENT.md)。scripts/start.mjs 负责预检与初始化，lib/runtime.ts 解析模式与目录。生产固定 Google 会话及个人令牌，演示预置 18 个任务。旧版邮箱、静态团队文件及数据通过 dev:local 维护，不自动迁移。
- 自动验证通过。pnpm test 共 139 项，pnpm build 成功。pnpm test:runtime 使用同一构建分别启动与重启，覆盖配置缺失、模式冲突、数据目录不符、拒绝演示令牌、模拟 Google 会话、受邀邮箱校验与个人令牌持久化。两个 Python 脚本 cli-smoke.py 和 xteam-skill-contract.py 均通过。
- 浏览器抽查使用 Chrome 和临时库。团队负责人 1440px、陈宇 1280px、林青与独立审核 390px 均能选择身份进入工作台，页面无横向溢出。线上 1440px 仅展示 Google 登录入口。没有连接真实身份项目。
- 下一步由部署负责人按[发布门槛](DEPLOYMENT.md#发布门槛)验证域名、身份、数据卷与恢复，再由 TL 核对跨宿主协作。真实 Agent、真实登录和部署验收未完成，保留在 TODO。失败按[备份与回退](DEPLOYMENT.md#备份与回退)处理。

## XT-407

2026-12-24，Codex，基线 main 078ec95，0.1.0。按最新要求收敛为全员北京时间及中国大陆工作日，取消此前的多国选择方案。

- 原先只跳周末。启动器现自动同步当年、次年的休息日和补班，服务端与前端共用日历。调整单项和批量派发、改期、待验收任务截止日，工作台、时间轴和经典日程自动回读。兼容与回退见 [ADR-010](adr/README.md#adr-010-中国工作日历)，同步范围见[部署说明](DEPLOYMENT.md#日历更新)。
- 按用户要求，最终版本未运行测试、构建或浏览器验收。此前多国方案的验证不作为当前版本验收依据。未发布。下一步由 TL 核对实际部署环境的自动同步、补班和跨假期验收截止日。

## XT-408

**任务变更所属项目（接口与 Skill）**　2026-12-25 立项，待认领，基线 main 133d1bf，0.1.0。目标用户为 TL 与管理员：把未完成的已派发任务移动到另一个已存在项目，网页与 Skill 走同一接口。现状是 `spec.project`/`spec.projectId` 在派发时固定，任务级接口没有变更项目的入口；转接（换开发）已有接口，不在本单范围。

- 范围：新增 `POST /api/tasks/{id}/move`，入参 `{version, project, reason?}`，`project` 为目标项目 ID 或名称。仅 TL/admin 可调（403）；`version` 不一致 409；已完成任务 409；目标项目不存在或与当前相同 400。成功后写回 `spec.project` 与 `spec.projectId`，`version+1`，记录 `move_project` 事件，向原项目与新项目负责人发通知（排除操作者本人，复用 [ADR-001](adr/README.md#adr-001-人员归属与统一接口) 的通知约定）。`GET /api/tasks` 的 `allowed_actions` 对 TL/admin 增加 `move`。不改负责人、不改排期、不自动新建项目；任务关联的需求仍属原项目。
- 非目标：开发者申请移动项目（2026-12-25 已确认暂不开放，仅 TL/管理员可直接移动；后续如需开放再参照转接审批流程另立决策并补 ADR）；按项目分组拖拽（见 TODO 后续范围）。
- 兼容与回退：纯新增接口与事件类型，旧客户端忽略未知事件即可；回退时删除路由与 Skill 命令并隐藏页面入口，已移动任务保留当前 spec，不做数据回滚。
- Skill 同步：`scripts/team.py` 增加 `tasks move 编号 项目 [--reason]`；更新 `references/api.md`、`SKILL.md` 与 [ARCHITECTURE](ARCHITECTURE.md) 任务接口表；`tests/cli-smoke.py` 覆盖直移与 409。
- 验收：`tests/workflow.test.mjs` 新增开发者调用 403、已完成 409、版本过期 409、同项目与不存在项目 400、成功后 spec/version/事件/通知正确、开发者可见范围不变；CLI 冒烟通过；`pnpm test`、`pnpm build` 通过。
- 状态：开发完成，待 TL 验收，未发布。权限已确认：仅 TL/admin 可移动，开发者无入口。
- 2026-12-25 开发记录　Qoder，基线 main 133d1bf。`lib/workflow.ts` 新增 `moveProject` 校验与 `POST /{id}/move` 路由（紧邻转接），`allowed_actions` 对 TL/admin 增加 `move`；`lib/notify.ts` 与 `page.tsx` 事件名映射补 `move_project`。`tests/governance-notify.test.mjs` 新增用例：开发者 403、审核不可见 404、版本过期 409、同项目 400、项目不存在 404、TL 直移后 spec/version/事件正确、通知原/新项目负责人且不含操作者、已完成 409。`team.py` 新增 `move` 命令，`api.md`、`SKILL.md`、[ARCHITECTURE](ARCHITECTURE.md) 同步；`tests/cli-smoke.py` 覆盖 TL 直移与开发者被拒。验证：pnpm test 151/151、pnpm build、python3 tests/cli-smoke.py 通过。未验证：真实 Agent 调用 `move`、通知邮件主题实际投递。下一步：XT-409 页面入口。

## XT-409

**看板快捷操作入口：转接与移动项目**　2026-12-25 立项，待认领，依赖 XT-408。目标用户为 TL 与开发者：不打开详情侧栏即可在看板、列表和时间轴上转接任务或移动项目。现状是转接只能在详情侧栏发起，移动项目尚无接口。

- 范围：看板卡片与列表行右上角增加「⋯」菜单，按服务端 `allowed_actions` 显示可用项：TL/管理员看到转接、移动到项目、打开详情；开发者只看到申请转接与打开详情，有待审批申请时增加撤回；独立审核只有打开详情；已完成任务不显示转接与移动。转接复用现有 `transfer` 弹窗，新增"移动到项目"弹窗（选项目、原因可选，目标项目有默认负责人时提示但默认不改负责人，避免静默换人）；时间轴任务条悬停卡提供同样入口；详情侧栏动作列表补充移动项目。移动成功后看板、列表、时间轴与项目页统计经 `refresh()` 回读一致，409 时提供"重新读取"。
- 非目标：跨行拖拽改负责人或改项目，时间轴拖动仍只表示改期。
- 兼容与回退：仅 `app/page.tsx`、`app/v2/TimelineView.tsx` 与样式；回退时还原对应提交即可，不涉及服务端与数据。
- 验收：Playwright 以 TL、开发者、独立审核三身份在 1280px 与 390px 核对：TL 从看板移动任务后三处视图与项目页统计同步；开发者可见转接入口、不可见移动入口；已完成任务两项均不可用；版本冲突提示可重新读取。`pnpm test`、`pnpm build` 通过。
- 状态：开发完成，待 TL 验收，未发布。
- 2026-12-25 开发记录　Qoder，基线 main 5358016。转接动作抽成 `transferActions`，详情侧栏与卡片菜单共用；新增 `quickActions`（转接相关 + 服务端 `allowed_actions` 含 `move` 时的移动项目）。看板卡片与列表行外层加 `.cardwrap`，右上角「⋯」打开"任务操作"弹窗（打开详情、转接/申请转接/撤回/批准/驳回、移动项目），避免按钮嵌套。新增"移动项目"弹窗：显示当前项目与负责人，目标项目下拉排除当前项目并标注默认负责人，原因可选，说明不改负责人与排期；提交经 `runReq`，409 自动刷新。时间轴任务条支持右键打开同一菜单（工作台只读预览不启用），悬停卡提示一行。验证：pnpm test 151/151、pnpm build 通过；Playwright 1280px：TL 卡片菜单显示打开详情/转接任务/移动项目，将 #17 从增长与运营移到移动端后 API 回读 projectId、version+1、`move_project` 事件正确且负责人不变；开发者菜单只有打开详情/申请转接；开发者时间轴右键菜单同为两项。未验证：390px 窄屏下「⋯」与弹窗布局、独立审核身份菜单、键盘操作右键菜单的等价入口。
