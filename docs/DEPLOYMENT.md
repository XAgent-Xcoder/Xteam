# Xteam 单机部署与验收

适用于 [XT-406](TASKS.md#xt-406)。上线范围为单台主机、一个 Next.js 实例、一个团队、持久化 SQLite 和附件目录。生产默认使用邮箱登录，也可显式选择 Supabase Google 登录。多副本、跨机共享数据库和自动故障切换尚未验证。

## 选择启动方式

项目根目录使用 Node.js 24.2+ 或 26、pnpm 10.33.2，测试和 Skill 另需 Python 3。执行 `pnpm install --frozen-lockfile` 和 `pnpm build`。构建期间不传生产密钥。每次发布使用独立目录，保留上版构建。

| 用途 | 启动命令 | 默认监听 | 数据与身份 |
|---|---|---|---|
| 线上 | `pnpm start:prod` 或 `pnpm start` | 127.0.0.1:3000 | 外部私有目录，邮箱或 Supabase Google 登录，个人令牌 |
| 演示 | `pnpm start:demo` | 127.0.0.1:3100 | .local/demo，四个模拟身份 |
| 开发演示 | `pnpm dev` | 127.0.0.1:3100 | 与演示共用数据，支持热更新，免构建 |
| 旧功能维护 | `pnpm dev:local` | 127.0.0.1:3100 | 保留旧 .local 邮箱、team.json 和令牌流程，仅限开发 |

启动器按命令固定 XTEAM_MODE。若进程预设了冲突值则退出。PORT 可改端口。避免共用同一目录并发构建、启动或写库。仅将生产端口接入同机 HTTPS 反向代理。禁止转发演示和开发端口。

演示首次启动写入模拟项目、8 条需求和 18 项任务。刷新页面可重新选择角色，重启保留操作。演示仅使用站内通知。需要重置时停服，将整个 .local/demo 移至私有备份位置，再启动。不要删除旧 .local，也不要向演示库录入真实资料。

## 配置线上环境

以独立服务账号运行。以下变量必须由进程管理器在启动前注入。也可用仅服务账号可读的仓库外文件，执行 `node --env-file=/etc/xteam/production.env scripts/start.mjs production start`。启动预检早于 Next 加载环境文件，发布目录不要带开发用 .env 文件、.local 或测试密钥。

| 变量 | 要求 |
|---|---|
| XTEAM_DATA_DIR | 项目目录外的绝对路径，如 /var/lib/xteam。首启为空，Unix 权限 0700，持久化挂载，服务账号可读写 |
| XTEAM_ORG_NAME | 首次建组织时使用的团队名称，重启修改不改库内名称 |
| XTEAM_OWNER_EMAIL | 首位负责人的 Google 邮箱，首次写入 admin 和 tl 身份 |
| SUPABASE_URL | 对应身份项目的 HTTPS 根地址，须与访问令牌 issuer 的基础地址一致 |
| SUPABASE_ANON_KEY | 允许发给浏览器的 anon 或 publishable key，禁止使用服务端管理密钥 |
| SUPABASE_JWT_SECRET | 与当前验证器匹配的 HS256 签名密钥，至少 32 字符，只在服务端使用 |

1. 核对身份项目签发 HS256、Google 提供方、正式 HTTPS 域名与允许回调地址。当前不支持仅签发非对称 JWT 的配置。不要混用 BETTER_AUTH_SECRET 或 XTEAM_EMAIL_AUTH=1。预检只验证本地约束，无法确认远端配置是否正确。
2. 确认持久卷已挂载且路径正确。未标记非空目录、演示标记、旧凭据、已标记但缺库、负责人或身份来源不一致均应停机排查。全新空目录会创建空实例，不能靠启动成功判断挂载正确。
3. 使用服务管理器从项目根目录启动，配置异常退出告警。反代保留 Host、协议和 Authorization，关闭 API 缓存，限制请求频率和上传大小。日志过滤请求凭据、邀请码及附件内容。首次试运行显式设置 XTEAM_NOTIFY_CHANNEL=inbox 和 XTEAM_NOTIFY_AUTO_SEND=0，禁用未验收的渠道凭据。
4. 负责人登录后打开「团队成员」，用成员 Google 邮箱生成开发者邀请码，私下交给本人。受邀者用相同邮箱登录，在首次加入页面输入邀请码，默认 7 天内有效。按需分配审核权限、建立项目并设置负责人。没有自动发送邀请邮件。
5. 成员各自签发个人令牌，按[远程接入](../README.md#远程接入)配置 XTEAM_BASE_URL 和 XTEAM_TOKEN。演示和线上使用独立终端环境，切换时同时替换地址和令牌。禁止把负责人令牌交给其他成员的 Agent。

## 发布门槛

| 检查 | 通过条件 |
|---|---|
| 隔离构建 | 干净测试环境运行 `pnpm test`、`pnpm build`、`pnpm test:runtime`。确认 3100 空闲后依次运行 `python3 tests/cli-smoke.py`、`python3 tests/xteam-skill-contract.py`。全程用临时数据 |
| 身份隔离 | 线上 /api/auth/config 仅含 supabase 模式与公开配置。演示登录返回 404，演示令牌不可读业务数据。缺少生产配置启动失败 |
| 真实登录 | 验证正式域名和 Google 回跳、受邀邮箱匹配、退出、移除及令牌撤销。未加入者读不到任务，已加入者不能再通过邀请覆盖角色 |
| 业务验收 | 在预发布环境用 TL、开发、独立审核及各自 Agent 完成派发、领取、阻塞、提交、初审和终验。Web 与 Skill 的任务版本及责任人一致 |
| 恢复演练 | 重启后核对团队、任务数和附件。隔离恢复一份备份，确认任务历史、附件可读且不向外发信。记录恢复时间、验证人、构建版本与结果 |

## 日历更新

演示和生产启动器自动同步中国节假日与补班，启动时和每 24 小时访问 raw.githubusercontent.com，备用 fastly.jsdelivr.net。离线环境可设置 XTEAM_CALENDAR_SYNC=0 后启动，沿用 SQLite 缓存和内置表。来源和失败处理见[中国工作日历](ARCHITECTURE.md#中国工作日历)。

## 备份与回退

先停止接入和定时任务，等写入完成后停服。备份整个数据目录，包含隐藏标记、SQLite 及其伴随文件、附件，同时保留对应构建、锁文件与密钥管理器版本。限制备份访问，隔离恢复时不要接入正式域名或外发渠道。

失败时停止新版，另存故障现场，恢复同一时间点的构建和数据，再核对配置、登录、任务历史和附件。回退会丢失快照之后的写入，先核对并安排补录。不要通过更改目录标记或切到演示模式恢复线上服务。

### 旧版邮箱实例接管

1. 保持旧实例在线，先用隔离快照预演。最终切换前暂停旧实例写入及通知调度，用 SQLite 的备份机制导出一致的 `workflow.db`，同期复制 `attachments/` 到仓库外的独立 `0700` 目录。不要复制 `keys.json`、`team.json` 或 SQLite 日志文件，也不要用软链接或硬链接指向旧实例；原数据留作备份，不就地改造。
2. 将 `XTEAM_DATA_DIR` 指向这份快照，在快照目录写入内容为 `local` 的 `.xteam-local-snapshot`。显式设置 `XTEAM_AUTH_PROVIDER=email`，从原密钥存储复用 `BETTER_AUTH_SECRET`，保持同一个正式域名作为 `BETTER_AUTH_URL`，并配置 `XTEAM_OWNER_EMAIL`（原组织中已启用的 TL）、`XTEAM_ORG_NAME` 和发信渠道。预演只用测试收件箱，关闭自动通知。
3. 用同一份生产环境配置执行 `node --env-file=/etc/xteam/production.env scripts/start.mjs production adopt`。命令只接管单组织邮箱快照，不启动服务；校验数据库、负责人和附件，不改组织/成员 ID，也不导入旧静态令牌。多组织快照会被拒绝。后续执行 `pnpm start:prod`，核对原邮箱登录、个人令牌、任务历史及附件，再切换反代并恢复写入；仅用过旧静态令牌的成员需要通过邮箱重新接入。新旧实例不要同时接受写入。
