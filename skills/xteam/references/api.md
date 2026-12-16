# 0.1 可执行契约

入口为 python3 <Skill根目录>/scripts/team.py。命令以下省略入口。脚本仅连接 http://127.0.0.1:3100/api，使用本人的 Bearer 凭据。下表路径相对 /api。ID 为正整数，V 为当前非负整数 version，NOTE 是一个非空参数。不要向用户索要原始 Token。

| 命令 | HTTP | 输入与结果 |
|---|---|---|
| list | GET /tasks | me、users、projects、tasks，按角色过滤 |
| get ID | GET /tasks/{id} | 任务及 history，history 是字段，没有同名命令 |
| draft | POST /drafts | stdin JSON 至少 goal，返回 id、spec、task:null |
| drafts | GET /drafts | TL 本人未派发草稿数组 |
| show-draft ID | GET /drafts/{id} | 本人草稿，已派发时 task 为任务号 |
| assign ID | POST /drafts/{id}/assign | stdin 补充字段或 {}，合并后校验，返回新任务 |
| create | POST /tasks | stdin 完整 JSON，直接派发，无通用去重保证 |
| claim ID V NOTE | POST /tasks/{id}/claim | 本人 0 → 1 |
| progress ID V NOTE | POST /tasks/{id}/progress | 本人 1 → 1 |
| submit ID V NOTE --revision REV --tests RESULTS | POST /tasks/{id}/submit | 本人 1 → 2，两个参数均必填 |
| 无客户端写命令 | POST /tasks/{id}/pass 或 /tasks/{id}/fail | 独立 review，2 → 2 或 2 → 1，仅未通过的本轮 |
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

- 工期与方案命令的可选参数未提供时不进入请求体（服务端保留原值或按缺省处理），请求体只含 version 与实际提供的字段；days 上限、日期格式、需求版本是否存在由服务端校验（400）。

- tl 管草稿与派发，可看全部演示任务。dev 仅可看本人的任务。review 仅可看验收中任务。身份和状态由服务端核验。
- 派发字段限定为 title（1–120）、goal、acceptance、project（名称）、assignee（开发者 ID，缺省取项目 owner）、priority（P0/P1/P2/P3）、difficulty（简单/中等/复杂/高复杂）、days（整数 0–3）、due（YYYY-MM-DD）。其他文本去除首尾空白后 1–5000 字符。草稿除 goal 外均可省略。不要添加未知字段。
- 任务动作请求为 version、note，提交另传 revision、tests。任务返回 id、spec、status、stage、version、returns、approved、history。history 每条含 actor、kind、detail、at。初始版本 0，每次成功动作加 1，失败不追加历史。状态 0 待办、1 开发中、2 验收中、3 已完成。approved 是数字 0/1。

## 恢复规则

| 响应 | 下一步 |
|---|---|
| 400 | 对照字段与格式修正，仅问缺失事实 |
| 401 | 停止，提示重新配置本人凭据 |
| 403 / 404 | 提示权限不足或不可见，勿猜测或枚举他人资源 |
| 409 | show-draft 或 get 重新读取，比对目标、版本和历史。已达到目标则回报实际状态，否则说明变化，不能换新版本盲重试 |
| 500、断线、超时、非预期返回 | 标注结果未知，先查后决定。读取失败不得继续写 |

assign 用 show-draft.task 确认后再 get。直接 create 用 list 比对负责人、日期、项目及完整 spec，draft 用 drafts 核对。相同内容不证明由这次请求创建。任务动作用 get 比对原 version、操作者、事件与提交版本。无法确定时保留不确定性，停止自动重发。不得改用其他账号、改用 create 绕过草稿冲突或手工修改数据库。

工期与方案动作只有 schedule approve 让 version 加 1，其余动作 version 不变，超时回执只在 schedule approve 带 `expected_version`。核对时看回读的 schedule_requests 或 design_reviews 中目标记录的 status 与 history 对应事件，不能因 version 未变就认定操作未生效。schedule list 与 design list 遇到服务端未返回对应字段时报错，不把空数组当作“没有记录”。report daily 不带 --send 可直接重试；带 --send 超时后查 notifications（event_kind=daily_report、recipient 与 payload.date 匹配），按相同参数重发安全，服务端按组织、日期与接收人幂等去重。
