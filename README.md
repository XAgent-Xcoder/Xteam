# Xteam

面向使用不同 AI 开发工具的小团队，验证从需求派发到交付验收的最短路径。任务归人，Agent 代表本人操作。TL 管目标、责任人、期限和验收，开发者掌握工程方案与实现方式。

**接手 2.0**　先看 [当前工作与依赖](docs/TODO.md)，再按 [XT-403 至 XT-405 的集成记录](docs/TASKS.md#xt-403) 复核跨端协作。核心目标是 TL 和开发者各用自己的 Agent 完成派发、领取、同步、提交与验收，Web 能核对同一份结果。现行包版本为 0.1.0，2.0 已接入工作台、派发预览、需求签收和连续时间轴，待真实 Agent 与 TL 验收。十轮记录描述迭代历史，不代表已发布 1.x 或全部验收通过。

[2.0 产品设计](docs/v2/README.md) · [Skill 协作与真实 Agent 验收](docs/v2/AGENT-ACCEPTANCE.md) · [五页原型验收](docs/v2/UI-ACCEPTANCE.md)（规划中，现行命令不变）

[产品需求与长期路线](docs/PRD.md) · [技术设计与 API](docs/ARCHITECTURE.md) · [待开发](docs/TODO.md) · [已完成与验证](docs/DONE.md) · [共享 Skill](skills/xteam/SKILL.md)

[开发入口](AGENTS.md) · [任务详情](docs/TASKS.md) · [技术决策](docs/adr/README.md) · [试点验收](docs/PILOT.md)

## 当前版本 0.1

单机原型，支持手动派发、项目默认负责人、个人任务、四列看板、进度记录、版本化提交、初审、TL 验收和打回。Web 工作台对照 docs/design/Xteam-Flow.html 实现，分为日程、看板、项目、需求、审核五个视图，桌面与窄屏均可操作。独立审核使用单独演示身份手动操作，未调用模型。无需 Supabase 或模型密钥。

## 启动

使用 Node.js 24.2+ 或 26、pnpm 和 Python 3。已有依赖可直接执行 pnpm dev。pnpm 版本由 package.json 的 packageManager 固定为 10.33.2,依赖以 pnpm-lock.yaml 为准。以下命令适用于全新副本。

```sh
pnpm install --frozen-lockfile
pnpm run init
pnpm dev
```

打开 http://127.0.0.1:3100 。初始化只执行一次，已有凭据时会拒绝覆盖。网页登录只保留邮箱密码入口：首个 TL 可用初始化生成的演示凭据登录（终端复制后以 Bearer 方式调用 API，或见「在开发者终端使用 Skill」），再经「成员」管理台邀请真实成员入组，受邀者点邮件链接设密码后即以邮箱登录。演示凭据是恢复入口，不是常规登录方式。

```sh
node -p "require('./.local/keys.json').tl"   # 首个 TL 的演示凭据（恢复入口，勿外发）
```

| 身份 | 演示操作 |
|---|---|
| tl | 派发需求，指定人和交付日期，初审通过后确认或打回 |
| lin | 移动端默认负责人，领取、同步和交付自己的任务 |
| chen | 服务端默认负责人，用于验证看不到其他人的任务 |
| review | 查看验收中的交付证据，给出独立初审意见 |

用不同浏览器标签页分别登录，操作后点刷新。登录凭据只在当前页面内存中保存。演示密钥和 SQLite 数据存放于 .local，勿提交、共享或部署到公网。拥有本机目录读取权限的人能够获取所有演示角色。

## 在开发者终端使用 Skill

远程团队可一行命令安装，无需克隆仓库：

```sh
curl -fsSL https://<你的服务域名>/skill/install | bash
```

脚本做全局安装：实体只放一份在 ~/.local/share/xteam-skill/xteam，再为本机已装的每个 Agent 工具建符号链接指向它——Claude Code（~/.claude/skills/xteam）、Codex（~/.codex/skills/xteam）、Qoder（~/.qoder/skills/xteam）、OpenCode（~/.config/opencode/skill/xteam，注意单数 skill）、Cursor（~/.cursor/skills/xteam）、Gemini CLI（~/.gemini/skills/xteam），以及始终创建的通用约定目录（~/.agents/skills/xteam）；XTEAM_SKILL_DIRS 可追加自定义。已装判定为对应配置目录或命令存在，遇旧的实体拷贝会先备份为 xteam.bak 再换软链。一次安装，所有工具共享同一份；重跑同一命令即升级，链接自动指向新版本，永远与服务端同版本。令牌不拼进安装命令，装完另行申领个人令牌后配置 `export XTEAM_TOKEN=<你的令牌>` 与 `export XTEAM_BASE_URL=<你的服务域名>`（令牌签发见[个人令牌](#个人令牌)，地址与安全约束见[远程接入](#远程接入)）。

仅在本机演示环境，使用以下命令给当前终端配置林青的身份。只向开发 Agent 提供自己的 XTEAM_TOKEN。将 skills/xteam 作为完整目录交给支持该格式的 Agent，或直接调用脚本。

```sh
export XTEAM_TOKEN="$(node -p "require('./.local/keys.json').lin")"
python3 skills/xteam/scripts/team.py list
```

例如新派发的任务编号为 2、版本为 0 时，运行下列命令。每次写入后按返回的 version 操作。

```sh
python3 skills/xteam/scripts/team.py get 2
python3 skills/xteam/scripts/team.py claim 2 0 "确认领取"
python3 skills/xteam/scripts/team.py progress 2 1 "已验证成功路径，待验证取消"
python3 skills/xteam/scripts/team.py submit 2 2 "两项已覆盖" --revision demo-2 --tests "模拟回归通过"
unset XTEAM_TOKEN
```

### 远程接入

脚本地址由环境变量 `XTEAM_BASE_URL` 配置，缺省为本机演示 `http://127.0.0.1:3100`。远程团队接入时指向可信 HTTPS 地址（`export XTEAM_BASE_URL="https://xteam.example.com"`），脚本直接使用；明文 http 的远程地址会被拒绝发送凭据（本机 127.0.0.1、localhost、::1 豁免）。凭据只经环境变量传递，脚本不写明文令牌示例，连接不走系统或环境代理，凭据只发送给所配置的服务端。

写操作超时或连接中断时脚本不假定失败：先 GET 回读确认是否已生效，再输出含 `unconfirmed: true` 的结果（退出码 3）；核对回读中的 version 与 history 前，不要盲目重试。幂等保障：任务动作携带 version 乐观锁；单项与批量派发均支持请求幂等键（批量即 batch_key，重试复用同一键与同一内容即可，服务端返回原执行结果，同键不同内容返回 409）；业务侧另按「需求版本 + 交付项」去重，换键重发也不会重复创建同一交付项。`XTEAM_TIMEOUT` 可调整超时秒数（默认 20）。

新命令对齐服务端能力：`tokens issue/list/revoke`（签发需已登录成员凭据，明文只在签发响应出现一次）、`requirements create/version/publish`、`drafts edit/delete`（生成新版草稿 / 删除，仅作者、仅未派发）、`batches create --batch-key`（items 1–100 项，每项可带 `deliverable`）；逐轮交付沿用 submit/accept/reject（`submit --evidence`、`accept --submission`），pass/fail 仍保留为无客户端命令以维持独立审核边界。安全注意事项与恢复规则详见 [Skill 文档](skills/xteam/SKILL.md)。

## 验证和迁移

pnpm test 使用临时数据库。pnpm build 执行类型检查和生产构建，pnpm start 运行构建产物。开发和生产服务使用同一端口，请勿同时启动。

从 /tmp 迁移时先停止服务。保留源码、当前锁文件、.gitignore 和文档。新副本推荐排除 node_modules、.next、.local，按全新副本步骤启动。需要保留个人演示数据时单独保管 .local。

### Supabase 登录（可选）

设置 SUPABASE_URL、SUPABASE_ANON_KEY 和 SUPABASE_JWT_SECRET 后，网页改用 Supabase Auth 的 Google 登录：服务端自行验签访问令牌（HS256，即 Supabase 项目的 legacy JWT secret），按 .local/team.json 成员邮箱取人，未加入组织的账号得到明确提示；未配置这些环境变量时保持本地演示身份不变。Google 回跳地址需加入 Supabase 的 Redirect URLs 允许列表。

### 团队模式（多组织）

在 .local/team.json 提供组织、成员（含个人凭据）和项目配置后，服务端按组织校验访问：成员只读本组织的项目与任务，两个组织的同名项目互不可读，跨组织派发或操作被拒，缺少身份配置时拒绝访问。删除 team.json 即回退到单机演示模式，.local/workflow.db 中的旧演示数据原样保留；团队任务归属记录在新增的 task_orgs 表，回退后可整体删除该表。团队凭据与演示凭据互不通用。

### 组织与成员管理

成员、角色与邀请保存在本地组织库（.local/workflow.db 的 organizations、memberships、invitations 表），team.json 仅作首次引导：存在时校验并把组织与成员导入组织库（只补缺，不覆盖库内的移除与角色变更），TL 同时承担成员管理（admin），可经角色变更分离；删除 team.json 的回退语义不变。角色为 admin、tl、dev、review 的组合，同一人可兼任多角色。接口权限校验全在服务端：POST /api/orgs 建组织（创建者成为管理员）、POST /api/invitations 生成带过期时间的邀请、POST /api/invitations/accept 接受邀请（本地模式凭邀请令牌返回一次性个人凭据，Supabase 模式须已验证会话且邮箱与邀请一致）、POST /api/members/remove 与 /api/members/roles 管理成员（仅组织 admin）。每次请求重查成员状态：已移除成员的现有凭据立即失效，过期或已使用的邀请被拒，跨组织读写与成员管理被拒。兼任 TL 或审核的交付人不能对本人交付的任务自审（pass/fail）或最终验收（accept/reject）。演示模式把 tl、lin、chen、review 映射到组织库的 demo 组织，可用成员管理接口调整角色（如给开发者追加 TL 与审核）演示多角色边界。

### 个人令牌

脚本与 Agent 需要长期凭据时，成员可签发个人令牌：携带本人现有凭据（演示凭据、邀请凭据或 Supabase 会话）调用 POST /api/tokens，可选 purpose 用途标记（如 cli、agent）与 expires_in（60 秒至 30 天，默认 30 天）。

```sh
curl -X POST http://127.0.0.1:3100/api/tokens \
  -H "Authorization: Bearer $XTEAM_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"purpose":"agent"}'
```

明文只在签发响应出现一次，保存到本机环境变量后即可作为 XTEAM_TOKEN 使用。GET /api/tokens 只返回掩码前缀、用途标记与过期状态；POST /api/tokens/revoke 提供 id 撤销。服务端只存 SHA-256 摘要，日志、错误与列表均不含明文。令牌权限等同本人，且每次调用重查组织角色与成员状态：撤销、过期、角色变更或移出组织立即生效；令牌不含角色声明，不能用于提权或指定任何人的角色。

### 项目与默认负责人

项目以稳定 ID 落库在本地组织库（.local/workflow.db 的 projects 表，属组织，名称组织内唯一）。演示模式的"移动端/服务端"与团队配置中的项目在打开数据库时自动迁移入库（只补缺），派发时按项目名称或稳定 ID 解析。TL 派发时可省略负责人，服务端解析项目当前有效默认负责人；默认人已离职或被移除时派发被拒并提示重新选择，绝不随机换人，TL 也可显式指定负责人覆盖。每次派发在任务 spec 中固化负责人与项目 ID 快照：之后修改默认负责人或项目改名（POST /api/projects，TL 或 admin）都不重写历史任务，改名后项目 ID 不变、按新名称派发仍归属同一项目。

### 需求版本、模板与附件

草稿并入需求模型：requirements 以 stage 区分 `draft / pending / dispatched / completed`，默认 pending。私有草稿（draft）仅创建者可见，可随时编辑、生成新版本或删除；待确认（pending）由创建者与授权评审查看、编辑并比对历史版本；派发（publish）把当前版本号固化进任务快照并置为 dispatched，原版本冻结，后续修改只生成新版本、不自动影响已派发任务；涉及已派发任务的需求变更须明确确认并通知相关负责人。需求支持版本管理与历史版本差异对比（详情接口返回全部版本，界面可比对任意两个版本的字段差异）。POST /api/requirements 只需 goal 即可先记一条需求，TL 用 POST /api/requirements/{id}/versions 编辑生成新版本，旧版本只读保留；POST /api/requirements/{id}/review（TL 或审核者）可标记评审通过与否，不影响派发校验。组织模板（POST /api/templates 存、GET /api/templates 取）属组织，跨组织不可读；需求创建时可传 template 编号套用模板。附件（POST /api/requirements/{id}/attachments，TL 上传 base64）内容只存本机 .local/attachments/<组织>/，仅 TL 与被派发到该需求的成员可见，下载接口每次重新校验访问权。旧 /api/drafts 路径由 requirements(stage='draft') 承载并保持兼容返回 `{id, spec, task}`，同时新增草稿编辑（POST /api/drafts/{id}）与删除（DELETE /api/drafts/{id}，仅作者、仅 draft 阶段）。Web「需求」视图列出私有草稿与经 /api/requirements 创建的需求，支持编辑生成新版本、派发为任务、标记评审、拆解建议、附件上传与查看（附件编号可复制）；需求标准化经 Web「标准化草稿」入口从原文生成。

### 批量派发与交付项

一个需求版本可以拆成多个独立交付项，各自派发。任务快照 spec 新增 deliverable（交付项 ID）；引用需求且未显式提供时，默认取交付项标题（去首尾空白）作为 deliverable。业务唯一性按「需求版本 + 交付项」判断：同一组织内同一 (requirement, requirementVersion, deliverable) 至多一个任务，同一交付项重复派发被拒并返回已有任务信息，不同交付项允许分别派发（如登录优化 v1 拆成 Android 回跳、iOS 回跳、服务端会话三项）。不同需求内容相同允许各建任务；已派发任务更换负责人修改原任务归属并保留历史。需求内部状态（阶段）与任务状态相互独立，任务仍是待办、开发中、验收中、已完成四态。

TL 可一次派发多项：POST /api/batches，body 含 batch_key（客户端生成的请求幂等键，按组织隔离）与 items（1–100 项）。每项要么引用需求（requirement 编号必填，version 缺省取当前版本，字段来自版本快照、可被显式字段覆盖），要么给全量任务字段（title、goal、acceptance、project、priority、difficulty、days、due，均可带 deliverable）；project 必填，assignee 可省略以解析项目默认负责人。服务端先逐项校验（项目归属本组织、负责人为本组织有效 dev、需求与版本存在、交付项未重复派发），任一无效即整批拒绝（400）并在错误消息中列出出错项编号与原因，无半批写入；全部有效才在同一事务内建单，每项记录 kind=batch_assign 创建事件（detail 含 batch_key、项序号、requirement、requirementVersion 与 deliverable）。请求幂等语义：请求幂等键以「组织 + 操作者 + 操作类型 + 幂等键」记录，同键同内容返回原执行结果（批量返回既有任务映射，200，replayed=true），同键不同内容返回 409，不同键但内容相同仍受交付项级业务唯一性约束。可见性与单项派发一致，两项分给两人仅各自可见。Web 端批量派发界面已接通：TL 在需求视图点「批量派发」，每项可引用需求或给全量字段，assignee 留空取项目默认负责人。

```sh
curl -X POST http://127.0.0.1:3100/api/batches \
  -H "Authorization: Bearer $XTEAM_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"batch_key":"2026-12-15-login","items":[{"requirement":1,"title":"登录","acceptance":"成功回跳","project":"移动端","priority":"P1","difficulty":"中等","days":1,"due":"2027-01-01"},{"title":"接口加固","goal":"服务端接口加签","acceptance":"签名校验通过","project":"服务端","assignee":"chen","priority":"P1","difficulty":"中等","days":1,"due":"2027-01-01"}]}'
```

### 逐轮提交与验收

每次提交独立留档（XT-206）：开发者 POST /{id}/submit 提供 revision、tests，可选 evidence 证据说明（可含文本与附件引用），服务端为任务生成新轮提交记录（round 递增），旧轮未决提交自动标记失效。独立审核与 TL 的 pass/fail/reject/accept 都绑定提交 ID：可用 submission 字段指定审核对象（缺省取最新一轮），对旧轮或已处理提交的迟到、重复审核返回 409，同一次审核只计一次。初审 fail 与 TL reject 各使打回次数 returns+1，打回后 approved 归零，重提必须重新初审。禁止自审做双重校验：交付人不能审核或验收本人任务，初审人不能担任同一提交的最终验收人。GET /{id} 返回 submissions 逐轮记录（提交人、代码版本、测试、证据、状态、初审人与最终验收人及时间）。XT-206 之前的旧任务无提交记录，旧事件照旧只读展示，验收行为不变；旧任务重新提交起进入逐轮模型。

### 工期申请

任务工期（days、due）在派发时固化进 spec，开发者可申请调整（XT-203）：任务负责人 POST /{id}/schedule，提供 reason 理由与新估时 days 或新截止日 due（至少其一；days 上限为演示默认常量 3，与派发校验一致）。同一任务同时只允许一个待审批申请，重复提交返回 409；申请人可 POST /{id}/schedule/cancel 撤回，撤回或被驳回后可重新申请。TL 用 POST /{id}/schedule/approve 审批或 /{id}/schedule/reject 驳回：只有审批通过才改写任务 spec 的 days/due 并 version+1（事件 kind=schedule），未审批、驳回、撤回一律保留原日期。审批记录含变更前后值快照，GET /{id} 的 schedule_requests 数组与 history 事件均可追溯；已处理的申请不能再次审批，携带旧版本号的审批请求按数据库最新状态返回 409。所有动作都需携带与任务当前一致的 version。难度到默认工期的建议：简单 T+0、中等 T+1、复杂 T+2、高复杂 T+3，无法判断时默认 T+3 并标记「待复评」；评估依据为需求范围、技术复杂度、依赖关系与验证成本，由 TL 本地 Agent 配合共享 Skill 给出，服务端不强制换算，TL 明确指定工期时以 TL 为准，超出 T+3 优先建议拆解需求。Web 端申请/审批界面已接通：任务详情「更多操作」给负责人「申请调整工期」、给 TL「批准/驳回工期」。

### 结构化进度

进度上报扩展为结构化记录（XT-204）：开发者 POST /{id}/progress（开发中）除 note 外可选提供 done（已完成）、next（下一步）、blocked（阻塞说明，省略时保留开放阻塞）、eta（预期日期，YYYY-MM-DD）与 risk（风险），可选 submission 关联某轮提交（如打回后关联被驳回轮次）。note 仍可单独使用，兼容旧客户端与 Skill；每条上报至少提供一项内容。每条上报落 progress_reports 表只追加不改写，GET /{id} 返回 progress_reports 完整历史、latest_progress 最新一条与 progress_updated 未更新标记：「未更新」指无任何进度记录，或最近一条早于 3 天前（按中国时间 UTC+8 的日期计算；天数配置留作扩展点，供 TL 日报使用）。解除阻塞需显式传 unblock=true（CLI 使用 --unblock），以 active_blocked 回读为准，历史记录不删除。progress 不接受 days/due/status 字段：携带即返回 400 并提示调整工期走 schedule 接口、推进状态走对应动作接口，任务工期与主状态分别经工期审批或 TL 直接调期、既有状态动作修改。

### 技术方案评审

方案按需求版本审查（XT-205）：开发者在任务开发中阶段 POST /{id}/design 提交技术方案（content 必填，可选 attachment 附件引用），方案缺省关联任务快照引用的需求版本，可用 requirement_version 显式指定（须为已存在的版本）；未关联需求的任务方案不绑定版本。同一任务同时只允许一个待评审方案（重复提交 409），退回或批准后可重提。TL 用 POST /{id}/design/approve 批准或 /{id}/design/reject 退回：方案退回只改方案状态，任务保持在开发中，version 与 returns 均不变（方案退回 ≠ 交付打回）；TL 不能评审本人提交的方案。GET /{id} 返回 design_reviews 评审记录（含 stale 标记）：任务快照引用的需求版本变更后，旧版本的方案标注过期，需按新版本重提并通过评审。

组织规则开关（T+N）：design_review_days 存 org_settings 表，默认 0=关闭——方案功能可用但不拦截交付。PRD 契约中 T 指任务预计工期（T+2 建议要求方案，T+3 要求提交方案、架构图并完成评审），语义已按 TL 验收确认，决策依据见 [ADR-004](docs/adr/README.md#adr-004-方案评审门槛按预计工期判断)。方案评审暂不强制，保留组织配置能力。TL 或 admin 用 GET /api/settings 查询、POST /api/settings `{design_review_days}` 启用（0–30 天）。启用 N>0 后，任务快照预计工期 days≥N 的任务提交交付（submit）前必须有与任务快照需求版本一致的 approved 方案，否则返回 400 提示先提交方案并通过评审；工期未填写同样保守拦截并在报错注明；days<N 不拦截。派发（单项与批量）不新增必填技术字段。派发唯一性按交付项级去重（需求版本 + 交付项 ID），同一版本可拆多个交付项分别派发，重复交付项拒绝，见 [ADR-005](docs/adr/README.md#adr-005-统一需求生命周期与交付项级去重)。

### TL 日报

TL 可生成昨日（或指定日期）的团队日报（XT-305）：POST /api/reports/daily（仅 TL），可选 date（YYYY-MM-DD，缺省为中国时区昨日）、send（是否落发送记录）、recipient（接收人，缺省 TL 本人）与演示用的 tz_offset（缺省 480）；时区固定中国时间（UTC+8，暂不强制组织可配）。日报按中国时区的自然日汇总：状态变化（events 按 kind 分类计数与明细）、阻塞（最新进度 blocked 非空的任务）、临期（距截止 ≤1 天）与延期、未更新（沿用进度「未更新」定义，无进度记录的如实标注「无记录」不推测）与待审事项（待初审/待验收提交、待审批工期申请、待评审方案）。历史日报按报告日重建状态：逾期、临期、未更新等指标以报告日窗口结束（to）时点的任务状态计算，之后才完成的任务重看旧日报仍计为未完成。跨午夜事件按中国时区归属到正确报告日；汇总范围与 TL 可见任务一致，跨组织数据不出现。日报本体为纯数据实时计算，服务端不缓存；带 send=true 时经通知通道落一条 pending 发送记录（幂等键 report:{org}:{date}:{recipient}，重跑不重复落行），实际投递仍由 POST /api/notifications/send 完成。Web 入口已接通：顶栏 TL 专属「日报」弹窗可按日期/接收人生成并展示分节结果，「CLI 入口」指 scripts/daily-report.mjs。

定时执行用 `pnpm report:daily`（`scripts/daily-report.mjs`）：脚本经 HTTP 调用运行中的服务，凭据取自环境变量 `XTEAM_TOKEN`（必填，缺失退出码 2，不回落演示密钥），可选 `XTEAM_BASE_URL`、`XTEAM_REPORT_DATE`、`XTEAM_REPORT_RECIPIENT`，演示与测试可经 `XTEAM_REPORT_TZ_OFFSET` 覆盖时区偏移（缺省 480），仅 `XTEAM_REPORT_SEND=1` 时落发送记录（缺省不落）。脚本每次只执行一次，不安装 cron/launchd，由外部调度器自行调用；退出码 0 成功（stdout 为日报 JSON）、1 请求失败、2 本地配置错误。

## TL 也可以只用 Agent

将同一份 skills/xteam 提供给 TL 的 Agent，独立配置 XTEAM_TOKEN。初次本机演示时在项目根目录运行以下命令，仅把 TL 凭据传给 TL 的会话。

```sh
export XTEAM_TOKEN="$(node -p "require('./.local/keys.json').tl")"
python3 skills/xteam/scripts/team.py list
```

可以说“记个移动端需求，Google 登录完回原页面，先别派”。之后说“把刚刚那条按 P1、中等、T+2 派给移动端默认负责人，本周五交付，成功回跳且取消后能重试就算通过”。也可以一次给齐信息直接派发。需求理解与标准化、拆解、难度与工期评估、优先级与负责人建议由 TL 本地 Agent 配合共享 Skill 完成，技术方案与交付材料由开发者 Agent 产出，独立审核由审核 Agent 给出意见，权限、状态与通知由服务端校验和落库；服务端的规则式适配器仅作兜底。TL 可在对话里查询进度、查看证据、打回和最终验收。自然语言由使用该 Skill 的本地 Agent 理解，服务端执行确定的操作。Web「需求」视图可保存私有草稿并直接派发，草稿可编辑生成新版本或删除，派发后进入看板；需求版本编辑、模板与附件入口在 Web 与 Skill/API 均可用。
