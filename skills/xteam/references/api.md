# 0.1 可执行契约

入口为 python3 <Skill根目录>/scripts/team.py。命令以下省略入口。脚本默认连接 http://127.0.0.1:3100/api，可用 XTEAM_BASE_URL 覆盖，使用本人的 Bearer 凭据。下表路径相对 /api。ID 为正整数，V 为当前非负整数 version，NOTE 是一个非空参数。不要向用户索要原始 Token。

| 命令 | HTTP | 输入与结果 |
|---|---|---|
| list | GET /tasks | me、users、projects、tasks，按角色过滤 |
| get ID | GET /tasks/{id} | 任务及 history，history 是字段，没有同名命令 |
| draft | POST /drafts | stdin JSON 至少 goal 与 project，返回 id、spec、task:null |
| drafts | GET /drafts | TL 本人未派发草稿数组 |
| show-draft ID | GET /drafts/{id} | 本人草稿，已派发时 task 为任务号 |
| drafts edit ID [--file PATH] | POST /drafts/{id} | 仅 TL 且仅作者、仅未派发草稿；stdin（或 PATH，`-` 为 stdin）提交要改字段，生成新版本；已派发 409 |
| drafts delete ID | DELETE /drafts/{id} | 仅 TL 且仅作者、仅未派发草稿；删除不可恢复，已派发 409；成功返回 `{ok,id}` |
| assign ID | POST /drafts/{id}/assign | stdin 补充字段或 {}，合并后校验，返回新任务 |
| create | POST /tasks | stdin 完整 JSON，直接派发；不引用需求时请求键不生效，也无通用去重保证 |
| withdraw ID V NOTE | POST /tasks/{id}/withdraw | 原派发 TL 撤回本人派发的待办，需非空原因。0 → 4，版本加 1，保留历史。list 的 tasks 排除已撤回项，withdrawn 返回摘要，get 保留详情。 |
| claim ID V NOTE | POST /tasks/{id}/claim | 本人 0 → 1 |
| progress ID V NOTE | POST /tasks/{id}/progress | 本人 1 → 1 |
| submit ID V NOTE --revision REV --tests RESULTS | POST /tasks/{id}/submit | 本人 1 → 2，两个参数均必填 |
| pass ID V NOTE [--submission S] 或 fail ID V NOTE [--submission S] | POST /tasks/{id}/pass 或 /tasks/{id}/fail | 初审 2 → 2 或 2 → 1；权限由服务端判定（独立审核角色与 TL 均可，不能审本人交付） |
| reject ID V NOTE | POST /tasks/{id}/reject | TL 2 → 1 |
| accept ID V NOTE | POST /tasks/{id}/accept | TL 2 → 3，要求 approved=1 |
| schedule apply ID V REASON [--days N] [--due DATE] | POST /tasks/{id}/schedule | 负责人提交工期申请，--days 与 --due 至少一项；只落申请，version 不变，pending 重复 409 |
| schedule approve ID V [NOTE] | POST /tasks/{id}/schedule/approve | TL 审批通过，写回 days/due，V → V+1 |
| schedule reject ID V [NOTE] | POST /tasks/{id}/schedule/reject | TL 驳回，保留原日期，version 不变 |
| schedule cancel ID V | POST /tasks/{id}/schedule/cancel | 申请人撤回 pending 申请，version 不变 |
| schedule list ID | GET /tasks/{id} | 只输出 id、version 与 schedule_requests（含 before/after 前后值） |
| design submit ID V CONTENT [--requirement-version N] [--attachment REF] | POST /tasks/{id}/design | 负责人开发中提交方案，version 不变，pending 重复 409 |
| design approve ID V [NOTE] 或 design reject ID V [NOTE] | POST /tasks/{id}/design/approve 或 /tasks/{id}/design/reject | TL 评审（不能评审本人方案），只改方案状态，version 不变 |
| design list ID | GET /tasks/{id} | 只输出 id、version 与 design_reviews（stale=true 表示需求版本已变需重提） |
| report daily [--date DATE] [--tz-offset MIN] [--send] [--recipient ID] | POST /reports/daily | 仅 TL；缺省昨日与 UTC+8。不带 --send 为只读；带 --send 才落一条通知（幂等），--recipient 仅随 --send 使用 |
| projects list | GET /projects | 本组织项目：id、name、owner、info、info_version、info_by、info_at |
| projects show 项目 | GET /projects | 按项目 ID 或名称输出单个项目，找不到时报错 |
| projects create 名称 [--owner ID] [--info 正文] | POST /projects/create | 仅 TL/admin；新建项目，名称组织内唯一（重名 409），owner 与 info 可选 |
| projects edit 项目 [--name 新名] [--owner ID] | POST /projects | 仅 TL/admin；按项目 ID 或名称定位，改名或变更默认负责人（--name 与 --owner 至少一项），不影响历史任务 |
| projects delete 项目 | POST /projects/delete | 仅 TL/admin；按项目 ID 或名称删除项目，存在未完成任务时服务端返回 409 拒绝 |
| projects update 项目 V | POST /projects | 仅 TL/admin；stdin 纯文本整体替换项目信息，V 为当前 info_version，成功后加 1；他人已更新返回 409，重读合并后再提交。超时回读 /projects 核对 expected_info_version |
| requirements create | POST /requirements | stdin 至少 goal 与 project，返回需求编号与当前版本 |
| requirements version ID | POST /requirements/{id}/versions | stdin 提交要改字段，合并当前版本生成新版本，旧版本只读保留 |
| requirements publish ID [--deliverable D] [--request-key K] | POST /requirements/{id}/publish | 派发当前版本并冻结版本号进任务快照；deliverable（交付项 ID，字符串）与 request_key 仅在提供时进入请求体 |
| requirements delete ID [--confirm] [--reason 原因] | DELETE /requirements/{id} | 仅 TL/admin；未派发或关联任务均未认领直接删除；存在已认领/进行中/已完成任务时未传 --confirm 返回 409，传 --confirm 级联删除并通知受影响开发 |
| transfer apply ID V 目标开发 原因 | POST /tasks/{id}/transfer | TL/admin 发起直接生效（V → V+1，direct=true）；当前任务开发发起落 pending 申请（version 不变，direct=false，重复 409）；已完成任务 409 |
| transfer approve ID V [NOTE] | POST /tasks/{id}/transfer/approve | 仅 TL/admin；批准 pending 转接申请，变更任务执行人，V → V+1 |
| transfer reject ID V [NOTE] | POST /tasks/{id}/transfer/reject | 仅 TL/admin；驳回 pending 转接申请，保留原执行人，version 不变 |
| transfer cancel ID V | POST /tasks/{id}/transfer/cancel | 仅申请人；撤回 pending 转接申请，version 不变 |
| transfer list ID | GET /tasks/{id} | 只输出 id、version 与 transfer_requests |
| batches create [--batch-key K] [--request-key K] | POST /batches | 仅 TL；stdin 含 items（1–100 项，每项可含 deliverable）；整批有效才建单；batch_key 与 request_key 语义等同 |
| channels list | GET /channels | 返回已注册外部通知渠道元信息与本人绑定（TL/admin 另含组织默认与全员绑定） |
| channels bind 渠道 地址 [--org] [--member ID] | POST /channels/bindings | 绑定外部通知地址（如 `telegram` 的 Chat ID）；默认绑本人（`scope=member`），`--org` 绑组织默认群组、`--member` 为指定成员绑定（均限 TL/admin） |
| channels unbind 渠道 [--org] [--member ID] | POST /channels/bindings | 解绑外部通知地址（`address: null`）；默认解绑本人，`--org` 与 `--member` 均限 TL/admin |

- 工期与方案命令的可选参数未提供时不进入请求体（服务端保留原值或按缺省处理），请求体只含 version 与实际提供的字段；days 上限、日期格式、需求版本是否存在由服务端校验（400）。

- 需求阶段 stage：draft/pending/dispatched/completed。草稿属于 draft 阶段，可经 POST /drafts/{id} 编辑生成新版本、DELETE /drafts/{id} 删除；两者要求 TL 角色、草稿作者本人且草稿未派发。草稿仍经 POST /drafts/{id}/assign 派发。
- 交付项去重（业务唯一性）：同一需求版本可按 `deliverable` 拆成多个交付项分别派发；同一需求版本 + 同一交付项只对应一个任务，重复派发返回 409，需先编辑需求产生新版本。
- 请求幂等（与业务唯一性不同）：幂等键由组织 + 操作者 + 操作类型 + 请求键确定。单项派发用 `request_key`，批量沿用 `batch_key`（语义等同）。同键同内容返回原结果（replayed），同键不同内容返回 409；未提供请求键时字段不进入请求体，重试只能靠业务唯一性拦截。

- tl 管草稿与派发，可看全部演示任务，并可做初审（pass/fail）与最终验收（accept/reject）。dev 仅可看本人的任务。review 仅可看验收中任务，可做初审。身份、角色和状态一律由服务端核验；客户端不传角色参数，也不自行判断谁有权。
- 需求必须写明归属项目（project）：服务端按名称匹配，命中已有项目即归属，未命中则以该名新建项目后归属。归属判定在服务端，脚本只透传项目名。
- 派发字段限定为 title（1–120）、goal、acceptance、project（名称）、assignee（开发者 ID，缺省取项目 owner）、priority（P0/P1/P2/P3）、difficulty（简单/中等/复杂/高复杂）、days（整数 0–3）、due（YYYY-MM-DD）、deliverable（交付项 ID，1–120 字符，可选；引用需求时缺省取 title）。其他文本去除首尾空白后 1–5000 字符。草稿除 goal 与 project 外均可省略；project 缺省会被拒绝。`request_key` 是派发端点的信封字段，不进入任务 spec；不要添加其他未知字段。
- 任务动作请求为 version、note，提交另传 revision、tests。任务返回 id、spec、status、stage、version、returns、approved、history。history 每条含 actor、kind、detail、at。初始版本 0，每次成功动作加 1，失败不追加历史。状态 0 待办、1 开发中、2 验收中、3 已完成、4 已撤回。approved 是数字 0/1。

## 恢复规则

| 响应 | 下一步 |
|---|---|
| 400 | 对照字段与格式修正，仅问缺失事实 |
| 401 | 停止，提示重新配置本人凭据 |
| 403 / 404 | 提示权限不足或不可见，勿猜测或枚举他人资源 |
| 409 | show-draft 或 get 重新读取，比对目标、版本和历史。已达到目标则回报实际状态，否则说明变化，不能换新版本盲重试 |
| 500、断线、超时、非预期返回 | 标注结果未知，先查后决定。读取失败不得继续写 |

assign 用 show-draft.task 确认后再 get。直接 create 用 list 比对负责人、日期、项目及完整 spec，draft 用 drafts 核对。相同内容不证明由这次请求创建。任务动作用 get 比对原 version、操作者、事件与提交版本。无法确定时保留不确定性，停止自动重发。不得改用其他账号、改用 create 绕过草稿冲突或手工修改数据库。

工期与方案动作只有 schedule approve 让 version 加 1，其余动作 version 不变，超时回执只在 schedule approve 带 `expected_version`。核对时看回读的 schedule_requests 或 design_reviews 中目标记录的 status 与 history 对应事件，不能因 version 未变就认定操作未生效。任务转接中 TL/admin 发起 `transfer apply` 或执行 `transfer approve` 会让 version 加 1，开发发起申请与 `reject`/`cancel` 不改变 version，超时后统一回读 `transfer_requests` 与任务 `spec.assignee`/version 确认。`projects create/edit/delete` 与 `requirements delete` 超时后分别回读 `/projects` 与 `/requirements` 确认实际状态再决定是否重试。`channels bind` 与 `channels unbind` 超时后回读 `/channels` 核对 `my_bindings`/`org_bindings`/`member_bindings` 实际状态再决定是否重试（同键覆盖，按目标状态核对即可）。schedule list 与 design list 遇到服务端未返回对应字段时报错，不把空数组当作“没有记录”。report daily 不带 --send 可直接重试；带 --send 超时后查 notifications（event_kind=daily_report、recipient 与 payload.date 匹配），按相同参数重发安全，服务端按组织、日期与接收人幂等去重。
