import { join } from "node:path";
import { dataDir } from "./runtime.ts";
import { DatabaseSync } from "node:sqlite";

export type Task = {
  id: number;
  spec: string;
  status: number;
  version: number;
  returns: number;
  approved: number;
  archived_at?: string | null;
  archive_reason?: string | null;
};

export type Project = {
  id: string;
  org: string;
  name: string;
  owner: string | null;
  info?: string;
  info_version?: number;
  info_by?: string | null;
  info_at?: string | null;
};

export type Requirement = {
  created: string;
  id: number;
  org: string;
  author: string;
  current: number;
  // 需求生命周期（统一模型）：draft 私有草稿 / pending 待确认 /
  // dispatched 已派发 / completed 已完成 / archived 已归档。与任务四态相互独立
  stage: string;
  archived_at?: string | null;
  archive_reason?: string | null;
};

export type RequirementVersion = {
  created: string;
  id: number;
  requirement: number;
  version: number;
  spec: string;
  author: string;
  review: string | null;
};

export type OrgTemplate = {
  created: string;
  id: string;
  org: string;
  name: string;
  spec: string;
  author: string;
};

// 批量派发（XT-202）：batch_key 为客户端生成的幂等键，按组织隔离；
// tasks 记录该批次产出的任务摘要 JSON（成功批次才落库）；
// request 记录归一化请求内容 JSON（验收修复），重放时先比对内容一致
// 才返回旧产出，不一致返回 409；旧库缺该列由 syncBatches 只补缺迁移
export type Batch = {
  created: string;
  org: string;
  batch_key: string;
  tasks: string;
  request: string | null;
};

// 逐轮交付与验收（XT-206）：每次 submit 落一行，轮次与最新提交由表推导；
// 初审与最终验收动作绑定提交 ID，同一次审核只计一次
export type Submission = {
  id: number;
  task: number;
  round: number;
  actor: string;
  revision: string;
  tests: string;
  evidence: string | null;
  status: string;
  reviewer: string | null;
  reviewed_at: string | null;
  acceptor: string | null;
  accepted_at: string | null;
  created: string;
};

// 工期申请（XT-203）：任务负责人对派发固化的 days/due 提交调整申请，TL 审批；
// before 为申请时的工期快照，after 仅审批通过时落库；状态
// pending/approved/rejected/cancelled，同一任务同时只允许一个 pending
export type ScheduleRequest = {
  id: number;
  task: number;
  org: string;
  actor: string;
  reason: string;
  new_days: number | null;
  new_due: string | null;
  status: string;
  before: string;
  after: string | null;
  reviewer: string | null;
  reviewed_at: string | null;
  created: string;
};

// 任务转接（交接）申请：开发者提交换人申请需 TL/管理员审批；TL/管理员发起直接生效。
// 状态 pending/approved/rejected/cancelled，同一任务同时只允许一个 pending
export type TransferRequest = {
  id: number;
  task: number;
  org: string;
  requester: string;
  from_assignee: string;
  to_assignee: string;
  reason: string;
  status: string;
  note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created: string;
};

// 通用外部通知渠道绑定（平台无关）：scope='org' 存组织默认群组/频道地址，
// scope='member' 存成员个人私聊地址；未来接入飞书/钉钉/Slack 共用此表，不改核心表结构
export type ChannelBinding = {
  org: string;
  scope: "org" | "member";
  target_id: string;
  channel: string;
  address: string;
  updated_at: string;
};

// 结构化进度（XT-204）：progress 动作逐条追加，blocked 为 NULL 即未阻塞；
// 解除阻塞是新增一条 blocked 为空的记录，旧记录不删，最新一条由表推导
export type ProgressReport = {
  id: number;
  task: number;
  submission: number | null;
  reporter: string;
  note: string | null;
  done: string | null;
  next: string | null;
  blocked: string | null;
  blocked_mode?: string | null;
  eta: string | null;
  risk: string | null;
  created: string;
};

// 技术方案评审（XT-205）：开发者在开发中阶段按需求版本提交方案，TL 审批。
// 方案退回（rejected）不改变任务状态与打回数；任务快照引用的需求版本变更后，
// 旧版本的方案视为过期（stale 由查询时对比任务 spec 计算，不落库）
export type DesignReview = {
  id: number;
  task: number;
  org: string;
  requirement: number | null;
  version: number | null;
  content: string;
  attachment: string | null;
  status: string;
  author: string;
  note: string | null;
  reviewer: string | null;
  reviewed_at: string | null;
  created: string;
};

// 组织规则开关（XT-205）：design_review_days 为 T+N 方案评审天数，
// 0=关闭（默认，方案功能可用但不拦截 submit），N>0 时任务工期 T+N 达到
// 门槛（T 指任务快照的预计工期 spec.days，>= N 即拦截；工期未填写保守
// 拦截）的任务提交交付前必须有与任务快照需求版本一致的 approved 方案
export type OrgSettings = {
  org: string;
  design_review_days: number;
};

export type Attachment = {
  created: string;
  id: string;
  org: string;
  requirement: number;
  name: string;
  size: number;
  author: string;
};

// 需求标准化来源（XT-301）：保留标准化时的原文、来源类型与待确认项；
// 独立成表避免迁移已有 requirements 结构，生成失败不落任何行
export type RequirementSource = {
  requirement: number;
  source_type: string;
  source_name: string | null;
  source_text: string;
  questions: string;
  created: string;
};

// 通知队列（XT-304）：业务事务内落 pending 待发行，发送端独立投递；
// 去重键为 (event_kind, recipient, channel)，同键已有 sent 记录不重复投；
// channel 为落行时的渠道路由（缺省 inbox 模拟收件箱，可配置为 webhook，
// 适配器见 lib/notify.ts）；status 取值 pending/sent/failed/skipped
// （skipped 覆盖收件人已移除与去重跳过两种情况，原因记入 last_error，
// last_error 不含渠道地址与凭据）；payload 只存摘要，不存令牌
export type Notification = {
  id: number;
  org: string;
  task: number | null;
  event_kind: string;
  recipient: string;
  channel: string;
  payload: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created: string;
  sent_at: string | null;
};

// 请求幂等（与业务唯一性分别实现）：同一（组织+操作者+操作类型+请求幂等键）
// 重复提交只落一次；请求内容摘要一致返回原结果，不一致返回 409。
// 业务唯一性（需求版本+交付项）由 tasks.spec 的 requirement/version/deliverable
// 另行约束，两者互不替代
export type RequestKey = {
  org: string;
  actor: string;
  kind: string;
  key: string;
  fingerprint: string;
  result: string;
  created: string;
};

export function store() {
  const db = new DatabaseSync(join(dataDir(),"workflow.db"));
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS drafts(
      id INTEGER PRIMARY KEY, author TEXT NOT NULL, spec TEXT NOT NULL,
      task INTEGER UNIQUE, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS tasks(
      id INTEGER PRIMARY KEY, spec TEXT NOT NULL, status INTEGER DEFAULT 0,
      version INTEGER DEFAULT 0, returns INTEGER DEFAULT 0, approved INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS events(
      id INTEGER PRIMARY KEY, task INTEGER, actor TEXT, kind TEXT, detail TEXT,
      at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS task_orgs(
      task INTEGER PRIMARY KEY, org TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS revoked_sessions(
      jti TEXT PRIMARY KEY, exp INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS organizations(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, projects TEXT NOT NULL DEFAULT '[]',
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS members(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, token TEXT);
    CREATE TABLE IF NOT EXISTS memberships(
      member TEXT NOT NULL, org TEXT NOT NULL, roles TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      PRIMARY KEY(member, org));
    CREATE TABLE IF NOT EXISTS invitations(
      token TEXT PRIMARY KEY, org TEXT NOT NULL, email TEXT NOT NULL,
      name TEXT NOT NULL, roles TEXT NOT NULL, expires INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL,
      owner TEXT, UNIQUE(org, name));
    CREATE TABLE IF NOT EXISTS personal_tokens(
      id TEXT PRIMARY KEY, member TEXT NOT NULL, org TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL DEFAULT 'cli',
      prefix TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS requirements(
      id INTEGER PRIMARY KEY, org TEXT NOT NULL, author TEXT NOT NULL,
      current INTEGER NOT NULL DEFAULT 1, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS task_dependencies(
      task INTEGER NOT NULL, upstream INTEGER NOT NULL, coordinator TEXT NOT NULL,
      PRIMARY KEY(task,upstream));
    CREATE TABLE IF NOT EXISTS requirement_acceptances(
      requirement INTEGER PRIMARY KEY, version INTEGER NOT NULL, actor TEXT NOT NULL,
      scope TEXT NOT NULL, note TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS requirement_versions(
      id INTEGER PRIMARY KEY, requirement INTEGER NOT NULL, version INTEGER NOT NULL,
      spec TEXT NOT NULL, author TEXT NOT NULL, review TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(requirement, version));
    CREATE TABLE IF NOT EXISTS org_templates(
      id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL,
      spec TEXT NOT NULL, author TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS batches(
      org TEXT NOT NULL, batch_key TEXT NOT NULL, tasks TEXT NOT NULL,
      request TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(org, batch_key));
    CREATE TABLE IF NOT EXISTS submissions(
      id INTEGER PRIMARY KEY, task INTEGER NOT NULL, round INTEGER NOT NULL,
      actor TEXT NOT NULL, revision TEXT NOT NULL, tests TEXT NOT NULL, evidence TEXT,
      status TEXT NOT NULL DEFAULT 'submitted',
      reviewer TEXT, reviewed_at TEXT, acceptor TEXT, accepted_at TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS schedule_requests(
      id INTEGER PRIMARY KEY, task INTEGER NOT NULL, org TEXT NOT NULL,
      actor TEXT NOT NULL, reason TEXT NOT NULL,
      new_days INTEGER, new_due TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      before TEXT NOT NULL, after TEXT,
      reviewer TEXT, reviewed_at TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS progress_reports(
      id INTEGER PRIMARY KEY, task INTEGER NOT NULL, submission INTEGER,
      reporter TEXT NOT NULL, note TEXT, done TEXT, next TEXT, blocked TEXT,
      eta TEXT, risk TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS attachments(
      id TEXT PRIMARY KEY, org TEXT NOT NULL, requirement INTEGER NOT NULL,
      name TEXT NOT NULL, size INTEGER NOT NULL, author TEXT NOT NULL,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS design_reviews(
      id INTEGER PRIMARY KEY, task INTEGER NOT NULL, org TEXT NOT NULL,
      requirement INTEGER, version INTEGER,
      content TEXT NOT NULL, attachment TEXT,
      status TEXT NOT NULL DEFAULT 'pending', author TEXT NOT NULL,
      note TEXT, reviewer TEXT, reviewed_at TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS holiday_years(
      code TEXT NOT NULL, year INTEGER NOT NULL, rules TEXT NOT NULL,
      updated TEXT NOT NULL, PRIMARY KEY(code,year));
    CREATE TABLE IF NOT EXISTS org_settings(
      org TEXT PRIMARY KEY, design_review_days INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS transfer_requests(
      id INTEGER PRIMARY KEY, task INTEGER NOT NULL, org TEXT NOT NULL,
      requester TEXT NOT NULL, from_assignee TEXT NOT NULL, to_assignee TEXT NOT NULL,
      reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      note TEXT, decided_by TEXT, decided_at TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS requirement_sources(
      requirement INTEGER PRIMARY KEY, source_type TEXT NOT NULL,
      source_name TEXT, source_text TEXT NOT NULL,
      questions TEXT NOT NULL DEFAULT '[]',
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS notifications(
      id INTEGER PRIMARY KEY, org TEXT NOT NULL, task INTEGER,
      event_kind TEXT NOT NULL, recipient TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'inbox', payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP, sent_at TEXT);
    CREATE TABLE IF NOT EXISTS request_keys(
      org TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      created TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(org, actor, kind, key));
    -- XT-107 准入：注册申请与一次性链接。members 行在申请时即以 status='pending'
    -- 的 membership 存在；auth_user 由 Better Auth 在 TL 批准时创建并回填。
    CREATE TABLE IF NOT EXISTS signup_requests(
      id INTEGER PRIMARY KEY,
      org TEXT NOT NULL,
      member TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created TEXT DEFAULT CURRENT_TIMESTAMP,
      decided_at TEXT,
      decided_by TEXT,
      UNIQUE(org, email));
    -- 一次性链接：purpose=setup（首次设密）或 reset（忘记密码）。
    -- 只存摘要，明文仅出现在邮件/本地模拟回执；用后即焚、补发作废旧链接
    CREATE TABLE IF NOT EXISTS auth_links(
      token TEXT PRIMARY KEY,
      member TEXT NOT NULL,
      org TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS mail_outbox(
      id INTEGER PRIMARY KEY,
      org TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'simulated',
      error TEXT,
      created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS channel_bindings(
      org TEXT NOT NULL,
      scope TEXT NOT NULL,
      target_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      address TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(org, scope, target_id, channel));`);
  syncProjects(db);
  syncProjectInfo(db);
  syncBatches(db);
  syncRequirements(db);
  syncXt402(db);
  syncMemberEmail(db);
  syncMemberAuth(db);
  return db;
}

// XT-402：
// 1. progress_reports 增加 blocked_mode（'set'|'keep'|'clear'），旧库历史行保持 NULL 不被重解释；
// 2. tasks 与 requirements 增加 archived_at / archive_reason，支持软归档保留证据与历史日报重建。
function syncXt402(db: DatabaseSync) {
  const ensureCol = (table: string, name: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    if (!cols.some((c) => c.name === name))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  ensureCol("progress_reports", "blocked_mode", "blocked_mode TEXT");
  ensureCol("tasks", "archived_at", "archived_at TEXT");
  ensureCol("tasks", "archive_reason", "archive_reason TEXT");
  ensureCol("requirements", "archived_at", "archived_at TEXT");
  ensureCol("requirements", "archive_reason", "archive_reason TEXT");
}

// XT-107：members 增加 email 唯一索引（邮箱是准入查重与登录的键）。
// 既有行 email 为空不参与唯一约束；只补索引，不改既有数据
function syncMemberEmail(db: DatabaseSync) {
  const cols = db.prepare("PRAGMA table_info(members)").all() as {
    name: string;
  }[];
  if (!cols.some((c) => c.name === "email")) return;
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_members_email ON members(email) WHERE email IS NOT NULL",
  );
}

// XT-107：members 记录 Better Auth 用户绑定（auth_user_id）。旧库无该列时补加，
// 既有成员恒为 NULL（静态令牌成员不需要邮箱登录）
function syncMemberAuth(db: DatabaseSync) {
  const cols = db.prepare("PRAGMA table_info(members)").all() as {
    name: string;
  }[];
  if (!cols.some((c) => c.name === "auth_user_id"))
    db.exec("ALTER TABLE members ADD COLUMN auth_user_id TEXT");
}

// 需求生命周期统一（stage 列）：旧库 requirements 无该列时补加，
// 既有行沿用旧行为视作 pending（待确认）。草稿统一到 requirements(stage='draft')
// 后，旧的 drafts 表保留只读兼容，不再写入
function syncRequirements(db: DatabaseSync) {
  const cols = db.prepare("PRAGMA table_info(requirements)").all() as {
    name: string;
  }[];
  if (!cols.some((c) => c.name === "stage"))
    db.exec(
      "ALTER TABLE requirements ADD COLUMN stage TEXT NOT NULL DEFAULT 'pending'",
    );
}

// 批量派发幂等修复（request 列存请求内容摘要）：建表语句是
// CREATE TABLE IF NOT EXISTS，旧库没有该列，照 syncProjects 只补缺的
// 风格检查后 ALTER TABLE 补加，不改动既有行
function syncBatches(db: DatabaseSync) {
  const cols = db.prepare("PRAGMA table_info(batches)").all() as {
    name: string;
  }[];
  if (!cols.some((c) => c.name === "request"))
    db.exec("ALTER TABLE batches ADD COLUMN request TEXT");
}

// 项目信息：远端共享的自由文本（要做什么、进度、背景约定等），不规定格式。
// info_version 防多人同时修改互相覆盖；旧库只补列，不改既有数据
function syncProjectInfo(db: DatabaseSync) {
  const cols = db.prepare("PRAGMA table_info(projects)").all() as {
    name: string;
  }[];
  const add = (name: string, ddl: string) => {
    if (!cols.some((c) => c.name === name))
      db.exec(`ALTER TABLE projects ADD COLUMN ${ddl}`);
  };
  add("info", "info TEXT NOT NULL DEFAULT ''");
  add("info_version", "info_version INTEGER NOT NULL DEFAULT 0");
  add("info_by", "info_by TEXT");
  add("info_at", "info_at TEXT");
}

// 组织 JSON 锚点中的项目迁移到稳定 ID 的 projects 表：只补缺，
// 不覆盖库内的改名与负责人变更（项目治理见 XT-104）。
function syncProjects(db: DatabaseSync) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO projects(id,org,name,owner) VALUES(?,?,?,?)",
  );
  for (const row of db.prepare("SELECT id,projects FROM organizations").all() as {
    id: string;
    projects: string;
  }[])
    for (const p of JSON.parse(row.projects) as { name: string; owner: string }[])
      insert.run(`${row.id}/${p.name}`, row.id, p.name, p.owner);
}
