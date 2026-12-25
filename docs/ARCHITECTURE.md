# 技术设计与接口

## 已落地的最小架构

Next.js App Router 和 Python 标准库客户端共用 REST API。app/page.tsx 展示操作，app/api/[...path]/route.ts 解析请求，lib/identity.ts 负责身份解析与组织配置，lib/store.ts 负责 SQLite 结构与迁移，lib/workflow.ts 保留权限校验、状态流转及事件持久化。Zod 校验输入。

### 启动边界

见 [ADR-009](adr/README.md#adr-009) 和[部署手册](DEPLOYMENT.md)。scripts/start.mjs 先设置运行模式、校验配置与目录，再初始化数据并启动 Next。lib/runtime.ts 统一解析目录，SQLite、附件与演示身份共用同一目录根。生产库记录身份来源并校验初始负责人。应用路由按进程模式校验数据标记，客户端无法通过请求指定模式。NODE_ENV 仅区分开发和构建运行。

任务表 tasks 存派发快照 spec、状态 status、乐观版本 version、交付打回次数 returns 及本轮初审结果 approved。events 按顺序记录操作者、动作、内容和 UTC 时间。写入使用 BEGIN IMMEDIATE，在事务内核对版本、权限和状态并追加记录。版本号是任务操作序号，revision 是交付代码版本，两者独立。

## 注册登录与退出

GET /api/auth/config 公开模式和浏览器登录配置。线上返回 supabase，校验 HS256、issuer、有效期、用户、邮箱、Google 提供方、角色和受众，按组织成员授权。退出时撤销当前访问令牌，并由客户端退出 Supabase。Skill 使用本人签发的个人令牌。生产拒绝演示密钥、旧 Cookie 和组织自建。

演示返回 demo，POST /api/auth/demo 接受四个角色之一，要求本机 Host、同源 Origin（若提供）与 x-xteam-demo 请求头。生产该路径返回 404。两个模式均关闭旧邮箱准入与模拟邮件入口。XT-107 仅在 dev:local 下维护。

## 组织与成员管理

成员生命周期落在本地组织库：lib/store.ts 的 organizations、members、memberships、invitations 表，lib/org.ts 提供服务端接口，lib/identity.ts 每次请求重查成员状态。角色为 admin、tl、dev、review 的组合，memberships.roles 存 JSON 数组，同一人可在同一组织兼任多角色；Identity 暴露 roles 数组与展示用主角色 role，看板按 roles 计算可用操作。team.json 仍是组织与项目的配置锚点：存在时先校验解析，首次使用时把组织与成员导入组织库（只补缺，不覆盖库内的移除与角色变更），TL 同时获得 admin 角色以便管理成员，可经角色变更分离；删除 team.json 后静态成员凭据失效、旧演示数据原样保留，回退语义不变。演示模式把 tl、lin、chen、review 映射到组织库的 demo 组织（TL 兼 admin），可经成员管理接口调整角色，等价演示多角色边界。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/orgs | 已验证用户，生产禁用 | 建组织，创建者成为管理员，可自选初始角色与项目（项目负责人限本人） |
| POST /api/invitations | TL 或组织 admin | 生成邀请：邮箱、姓名、角色、过期时间（60 秒至 30 天，默认 7 天），返回一次性邀请令牌 |
| POST /api/invitations/accept | 邀请令牌 | 接受邀请加入：本地模式凭邀请令牌换取一次性个人凭据；Supabase 模式须已验证会话且邮箱与邀请一致。曾被移出的成员凭新邀请重新加入 |
| POST /api/members/remove | TL 或组织 admin | 移除成员，所有请求重查状态，现有凭据立即失效 |
| POST /api/members/roles | TL 或组织 admin | 变更角色，多角色即时生效；已移除成员须先重新邀请 |

关键规则：过期或已使用的邀请被拒（403/409）；已移除成员凭据立即失效（403）；跨组织读写与成员管理被拒，任务归属继续按 task_orgs 过滤；交付人不能对本人交付的任务 pass/fail/reject/accept（lib/workflow.ts 在角色校验后做独立性校验）；初审与最终验收可由同一人完成（第六轮：TL 为最终把关人），自审约束仅剩「不能审本人交付」。同一凭据属于多个组织时暂不支持切换（409），组织切换留给团队看板任务（XT-106）。400 参数错误，404 邀请或成员不存在，409 编号或邀请重复。

## 个人令牌

个人令牌供脚本与 Agent 长期代表本人调用 API。lib/store.ts 新增 personal_tokens 表（id、member、org、hash=SHA-256 摘要、purpose 用途标记、prefix 掩码前缀、issued/expires、revoked），lib/auth.ts 的 handleTokens 提供三个服务端接口：POST /api/tokens 签发（已登录成员即可，purpose 可选 64 字符内标记，expires_in 60 秒至 30 天，默认 30 天）、GET /api/tokens 列表（只含前缀掩码与元数据，不含摘要与明文）、POST /api/tokens/revoke 撤销（仅限本人令牌）。明文只在签发响应出现一次，服务端库表、日志、错误与列表都不含明文。认证链上 Bearer 先按摘要匹配 personal_tokens（lib/identity.ts 的 tokenIdentity，数据库文件不存在时跳过以保持缺配置 401 语义），命中后校验未撤销、未过期，再重查该成员在签发组织的 membership 当前角色与状态；未命中回落 Supabase 会话验证或演示凭据。令牌不携带角色声明，签发与撤销请求经 Zod strict 校验拒绝未知字段（含 roles），角色只来自服务端 membership，移除成员后其全部令牌立即失效。
## XT-107

以下邮箱准入流程仅限旧版开发模式，线上与演示遵循上方启动边界。

**邮箱注册与准入 · 单组织，已实现（真实 SMTP、Supabase 回归与跨设备联调待验收）**

采用 [Better Auth](https://better-auth.com/docs/integrations/next) 作为应用内认证库，复用现有 Next.js 与 node:sqlite 库。Xteam 保留页面、成员准入、组织角色、任务权限、审计与个人令牌管理。此流程不依赖 Supabase，也无需单独部署认证服务。实现落在 lib/betterauth.ts、lib/admission.ts、lib/mailer.ts，前端入口在 app/page.tsx 与 app/api/auth/core/[...all]/route.ts。

### 申请与激活

1. 公开申请页收集名字和邮箱，按规范化邮箱查重，创建待审成员记录并通知 TL。关闭 Better Auth 的公开邮箱注册入口（`emailAndPassword.disableSignUp`）。申请不签发任何凭据。
2. TL 拒绝时保留审计记录，成员状态标为 `removed`，允许重新申请。批准时默认授予 `dev`，由受信任的服务端流程创建或关联认证身份并发送首次设密邮件。批准和激活分开记录，设密完成前不开放业务权限。
3. Better Auth 负责密码存储、校验、重置和 Web 会话。首次设密与忘记密码共用邮件投递及一次性链接规则。链接绑定账号与用途，有效期 24 小时，成功消费后失效，补发使旧链接失效。仅已批准待激活成员可首次设密，仅已激活成员可重置。需验证库的默认行为，缺少的失效控制由服务端补齐，不维护第二套密码表。
4. Nodemailer 通过不入库的 `.local/smtp.json` 配置 SMTP。仅显式本地演示模式允许在受限的本机模拟收件箱查看链接。公开回执、日志和正式环境均不得显示完整链接。投递失败保留审批结果，允许补发。
5. 账号邮件统一在 `lib/account-email.ts` 渲染：新申请、批准设密、直接邀请、申请被拒、重置密码五类，HTML 内嵌品牌标识（CID 附件，不依赖远程图片），正文与 HTML 同构，链接 24 小时有效且仅可消费一次。
6. TL 主动邀请：`POST /api/invite`（仅 TL）填收件邮箱即可开通，跳过「申请→审批」。对方点邮件链接设密码（可顺带填显示名）即完成注册，账号就是邀请邮箱，默认角色 `dev`。已激活邮箱返回 409 且不重建账号、不覆盖角色；待审邮箱提示直接审批；已批准未设密的邮箱补发邀请邮件（旧链接作废旧）。受邀者设密前状态为 `unclaimed`，无业务权限，与申请批准的待激活一致。
7. 新申请通知邮件携带定位链接（申请编号 + 申请时间），仅 TL 打开可弹出该条申请做审批，`decide` 带 `requestedAt` 校验申请未更新，防止误批他人的旧申请；未配置 TL 收件邮箱（`XTEAM_TL_EMAIL`）时通知落在模拟占位地址，不真实外发。

### 身份与凭据

- Better Auth 用户 ID 通过 `members.auth_user_id` 与 Xteam 成员 ID 显式绑定，保留现有成员 ID、任务归属和历史记录。使用独立的 `/api/auth/core/*` 路由，避免与现有业务路由冲突。
- Web 邮箱登录后使用 HttpOnly 会话 Cookie，写操作校验请求来源。服务端验证会话后即可处理授权操作，包括首次申领个人令牌。浏览器无需保存长期 API Key。
- Agent 使用现有 `personal_tokens` 和 `XTEAM_TOKEN`，以 Bearer 方式调用业务 API。保留 `keys.json` 静态令牌兼容路径。显式提供 Bearer 时按原令牌规则处理，校验失败不回退到 Cookie，也不把静态令牌自动绑定到同名邮箱。
- 每次业务请求统一检查组织、成员状态及当前角色。移除成员时撤销会话和个人令牌，并阻断静态凭据的业务访问。退出 Web 仅结束对应会话，撤销单个 Agent Key 不影响其他凭据。

### 重复申请与首个管理员

公开申请按规范化邮箱查重，行为按状态分流：无记录建 pending；pending 返回 409 且不重复建记录、不重复发信；已批准待激活返回 409 并提示查收设密邮件（可补发）；已激活（active）返回 409 提示直接登录或忘记密码，**不得重建账号、覆盖角色或重置密码**；曾拒绝或移除（removed）允许重新申请，复用该邮箱记录置回 pending 并保留历史审计，重新走审批。所有分支对外提示只描述「需要做什么」，不暴露除该邮箱自身以外的账号信息。

旧开发模式使用 init.mjs 生成本地角色凭据。线上由启动器初始化负责人，不能通过自助申请获取 TL 权限。

回退时关闭新增邮箱入口及会话鉴权，保留原令牌通道和已写入的身份映射。既有成员权限校验始终生效。开发与验收见[任务详情](TASKS.md#xt-107)。

## 项目与默认负责人

项目以稳定 ID 落库在 lib/store.ts 的 projects 表（属组织，名称组织内唯一，初始 ID 形如 `组织编号/项目名`）。组织配置（team.json、演示预置、建组织时的初始项目）在打开数据库时只补缺迁移入库，不覆盖库内的改名与负责人变更。派发时按名称或稳定 ID 解析本组织项目，未显式指定负责人时解析项目当前有效默认负责人（成员状态有效且具有开发角色）；默认人已离职或被移除时返回 400 要求重新选择，绝不随机或静默换人；TL 可显式指定 assignee 覆盖。任务 spec 在派发时固化解析出的负责人与项目 ID 快照：之后变更默认负责人或项目改名不重写历史任务，改名后按新名称派发仍归属同一项目 ID，旧任务保留派发时的名称快照。GET /api/projects 返回本组织项目列表；POST /api/projects/create（TL 或 admin）新建项目，接受 `{name, owner?, info?}`（名称组织内唯一，重名 409；owner 可选，须为本组织有效开发成员；info 可选，非空时初始 `info_version=1`）；POST /api/projects（TL 或 admin）接受 `{id, name?, owner?}` 改名或变更默认负责人，改名与组织内既有名称重复返回 409，新负责人须为有效开发成员；POST /api/projects/delete（`{id}`）或 DELETE /api/projects/{id}（均支持稳定 ID 或项目名，仅 TL 或 admin）删除项目，若该项目下存在未完成任务（`status < 3`）返回 409 拒绝删除，仅当无未完成任务时允许删除，已完成历史任务保留原项目名称快照。

项目另有一段「项目信息」（projects.info，自由文本、不规定格式，上限 20000 字符），记录项目要做什么、进度、背景与约定，存在服务端供多位 TL 与成员共享，供派发前 Agent 补全上下文（见 [ADR-006](adr/README.md#adr-006-项目信息远端共享与派发前补全上下文)）。配套列 info_version（初始 0）、info_by、info_at；旧库打开时只补列不改数据。GET /api/projects 一并返回这四项；POST /api/projects 可额外携带 `info` 与必填的当前 `info_version` 整体替换项目信息，缺版本 400，版本过期 409（他人已更新，须重读合并），成功后版本加 1 并记录修改人与时间，响应在 `info` 字段返回新值。仅改名或换人不影响项目信息及其版本。

## API

统一使用 Authorization 头的 Bearer 个人凭据。根路径 /api/tasks。POST 请求使用 JSON。创建字段为 title、goal、acceptance、project、assignee、priority、difficulty、days、due、deliverable。project 可传项目名称或稳定项目 ID；assignee 可省略，此时解析项目默认负责人（见「项目与默认负责人」）；deliverable 为交付项 ID，省略且引用需求时默认取交付项标题去首尾空白（见「派发唯一性、交付项与请求幂等」）。任务动作均需 version 和非空 note。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| GET 根路径 | 全部 | 返回 me、users、projects、tasks。TL 看全部，开发者看本人，审核者看验收中 |
| GET /api/projects | 全部 | 返回本组织项目：稳定 ID、名称、默认负责人、项目信息及其版本、修改人与时间 |
| POST /api/projects/create | TL 或 admin | 新建项目（name 必填且组织内唯一，owner/info 可选） |
| POST /api/projects | TL 或 admin | 按 id 改名或变更默认负责人，不影响历史任务；带 info 与当前 info_version 更新项目信息，版本过期 409 |
| POST /api/projects/delete 或 DELETE /api/projects/{id} | TL 或 admin | 按 ID 或名称删除项目；存在未完成任务返回 409 拒绝 |
| GET /{id} | 同上 | 详情及历史 |
| POST 根路径 | TL | 创建并派发，初始版本 0 |
| POST /{id}/withdraw | 原派发 TL | 仅待办可撤回。version、note 必填，版本加 1，归档为 4。取消待审工期、跳过未发送派发通知。根列表分列 tasks 和 withdrawn，详情保留。 |
| POST /{id}/claim | 本人 | 待办进入开发中 |
| POST /{id}/progress | 本人 | 开发中追加进度：note 兼容，可选 done/next/blocked/unblock/eta/risk 与 submission 关联；省略 blocked 时保留当前开放阻塞（`active_blocked`），显式传 `unblock:true` 或 `blocked:null` 解除阻塞；拒绝 days/due/status |
| POST /{id}/submit | 本人 | 提供 revision 和 tests（可选 evidence），进入验收中并生成新轮提交 |
| POST /{id}/pass 或 fail | 独立审核 | 初审绑定提交 ID，通过等待 TL，失败打回 |
| POST /{id}/accept 或 reject | TL | 初审通过后可完成，验收中可打回；均绑定提交 ID |
| POST /{id}/schedule | 任务负责人 | 提交工期调整申请（reason 必填，days/due 至少其一），pending 重复提交 409 |
| POST /{id}/schedule/approve 或 reject | TL | 审批或驳回（必填 `request` 申请编号，缺省 400，已撤回/已处理 409）；通过才改 spec 的 days/due 并 version+1，否则保留原日期 |
| POST /{id}/schedule/cancel | 申请人 | 撤回待审批申请（可选 `request`），撤回后可重新申请 |
| POST /{id}/design | 任务负责人 | 开发中提交技术方案（content 必填），缺省关联任务快照需求版本；pending 重复提交 409 |
| POST /{id}/design/approve 或 reject | TL | 批准或退回指定 `request` 方案（缺省 400，已处理 409）；只改方案状态，不改任务状态、版本与打回数 |
| POST /{id}/transfer | 当前任务开发、TL 或 admin | 发起任务转接（to_assignee 与 reason 必填）；TL/admin 直接生效并 version+1，开发发起落 pending 申请 |
| POST /{id}/transfer/approve 或 reject | TL 或 admin | 审批或驳回指定 `request` 转接申请（缺省 400，已撤回 409）；通过才变更执行人并 version+1 |
| POST /{id}/transfer/cancel | 申请人 | 撤回待审批转接申请（可选 `request`），任务与版本不变 |
| POST /{id}/move | TL 或 admin | 把未完成任务移到已存在项目（`project` 为 ID 或名称，不自动新建）；改写 spec.project/projectId 并 version+1，不改负责人与排期，记录 move_project 事件并通知原/新项目负责人；版本不一致 409、已完成 409、同项目 400、项目不存在 404 |
| GET /api/settings、POST /api/settings | 全部可读，TL 或 admin 修改 | 组织规则开关 design_review_days（0–30，默认 0=关闭） |

创建字段为 title、goal、acceptance、project、assignee、priority、difficulty、days、due、deliverable。deliverable 缺省时：引用了需求则取交付项标题（去首尾空白），作为业务唯一性的一部分（见「派发唯一性、交付项与请求幂等」）。

400 参数错误，401 凭据无效，403 无权限，404 不存在或不可见，409 版本或状态冲突（含对旧轮或已处理提交的迟到、重复审核）。遇到冲突先重新获取详情。

## Web 工作台

app/page.tsx 是单页客户端组件，app/style.css 提供样式，两者对照 docs/design/Xteam-Flow.html 实现（XT-005）。顶栏按「日程 / 看板 / 项目 / 需求 / 审核」切换视图，窄屏（≤730px）折叠为菜单弹窗；日程视图按成员或项目显示一周日历条（完整七天，窄屏可横向滚动，≤730px 转为日程列表），看板视图提供四列看板与列表两种形态并支持筛选、排序。任务详情为侧滑弹窗，依次展示属性、下一个动作（谁 · 做什么，Skill 可代办的动作标注「Agent 可执行」）、打回记录、逐轮交付记录、任务动态与版本号。

页面经 REST API 读写任务（GET /api/tasks、POST /api/tasks、POST /api/tasks/{id}/{action}）、草稿（GET/POST /api/drafts、POST /api/drafts/{id}/assign）、需求（/api/requirements 系列）、项目、模板、批量派发、组织设置、通知、日报与个人令牌，登录态经 /api/auth/config 与 /api/auth/logout。列头计数、角标与筛选都基于 GET /api/tasks 返回的同一份列表；可见范围完全由服务端决定（开发者只收到本人任务，页面不提供「看全部」切换）。任务快照 spec.project 可能是项目名（Skill/CLI 派发）或项目 ID（页面表单），显示时统一解析为项目名。请求失败按状态码呈现：403 说明所需角色，409 提供「重新读取」或「基于最新版本重试」，服务端错误提供重试；动作弹窗沿用服务端 Zod 校验（note 必填，空提交时提示原因）。

需求阶段 completed 的显式流转与草稿编辑/删除（POST/DELETE /api/drafts/{id}）当前经 Skill/API 使用，Web 入口后续接线。

## 正式版演进

在业务层保留权限和状态约束，抽离认证及持久化。引入 organizations、memberships、projects、requirements、requirement_versions、tasks、submissions、reviews、events 和通知发件箱。所有资源按组织校验，审核绑定到具体提交。附件使用私有存储和限时授权。通知采用持久化作业，按任务版本去重，避免阻塞交互。服务端负责授权与最终状态，Skill 无特权。AI 生成类能力优先下沉到成员本地 Agent（见「AI 能力落位」），服务端不承担模型调度。

## AI 能力落位

需求理解与标准化、需求拆解、难度与工期评估、优先级建议、负责人推荐，优先由 TL 本地 Agent 配合共享 Skill 完成；技术方案与架构设计、开发进度总结、交付材料整理，由开发者 Agent 完成；独立审核由独立审核 Agent 完成；权限、状态、数据与通知由 Xteam 服务端完成。服务端只接受 Agent 提交的确定字段并做校验，不判断生成质量。

| 能力 | 承担方 | 服务端职责 |
|---|---|---|
| 需求理解与标准化 | TL 本地 Agent + 共享 Skill | 保存版本与来源，记录待确认项 |
| 需求拆解、难度与工期评估、优先级建议、负责人推荐 | TL 本地 Agent + 共享 Skill | 保存 TL 确认后的字段，不强制换算 |
| 技术方案与架构设计 | 开发者 Agent | 保存方案、版本关联与评审记录 |
| 开发进度总结、交付材料整理 | 开发者 Agent | 校验并保存提交证据 |
| 独立审核 | 独立审核 Agent | 绑定提交轮次，校验独立性与状态 |
| 权限、状态流转、数据一致性、通知投递 | Xteam 服务端 | 全部服务端执行 |

现有服务端的 AI 适配器（lib/generate.ts 的 generate、lib/plan.ts 的 plan、lib/review.ts 的 review，均为规则式 mock）保留以兼容既有接口与演示，但降低开发优先级；最终目标是团队成员安装同一份 Xteam Skill，用各自已有的 Agent 即可完成研发协作。

## 草稿接口（统一到 requirements）

草稿不再单独建模型，统一由 requirements(stage='draft') 承载。POST /api/drafts 至少提供 goal，其余任务字段可选，落一条 stage=draft 的需求并生成版本 1；GET /api/drafts 只列本人的 draft 需求；GET /api/drafts/{id} 向后兼容返回 `{id, spec, task}`（spec 为当前版本内容，task 为派发后的关联任务号）；POST /api/drafts/{id}/assign 接受补充字段，派发和草稿关联在同一事务完成，接受请求幂等键（同一请求键同内容重放返回原结果，不同内容返回 409）。新增 POST /api/drafts/{id} 编辑草稿生成新版本（仅作者、仅 draft 阶段），DELETE /api/drafts/{id} 删除草稿（仅作者、仅 draft 阶段，不产生任务）。POST /api/tasks 仍支持直接派发。两种派发都可省略 assignee，服务端按项目选择默认负责人。草稿限 TL，确认派发后需求进入 dispatched 阶段。旧接口路径与返回结构保持兼容，内部不再维护第二套草稿表与语义。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/drafts | TL | 创建私有草稿（stage=draft），生成版本 1 |
| GET /api/drafts | TL | 本人 draft 需求列表 |
| GET /api/drafts/{id} | 作者 | 返回 `{id, spec, task}`，兼容旧客户端 |
| POST /api/drafts/{id} | 作者 | 编辑草稿生成新版本（仅 draft 阶段，旧版本只读保留） |
| DELETE /api/drafts/{id} | 作者 | 删除草稿（仅 draft 阶段，不产生任务） |
| POST /api/drafts/{id}/assign | TL | 派发并在同一事务关联任务；请求幂等去重，内容冲突 409 |

## 需求生命周期与版本化

requirements 表在既有字段（id、org、author、current）上新增 stage，取值 `draft | pending | dispatched | completed`，默认 `pending`；旧数据与直接创建的需求按 pending 兼容。

| 字段 | 说明 |
|---|---|
| id | 需求编号 |
| org | 所属组织 |
| author | 创建者 |
| current | 当前版本号 |
| stage | 阶段：draft / pending / dispatched / completed，默认 pending |
| created | 创建时间 |

阶段与可见范围：

| 阶段 | 编辑规则 | 可见范围 |
|---|---|---|
| draft | 作者可编辑、生成新版本、删除 | 仅创建者本人 |
| pending | 创建者与授权评审可编辑、生成新版本、比对历史版本 | 创建者与授权评审（TL / review） |
| dispatched | 原版本冻结；修改生成新版本，不自动影响已派发任务 | 相关授权人员（TL、review 及被派发任务的成员） |
| completed | 保留历史，不再推进 | 相关授权人员 |

需求状态与任务状态相互独立：任务仍是待办、开发中、验收中、已完成四态，不因需求阶段变化而改变。

需求版本化落在 lib/store.ts 的 requirements、requirement_versions 表（XT-201）。POST /api/requirements 至少提供 goal 与 project（草稿与需求共用同一套必填：goal 写清目标，project 写明所属项目；模板可只给 name+goal，创建时由 TL 指定 project）。project 命中已有项目即归属，未命中则以该名新建项目后归属（owner 留空，派发时必须显式指定负责人，不猜测）；归属判定与落库都在服务端，Skill 只透传项目名。projectId 作为派生字段写入需求版本快照，供稳定引用与追溯。也可传 template 模板编号从组织模板创建；不显式走草稿时 stage=pending。TL 通过 POST /api/requirements/{id}/versions 编辑当前版本生成新版本：内容为上一版本与提交字段的合并，旧版本记录只读保留。发布（POST /api/requirements/{id}/publish，TL）在派发事务内把当前版本号固化进任务快照 spec.requirement 与 spec.requirementVersion，并置 stage=dispatched；之后的编辑只产生新版本，不重写已派发任务引用的旧版本与字段快照。涉及已派发任务的需求变更须明确确认并通知相关任务负责人。GET /api/requirements/{id} 返回全部版本，供界面选择两个版本做字段差异对比。GET /api/requirements 按组织过滤：TL 看全部，开发与审核者只看到有任务派发给自己的需求（审核者另含验收中的任务），未派发需求对其他成员不可见（404）；pending/draft 按上表可见范围收口。评审标记 POST /api/requirements/{id}/review（TL 或审核者，`{approved, note?}`）只改当前版本的 review 状态（approved/rejected），不影响派发必填字段校验。组织模板存 org_templates 表（属组织）：POST /api/templates 存、GET /api/templates 与 /api/templates/{id} 取（限 TL），跨组织读不到（404）。私有附件：POST /api/requirements/{id}/attachments（TL，`{name, data(base64)}`，上限约 5MB）把内容写入 `<数据目录>/attachments/<组织>/<附件编号>`，元数据落 attachments 表；GET /api/attachments/{id} 每次下载都重新校验访问权（TL 或被派发到该需求的成员，其他人 403/404），附件编号校验十六进制格式防路径逃逸，不做通用文件服务。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/requirements | TL | goal-only 快速创建（可传 template），生成版本 1，默认 stage=pending |
| GET /api/requirements | TL 全部，成员见派发给自己的 | 当前版本、阶段与评审状态列表（按阶段可见范围过滤） |
| GET /api/requirements/{id} | 同上 | 全部版本（只读）、阶段与引用任务；用于历史版本差异对比 |
| POST /api/requirements/{id}/versions | TL | 编辑当前版本生成新版本，旧版本只读保留 |
| POST /api/requirements/{id}/publish | TL | 派发、冻结当前版本号进任务快照，并置 stage=dispatched |
| POST /api/requirements/{id}/review | TL 或审核者 | 标记当前版本评审通过与否 |
| DELETE /api/requirements/{id} | TL 或 admin | 删除或归档需求（可选 `{confirm, reason}`）；未派发或关联任务均未认领直接清理，存在已认领/进行中/已完成任务时无 `confirm=true` 返回 409，确认后转为软归档（`stage='archived'`，退出活跃列表但保留任务提交证据与历史日报重建）并通知受影响开发 |
| POST /api/templates、GET /api/templates[/{id}] | TL | 组织模板存取，跨组织隔离 |
| POST /api/requirements/{id}/attachments | TL | 上传附件（base64），内容存 .local |
| GET /api/requirements/{id}/attachments | 可见该需求者 | 附件元数据列表 |
| GET /api/attachments/{id} | TL 或被派发成员 | 下载前重新校验访问权 |

## 派发唯一性、交付项与请求幂等

派发唯一性按业务维度判断，与请求幂等分开实现，二者不能互相替代。决策背景与被否方案见 [ADR-005](adr/README.md#adr-005-统一需求生命周期与交付项级去重)。

- 交付项：tasks 的 spec 新增 deliverable（交付项 ID）。引用需求且未显式给出 deliverable 时，默认取交付项标题（去首尾空白）。
- 业务唯一性：同一组织内同一 (requirement, requirementVersion, deliverable) 至多一个任务；不同交付项允许分别派发。旧的「按需求版本整体去重」（每个需求版本只能建一个任务）已作废——同一需求版本可拆成多个独立交付项分别派发（如登录优化 v1 → Android 回跳 A / iOS 回跳 B / 服务端会话 C）。同一交付项重复派发拒绝，并返回已有任务信息（409，提示编辑需求产生新版本）；不同需求内容相同允许派发。
- 请求幂等：request_keys 表以 (org, actor, kind, key) 为唯一键（kind 为操作类型，key 为请求幂等键），记录归一化请求内容指纹 fingerprint 与执行结果 result。相同键 + 相同内容返回原执行结果；相同键 + 不同内容返回 409；不同键 + 内容相同允许创建。单项派发与批量派发均支持请求去重、结果回查与冲突检测：重放同一键即回查首次结果，批量沿用 batch_key（语义等同请求键）并由 batches 表保存批次映射，同键同内容返回既有映射（200，replayed=true），同键不同内容返回 409。

request_keys 表结构（任务 spec 与批次映射不重复落库）：

| 字段 | 说明 |
|---|---|
| org | 组织 |
| actor | 操作者成员 ID |
| kind | 操作类型（如 publish、batch_assign） |
| key | 客户端生成的请求幂等键（批量即 batch_key） |
| fingerprint | 归一化请求内容的指纹，用于判定同键不同内容 |
| result | 首次执行结果（任务号或批次映射） |
| created | 首次执行时间 |

唯一键 (org, actor, kind, key)。已执行结果只追加不回写，重放直接返回 result。

- 为何分开：只做请求幂等，换一个幂等键仍可能重复创建同一交付项；只做业务唯一性，无法覆盖网络重试的同请求安全回放。

落地现状：需求派发（POST /api/requirements/{id}/publish）与直接创建（POST /api/tasks）在 request_keys 表落 kind=publish 的请求记录；草稿派发（POST /api/drafts/{id}/assign，仅 TL）落 kind=draft.assign 的请求记录，且在选到已派发的需求时先按原始请求回执（避免重放因草稿状态已变而误报）。只要请求携带 request_key 即按（组织+操作者+kind+键）去重，不要求引用需求；批量派发暂以 batches 表按 (org, batch_key) 保存请求指纹与任务映射，语义等同请求幂等但键中未含操作者（同一组织内 batch_key 全局唯一），后续可并入 request_keys 统一。Web 与 Skill 对直接创建、需求派发与草稿派发统一生成请求键并在重试时复用（Web 点击成功后清除、4xx 清除以便修正后重试；Skill create/assign 自动生成并在超时时用同一键重放）。交付项级业务唯一性只对引用需求的任务生效。

场景对照：

| 场景 | 结果 |
|---|---|
| 同版本、不同交付项 | 允许，各自建任务 |
| 同版本、同一交付项重复派发 | 拒绝并返回已有任务信息 |
| 不同需求、内容相同 | 允许 |
| 已派发任务更换负责人 | 修改原任务归属，保留历史记录 |

## 批量派发

批量派发落在 lib/store.ts 的 batches 表（XT-202，主键 (org, batch_key)）：POST /api/batches（仅 TL），body 含 batch_key（客户端生成的请求幂等键，按组织隔离）与 items（1–100 项）。每项两种形态：引用需求（requirement 必填、version 缺省取当前版本，任务字段来自该版本快照，可被项内显式字段覆盖）或独立给全量任务字段；每项可带 deliverable（交付项 ID），缺省且引用需求时取交付项标题去首尾空白。project 必填，assignee 可省略以解析项目默认负责人，解析规则与单项派发一致（默认人须为本组织有效 dev）。实现复用 lib/workflow.ts 的 publish 事务路径：服务端先逐项校验并汇总出错明细，任一无效即整批拒绝（400，错误消息含「第 N 项 原因」），不写任何任务；校验包括交付项级业务唯一性（同组织同一 requirement+requirementVersion+deliverable 已有任务即拒绝），跨组织项目、负责人与需求引用同样在逐项校验阶段被拒。全部有效才在同一 BEGIN IMMEDIATE 事务内建单并落 batches 表。每项任务记录 kind=batch_assign 创建事件，detail 含 batch_key、index（项序号）、requirement、requirementVersion 与 deliverable。幂等语义：batch_key 按请求幂等语义处理——同组织重复同一 batch_key 且内容一致直接返回既有任务映射（200，replayed=true），不返回 409，客户端可安全重试；同 batch_key、不同内容返回 409；不同 batch_key、相同内容仍受交付项级业务唯一性约束（重复交付项拒绝并返回已有任务）。失败批次不落 batches 表，修正后可用同 batch_key 重试（内容不同则换新键）。批次覆盖需求内容时统一落一版：若某引用项覆盖了该需求的业务目标或验收标准（与版本快照不一致），整批校验通过后为每个被覆盖的需求生成一个新版本（version+1），所有引用同一需求版本的交付项必须给出相同的 goal 与 acceptance，否则整批 409「同一需求的业务目标或验收标准不一致」；引用历史版本（非当前）并尝试改写内容返回 409「不能基于历史版本修改需求」。交付项级属性（负责人/项目/交付项）只进入任务快照，不生成需求版本。任务快照的 requirementVersion 指向这批新建的版本，保证任务内容与所引用版本一致。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/batches | TL | 批量建单（1–100 项），任一项无效整批拒绝并返回出错项明细；同 batch_key 同内容重放返回既有映射，同键不同内容 409；交付项级重复拒绝 |

## 逐轮交付与验收

逐轮提交落在 lib/store.ts 的 submissions 表（XT-206）。POST /{id}/submit（本人 dev，revision 与 tests 必填，可选 evidence 证据说明，可含文本与附件引用）每次生成一条提交记录：round 取该任务最大轮次 + 1，仍在 submitted 或 passed 的旧轮标记 superseded；提交人、代码版本、测试与证据随记录落库，任务当前轮次与最新提交由表推导，GET /{id} 的 submissions 数组按轮次返回。pass/fail/reject/accept 全部绑定提交 ID：动作可显式携带 submission 指定审核对象，缺省取最新一轮；显式指定的提交若不是最新一轮（旧轮在新轮提交后已失效）返回 409"此轮提交已失效"，对已处理或已失效提交的重复审核同样 409（同一次审核只计一次）。初审结论落 submitted→passed/failed（初审人及时间），TL reject 落 rejected，TL accept 落 accepted（最终验收人及时间）。初审与验收权限判定都在服务端：review 与 tl 两种角色均可执行 pass/fail（初审），tl 执行 accept/reject（最终验收），开发者没有初审入口。自审约束只有一条——提交人不能初审或验收本人提交、交付人不能审核或验收本人任务。同一人完成初审与最终验收被允许（TL 是当前最终把关人）。打回计次不变：初审 fail 与 TL reject 各自 returns+1，打回后 approved 归零，重提须重新初审。兼容旧任务：XT-206 之前派发、无提交记录的任务继续按原行为只读展示旧事件并可直接验收；旧任务重新 submit 起落 submissions 并进入逐轮模型。

## 工期申请

工期申请落在 lib/store.ts 的 schedule_requests 表（XT-203）：task、org、actor 申请人、reason 理由、new_days/new_due（至少其一）、status（pending/approved/rejected/cancelled）、before/after 前后值快照、reviewer/reviewed_at 审批人与时间。任务负责人（spec.assignee 且具 dev 角色）POST /{id}/schedule 提交申请（version 乐观锁，days 上限为常量 3）；同一任务同时只允许一个 pending 申请：重复提交返回 409（选择显式冲突而非自动取消旧申请，避免申请人未感知的静默失效）；申请人可 POST /{id}/schedule/cancel 撤回，撤回与驳回后均可重新申请。TL 用 /{id}/schedule/approve 或 /{id}/schedule/reject 审批或驳回：审批在事务内按数据库最新任务版本校验（携带旧版本号的请求返回 409，并发后到的请求同样 409），通过才以当前 spec 为基准计算 after（未申请字段保留原值）、写回 spec 快照并 version+1，事件 kind=schedule 记录前后值；驳回与撤回不改任务、不递增版本。未审批或驳回一律保留派发时的原日期。days 上限取常量（默认 3，与派发时的 days 校验一致，后续可改组织可配）：PRD 中 T+0–T+3"尚未强制"与该硬限的矛盾（XT-004 矛盾点④）未由 TL 裁决前保持从紧校验。GET /{id} 返回 schedule_requests 数组（前后值快照已解析）。

## 结构化进度

结构化进度落在 lib/store.ts 的 progress_reports 表（XT-204）：task、submission（可选关联提交轮次，须属本任务）、reporter 上报人、note（兼容旧客户端保留）、done 已完成、next 下一步、blocked 阻塞说明（NULL 仅表示本条未填写阻塞）、eta 预期日期、risk 风险、created。任务负责人（dev，开发中状态）POST /{id}/progress 上报：note 可单独使用（旧客户端不变），结构化字段全部可选但至少提供一项内容，version 乐观锁与既有动作一致。每条上报只追加不改写：解除阻塞需显式传 unblock=true，以 active_blocked 回读为准，旧记录保留；GET /{id} 的 progress_reports 返回完整历史（按序），latest_progress 为最新一条，progress_updated=false 即「未更新」——无任何进度记录，或最近一条早于 progressStaleDays（常量 3）天前；时区固定中国时间（UTC+8，created 存 UTC），按 UTC+8 本地日期比较，天数可配置留作扩展点，XT-305 TL 日报按同一时区汇总。progress 显式拒绝 days/due/status 字段（400 并提示调整工期走 schedule 接口、推进状态走对应动作接口）：工期与主状态分别经工期审批或 TL 直接调期、状态机动作修改，进度上报不做状态流转（仍递增 version 乐观计数）。

## 技术方案评审与组织开关

技术方案评审落在 lib/store.ts 的 design_reviews 表（XT-205）：task、org、requirement/version（关联的需求版本）、content 方案文本、attachment 附件引用、author 提交人（dev）、status（pending/approved/rejected）、note/reviewer/reviewed_at 评审结论与时间。任务负责人（spec.assignee 且具 dev 角色，任务须处于开发中）POST /{id}/design 提交方案（version 乐观锁，content 必填）：requirement_version 可显式指定，缺省取任务快照的 requirementVersion，版本不存在返回 400；未关联需求的任务方案不绑定版本。同一任务同时只允许一个 pending 方案（409），退回或批准后可重提。TL 用 /{id}/design/approve 或 /{id}/design/reject 审批：方案退回只改方案状态，任务保持在开发中，version 与 returns 均不变（方案退回 ≠ 交付打回）；TL 不能评审本人提交的方案（403）。方案按版本生效：GET /{id} 的 design_reviews 对版本不等于任务快照 requirementVersion 的方案标注 stale=true，新 submit 需按新版本重提方案（当前无改派快照版本的业务接口，快照版本变更后的过期标注由查询时对比计算）。

组织规则开关落在 org_settings 表（XT-205，主键 org）：design_review_days 为 T+N 方案评审门槛天数，默认 0=关闭。PRD 契约中 T 指任务预计工期（T+2 建议要求方案，T+3 要求提交方案、架构图并完成评审），语义已按 TL 验收确认，决策依据见 [ADR-004](adr/README.md#adr-004-方案评审门槛按预计工期判断)。TL 或 admin 用 POST /api/settings `{design_review_days}` 启用（0–30），GET /api/settings 查询。启用 N>0 后，submit 前校验：任务快照预计工期 days≥N 的任务必须有 requirement/version 与任务快照一致的 approved 方案，否则返回 400 并提示先提交方案；days 缺失保守拦截并在报错注明；days<N 不拦截。派发（publish/batches）不新增必填技术字段。方案评审暂不强制（默认关闭），保留组织配置能力。派发唯一性不再按需求版本整体判断，改为交付项级去重（见「派发唯一性、交付项与请求幂等」）。

## 任务转接

任务转接（交接）用于变更单个任务的开发执行人（与项目默认负责人相互独立），落在 lib/store.ts 的 transfer_requests 表（id、task、org、requester 申请人、from_assignee 原开发、to_assignee 目标开发、reason 理由、status：`pending/approved/rejected/cancelled`、note、decided_by、decided_at、created）。GET /{id} 返回 transfer_requests 数组。

- **发起转接**：POST /{id}/transfer 接受 `{version, to_assignee, reason}`（乐观锁校验，已完成任务 `status >= 3` 返回 409，目标开发须为本组织有效开发且不能与当前执行人相同，否则 400）。
  - **TL 或 admin 发起（直转）**：无需审批直接生效，自动取消该任务已有的 pending 转接申请，写回 `spec.assignee` 并 `version+1`，记录 `approved` 申请与 `transfer`（`direct: true`）事件，向原开发与新开发（排除操作者本人）落 `transfer` 通知，响应附 `direct: true`。
  - **当前任务开发发起（申请）**：创建 `pending` 申请（同一任务同时只允许一个 pending，重复提交返回 409），记录 `transfer_request` 事件，通知本组织其他在职 TL（`transfer_request`），任务执行人与版本暂不变，响应附 `direct: false`。
- **审批、驳回与撤回**：
  - POST /{id}/transfer/approve（仅 TL 或 admin，`{version, note?}`）：校验任务未完成（409）且目标开发仍有效（400），写回 `spec.assignee` 并 `version+1`，申请置 `approved`，记录 `transfer`（`direct: false`）事件，通知原开发与新开发（排除操作者本人）。
  - POST /{id}/transfer/reject（仅 TL 或 admin，`{version, note?}`）：申请置 `rejected`，保留原执行人与版本，记录 `transfer_reject` 事件，通知申请人（排除操作者本人）。
  - POST /{id}/transfer/cancel（仅申请人本人，`{version}`）：撤回待审批申请置为 `cancelled`，记录 `transfer_cancel` 事件，任务与版本不变。

## 通知队列与渠道适配器

通知队列落在 lib/store.ts 的 notifications 表（XT-304）：业务事务内为当前所有活跃渠道落 pending 待发行（payload 只存任务、需求或日报摘要，不含令牌等敏感信息；收件人为空不落行），发送端独立于业务事务。触发事件覆盖：派发（`assign`/`batch_assign`）、打回（`reject`/`fail`）、验收通过（`accept`）、任务转接生效（`transfer`，通知原开发与新开发）、转接被驳回（`transfer_reject`，通知申请人）、需求二次确认删除（`requirement_deleted`，通知受影响开发）、日报发送（`daily_report`），以及面向本组织在职 TL（排除操作者本人）的任务领取（`claim`）、提交交付验收（`submit`）、进度上报阻塞（`progress_blocked`）与开发发起转接申请（`transfer_request`）。POST /api/notifications/send（仅 TL，可选 channel 按渠道过滤）批量投递本组织的 pending 与 failed 行：发送前重查 memberships（收件人已移除或非 active 置 skipped，不投任何内容），按 (event_kind, recipient, channel, task) 去重（同一任务的同一事件同键已有 sent 记录置 skipped，不同任务的派发各自送达）；不挂任务的事件（如日报）按 payload 摘要去重（日报 payload 含幂等键，不同报告日各自送达），每次投递 attempts+1，成功置 sent 并记 sent_at，失败置 failed 并把可读原因写入 last_error；通知失败不回滚已派任务，failed 行随下次 send 重试。GET /api/notifications（仅 TL，按组织隔离）列出本组织全部行，GET /api/notifications/inbox 供成员查看本人已送达的摘要（联调用模拟收件箱）。

渠道适配器在 lib/notify.ts：每个渠道实现同步的 send(payload, recipient, event?, email?)，返回成功或失败原因；发送端按行上的 channel 选择适配器，未登记的渠道按「未接入」模拟失败。内置渠道：inbox 为模拟收件箱，投递恒成功且不联网，是缺省渠道；webhook 为通用 Webhook；email 为 Resend 邮件渠道（RESEND_API_KEY 必填，经 lib/notify.ts 的 resendSend 同步 REST 投递，与业务通知和 XT-107 准入邮件共用同一发信引擎）；投递内容为 JSON POST `{ event, recipient, payload }`（event 即事件类型，payload 即任务或日报摘要），外发前剔除 token、secret、password、authorization、api_key、cookie、credential 等键名的字段（含嵌套），不含令牌。

活跃渠道解析（`activeChannels`）与自动外发（第九轮，2026-12-17；第十轮扩展外部插件，2026-12-18）：
- 显式设置 `XTEAM_NOTIFY_CHANNEL`（支持逗号分隔多渠道，如 `email,telegram`，识别内置 `inbox`/`webhook`/`email` 及所有已注册外部插件）时严格按配置落库；未设置时，自动检测已配置的真实外发通道（`RESEND_API_KEY` 对应 `email`，以及所有 `enabled() === true` 的外部插件），均未配置则回落 `["inbox"]`，保持单机演示与既有测试行为不变。
- 写操作（`POST` / `DELETE`）及外部渠道交互 Webhook 在 `app/api/[...path]/route.ts` 成功处理后，异步触发 `flushAutoNotifications()` 自动外发 `pending` 状态的非 `inbox` 渠道（`email` / `webhook` 及已注册外部插件），不阻塞请求响应，不触碰 `inbox`（保留给演示收件箱与手动 `/notifications/send`）；单条投递前先原子抢占为 `sending` 防并发重发，再重查成员 active 状态（无邮箱的 `email` 行置 `skipped`，外部插件按地址解析优先级取目标地址），失败记录 `failed` + `last_error` 且不抛异常、不影响业务结果，可经 `/api/notifications/send` 重试。设置 `XTEAM_NOTIFY_AUTO_SEND=0` 可关闭自动外发。

Webhook 配置（环境变量，默认关闭）：接收地址由 XTEAM_NOTIFY_WEBHOOK_URL 提供（仅 http/https）。未配置地址时该渠道投递失败并在 last_error 注明「未配置」，配置后重试即可送达，不影响已派任务。投递通过 curl 子进程同步执行（单条上限 5 秒，不跟随重定向，并忽略本机 curlrc，避免其中的 location 等选项改写上述行为），仅 2xx 视为送达；连接被拒绝、超时、TLS 失败与非 2xx 均置 failed，原因按 curl 退出码或 HTTP 状态码归类且不含地址（地址可能含凭据，不写入 last_error、事件或日志），供下次 send 重试。因同步阻塞，待发行较多时按 channel 分批调用 send。

邮件渠道已正式接入（第七轮，2026-12-17；第九轮扩展自动外发与全状态事件）：Resend REST API 为唯一发信引擎——业务通知经 notifications 表的 email 渠道按被通知成员的真实邮箱动态分发（发送端查 members.email，无邮箱的成员置 skipped 并注明，不投兜底地址）；XT-107 准入邮件（申请提醒/设密/邀请/拒绝/重置）在 lib/mailer.ts 里同样优先走 Resend（HTML 模板的 CID logo 转 data URI），未配 RESEND_API_KEY 时回落本地模拟收件箱（mail_outbox）。inbox 与 webhook 保留为演示手段，行为不变。时区固定中国时间（UTC+8，分钟偏移 480），暂不强制组织可配。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/notifications/send | TL | 批量投递本组织 pending/failed 行（可选 channel 过滤），返回 total/sent/skipped/failed |
| GET /api/notifications | TL | 本组织通知行（渠道、状态、attempts、last_error、sent_at） |
| GET /api/notifications/inbox | 全部 | 本人已送达通知摘要（模拟收件箱） |
| GET /api/channels | 全部 | 返回已注册外部通知插件元信息与当前成员绑定；TL 或 admin 另返回 `org_bindings` 与 `member_bindings` |
| POST /api/channels/bindings | 全部（按 scope 鉴权） | 绑定或解绑外部渠道地址（`address` 为空/null 时解绑）；成员仅可改本人，TL/admin 可改组织默认（`scope=org`）与任意本组织 active 成员 |
| POST /api/channels/{name}/webhook | 外部平台回调 | 平台无关转发至已注册插件的 `handleWebhook(req, channelActionBridge)`，完成后异步触发 `flushAutoNotifications()`；未注册或未实现返回 404 |

### 可插拔外部通知渠道协议

为避免核心代码与第三方聊天平台耦合，外部通知渠道按插件协议解耦（第十轮，2026-12-18）：

- **契约与注册表**：`lib/channels/types.ts` 定义平台无关的 `NotifyChannelPlugin`、`ChannelSendContext` 与 `ChannelActionBridge` 接口；`lib/channels/registry.ts` 维护插件注册表（`registerChannelPlugin`、`getChannelPlugin`、`listChannelPlugins`、`enabledChannelPlugins`）。主系统只依赖注册表，不直接引入具体平台实现；新增飞书、Slack、钉钉等平台时，只需在 `modules/notify-<name>/` 实现接口并在注册表单行挂载。
- **通用绑定表与地址解析**：`lib/store.ts` 新增 `channel_bindings` 表（`org, scope, target_id, channel, address, updated_at`，主键 `(org, scope, target_id, channel)`，`scope` 取 `member` 或 `org`）。`lib/notify.ts` 的 `resolvePluginAddress` 按优先级解析投递目标：成员个人绑定（`scope="member"`，私聊） > 组织默认绑定（`scope="org"`，群组/频道） > 插件环境变量兜底（`scope="env"`），并将命中的 `addressScope` 传给子模块决定是否附带交互控件。
- **交互回调桥**：`lib/channels/bridge.ts` 实现 `channelActionBridge`（`findMemberByAddress`、`listTasksForMember`、`claimTask`、`decideTransfer`），供支持 Webhook 交互的子模块反查 Xteam 成员身份并执行业务操作。所有成员状态、角色、归属校验与事务版本递增均在服务端完成，子模块不绕过任何业务规则。

### Telegram 通知子模块（modules/notify-telegram/）

首个外部通知子模块落在 `modules/notify-telegram/index.ts`，基于开源框架 `grammy`（`Api` 与 `InlineKeyboard`）实现 `NotifyChannelPlugin`（`name="telegram"`）并挂载至注册表：

- **环境变量**：`TELEGRAM_BOT_TOKEN`（必填，决定插件 `enabled()` 状态）；`TELEGRAM_CHAT_ID`（可选，全局兜底群组/频道 Chat ID）；`TELEGRAM_WEBHOOK_SECRET`（可选，配置后校验 Webhook 请求头 `X-Telegram-Bot-Api-Secret-Token`，不匹配返回 401）；`TELEGRAM_API_ROOT`（可选，默认 `https://api.telegram.org`，便于本地 mock 测试）。
- **投递与按钮策略**：私聊优先、群组兜底，外发前剔除敏感键名。仅当命中成员个人绑定（`addressScope === "member"`，即私聊）时附带内联交互按钮——任务派发（`assign`/`batch_assign`）附「领取任务」（`tk:claim:<id>`），转接待审批（`transfer_request`）附「批准转接」（`tr:approve:<id>`）与「驳回转接」（`tr:reject:<id>`）；群组或环境变量兜底消息保持只读以防误点。异步自动推送经 grammY `Api` 执行，同步重推（`/api/notifications/send`）经 `curl`（5 秒超时）执行。
- **交互式 Webhook**：挂载于 `POST /api/channels/telegram/webhook`。支持 `/start`（及 `/id`）自助返回个人或群组 Chat ID 与绑定指引；`/tasks` 按已绑定个人 Chat ID 查询本人未完成任务清单（最多 15 项，TL/admin 看本组织全部未完成）；内联按钮回调经 `channelActionBridge` 执行快捷领取（仅指派人本人）或转接审批/驳回（仅 TL/admin），并回传 `answerCallbackQuery` 弹窗与操作回执消息。

## TL 日报

TL 日报（XT-305）落在 lib/workflow.ts 的 POST /api/reports/daily（仅 TL，403）：按中国时间（UTC+8）自然日汇总昨日（或指定日期 date）的状态变化、阻塞、临期、延期、未更新与待审事项，接收人维度按任务快照负责人标注（by_recipient 计数与逐条明细）。时区固定为中国时间（UTC+8，分钟偏移 480），暂不强制组织可配；请求仍可携带 tz_offset，缺省 480，用于演示与测试。**历史日报按报告日重建状态**：逾期、临期、未更新等指标必须反映报告日当时的状态，而不是查询时的当前状态——服务端按事件历史重建截至报告日窗口结束（to）的状态，再计算指标；例如任务在报告日之后才完成，重看该日日报时它仍计为未完成、逾期数字不变。实现上以「事件时间 ≤ window.to」的最后一条状态事件（assign/claim/submit/pass/fail/reject/accept）推断当时状态，进度类记录（progress_reports、schedule_requests、design_reviews）同样按 created ≤ window.to 截断；报告日之后才派发的任务整体排除；无任何状态事件的旧数据回落到当前状态并保持既有行为，不推测不存在的字段。events.at 与 CURRENT_TIMESTAMP 均为 UTC，报告日 D 的本地 00:00–24:00 先换算回 UTC 区间（window.from/to）再用字符串比较过滤，跨午夜事件归属由中国时区的本地日历日决定——临界时刻（本地 00:00 与 24:00）属于哪个报告日以本地日历日为准。状态变化取自 events 表按 kind 分类计数与明细（claim/progress/submit/pass/fail/reject/accept/schedule/design 等）；阻塞为报告日当时最新一条进度 blocked 非空的任务（解除阻塞即最新条为空，历史保留）；临期（due 与报告日差 0–1 天）与延期（due 早于报告日）按报告日当时未完成（status<3）任务的 spec.due 日历日差计算，完成时间取自事件历史而非当前 status；「未更新」沿用 XT-204 定义（截至报告日最近一条进度早于报告日前 3 天），无任何进度记录的任务如实标注「无记录」且不编造任何字段，缺失进度不推测。待审汇总报告日当时的待初审/待验收提交、待审批工期申请与待评审方案计数及明细。可见范围与任务列表一致：多组织模式按 task_orgs 限定本组织，演示模式保持全量可见，跨组织数据一律不出现。报告为纯数据实时计算返回，服务端不缓存；send=true 时经既有 notifications 通道落一条 event_kind=daily_report 的 pending 行（payload 只含计数摘要与幂等键 report:{org}:{date}:{recipient}，接收人缺省为 TL 本人，须为本组织有效成员），重复执行按幂等键去重不重复落行，实际投递仍由 /notifications/send 独立完成。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/reports/daily | TL | 中国时区（UTC+8）日报（date/send/recipient 可选，tz_offset 缺省 480）；按报告日重建状态，纯数据返回，send 时按 report:{org}:{date}:{recipient} 幂等落一条 pending 通知 |

## 团队版演进顺序

以下为目标设计，需逐项实施。取舍见 [ADR](adr/README.md)。

| 关系 | 目标约束 | 对现有调用的影响 |
|---|---|---|
| 组织 → 成员 → 项目 | 每次请求先校验有效成员，再按项目查资源 | 保留个人令牌，组织和角色不可由客户端任意指定 |
| 需求 → 不可变版本 → 多个任务 | 已派任务锁定需求版本、负责人和验收项；需求阶段独立于任务状态 | 保留单项创建。同一版本可拆多个交付项；派发按交付项级业务唯一性去重，另设请求幂等键 |
| 任务 → 多轮提交 → 审核记录 | 判断当前轮次、代码版本与任务版本 | 保留原有动作，迟到审核只入历史，不改状态 |
| 业务事件 → 通知与日报 | 事务内登记事件，事务外发送，按收件人去重；日报按报告日重建状态 | 操作成功与消息送达分开显示 |

### 异常与恢复

- 派发带请求幂等键（引用需求的单项派发、需求发布、直接创建与批量派发均支持）：网络超时先按同一键回查结果；同键同内容返回原结果，同键不同内容返回 409。业务侧仍按需求版本 + 交付项去重，重发不会因换键产生重复交付项。草稿派发冲突先查草稿关联的 task；Web 与 Skill 对直接创建/需求派发统一生成请求键并在重试时复用。
- 任务版本冲突应重新取详情，展示期间发生的变化。不得自动替换版本并重放审核决定。
- 现有 submit 只校验版本和测试说明非空，不能证明测试真的运行。报告不可读时，正式版须保持验收中并标为待验证。
- 历史日报按报告日重建状态，重算不回写旧报告；若历史事件缺失，指标标注无记录而不推测。
- 团队试点先在独立数据库验证迁移、权限和回退。切换前记录任务数量、归属、打回数、事件顺序。发现跨组织泄露或历史错配立即停止试点写入，保全数据后再恢复。

## 协作接口增量

对应 [XT-403](TASKS.md#xt-403) 至 [XT-405](TASKS.md#xt-405)，均相对 /api，沿用当前本人身份与组织。命令对照见 [Skill 契约](../skills/xteam/references/api.md)。

| 请求 | 读取结果或写入约束 |
|---|---|
| GET workbench、tasks/summary、tasks/resume[/查询词] | 按角色聚合、轻量列表、可见候选或唯一对象。恢复时对照 baseline、active_blocked、allowed_actions、next_step。只读操作不领取任务 |
| POST batches/preview | 与批量派发同样的 batch_key 和 items。返回解析后的 items 和 preview 摘要，覆盖组织、操作者、原输入、项目、负责人和基线。无派发、无通知、无批次占位 |
| POST batches | 携带原始 items、batch_key 和 preview。先处理同键重放，再核对摘要。旧调用可省略摘要，无法获得预览变更保护。新 Agent 禁止降级重试 |
| POST tasks/ID/dependencies | TL 提交 version 和 upstream。校验组织、可用性和环路。新关联写 task_dependencies、任务版本递增，事件仅记协调人。开发者读 dependencies 仅见 satisfied、coordinator |
| POST tasks/ID/schedule/direct | TL 传 version、reason 和 days 或 due。仅待办、开发中且无待批工期申请时可直调。开发者仍走 schedule 申请 |
| GET requirements/ID | TL 可读 delivery 内的 items、ready 和 scope，及 acceptance_record。scope 绑定任务编号和版本，按原值提交。撤回不自动缩减验收范围 |
| POST requirements/ID/complete | TL 提交 version、scope、note。执行基线与当前版本不同需显式 accept_baselines=true 并说明依据。拒绝自验、旧范围及未完成项 |
| POST tasks/ID/accept | 原终验参数可附 complete_requirement，值为执行需求版本。仅同版本单项可合并。提交记录与 requirement_acceptances 分别留痕，失败整体回滚 |

回退与权限见 [ADR-008](adr/README.md#adr-008-需求整体验收与跨人依赖)。当前轻量接口缩减了响应字段，服务端仍有逐任务读取，不能据此推断大团队性能达标。

## 中国工作日历

全员按北京时间（UTC+8）排期。单项与批量派发在合并需求快照后，以今天起首个工作日为 T+0。手填、需求继承、批量预览和调期均避开休息日。未完成任务读取时从已保存截止日计算 spec.due，遇休息日顺延，spec.requestedDue 标出顺延前日期。日历同步不改任务版本。正式改期仍需 TL 直调或审批。终验冻结生效日期，已完成、撤回与归档任务不追溯重排。

演示和生产启动器启动后立即及每 24 小时检查北京时间当年和次年的 [holiday-cn 年度数据](https://github.com/NateScarlet/holiday-cn)，只下载公开日期，不传团队数据。主源失败时尝试 jsDelivr。按年度校验日期、数量、关键节日和补班后事务更新 SQLite holiday_years，次年未发布或下载失败不覆盖缓存。优先使用缓存，其次使用内置表，均无数据时按双休。旧 local 维护模式不主动联网。内置表依据如下。

- 中国大陆按国务院办公厅 [2026 年通知](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm) 和 [2027 年通知](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)。

GET /api/tasks 和只读 GET /api/settings/calendar 返回 calendarFeed。页面加载后 15 秒、重新聚焦及可见状态每 5 分钟检查更新。日历或北京日期变化时回读任务与工作台。经典日程显示七天，时间轴折叠周末时保留补班列，工作台共用时间轴。今日统计使用生效日期，历史日报沿用持久化日期。
