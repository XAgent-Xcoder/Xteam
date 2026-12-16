# 技术设计与接口

## 已落地的最小架构

Next.js App Router 和 Python 标准库客户端共用 REST API。app/page.tsx 展示操作，app/api/[...path]/route.ts 解析请求，lib/identity.ts 负责身份解析与组织配置，lib/store.ts 负责 SQLite 结构与迁移，lib/workflow.ts 保留权限校验、状态流转及事件持久化。Zod 校验输入。默认单组织演示模式使用 .local/keys.json 与预置项目；存在 .local/team.json 时进入多组织模式，组织和成员来自配置文件，任务归属记录在新增的 task_orgs 表，每次请求先校验有效成员再按组织过滤任务与项目，同名项目互不可见，演示凭据与团队凭据互不通用。删除 team.json 即回退演示模式，旧数据不受影响；缺少任一身份配置时拒绝访问（401）。采用 Node 内置 SQLite 减少首次运行依赖，单进程同步读写仅适用于本地试用。

任务表 tasks 存派发快照 spec、状态 status、乐观版本 version、交付打回次数 returns 及本轮初审结果 approved。events 按顺序记录操作者、动作、内容和 UTC 时间。写入使用 BEGIN IMMEDIATE，在事务内核对版本、权限和状态并追加记录。版本号是任务操作序号，revision 是交付代码版本，两者独立。

## 注册登录与退出

环境变量驱动：SUPABASE_URL 与 SUPABASE_ANON_KEY 齐备时启用 Supabase Auth（另需 SUPABASE_JWT_SECRET，服务端据此自行验签 HS256 访问令牌），未配置时回落本地演示身份，既有行为与测试不变。服务端从已验证会话取人：lib/auth.ts 校验签名、过期时间与签发方，再查 revoked_sessions 撤销名单，最后按邮箱匹配 team.json 成员（lib/identity.ts 的 resolveMember），无匹配成员返回 403"尚未加入组织"。GET /api/auth/config 下发客户端初始化配置（anon key 为公开凭据），POST /api/auth/logout 服务端撤销当前会话（按 jti 或令牌摘要记录，随过期自动清理），退出后旧凭据立即失效，未验证身份的任意字段不被采信。前端使用 supabase-js：Google 登录的 redirectTo 保留登录前页面地址，刷新后经 INITIAL_SESSION 恢复同一身份，访问令牌过期先续期再重试一次，退出或换账号时整体重置看板状态，避免残留前一账号缓存。

## 组织与成员管理

成员生命周期落在本地组织库：lib/store.ts 的 organizations、members、memberships、invitations 表，lib/org.ts 提供服务端接口，lib/identity.ts 每次请求重查成员状态。角色为 admin、tl、dev、review 的组合，memberships.roles 存 JSON 数组，同一人可在同一组织兼任多角色；Identity 暴露 roles 数组与展示用主角色 role，看板按 roles 计算可用操作。team.json 仍是组织与项目的配置锚点：存在时先校验解析，首次使用时把组织与成员导入组织库（只补缺，不覆盖库内的移除与角色变更），TL 同时获得 admin 角色以便管理成员，可经角色变更分离；删除 team.json 后静态成员凭据失效、旧演示数据原样保留，回退语义不变。演示模式把 tl、lin、chen、review 映射到组织库的 demo 组织（TL 兼 admin），可经成员管理接口调整角色，等价演示多角色边界。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/orgs | 已验证用户 | 建组织，创建者成为管理员，可自选初始角色与项目（项目负责人限本人） |
| POST /api/invitations | 组织 admin | 生成邀请：邮箱、姓名、角色、过期时间（60 秒至 30 天，默认 7 天），返回一次性邀请令牌 |
| POST /api/invitations/accept | 邀请令牌 | 接受邀请加入：本地模式凭邀请令牌换取一次性个人凭据；Supabase 模式须已验证会话且邮箱与邀请一致。曾被移出的成员凭新邀请重新加入 |
| POST /api/members/remove | 组织 admin | 移除成员，所有请求重查状态，现有凭据立即失效 |
| POST /api/members/roles | 组织 admin | 变更角色，多角色即时生效；已移除成员须先重新邀请 |

关键规则：过期或已使用的邀请被拒（403/409）；已移除成员凭据立即失效（403）；跨组织读写与成员管理被拒，任务归属继续按 task_orgs 过滤；兼任 TL 或审核的交付人不能对本人交付的任务 pass/fail/reject/accept（lib/workflow.ts 在角色校验后做独立性校验）。同一凭据属于多个组织时暂不支持切换（409），组织切换留给团队看板任务（XT-106）。400 参数错误，404 邀请或成员不存在，409 编号或邀请重复。

## 个人令牌

个人令牌供脚本与 Agent 长期代表本人调用 API。lib/store.ts 新增 personal_tokens 表（id、member、org、hash=SHA-256 摘要、purpose 用途标记、prefix 掩码前缀、issued/expires、revoked），lib/auth.ts 的 handleTokens 提供三个服务端接口：POST /api/tokens 签发（已登录成员即可，purpose 可选 64 字符内标记，expires_in 60 秒至 30 天，默认 30 天）、GET /api/tokens 列表（只含前缀掩码与元数据，不含摘要与明文）、POST /api/tokens/revoke 撤销（仅限本人令牌）。明文只在签发响应出现一次，服务端库表、日志、错误与列表都不含明文。认证链上 Bearer 先按摘要匹配 personal_tokens（lib/identity.ts 的 tokenIdentity，数据库文件不存在时跳过以保持缺配置 401 语义），命中后校验未撤销、未过期，再重查该成员在签发组织的 membership 当前角色与状态；未命中回落 Supabase 会话验证或演示凭据。令牌不携带角色声明，签发与撤销请求经 Zod strict 校验拒绝未知字段（含 roles），角色只来自服务端 membership，移除成员后其全部令牌立即失效。

## 项目与默认负责人

项目以稳定 ID 落库在 lib/store.ts 的 projects 表（属组织，名称组织内唯一，初始 ID 形如 `组织编号/项目名`）。组织配置（team.json、演示预置、建组织时的初始项目）在打开数据库时只补缺迁移入库，不覆盖库内的改名与负责人变更。派发时按名称或稳定 ID 解析本组织项目，未显式指定负责人时解析项目当前有效默认负责人（成员状态有效且具有开发角色）；默认人已离职或被移除时返回 400 要求重新选择，绝不随机或静默换人；TL 可显式指定 assignee 覆盖。任务 spec 在派发时固化解析出的负责人与项目 ID 快照：之后变更默认负责人或项目改名不重写历史任务，改名后按新名称派发仍归属同一项目 ID，旧任务保留派发时的名称快照。GET /api/projects 返回本组织项目列表；POST /api/projects（TL 或 admin）接受 `{id, name?, owner?}` 改名或变更默认负责人，改名与组织内既有名称重复返回 409，新负责人须为有效开发成员。

## API

统一使用 Authorization 头的 Bearer 个人凭据。根路径 /api/tasks。POST 请求使用 JSON。创建字段为 title、goal、acceptance、project、assignee、priority、difficulty、days、due。project 可传项目名称或稳定项目 ID；assignee 可省略，此时解析项目默认负责人（见「项目与默认负责人」）。任务动作均需 version 和非空 note。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| GET 根路径 | 全部 | 返回 me、users、projects、tasks。TL 看全部，开发者看本人，审核者看验收中 |
| GET /api/projects | 全部 | 返回本组织项目：稳定 ID、名称、默认负责人 |
| POST /api/projects | TL 或 admin | 按 id 改名或变更默认负责人，不影响历史任务 |
| GET /{id} | 同上 | 详情及历史 |
| POST 根路径 | TL | 创建并派发，初始版本 0 |
| POST /{id}/claim | 本人 | 待办进入开发中 |
| POST /{id}/progress | 本人 | 开发中追加进度：note 兼容，可选 done/next/blocked/eta/risk 与 submission 关联；拒绝 days/due/status |
| POST /{id}/submit | 本人 | 提供 revision 和 tests（可选 evidence），进入验收中并生成新轮提交 |
| POST /{id}/pass 或 fail | 独立审核 | 初审绑定提交 ID，通过等待 TL，失败打回 |
| POST /{id}/accept 或 reject | TL | 初审通过后可完成，验收中可打回；均绑定提交 ID |
| POST /{id}/schedule | 任务负责人 | 提交工期调整申请（reason 必填，days/due 至少其一），pending 重复提交 409 |
| POST /{id}/schedule/approve 或 reject | TL | 审批或驳回；通过才改 spec 的 days/due 并 version+1，否则保留原日期 |
| POST /{id}/schedule/cancel | 申请人 | 撤回待审批申请，撤回后可重新申请 |
| POST /{id}/design | 任务负责人 | 开发中提交技术方案（content 必填），缺省关联任务快照需求版本；pending 重复提交 409 |
| POST /{id}/design/approve 或 reject | TL | 批准或退回方案；只改方案状态，不改任务状态、版本与打回数 |
| GET /api/settings、POST /api/settings | 全部可读，TL 或 admin 修改 | 组织规则开关 design_review_days（0–30，默认 0=关闭） |

400 参数错误，401 凭据无效，403 无权限，404 不存在或不可见，409 版本或状态冲突（含对旧轮或已处理提交的迟到、重复审核）。遇到冲突先重新获取详情。

## Web 工作台

app/page.tsx 是单页客户端组件，app/style.css 提供样式，两者对照 docs/design/Xteam-Flow.html 实现（XT-005）。顶栏按「日程 / 看板 / 项目 / 需求 / 审核」切换视图，窄屏（≤730px）折叠为菜单弹窗；日程视图按成员或项目显示一周日历条（731–900px 显示三天，≤730px 转为日程列表），看板视图提供四列看板与列表两种形态并支持筛选、排序。任务详情为侧滑弹窗，依次展示属性、下一个动作（谁 · 做什么，Skill 可代办的动作标注「Agent 可执行」）、打回记录、逐轮交付记录、任务动态与版本号。

页面只调用 GET /api/tasks、GET /api/drafts、GET /api/notifications/inbox、GET /api/auth/config，以及 POST /api/tasks、POST /api/tasks/{id}/{action}（claim/progress/submit/pass/fail/reject/accept）、POST /api/drafts、POST /api/drafts/{id}/assign、POST /api/auth/logout。列头计数、角标与筛选都基于 GET /api/tasks 返回的同一份列表；可见范围完全由服务端决定（开发者只收到本人任务，页面不提供「看全部」切换）。任务快照 spec.project 可能是项目名（Skill/CLI 派发）或项目 ID（页面表单），显示时统一解析为项目名。请求失败按状态码呈现：403 说明所需角色，409 提供「重新读取」或「基于最新版本重试」，服务端错误提供重试；动作弹窗沿用服务端 Zod 校验（note 必填，空提交时提示原因）。

尚未在 Web 接线、当前经 Skill/API 使用：需求版本编辑、模板与附件、批量派发、工期申请与审批、技术方案提交与评审、日报生成与通知发送。

## 正式版演进

在业务层保留权限和状态约束，抽离认证及持久化。引入 organizations、memberships、projects、requirements、requirement_versions、tasks、submissions、reviews、events 和通知发件箱。所有资源按组织校验，审核绑定到具体提交。附件使用私有存储和限时授权。模型调用与通知采用持久化作业，按任务版本去重，避免阻塞交互。服务端负责授权与最终状态，Skill 无特权。

## TL 草稿接口

POST /api/drafts 至少提供 goal，其余任务字段可选。GET /api/drafts 只列本人的未派发草稿。GET /api/drafts/{id} 返回原始草稿及关联任务号。POST /api/drafts/{id}/assign 接受补充字段，派发和草稿关联在同一事务完成，重复请求返回 409。POST /api/tasks 仍支持直接派发。两种派发都可省略 assignee，服务端按项目选择默认负责人。草稿限 TL，当前一个草稿对应一个任务。

## 需求版本化、组织模板与附件

需求版本化落在 lib/store.ts 的 requirements 与 requirement_versions 表（XT-201）。POST /api/requirements 至少提供 goal（goal-only 快速入口保留），也可传 template 模板编号从组织模板创建。TL 通过 POST /api/requirements/{id}/versions 编辑当前版本生成新版本：内容为上一版本与提交字段的合并，旧版本记录只读保留。发布（POST /api/requirements/{id}/publish，TL）在派发事务内把当前版本号固化进任务快照 spec.requirement 与 spec.requirementVersion；之后的编辑只产生新版本，不重写已派发任务引用的旧版本与字段快照，同一需求可多次派发。GET /api/requirements 按组织过滤：TL 看全部，开发与审核者只看到有任务派发给自己的需求（审核者另含验收中的任务），未派发需求对其他成员不可见（404）。评审标记 POST /api/requirements/{id}/review（TL 或审核者，`{approved, note?}`）只改当前版本的 review 状态（approved/rejected），不影响派发必填字段校验。组织模板存 org_templates 表（属组织）：POST /api/templates 存、GET /api/templates 与 /api/templates/{id} 取（限 TL），跨组织读不到（404）。私有附件：POST /api/requirements/{id}/attachments（TL，`{name, data(base64)}`，上限约 5MB）把内容写入 .local/attachments/<组织>/<附件编号>（.local 已被 gitignore），元数据落 attachments 表；GET /api/attachments/{id} 每次下载都重新校验访问权（TL 或被派发到该需求的成员，其他人 403/404），附件编号校验十六进制格式防路径逃逸，不做通用文件服务。旧 /api/drafts 接口行为保持不变，草稿与需求为并行模型。Web 端编辑入口由后续任务接线。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/requirements | TL | goal-only 快速创建（可传 template），生成版本 1 |
| GET /api/requirements | TL 全部，成员见派发给自己的 | 当前版本与评审状态列表 |
| GET /api/requirements/{id} | 同上 | 版本历史（只读）与引用任务 |
| POST /api/requirements/{id}/versions | TL | 编辑当前版本生成新版本，旧版本只读保留 |
| POST /api/requirements/{id}/publish | TL | 派发并冻结当前版本号进任务快照 |
| POST /api/requirements/{id}/review | TL 或审核者 | 标记当前版本评审通过与否 |
| POST /api/templates、GET /api/templates[/{id}] | TL | 组织模板存取，跨组织隔离 |
| POST /api/requirements/{id}/attachments | TL | 上传附件（base64），内容存 .local |
| GET /api/requirements/{id}/attachments | 可见该需求者 | 附件元数据列表 |
| GET /api/attachments/{id} | TL 或被派发成员 | 下载前重新校验访问权 |

## 批量派发

批量派发落在 lib/store.ts 的 batches 表（XT-202，主键 (org, batch_key)）：POST /api/batches（仅 TL），body 含 batch_key（客户端生成的幂等键，按组织隔离）与 items（1–100 项）。每项两种形态：引用需求（requirement 必填、version 缺省取当前版本，任务字段来自该版本快照，可被项内显式字段覆盖）或独立给全量任务字段；project 必填，assignee 可省略以解析项目默认负责人，解析规则与单项派发一致（默认人须为本组织有效 dev）。实现复用 lib/workflow.ts 的 publish 事务路径：服务端先逐项校验并汇总出错明细，任一无效即整批拒绝（400，错误消息含「第 N 项 原因」），不写任何任务；全部有效才在同一 BEGIN IMMEDIATE 事务内建单并落 batches 表，跨组织项目、负责人与需求引用均在逐项校验阶段被拒。每项任务记录 kind=batch_assign 创建事件，detail 含 batch_key、index（项序号）、requirement 与 requirementVersion。幂等语义：同组织重复同 batch_key 的请求直接返回既有任务映射（200，replayed=true），不返回 409，客户端可安全重试；失败批次不落 batches 表，修正后可用同 batch_key 重试。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/batches | TL | 批量建单（1–100 项），任一项无效整批拒绝并返回出错项明细；同 batch_key 重放返回既有映射 |

## 逐轮交付与验收

逐轮提交落在 lib/store.ts 的 submissions 表（XT-206）。POST /{id}/submit（本人 dev，revision 与 tests 必填，可选 evidence 证据说明，可含文本与附件引用）每次生成一条提交记录：round 取该任务最大轮次 + 1，仍在 submitted 或 passed 的旧轮标记 superseded；提交人、代码版本、测试与证据随记录落库，任务当前轮次与最新提交由表推导，GET /{id} 的 submissions 数组按轮次返回。pass/fail/reject/accept 全部绑定提交 ID：动作可显式携带 submission 指定审核对象，缺省取最新一轮；显式指定的提交若不是最新一轮（旧轮在新轮提交后已失效）返回 409"此轮提交已失效"，对已处理或已失效提交的重复审核同样 409（同一次审核只计一次）。初审结论落 submitted→passed/failed（初审人及时间），TL reject 落 rejected，TL accept 落 accepted（最终验收人及时间）。禁止自审做两层校验：任务层交付人不能审核或验收本人任务（XT-103），提交层提交人不能初审或验收本人提交、初审人不能担任同一提交的最终验收人。打回计次不变：初审 fail 与 TL reject 各自 returns+1，打回后 approved 归零，重提须重新初审。兼容旧任务：XT-206 之前派发、无提交记录的任务继续按原行为只读展示旧事件并可直接验收；旧任务重新 submit 起落 submissions 并进入逐轮模型。

## 工期申请

工期申请落在 lib/store.ts 的 schedule_requests 表（XT-203）：task、org、actor 申请人、reason 理由、new_days/new_due（至少其一）、status（pending/approved/rejected/cancelled）、before/after 前后值快照、reviewer/reviewed_at 审批人与时间。任务负责人（spec.assignee 且具 dev 角色）POST /{id}/schedule 提交申请（version 乐观锁，days 上限为常量 3）；同一任务同时只允许一个 pending 申请：重复提交返回 409（选择显式冲突而非自动取消旧申请，避免申请人未感知的静默失效）；申请人可 POST /{id}/schedule/cancel 撤回，撤回与驳回后均可重新申请。TL 用 /{id}/schedule/approve 或 /{id}/schedule/reject 审批或驳回：审批在事务内按数据库最新任务版本校验（携带旧版本号的请求返回 409，并发后到的请求同样 409），通过才以当前 spec 为基准计算 after（未申请字段保留原值）、写回 spec 快照并 version+1，事件 kind=schedule 记录前后值；驳回与撤回不改任务、不递增版本。未审批或驳回一律保留派发时的原日期。days 上限取常量（默认 3，与派发时的 days 校验一致，后续可改组织可配）：PRD 中 T+0–T+3"尚未强制"与该硬限的矛盾（XT-004 矛盾点④）未由 TL 裁决前保持从紧校验。GET /{id} 返回 schedule_requests 数组（前后值快照已解析）。

## 结构化进度

结构化进度落在 lib/store.ts 的 progress_reports 表（XT-204）：task、submission（可选关联提交轮次，须属本任务）、reporter 上报人、note（兼容旧客户端保留）、done 已完成、next 下一步、blocked 阻塞说明（NULL 即未阻塞）、eta 预期日期、risk 风险、created。任务负责人（dev，开发中状态）POST /{id}/progress 上报：note 可单独使用（旧客户端不变），结构化字段全部可选但至少提供一项内容，version 乐观锁与既有动作一致。每条上报只追加不改写：解除阻塞是新增一条 blocked 为空的记录，旧记录保留；GET /{id} 的 progress_reports 返回完整历史（按序），latest_progress 为最新一条，progress_updated=false 即「未更新」——无任何进度记录，或最近一条早于 progressStaleDays（常量 3）天前；单机演示按本地时区日期比较（created 存 UTC），组织时区与天数可配置留作扩展点，XT-305 TL 日报将按组织时区汇总。progress 显式拒绝 days/due/status 字段（400 并提示调整工期走 schedule 接口、推进状态走对应动作接口）：工期与主状态只能经工期审批与状态机动作修改，进度上报不做状态流转（仍递增 version 乐观计数）。

## 技术方案评审与组织开关

技术方案评审落在 lib/store.ts 的 design_reviews 表（XT-205）：task、org、requirement/version（关联的需求版本）、content 方案文本、attachment 附件引用、author 提交人（dev）、status（pending/approved/rejected）、note/reviewer/reviewed_at 评审结论与时间。任务负责人（spec.assignee 且具 dev 角色，任务须处于开发中）POST /{id}/design 提交方案（version 乐观锁，content 必填）：requirement_version 可显式指定，缺省取任务快照的 requirementVersion，版本不存在返回 400；未关联需求的任务方案不绑定版本。同一任务同时只允许一个 pending 方案（409），退回或批准后可重提。TL 用 /{id}/design/approve 或 /{id}/design/reject 审批：方案退回只改方案状态，任务保持在开发中，version 与 returns 均不变（方案退回 ≠ 交付打回）；TL 不能评审本人提交的方案（403）。方案按版本生效：GET /{id} 的 design_reviews 对版本不等于任务快照 requirementVersion 的方案标注 stale=true，新 submit 需按新版本重提方案（当前无改派快照版本的业务接口，快照版本变更后的过期标注由查询时对比计算）。

组织规则开关落在 org_settings 表（XT-205，主键 org）：design_review_days 为 T+N 方案评审门槛天数，默认 0=关闭。PRD 契约中 T 指任务预计工期（T+2 建议要求方案，T+3 要求提交方案、架构图并完成评审），语义已按 TL 验收确认，决策依据见 [ADR-004](adr/README.md#adr-004-方案评审门槛按预计工期判断)。TL 或 admin 用 POST /api/settings `{design_review_days}` 启用（0–30），GET /api/settings 查询。启用 N>0 后，submit 前校验：任务快照预计工期 days≥N 的任务必须有 requirement/version 与任务快照一致的 approved 方案，否则返回 400 并提示先提交方案；days 缺失保守拦截并在报错注明；days<N 不拦截。同一需求同一版本仅可派发一项任务，重复派发 409（决策依据同 ADR-004）。派发（publish/batches）不新增必填技术字段。

## 通知队列与渠道适配器

通知队列落在 lib/store.ts 的 notifications 表（XT-304）：派发（assign，含批量派发 batch_key）、打回（reject/fail）与日报发送（daily_report）在各自业务事务内落一条 pending 待发行（payload 只存任务或日报摘要，不含令牌等敏感信息；收件人为空不落行），发送端独立于业务事务。POST /api/notifications/send（仅 TL，可选 channel 按渠道过滤）批量投递本组织的 pending 与 failed 行：发送前重查 memberships（收件人已移除或非 active 置 skipped，不投任何内容），按 (event_kind, recipient, channel, task) 去重（同一任务的同一事件同键已有 sent 记录置 skipped，不同任务的派发各自送达）；不挂任务的事件（如日报）按 payload 摘要去重（日报 payload 含幂等键，不同报告日各自送达），每次投递 attempts+1，成功置 sent 并记 sent_at，失败置 failed 并把可读原因写入 last_error；通知失败不回滚已派任务，failed 行随下次 send 重试。GET /api/notifications（仅 TL，按组织隔离）列出本组织全部行，GET /api/notifications/inbox 供成员查看本人已送达的摘要（联调用模拟收件箱）。

渠道适配器在 lib/notify.ts：每个渠道实现同步的 send(payload, recipient)，返回成功或失败原因；发送端按行上的 channel 选择适配器，未登记的渠道按「未接入」模拟失败。内置渠道：inbox 为模拟收件箱，投递恒成功且不联网，是缺省渠道；webhook 为通用 Webhook，投递内容为 JSON POST `{ event, recipient, payload }`（event 即事件类型，payload 即任务或日报摘要），外发前剔除 token、secret、password、authorization、api_key、cookie、credential 等键名的字段（含嵌套），不含令牌。

Webhook 配置（环境变量，默认关闭）：新通知行的渠道由 XTEAM_NOTIFY_CHANNEL 决定，缺省 inbox，设为 webhook 时改走 Webhook 渠道，其他取值一律按 inbox；接收地址由 XTEAM_NOTIFY_WEBHOOK_URL 提供（仅 http/https）。未配置地址时该渠道投递失败并在 last_error 注明「未配置」，配置后重试即可送达，不影响已派任务。投递在 send 请求内同步执行（curl 子进程，单条上限 5 秒，不跟随重定向，并忽略本机 curlrc，避免其中的 location 等选项改写上述行为），仅 2xx 视为送达；连接被拒绝、超时、TLS 失败与非 2xx 均置 failed，原因按 curl 退出码或 HTTP 状态码归类且不含地址（地址可能含凭据，不写入 last_error、事件或日志），供下次 send 重试。因同步阻塞，待发行较多时按 channel 分批调用 send。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/notifications/send | TL | 批量投递本组织 pending/failed 行（可选 channel 过滤），返回 total/sent/skipped/failed |
| GET /api/notifications | TL | 本组织通知行（渠道、状态、attempts、last_error、sent_at） |
| GET /api/notifications/inbox | 全部 | 本人已送达通知摘要（模拟收件箱） |

## TL 日报

TL 日报（XT-305）落在 lib/workflow.ts 的 POST /api/reports/daily（仅 TL，403）：按组织时区自然日汇总昨日（或指定日期 date）的状态变化、阻塞、临期、延期、未更新与待审事项，接收人维度按任务快照负责人标注（by_recipient 计数与逐条明细）。时区以分钟偏移 tz_offset 表示（默认 UTC+8 常量，可按请求覆盖）：events.at 与 CURRENT_TIMESTAMP 均为 UTC，报告日 D 的本地 00:00–24:00 先换算回 UTC 区间（window.from/to）再用字符串比较过滤，跨午夜事件归属由时区偏移决定——临界时刻（本地 00:00 与 24:00）属于哪个报告日以组织时区的本地日历日为准。状态变化取自 events 表按 kind 分类计数与明细（claim/progress/submit/pass/fail/reject/accept/schedule/design 等）；阻塞为最新一条 progress_reports.blocked 非空的任务（解除阻塞即最新条为空，历史保留）；临期（due 与报告日差 0–1 天）与延期（due 早于报告日）按未完成（status<3）任务的 spec.due 日历日差计算；「未更新」沿用 XT-204 定义（最近一条进度早于报告日前 3 天），无任何进度记录的任务如实标注「无记录」且不编造任何字段，缺失进度不推测。待审汇总待初审/待验收提交、待审批工期申请与待评审方案计数及明细。可见范围与任务列表一致：多组织模式按 task_orgs 限定本组织，演示模式保持全量可见，跨组织数据一律不出现。报告为纯数据实时计算返回，服务端不缓存；send=true 时经既有 notifications 通道落一条 event_kind=daily_report 的 pending 行（payload 只含计数摘要与幂等键 report:{org}:{date}:{recipient}，接收人缺省为 TL 本人，须为本组织有效成员），重复执行按幂等键去重不重复落行，实际投递仍由 /notifications/send 独立完成。

| 方法与相对路径 | 角色 | 结果 |
|---|---|---|
| POST /api/reports/daily | TL | 组织时区日报（date/tz_offset/send/recipient 均可选）；纯数据返回，send 时按 report:{org}:{date}:{recipient} 幂等落一条 pending 通知 |

## 团队版演进顺序

以下为目标设计，需逐项实施。取舍见 [ADR](adr/README.md)。

| 关系 | 目标约束 | 对现有调用的影响 |
|---|---|---|
| 组织 → 成员 → 项目 | 每次请求先校验有效成员，再按项目查资源 | 保留个人令牌，组织和角色不可由客户端任意指定 |
| 需求 → 不可变版本 → 多个任务 | 已派任务锁定需求版本、负责人和验收项 | 保留单项创建。批量请求另设去重标识 |
| 任务 → 多轮提交 → 审核记录 | 判断当前轮次、代码版本与任务版本 | 保留原有动作，迟到审核只入历史，不改状态 |
| 业务事件 → 通知与日报 | 事务内登记事件，事务外发送，按收件人去重 | 操作成功与消息送达分开显示 |

### 异常与恢复

- 直接创建任务当前不保证重试去重。网络超时先查询列表。草稿派发冲突先查草稿关联的 task，避免再次直接创建。
- 任务版本冲突应重新取详情，展示期间发生的变化。不得自动替换版本并重放审核决定。
- 现有 submit 只校验版本和测试说明非空，不能证明测试真的运行。报告不可读时，正式版须保持验收中并标为待验证。
- 团队试点先在独立数据库验证迁移、权限和回退。切换前记录任务数量、归属、打回数、事件顺序。发现跨组织泄露或历史错配立即停止试点写入，保全数据后再恢复。
