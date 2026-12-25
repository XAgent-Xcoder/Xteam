import { dataDir } from "./runtime.ts";
import { deliveryScope, signRequirement, linkDependency } from "./delivery.ts";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { check, Failure, membership } from "./identity.ts";
import { authenticate } from "./auth.ts";
import { generateDraft } from "./generate.ts";
import { planBreakdown } from "./plan.ts";
import { reviewSuggestion } from "./review.ts";
import type { CalendarFeed } from "./calendar.ts";
import { addBusinessDays, chinaTodayIso } from "./workday.ts";
import {
  activeChannels,
  defaultChannel,
  deliver,
  resolvePluginAddress,
} from "./notify.ts";
import {
  getChannelPlugin,
  listChannelPlugins,
} from "./channels/registry.ts";
import {
  store,
  type Attachment,
  type ChannelBinding,
  type DesignReview,
  type Notification,
  type OrgTemplate,
  type ProgressReport,
  type Project,
  type Requirement,
  type RequirementSource,
  type RequirementVersion,
  type ScheduleRequest,
  type Submission,
  type Task,
  type TransferRequest,
} from "./store.ts";

const WITHDRAWN = 4;
const stages = ["待办", "开发中", "验收中", "已完成", "已撤回"];
const field = z.string().trim().min(1).max(5000);
const create = z
  .object({
    title: field.max(120),
    goal: field,
    acceptance: field,
    project: field,
    assignee: field,
    priority: z.enum(["P0", "P1", "P2", "P3"]),
    difficulty: z.enum(["简单", "中等", "复杂", "高复杂"]),
    days: z.number().int().min(0).max(3),
    due: z.iso.date(),
    // 交付项（第二阶段）：同一需求版本可拆成多个独立交付项分别派发；
    // 业务唯一性＝需求版本+交付项，缺省取交付项标题
    deliverable: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
// 需求归属（A 方案）：需求必须写明所属项目，避免「记需求时能存、派发时因缺项目
// 被拒」的两段式断裂。项目名命中已有项目即归属；未命中则以该名新建项目后归属。
// 归属由服务端判定与落库，Skill 只传项目名，不做任何权限或归属推断
const draftSchema = create.partial().extend({ goal: field, project: field }).strict();
// 需求版本化（XT-201）：创建必填 goal，编辑字段全部可选但至少一项；
// 模板、评审与附件均属组织，附件内容存 <数据目录>/attachments/<org>/<id>
const reqEdit = create.partial().strict();
// 模板是可复用骨架：只要求 name+goal，project 可留空由使用模板时补；
// 真正创建需求时仍经 draftSchema 校验，项目缺失会被拒绝
const templateCreate = create
  .partial()
  .extend({ name: z.string().trim().min(1).max(120), goal: field })
  .strict();
const reviewMark = z
  .object({ approved: z.boolean(), note: field.optional() })
  .strict();
const attachmentCreate = z
  .object({
    name: z.string().trim().min(1).max(200),
    data: z.string().base64().max(7_000_000),
  })
  .strict();
// 项目治理（XT-104）：稳定 ID 落库，TL/admin 可新建、改名、变更默认负责人、改项目信息与删除
const projectCreate = z
  .object({
    name: z.string().trim().min(1).max(120),
    owner: field.max(64).optional(),
    info: z.string().max(20000).optional(),
  })
  .strict();
const projectUpdate = z
  .object({
    id: field.max(200),
    name: z.string().trim().min(1).max(120).optional(),
    owner: field.max(64).optional(),
    // 项目信息：自由文本，修改须带当前 info_version，过期返回 409
    info: z.string().max(20000).optional(),
    info_version: z.number().int().nonnegative().optional(),
  })
  .strict();
const projectDelete = z.object({ id: field.max(200) }).strict();
const requirementDelete = z
  .object({
    confirm: z.boolean().optional(),
    reason: field.max(1000).optional(),
  })
  .strict();
// 任务移动项目（XT-408）：仅 TL/admin，直接生效，不改负责人与排期
const moveProject = z
  .object({
    version: z.number().int().nonnegative(),
    project: field.max(200),
    reason: field.max(2000).optional(),
  })
  .strict();
// 任务转接（交接）：TL/admin 发起直接生效；开发者发起须 TL/admin 审批
const transferApply = z
  .object({
    version: z.number().int().nonnegative(),
    to_assignee: field.max(64),
    reason: field.max(2000),
  })
  .strict();
const transferVerdict = z
  .object({
    version: z.number().int().nonnegative(),
    request: z.number().int().positive().optional(),
    note: field.optional(),
  })
  .strict();
// 通用外部通知渠道绑定（平台无关）
const channelBindingInput = z
  .object({
    scope: z.enum(["org", "member"]),
    channel: z.string().trim().min(1).max(32),
    address: z.string().trim().max(256).nullable(),
    member: field.max(64).optional(),
  })
  .strict();
const action = z
  .object({
    version: z.number().int().nonnegative(),
    note: field,
    complete_requirement: z.number().int().positive().optional(),
    revision: field.optional(),
    tests: field.optional(),
    // 逐轮交付（XT-206）：evidence 为证据说明，可含文本与附件引用；
    // submission 指定审核对象，缺省取最新一轮提交
    evidence: field.optional(),
    submission: z.number().int().positive().optional(),
  })
  .strict();
// 批量派发（XT-202）：每项可引用需求版本（requirement 必填、version 缺省取当前版本）
// 或独立给全量任务字段；project 必填，assignee 缺省解析项目默认负责人
const batchItem = z
  .object({
    requirement: z.number().int().positive().optional(),
    version: z.number().int().positive().optional(),
    project: field,
    assignee: field.max(64).optional(),
    title: field.max(120).optional(),
    goal: field.optional(),
    acceptance: field.optional(),
    priority: z.enum(["P0", "P1", "P2", "P3"]).optional(),
    difficulty: z.enum(["简单", "中等", "复杂", "高复杂"]).optional(),
    days: z.number().int().min(0).max(3).optional(),
    due: z.iso.date().optional(),
    // 交付项（第二阶段）：同需求版本可拆多项，重复交付项被业务唯一性拦截
    deliverable: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
const batchSchema = z
  .object({
    batch_key: z.string().trim().min(1).max(200),
    preview: field.optional(),
    items: z.array(batchItem).min(1).max(100),
  })
  .strict();
// 工期申请（XT-203）：开发者对派发固化的 days/due 提交调整申请，TL 审批。
// 天数上限为常量（演示默认 3），与派发时的 days 校验一致；PRD 中 T+0–T+3
// "尚未强制"与该硬限的矛盾（XT-004 矛盾点④）未由 TL 裁决前保持从紧校验，
// 是否放宽（改为组织可配）留待 TL 决定，见 docs/TASKS.md XT-203 交接行
const scheduleMaxDays = 3;
const scheduleApply = z
  .object({
    version: z.number().int().nonnegative(),
    reason: field,
    days: z.number().int().optional(),
    due: z.iso.date().optional(),
  })
  .strict();
const scheduleVerdict = z
  .object({
    version: z.number().int().nonnegative(),
    request: z.number().int().positive().optional(),
    note: field.optional(),
  })
  .strict();
// 技术方案评审（XT-205）：开发者在开发中阶段提交方案（内容必填，可附附件引用），
// 关联需求版本（缺省取任务快照引用的版本）；TL 审批通过或退回。
// 组织规则开关 design_review_days 存 org_settings 表：0=关闭（默认），
// N>0 时任务工期 T+N 达到门槛（T 即任务快照的预计工期 spec.days，>= N 即拦截；
// 工期未填写保守拦截）的任务提交交付前必须有匹配快照版本的 approved 方案
const designCreate = z
  .object({
    version: z.number().int().nonnegative(),
    content: field,
    requirement_version: z.number().int().positive().optional(),
    attachment: z.string().trim().max(200).optional(),
  })
  .strict();
const designVerdict = z
  .object({
    version: z.number().int().nonnegative(),
    request: z.number().int().positive().optional(),
    note: field.optional(),
  })
  .strict();
const settingsUpdate = z
  .object({ design_review_days: z.number().int().min(0).max(30) })
  .strict();
// 拆解与估时建议（XT-302）：仅 TL 的只读建议端点，可指定版本（缺省当前版本）；
// 建议本身零写入，TL 删改候选后经既有 publish/batches 端点才真正派发
const planInput = z
  .object({ version: z.number().int().positive().optional() })
  .strict();
// 独立 Agent 审核建议（XT-303）：绑定指定提交 ID（必须为该任务最新一轮）；
// 仅 TL 与独立审核角色可调用，建议是纯数据：不落库、不改 submission 状态、
// 零事件零通知，pass/fail 仍走既有端点由独立审核人人工确认
const reviewAgentInput = z
  .object({ submission: z.number().int().positive() })
  .strict();
// 派发与返工通知（XT-304）：channel 仅作渠道过滤（缺省 inbox 模拟收件箱恒成功；
// webhook 经 lib/notify.ts 同步投递，其余渠道未接入模拟失败）；发送端独立于
// 业务事务，由 send 端点批量投递
const notifySend = z
  .object({ channel: z.string().trim().min(1).max(32).optional() })
  .strict();
// TL 日报（XT-305）：date 缺省为组织时区的昨日，tz_offset 为分钟偏移
// （默认 UTC+8 常量，可按请求覆盖）；send=true 时经既有 notifications 通道
// 落一条 pending 发送记录（幂等键 report:{org}:{date}:{recipient}），
// 报告本体始终为纯数据实时计算返回，服务端不缓存
const reportInput = z
  .object({
    date: z.iso.date().optional(),
    tz_offset: z.number().int().min(-720).max(840).optional(),
    send: z.boolean().optional(),
    recipient: field.max(64).optional(),
  })
  .strict();
// 结构化进度（XT-204）：在通用动作字段上扩展可选结构化字段；note 改为可选以兼容
// 旧客户端（仅 note 仍可用），但至少提供一项内容；blocked 可显式传 null 表示未阻塞。
// days/due/status 不在 schema 层静默忽略，由 progress 分支显式拒绝并提示对应接口
const progressAction = action
  .extend({
    note: field.optional(),
    done: field.optional(),
    next: field.optional(),
    blocked: z.string().trim().max(5000).nullish(),
    unblock: z.boolean().optional(),
    eta: z.iso.date().optional(),
    risk: field.optional(),
  })
  .strict();
type ProgressInput = z.infer<typeof progressAction>;
// 进度与排期统一使用北京时间自然日。
const progressStaleDays = 3;
const localDay = (d: Date) => chinaTodayIso(d.getTime());
// TL 日报（XT-305）：events.at 与 CURRENT_TIMESTAMP 均为 UTC，日报按组织时区
// 的自然日切分——报告日 D 的本地 00:00–24:00 先换算回 UTC 区间再过滤，
// 跨午夜事件归属由时区偏移决定（临界时刻属于哪一天以本地日历日为准）。
// 时区缺省 UTC+8（分钟偏移 480），可按请求参数覆盖
const reportTzDefault = 480;
const pad2 = (n: number) => String(n).padStart(2, "0");
const zonedDay = (ms: number, tz: number) => {
  const d = new Date(ms + tz * 60000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate(),
  )}`;
};
const dayWindow = (date: string, tz: number): [string, string] => {
  const start = Date.parse(`${date}T00:00:00Z`) - tz * 60000;
  const fmt = (ms: number) =>
    new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  return [fmt(start), fmt(start + 86400000)];
};
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
export function dispatch(
  path: string[],
  method: string,
  token: string,
  body: unknown,
  // XT-107：可选会话 Cookie（邮箱登录态，不带 Bearer）。缺省为空，4 参调用兼容。
  sessionToken = "",
) {
  const me = authenticate(token, sessionToken);
  check(
    ["tasks", "workbench", "drafts", "projects", "requirements", "templates", "attachments", "batches", "settings", "notifications", "reports", "channels"].includes(
      path[0],
    ),
    404,
    "接口不存在",
  );
  // 草稿属 TL 私有（作者即 TL，dev/review 一律 403，含读单条）；需求读按可见性
  // 过滤、写操作在各自分支内校验角色，故这里只对 drafts 整体前置拦截
  if (path[0] === "drafts")
    check(me.roles.includes("tl"), 403, "仅 TL 可管理需求");
  const db = store();
  try {
    db.exec(method === "POST" ? "BEGIN IMMEDIATE" : "BEGIN");
    let feed: CalendarFeed | undefined;
    const calendarFeed = (): CalendarFeed => feed ??= Object.fromEntries(
      db.prepare("SELECT year,rules FROM holiday_years WHERE code='CN' ORDER BY year").all()
        .map(row => [String(row.year), JSON.parse(String(row.rules))]),
    );
    if (path[0] === "settings" && path[1] === "calendar" && path.length === 2) {
      check(method === "GET", 404, "接口不存在");
      return { calendarFeed: calendarFeed() };
    }
    const workDue = (date: string) => addBusinessDays(date, 0, calendarFeed());
    // 新公告生效时，未结任务从库内约定日顺延；终验冻结生效日。
    function currentSpec(row: Task) {
      const spec = JSON.parse(row.spec);
      if (row.status >= 3 || row.archived_at) return spec;
      const due = workDue(spec.due);
      return {
        ...spec, calendar: "CN", due,
        ...(due !== spec.due ? { requestedDue: spec.requestedDue ?? spec.due } : {}),
      };
    }
    const get = (id: number) =>
      db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as Task | undefined;
    const projectsOf = () =>
      db
        .prepare(
          "SELECT id,name,owner,info,info_version,info_by,info_at FROM projects WHERE org=? ORDER BY id",
        )
        .all(me.org);
    // 项目解析：先按名称（兼容旧 API），再按稳定 ID
    const projectRow = (key: string) =>
      (db
        .prepare("SELECT * FROM projects WHERE org=? AND name=?")
        .get(me.org, key) ??
        db
          .prepare("SELECT * FROM projects WHERE org=? AND id=?")
          .get(me.org, key)) as Project | undefined;
    // 负责人校验：TL 与 dev 是包含关系——TL 也能领任务、开发、被派发。
    // 故有效负责人为「角色含 dev 或 tl」的成员，纯 review/admin 仍不可被派发
    const validDev = (id: string) =>
      me.users.some(
        (u) => u.id === id && (u.roles.includes("dev") || u.roles.includes("tl")),
      );
    // 需求归属项目：名称命中即归属已有项目；未命中则以该名新建项目并归属。
    // 新建项目的默认负责人留空（owner=null），派发时必须显式指定负责人，
    // 绝不猜测或随机指定；ID 沿用 `<org>/<name>` 约定，与项目治理保持一致
    const ensureProject = (name: string): { project: Project; created: boolean } => {
      const existing = projectRow(name);
      if (existing) return { project: existing, created: false };
      const id = `${me.org}/${name}`;
      db.prepare(
        "INSERT OR IGNORE INTO projects(id,org,name,owner) VALUES(?,?,?,NULL)",
      ).run(id, me.org, name);
      const created = projectRow(id);
      check(created, 500, "项目创建失败");
      return { project: created!, created: true };
    };
    const mine = (row: Task) =>
      !me.teamMode ||
      (db.prepare("SELECT org FROM task_orgs WHERE task=?").get(row.id) as
        | { org: string }
        | undefined)?.org === me.org;
    const visible = (row: Task) =>
      mine(row) &&
      (me.roles.includes("tl") ||
        me.roles.includes("admin") ||
        (me.roles.includes("dev")
          ? JSON.parse(row.spec).assignee === me.id
          : me.roles.includes("review") && row.status === 2));
    // 结构化进度（XT-204）：完整历史 + 最新一条 + 未更新判定。
    // 「未更新」=无任何进度记录，或最近一条早于 progressStaleDays 天前；
    // created 存 UTC（SQLite CURRENT_TIMESTAMP），按北京时间日期比较。
    // XT-402（S06/A05）：区分「本次上报是否提及阻塞」与「任务当前开放阻塞」。
    // - blocked 非空字符串：开启或更新开放阻塞（blocked_mode='set'）；
    // - blocked_mode='clear'（显式传 unblock=true 或 blocked=null/""）：解除开放阻塞；
    // - blocked_mode='keep'（本次上报未传 blocked 字段）：保留此前开放阻塞不变；
    // - blocked_mode 为 NULL（XT-402 之前的迁移前历史旧记录）：沿用旧语义（blocked=NULL 代表已无阻塞），不重解释历史记录。
    const resolveActiveBlocked = (reports: ProgressReport[]) => {
      let active: ProgressReport | null = null;
      for (const r of reports) {
        if (r.blocked !== null && r.blocked !== "") {
          active = r;
        } else if (r.blocked_mode === "clear" || r.blocked_mode == null) {
          active = null;
        }
      }
      return active
        ? {
            report_id: active.id,
            blocked: active.blocked!,
            reporter: active.reporter,
            eta: active.eta,
            note: active.note,
            created: active.created,
          }
        : null;
    };
    const progressView = (taskId: number) => {
      const reports = db
        .prepare(
          "SELECT id,task,submission,reporter,note,done,next,blocked,blocked_mode,eta,risk,created FROM progress_reports WHERE task=? ORDER BY id",
        )
        .all(taskId) as ProgressReport[];
      const latest = reports.length ? reports[reports.length - 1] : null;
      const cutoff = localDay(
        new Date(Date.now() - progressStaleDays * 86400000),
      );
      const latestDay = latest
        ? localDay(new Date(latest.created.replace(" ", "T") + "Z"))
        : null;
      return {
        reports,
        latest,
        updated: !!latest && latestDay! >= cutoff,
        activeBlocked: resolveActiveBlocked(reports),
      };
    };
    const view = (row: Task) => {
      const progress = progressView(row.id);
      const specSnapshot = currentSpec(row);
      const submissions = db
        .prepare(
          "SELECT id,round,actor,revision,tests,evidence,status,reviewer,reviewed_at,acceptor,accepted_at,created FROM submissions WHERE task=? ORDER BY round,id",
        )
        .all(row.id) as Submission[];
      const scheduleRequests = (
        db
          .prepare(
            "SELECT id,task,actor,reason,new_days,new_due,status,before,after,reviewer,reviewed_at,created FROM schedule_requests WHERE task=? ORDER BY id",
          )
          .all(row.id) as ScheduleRequest[]
      ).map((r) => ({
        ...r,
        ...(r.status === "pending" && r.new_due ? { new_due: workDue(r.new_due) } : {}),
        before: JSON.parse(r.before),
        after: r.after ? JSON.parse(r.after) : null,
      }));
      const designReviews = (
        db
          .prepare(
            "SELECT id,requirement,version,content,attachment,status,author,note,reviewer,reviewed_at,created FROM design_reviews WHERE task=? ORDER BY id",
          )
          .all(row.id) as DesignReview[]
      ).map((r) => ({
        ...r,
        stale:
          specSnapshot.requirement != null &&
          r.version != null &&
          r.version !== specSnapshot.requirementVersion,
      }));
      const transferRequests = db
        .prepare(
          "SELECT id,requester,from_assignee,to_assignee,reason,status,note,decided_by,decided_at,created FROM transfer_requests WHERE task=? ORDER BY id",
        )
        .all(row.id) as TransferRequest[];
      const history = (
        db
          .prepare(
            "SELECT actor,kind,detail,at FROM events WHERE task=? ORDER BY id",
          )
          .all(row.id) as {
          actor: string;
          kind: string;
          detail: string;
          at: string;
        }[]
      ).map((e) => ({ ...e, detail: JSON.parse(String(e.detail)) }));
      const isArchived = !!row.archived_at;
      const activeBlocked =
        row.status < 3 && !isArchived ? progress.activeBlocked : null;
      const pendingSch = scheduleRequests.find((r) => r.status === "pending");
      const pendingDes = designReviews.find((r) => r.status === "pending");
      const pendingTr = transferRequests.find((r) => r.status === "pending");
      const latestSub = submissions.length
        ? submissions[submissions.length - 1]
        : undefined;
      const pendingSub =
        latestSub &&
        (latestSub.status === "submitted" || latestSub.status === "passed")
          ? latestSub
          : undefined;
      // ADR-007：由服务端统一计算并返回当前调用者本人可执行动作及待处理目标编号，
      // 避免 Skill、Web 与外部渠道各自猜测角色或操作过期申请。
      const allowedActions: string[] = [];
      if (!isArchived && row.status !== WITHDRAWN) {
        const isTl = me.roles.includes("tl");
        const isAdmin = me.roles.includes("admin");
        const isDev = me.roles.includes("dev");
        const isReview = me.roles.includes("review");
        const isAssignee =
          (isDev || isTl) && specSnapshot.assignee === me.id;
        if (row.status === 0) {
          if (isAssignee) allowedActions.push("claim");
          const firstAssign = history.find(
            (e) => e.kind === "assign" || e.kind === "batch_assign",
          );
          if (isTl && firstAssign?.actor === me.id)
            allowedActions.push("withdraw");
        }
        if (row.status === 1 && isAssignee) {
          allowedActions.push("progress", "submit");
          if (activeBlocked) allowedActions.push("unblock");
          if (!pendingDes) allowedActions.push("design_submit");
        }
        if ((row.status === 0 || row.status === 1) && isAssignee) {
          if (!pendingSch) allowedActions.push("schedule_apply");
          else if (pendingSch.actor === me.id)
            allowedActions.push("schedule_cancel");
        }
        if (isTl && !pendingSch && row.status < 2) allowedActions.push("schedule_direct");
        if (pendingSch && isTl) {
          allowedActions.push("schedule_approve", "schedule_reject");
        }
        if (row.status === 1 && pendingDes && isTl && pendingDes.author !== me.id) {
          allowedActions.push("design_approve", "design_reject");
        }
        if (row.status < 3) {
          if (isTl || isAdmin) {
            allowedActions.push("transfer_direct", "move");
            if (pendingTr)
              allowedActions.push("transfer_approve", "transfer_reject");
          } else if (specSnapshot.assignee === me.id) {
            if (!pendingTr) allowedActions.push("transfer_apply");
            else if (pendingTr.requester === me.id)
              allowedActions.push("transfer_cancel");
          }
        }
        if (row.status === 2) {
          const lastSubmitActor =
            latestSub?.actor ??
            [...history].reverse().find((e) => e.kind === "submit")?.actor;
          const isSelfDelivery =
            specSnapshot.assignee === me.id || lastSubmitActor === me.id;
          if (!isSelfDelivery) {
            if (!row.approved && (isReview || isTl))
              allowedActions.push("pass", "fail");
            if (isTl) {
              allowedActions.push("reject");
              if (row.approved) allowedActions.push("accept");
            }
          }
        }
      }
      const userName = (uid?: string | null) =>
        me.users.find((u) => u.id === uid)?.name ?? uid ?? "待定";
      const lastEventKind = history.length
        ? history[history.length - 1].kind
        : null;
      const isReturnedState =
        row.status === 1 &&
        (lastEventKind === "reject" || lastEventKind === "fail");
      let nextStep: {
        actor: string | null;
        actor_name: string;
        action: string;
        summary: string;
      } | null = null;
      if (!isArchived && row.status !== WITHDRAWN && row.status < 3) {
        const ownerId = specSnapshot.assignee ?? null;
        const ownerName = userName(ownerId);
        const lastSubmitActor =
          latestSub?.actor ??
          [...history].reverse().find((e) => e.kind === "submit")?.actor;
        const eligibleTl = me.users.find(
          (u) =>
            u.roles.includes("tl") &&
            u.id !== ownerId &&
            u.id !== lastSubmitActor,
        );
        const eligibleRev =
          me.users.find(
            (u) =>
              u.roles.includes("review") &&
              u.id !== ownerId &&
              u.id !== lastSubmitActor,
          ) ?? eligibleTl;
        if (row.status === 0) {
          nextStep = {
            actor: ownerId,
            actor_name: ownerName,
            action: "claim",
            summary: "领取任务，确认验收标准后开始开发",
          };
        } else if (row.status === 1) {
          nextStep = isReturnedState
            ? {
                actor: ownerId,
                actor_name: ownerName,
                action: "submit",
                summary: "按打回理由修改后重新提交验收",
              }
            : {
                actor: ownerId,
                actor_name: ownerName,
                action: "progress",
                summary: "同步进度；完成后提交验收",
              };
        } else if (row.status === 2) {
          nextStep = row.approved
            ? {
                actor: eligibleTl?.id ?? null,
                actor_name: eligibleTl?.name ?? "TL",
                action: "accept",
                summary: "确认验收：验收通过或打回",
              }
            : {
                actor: eligibleRev?.id ?? null,
                actor_name: eligibleRev?.name ?? "审核者",
                action: "pass",
                summary: "核对本轮交付证据并初审",
              };
        }
      }
      return {
        ...row,
        dependencies: db.prepare("SELECT d.coordinator, t.status FROM task_dependencies d JOIN tasks t ON d.upstream=t.id WHERE d.task=?")
          .all(row.id).map(d=>({satisfied:d.status===3,coordinator:d.coordinator})),
        archived: isArchived,
        archived_at: row.archived_at ?? null,
        archive_reason: row.archive_reason ?? null,
        spec: specSnapshot,
        stage: isArchived ? "已归档" : stages[row.status],
        progress_reports: progress.reports,
        latest_progress: progress.latest,
        progress_updated: progress.updated,
        active_blocked: activeBlocked,
        submissions,
        schedule_requests: scheduleRequests,
        design_reviews: designReviews,
        transfer_requests: transferRequests,
        allowed_actions: allowedActions,
        pending_targets: {
          submission: pendingSub?.id ?? null,
          schedule_request: pendingSch?.id ?? null,
          design_review: pendingDes?.id ?? null,
          transfer_request: pendingTr?.id ?? null,
        },
        next_step: nextStep,
        history,
      };
    };
    const summaryView = (row: Task) => {
      const full = view(row);
      const s = full.spec as Record<string, unknown>;
      return {
        id: full.id,
        status: full.status,
        stage: full.stage,
        version: full.version,
        returns: full.returns,
        approved: full.approved,
        spec: {
          title: s.title ?? null,
          project: s.project ?? null,
          projectId: s.projectId ?? null,
          assignee: s.assignee ?? null,
          priority: s.priority ?? null,
          difficulty: s.difficulty ?? null,
          days: s.days ?? null,
          due: s.due ?? null,
          requirement: s.requirement ?? null,
          requirementVersion: s.requirementVersion ?? null,
          deliverable: s.deliverable ?? null,
        },
        progress_updated: full.progress_updated,
        active_blocked: full.active_blocked,
        allowed_actions: full.allowed_actions,
        pending_targets: full.pending_targets,
        next_step: full.next_step,
      };
    };
    const event = (id: number, kind: string, data: unknown) =>
      db
        .prepare("INSERT INTO events(task,actor,kind,detail) VALUES(?,?,?,?)")
        .run(id, me.id, kind, JSON.stringify(data));
    // 请求幂等（第二阶段）：key＝组织+操作者+操作类型+请求幂等键。重复提交时
    // 若请求内容摘要一致则返回原结果，不一致返回 409。与业务唯一性（需求版本+
    // 交付项）分开：即使换请求键，同一交付项仍会被业务唯一性拦住
    const canonical = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(canonical);
      if (v && typeof v === "object")
        return Object.fromEntries(
          Object.keys(v as Record<string, unknown>)
            .sort()
            .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
        );
      return v;
    };
    const idempotent = <T>(
      kind: string,
      key: string | undefined,
      input: unknown,
      run: () => T,
    ): T => {
      if (!key) return run();
      const fingerprint = JSON.stringify(canonical(input));
      const prior = db
        .prepare(
          "SELECT fingerprint,result FROM request_keys WHERE org=? AND actor=? AND kind=? AND key=?",
        )
        .get(me.org, me.id, kind, key) as
        | { fingerprint: string; result: string }
        | undefined;
      if (prior) {
        check(
          prior.fingerprint === fingerprint,
          409,
          "同一请求幂等键已用于不同内容，请更换请求幂等键",
        );
        return JSON.parse(prior.result) as T;
      }
      const result = run();
      db.prepare(
        "INSERT INTO request_keys(org,actor,kind,key,fingerprint,result) VALUES(?,?,?,?,?,?)",
      ).run(me.org, me.id, kind, key, fingerprint, JSON.stringify(result));
      return result;
    };
    // 通知队列（XT-304 + 多渠道扩展）：在业务事务内为当前所有活跃渠道落 pending
    // 待发行，事务提交后由 route.ts 异步自动投递真实外发渠道（email/webhook），
    // 亦可经 /notifications/send 手动触发或重试；收件人缺失不落行，payload 只含摘要
    const notify = (
      task: number | null,
      kind: string,
      recipient: string,
      payload: Record<string, unknown>,
    ) => {
      if (!recipient) return;
      const serialized = JSON.stringify(payload);
      for (const ch of activeChannels()) {
        db.prepare(
          "INSERT INTO notifications(org,task,event_kind,recipient,channel,payload) VALUES(?,?,?,?,?,?)",
        ).run(me.org, task, kind, recipient, ch, serialized);
      }
    };
    // 通知本组织所有在职 TL（排除操作者本人，避免自发自收）
    const notifyTLs = (
      task: number | null,
      kind: string,
      payload: Record<string, unknown>,
    ) => {
      const tls = me.users.filter(
        (u) => u.roles.includes("tl") && u.id !== me.id,
      );
      for (const tl of tls) notify(task, kind, tl.id, payload);
    };
    // XT-403：按身份聚合的轻量团队工作台 / 我的工作 / 待我审核入口（GET /api/workbench）
    if (path[0] === "workbench" && method === "GET" && path.length === 1) {
      const allTasks = db
        .prepare("SELECT * FROM tasks ORDER BY id DESC")
        .all() as Task[];
      const activeRows = allTasks.filter(
        (r) => r.status !== WITHDRAWN && !r.archived_at && visible(r),
      );
      const fullViews = activeRows.map(view);
      const todayCn = zonedDay(Date.now(), reportTzDefault);
      const metrics = {
        todo: fullViews.filter((t) => t.status === 0).length,
        in_progress: fullViews.filter((t) => t.status === 1).length,
        blocked: fullViews.filter((t) => t.status < 3 && t.active_blocked !== null).length,
        in_review: fullViews.filter((t) => t.status === 2).length,
        done: fullViews.filter((t) => t.status === 3).length,
      };

      const myWork = fullViews
        .filter((t) => t.status < 3 && t.spec.assignee === me.id)
        .map((t) => {
          const reasons: string[] = [];
          const lastEv = t.history.length ? t.history[t.history.length - 1] : null;
          const returned =
            t.status === 1 && (lastEv?.kind === "fail" || lastEv?.kind === "reject");
          if (t.status === 0) reasons.push("待领取");
          if (returned) reasons.push("被打回");
          if (t.active_blocked) reasons.push("阻塞中");
          if (typeof t.spec.due === "string") {
            if (t.spec.due < todayCn) reasons.push("已逾期");
            else if (t.spec.due === todayCn) reasons.push("今日到期");
          }
          if (t.status === 2) reasons.push("等待审核");
          if (reasons.length === 0) reasons.push("开发中");
          return {
            id: t.id,
            title: t.spec.title,
            project: t.spec.project,
            status: t.status,
            stage: t.stage,
            version: t.version,
            due: t.spec.due ?? null,
            requirement: t.spec.requirement ?? null,
            requirementVersion: t.spec.requirementVersion ?? null,
            reasons,
            active_blocked: t.active_blocked,
            last_return_reason: returned
              ? ((lastEv?.detail as { note?: string } | undefined)?.note ?? null)
              : null,
            allowed_actions: t.allowed_actions,
            next_step: t.next_step,
            link: `#task=${t.id}`,
          };
        });

      const priorityItems: Array<{
        kind:
          | "blocked"
          | "submission_review"
          | "submission_accept"
          | "schedule_request"
          | "design_review"
          | "transfer_request";
        task: number;
        title: string;
        project: string;
        assignee: string;
        due: string | null;
        target_id: number | null;
        summary: string;
        next_step: ReturnType<typeof view>["next_step"];
        link: string;
      }> = [];

      const isTl = me.roles.includes("tl");
      const isReview = me.roles.includes("review");
      const isAdmin = me.roles.includes("admin");

      for (const t of fullViews) {
        if (t.status >= 3) continue;
        if (t.active_blocked) {
          priorityItems.push({
            kind: "blocked",
            task: t.id,
            title: t.spec.title,
            project: t.spec.project,
            assignee: t.spec.assignee,
            due: t.spec.due ?? null,
            target_id: t.active_blocked.report_id,
            summary: t.active_blocked.blocked,
            next_step: t.next_step,
            link: `#task=${t.id}`,
          });
        }
        if (t.status === 2) {
          const latestSub = t.submissions.length
            ? t.submissions[t.submissions.length - 1]
            : undefined;
          const lastSubActor =
            latestSub?.actor ??
            [...t.history].reverse().find((e) => e.kind === "submit")?.actor;
          const selfDelivery =
            t.spec.assignee === me.id || lastSubActor === me.id;
          if (!selfDelivery) {
            if (!t.approved && (isReview || isTl)) {
              priorityItems.push({
                kind: "submission_review",
                task: t.id,
                title: t.spec.title,
                project: t.spec.project,
                assignee: t.spec.assignee,
                due: t.spec.due ?? null,
                target_id: t.pending_targets.submission,
                summary: `第 ${latestSub?.round ?? 1} 轮待初审`,
                next_step: t.next_step,
                link: `#task=${t.id}`,
              });
            } else if (t.approved && isTl) {
              priorityItems.push({
                kind: "submission_accept",
                task: t.id,
                title: t.spec.title,
                project: t.spec.project,
                assignee: t.spec.assignee,
                due: t.spec.due ?? null,
                target_id: t.pending_targets.submission,
                summary: `第 ${latestSub?.round ?? 1} 轮初审已通过，待终验`,
                next_step: t.next_step,
                link: `#task=${t.id}`,
              });
            }
          }
        }
        if (isTl && t.pending_targets.schedule_request) {
          const sch = t.schedule_requests.find(
            (r) => r.id === t.pending_targets.schedule_request,
          );
          if (sch) {
            const fromStr = sch.before?.due ?? `T+${sch.before?.days ?? ""}`;
            const toStr = sch.new_due ?? `T+${sch.new_days ?? ""}`;
            priorityItems.push({
              kind: "schedule_request",
              task: t.id,
              title: t.spec.title,
              project: t.spec.project,
              assignee: t.spec.assignee,
              due: t.spec.due ?? null,
              target_id: sch.id,
              summary: `改期申请 #${sch.id}：${fromStr} → ${toStr}`,
              next_step: t.next_step,
              link: `#task=${t.id}`,
            });
          }
        }
        if (isTl && t.status === 1 && t.pending_targets.design_review) {
          const des = t.design_reviews.find(
            (r) => r.id === t.pending_targets.design_review,
          );
          if (des && des.author !== me.id) {
            priorityItems.push({
              kind: "design_review",
              task: t.id,
              title: t.spec.title,
              project: t.spec.project,
              assignee: t.spec.assignee,
              due: t.spec.due ?? null,
              target_id: des.id,
              summary: `技术方案 #${des.id} 待评审`,
              next_step: t.next_step,
              link: `#task=${t.id}`,
            });
          }
        }
        if ((isTl || isAdmin) && t.pending_targets.transfer_request) {
          const tr = t.transfer_requests.find(
            (r) => r.id === t.pending_targets.transfer_request,
          );
          if (tr) {
            priorityItems.push({
              kind: "transfer_request",
              task: t.id,
              title: t.spec.title,
              project: t.spec.project,
              assignee: t.spec.assignee,
              due: t.spec.due ?? null,
              target_id: tr.id,
              summary: `转接申请 #${tr.id}：${tr.from_assignee} → ${tr.to_assignee}`,
              next_step: t.next_step,
              link: `#task=${t.id}`,
            });
          }
        }
      }

      const reqRows = (
        db
          .prepare("SELECT * FROM requirements WHERE org=? ORDER BY id DESC")
          .all(me.org) as Requirement[]
      ).filter((r) => r.stage !== "completed" && r.stage !== "archived" && r.stage !== "draft" && (isTl || fullViews.some((t) => t.spec.requirement === r.id)));
      const activeRequirements = reqRows.map((r) => {
        const ver = db
          .prepare(
            "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
          )
          .get(r.id, r.current) as { spec: string } | undefined;
        const rSpec = ver ? (JSON.parse(ver.spec) as { title?: string; goal?: string; project?: string }) : {};
        const linked = fullViews.filter((t) => t.spec.requirement === r.id);
        return {
          id: r.id,
          title: rSpec.title || rSpec.goal || `需求 #${r.id}`,
          project: rSpec.project ?? null,
          stage: r.stage,
          current_version: r.current,
          total_tasks: linked.length,
          accepted_tasks: linked.filter((t) => t.status === 3).length,
          blocked_tasks: linked.filter((t) => t.status < 3 && t.active_blocked !== null).length,
          link: `#req=${r.id}`,
        };
      });

      return {
        me: {
          id: me.id,
          name: me.name,
          role: me.role,
          roles: me.roles,
          org: me.org,
          orgName: me.orgName,
          tz_offset: reportTzDefault,
        },
        capabilities: [
          "request_binding",
          "explicit_unblock",
          "soft_archive",
          "context_resume",
          "workbench",
          "batch_preview",
          "requirement_acceptance",
          "dependency_summary",
          "schedule_direct",
        ],
        metrics,
        my_work: myWork,
        priority_items: priorityItems,
        active_requirements: activeRequirements,
      };
    }
    // XT-403：轻量任务列表（GET /api/tasks/summary），不携带全量 history / progress_reports 数组
    if (
      path[0] === "tasks" &&
      method === "GET" &&
      path.length === 2 &&
      path[1] === "summary"
    ) {
      const rows = db
        .prepare("SELECT * FROM tasks ORDER BY id DESC")
        .all() as Task[];
      return {
        me: {
          id: me.id,
          name: me.name,
          role: me.role,
          roles: me.roles,
          org: me.org,
          orgName: me.orgName,
        },
        projects: projectsOf(),
        tasks: rows
          .filter((r) => r.status !== WITHDRAWN && !r.archived_at && visible(r))
          .map(summaryView),
      };
    }
    // XT-403（S05 / G02）：跨宿主任务恢复与无越权候选定位（GET /api/tasks/resume[/query]）
    if (
      path[0] === "tasks" &&
      method === "GET" &&
      (path.length === 2 || path.length === 3) &&
      path[1] === "resume"
    ) {
      const rawQ = path.length === 3 ? path[2] : "";
      const q = rawQ.trim();
      const rows = (
        db.prepare("SELECT * FROM tasks ORDER BY id DESC").all() as Task[]
      ).filter((r) => r.status !== WITHDRAWN && !r.archived_at && visible(r));

      let matched: Task[] = [];
      const idMatch = /^(?:T-|#)?(\d+)$/i.exec(q);
      if (!q) {
        const mineOpen = rows.filter(
          (r) => r.status < 3 && JSON.parse(r.spec).assignee === me.id,
        );
        const inProg = mineOpen.filter((r) => r.status === 1);
        matched = inProg.length === 1 ? inProg : mineOpen;
      } else if (idMatch) {
        const targetId = Number(idMatch[1]);
        matched = rows.filter((r) => r.id === targetId);
      } else {
        const needle = q.toLowerCase();
        const hits = rows.filter((r) => {
          const s = JSON.parse(r.spec) as {
            title?: string;
            project?: string;
            deliverable?: string;
            requirement?: number;
          };
          const hay = [
            s.title ?? "",
            s.project ?? "",
            s.deliverable ?? "",
            s.requirement != null ? `r-${s.requirement}` : "",
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(needle);
        });
        const openHits = hits.filter((r) => r.status < 3);
        matched = openHits.length > 0 ? openHits : hits;
      }

      if (matched.length === 0) {
        return { status: "none", query: q, candidates: [] };
      }
      if (matched.length > 1) {
        return {
          status: "ambiguous",
          query: q,
          candidates: matched.map((r) => {
            const s = currentSpec(r) as {
              title?: string;
              project?: string;
              assignee?: string;
              due?: string;
              requirement?: number;
              requirementVersion?: number;
              deliverable?: string;
            };
            return {
              id: r.id,
              title: s.title ?? null,
              project: s.project ?? null,
              deliverable: s.deliverable ?? null,
              status: r.status,
              stage: stages[r.status],
              version: r.version,
              assignee: s.assignee ?? null,
              due: s.due ?? null,
              requirement: s.requirement ?? null,
              requirementVersion: s.requirementVersion ?? null,
            };
          }),
        };
      }

      const targetRow = matched[0];
      const full = view(targetRow);
      const reqId = full.spec.requirement as number | undefined;
      const reqRecord =
        typeof reqId === "number"
          ? (db
              .prepare("SELECT * FROM requirements WHERE id=? AND org=?")
              .get(reqId, me.org) as Requirement | undefined)
          : undefined;
      const execVer =
        (full.spec.requirementVersion as number | undefined) ??
        reqRecord?.current ??
        null;
      const verRecord =
        reqRecord && execVer != null
          ? (db
              .prepare(
                "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
              )
              .get(reqRecord.id, execVer) as { spec: string } | undefined)
          : undefined;
      const verSpec = verRecord
        ? (JSON.parse(verRecord.spec) as { goal?: string; acceptance?: string })
        : {};

      const lastReturnEv = [...full.history]
        .reverse()
        .find((e) => e.kind === "fail" || e.kind === "reject");
      const lastReturn =
        full.returns > 0 && lastReturnEv
          ? {
              kind: lastReturnEv.kind,
              actor: lastReturnEv.actor,
              at: lastReturnEv.at,
              reason:
                (lastReturnEv.detail as { note?: string } | undefined)?.note ??
                null,
              submission:
                (lastReturnEv.detail as { submission?: number } | undefined)
                  ?.submission ?? null,
            }
          : null;
      const latestDesign = full.design_reviews.length
        ? full.design_reviews[full.design_reviews.length - 1]
        : null;

      return {
        status: "matched",
        query: q,
        task: {
          id: full.id,
          title: full.spec.title,
          project: full.spec.project,
          status: full.status,
          stage: full.stage,
          version: full.version,
          returns: full.returns,
          approved: full.approved,
          assignee: full.spec.assignee,
          priority: full.spec.priority,
          difficulty: full.spec.difficulty,
          days: full.spec.days,
          due: full.spec.due ?? null,
          link: `#task=${full.id}`,
        },
        baseline: {
          requirement: reqId ?? null,
          executed_version: execVer,
          latest_requirement_version: reqRecord?.current ?? null,
          has_newer_proposal: !!(
            reqRecord &&
            execVer != null &&
            reqRecord.current > execVer
          ),
          deliverable: full.spec.deliverable ?? null,
          goal: full.spec.goal ?? verSpec.goal ?? null,
          acceptance: full.spec.acceptance ?? verSpec.acceptance ?? null,
        },
        dependencies: full.dependencies,
        latest_progress: full.latest_progress,
        active_blocked: full.active_blocked,
        last_return: lastReturn,
        active_design: latestDesign
          ? {
              id: latestDesign.id,
              status: latestDesign.status,
              version: latestDesign.version,
              stale: latestDesign.stale,
              note: latestDesign.note,
            }
          : null,
        allowed_actions: full.allowed_actions,
        pending_targets: full.pending_targets,
        next_step: full.next_step,
      };
    }
    if (path[0] === "tasks" && method === "GET" && path.length === 1) {
      const rows = db
        .prepare("SELECT * FROM tasks ORDER BY id DESC")
        .all() as Task[];
      return {
        me: {
          id: me.id,
          name: me.name,
          role: me.role,
          roles: me.roles,
          org: me.org,
          orgName: me.orgName,
        },
        projects: projectsOf(),
        users: me.users,
        calendarFeed: calendarFeed(),
        tasks: rows
          .filter((r) => r.status !== WITHDRAWN && !r.archived_at && visible(r))
          .map(view),
        withdrawn: rows.filter((r) => r.status === WITHDRAWN && visible(r)).map((r) => {
          const e = db.prepare(
            "SELECT actor,at,detail FROM events WHERE task=? AND kind='withdraw' ORDER BY id DESC LIMIT 1",
          ).get(r.id) as { actor: string; at: string; detail: string };
          const spec = JSON.parse(r.spec);
          return { id: r.id, title: spec.title, project: spec.project, assignee: spec.assignee,
            actor: e.actor, at: e.at, note: JSON.parse(e.detail).note };
        }),
        archived: rows.filter((r) => !!r.archived_at && visible(r)).map((r) => {
          const spec = JSON.parse(r.spec);
          return {
            id: r.id,
            status: r.status,
            stage: stages[r.status],
            title: spec.title,
            project: spec.project,
            assignee: spec.assignee,
            requirement: spec.requirement ?? null,
            archived_at: r.archived_at,
            reason: r.archive_reason ?? null,
          };
        }),
      };
    }
    // 项目治理：全部成员可读项目列表，TL/admin 可新建、改名、变更默认负责人、改项目信息与删除
    if (path[0] === "projects") {
      if (method === "GET" && path.length === 1) return projectsOf();
      check(
        me.roles.includes("tl") || me.roles.includes("admin"),
        403,
        "仅 TL 或管理员可管理项目",
      );
      // 新建项目：POST /api/projects/create
      if (method === "POST" && path.length === 2 && path[1] === "create") {
        const input = projectCreate.parse(body);
        if (input.owner !== undefined)
          check(validDev(input.owner), 400, "负责人无效");
        check(
          !db
            .prepare("SELECT id FROM projects WHERE org=? AND name=?")
            .get(me.org, input.name),
          409,
          "项目名称已存在",
        );
        let pid = `${me.org}/${input.name}`;
        if (db.prepare("SELECT id FROM projects WHERE id=?").get(pid))
          pid = `${me.org}/${input.name}-${randomBytes(3).toString("hex")}`;
        const hasInfo = !!(input.info && input.info.length > 0);
        const now = hasInfo ? new Date().toISOString() : null;
        db.prepare(
          "INSERT INTO projects(id,org,name,owner,info,info_version,info_by,info_at) VALUES(?,?,?,?,?,?,?,?)",
        ).run(
          pid,
          me.org,
          input.name,
          input.owner ?? null,
          input.info ?? "",
          hasInfo ? 1 : 0,
          hasInfo ? me.id : null,
          now,
        );
        return {
          ok: true,
          project: {
            id: pid,
            name: input.name,
            owner: input.owner ?? null,
            info: input.info ?? "",
            info_version: hasInfo ? 1 : 0,
            info_by: hasInfo ? me.id : null,
            info_at: now,
          },
        };
      }
      // 删除项目：DELETE /api/projects/{id...} 或 POST /api/projects/delete
      if (
        (method === "DELETE" && path.length >= 2) ||
        (method === "POST" && path.length === 2 && path[1] === "delete")
      ) {
        const targetId =
          method === "DELETE"
            ? decodeURIComponent(path.slice(1).join("/"))
            : projectDelete.parse(body).id;
        const row = db
          .prepare("SELECT * FROM projects WHERE org=? AND (id=? OR name=?)")
          .get(me.org, targetId, targetId) as Project | undefined;
        check(row, 404, "项目不存在");
        const orgTasks = db
          .prepare("SELECT id,spec,status FROM tasks")
          .all() as Task[];
        const unfinished = orgTasks.filter((t) => {
          if (!mine(t)) return false;
          if (t.status >= 3) return false;
          const sp = JSON.parse(t.spec) as {
            projectId?: string;
            project?: string;
          };
          return sp.projectId === row.id || sp.project === row.name;
        });
        check(
          unfinished.length === 0,
          409,
          `该项目下仍有 ${unfinished.length} 个未完成任务（#${unfinished.map((t) => t.id).join(", #")}），请先完成或转接后再删除`,
        );
        db.prepare("DELETE FROM projects WHERE id=? AND org=?").run(
          row.id,
          me.org,
        );
        // 按稳定 ID 清理迁移锚点，避免已改名的项目在下次读库时按原名重建。
        const orgRow = db
          .prepare("SELECT projects FROM organizations WHERE id=?")
          .get(me.org) as { projects: string } | undefined;
        if (orgRow) {
          const anchors = JSON.parse(orgRow.projects) as {
            name: string;
            owner: string;
          }[];
          const kept = anchors.filter((a) => `${me.org}/${a.name}` !== row.id);
          if (kept.length !== anchors.length)
            db.prepare("UPDATE organizations SET projects=? WHERE id=?").run(
              JSON.stringify(kept),
              me.org,
            );
        }
        return { ok: true, id: row.id, name: row.name };
      }
      check(
        method === "POST" && path.length === 1,
        404,
        "接口不存在",
      );
      const input = projectUpdate.parse(body);
      const row = db
        .prepare("SELECT * FROM projects WHERE org=? AND id=?")
        .get(me.org, input.id) as Project | undefined;
      check(row, 404, "项目不存在");
      if (input.owner !== undefined)
        check(validDev(input.owner), 400, "负责人无效");
      if (input.name !== undefined)
        check(
          !db
            .prepare("SELECT id FROM projects WHERE org=? AND name=? AND id<>?")
            .get(me.org, input.name, input.id),
          409,
          "项目名称已存在",
        );
      db.prepare("UPDATE projects SET name=?, owner=? WHERE id=?").run(
        input.name ?? row.name,
        input.owner ?? row.owner,
        input.id,
      );
      let info:
        | { info: string; info_version: number; info_by: string; info_at: string }
        | undefined;
      if (input.info !== undefined) {
        check(
          input.info_version !== undefined,
          400,
          "修改项目信息须提供当前 info_version",
        );
        check(
          input.info_version === (row.info_version ?? 0),
          409,
          "项目信息已被他人更新，请重新读取后在最新内容基础上修改",
        );
        info = {
          info: input.info,
          info_version: (row.info_version ?? 0) + 1,
          info_by: me.id,
          info_at: new Date().toISOString(),
        };
        db.prepare(
          "UPDATE projects SET info=?, info_version=?, info_by=?, info_at=? WHERE id=?",
        ).run(info.info, info.info_version, info.info_by, info.info_at, input.id);
      }
      return {
        ok: true,
        project: {
          id: row.id,
          name: input.name ?? row.name,
          owner: input.owner ?? row.owner,
        },
        ...(info ? { info } : {}),
      };
    }
    // 组织规则开关（XT-205）：T+N 方案评审天数，0=关闭（默认，不拦截 submit）。
    // 设置与校验均在服务端，Web 端展示由后续任务接线
    // 通用外部通知渠道查询与绑定（平台无关）：
    // GET /api/channels 返回已注册插件元信息及当前成员/组织绑定；
    // POST /api/channels/bindings 绑定或解绑外部地址（成员可改自己，TL/admin 可改组织默认与任意成员）
    if (path[0] === "channels") {
      if (method === "GET" && path.length === 1) {
        const isManager =
          me.roles.includes("tl") || me.roles.includes("admin");
        const plugins = listChannelPlugins().map((p) => ({
          name: p.name,
          label: p.label,
          enabled: p.enabled(),
          memberPlaceholder: p.memberPlaceholder,
          orgPlaceholder: p.orgPlaceholder,
          helpText: p.helpText,
          hasWebhook: typeof p.handleWebhook === "function",
        }));
        const myBindings = db
          .prepare(
            "SELECT org,scope,target_id,channel,address,updated_at FROM channel_bindings WHERE org=? AND scope='member' AND target_id=?",
          )
          .all(me.org, me.id) as ChannelBinding[];
        const orgBindings = isManager
          ? (db
              .prepare(
                "SELECT org,scope,target_id,channel,address,updated_at FROM channel_bindings WHERE org=? AND scope='org' AND target_id=?",
              )
              .all(me.org, me.org) as ChannelBinding[])
          : [];
        const memberBindings = isManager
          ? (db
              .prepare(
                "SELECT org,scope,target_id,channel,address,updated_at FROM channel_bindings WHERE org=? AND scope='member'",
              )
              .all(me.org) as ChannelBinding[])
          : [];
        return {
          channels: plugins,
          my_bindings: myBindings,
          org_bindings: orgBindings,
          member_bindings: memberBindings,
        };
      }
      check(
        method === "POST" && path.length === 2 && path[1] === "bindings",
        404,
        "接口不存在",
      );
      const input = channelBindingInput.parse(body);
      check(
        !!getChannelPlugin(input.channel),
        400,
        `未知的外部通知渠道：${input.channel}`,
      );
      const isManager = me.roles.includes("tl") || me.roles.includes("admin");
      const targetId =
        input.scope === "org" ? me.org : (input.member ?? me.id);
      if (input.scope === "org") {
        check(isManager, 403, "仅 TL 或管理员可配置组织默认通知渠道");
      } else if (targetId !== me.id) {
        check(isManager, 403, "仅 TL 或管理员可为其他成员配置通知渠道");
        const targetMs = membership(db, targetId, me.org);
        check(targetMs && targetMs.status === "active", 404, "目标成员不存在");
      }
      const addr = input.address?.trim() || "";
      if (!addr) {
        db.prepare(
          "DELETE FROM channel_bindings WHERE org=? AND scope=? AND target_id=? AND channel=?",
        ).run(me.org, input.scope, targetId, input.channel);
        return {
          ok: true,
          scope: input.scope,
          target_id: targetId,
          channel: input.channel,
          address: null,
        };
      }
      db.prepare(
        "INSERT INTO channel_bindings(org,scope,target_id,channel,address,updated_at) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(org,scope,target_id,channel) DO UPDATE SET address=excluded.address, updated_at=CURRENT_TIMESTAMP",
      ).run(me.org, input.scope, targetId, input.channel, addr);
      return {
        ok: true,
        scope: input.scope,
        target_id: targetId,
        channel: input.channel,
        address: addr,
      };
    }
    if (path[0] === "settings") {
      if (method === "GET" && path.length === 1) {
        const row = db
          .prepare("SELECT design_review_days FROM org_settings WHERE org=?")
          .get(me.org) as { design_review_days: number } | undefined;
        return { design_review_days: row?.design_review_days ?? 0 };
      }
      check(
        method === "POST" && path.length === 1,
        404,
        "接口不存在",
      );
      check(
        me.roles.includes("tl") || me.roles.includes("admin"),
        403,
        "仅 TL 或管理员可修改组织设置",
      );
      const input = settingsUpdate.parse(body);
      db.prepare(
        "INSERT INTO org_settings(org,design_review_days) VALUES(?,?) ON CONFLICT(org) DO UPDATE SET design_review_days=excluded.design_review_days",
      ).run(me.org, input.design_review_days);
      return { ok: true, design_review_days: input.design_review_days };
    }
    const publish = (
      input: unknown,
      draftId?: number,
      requirement?: { id: number; version: number },
      batch?: { key: string; index: number },
    ) => {
      // 单项派发的请求幂等：携带 request_key 即按（组织+操作者+publish+键）去重，
// 同键同内容返回原结果、不同内容 409。直接 POST /tasks 与引用需求派发都适用
      const requestKey =
        !batch && input && typeof input === "object"
          ? (input as { request_key?: string }).request_key
          : undefined;
      const requestRun = () => publishRun(input, draftId, requirement, batch);
      if (requestKey)
        return idempotent(
          "publish",
          requestKey,
          { input, requirement: requirement ?? null },
          requestRun,
        );
      return requestRun();
    };
    const publishRun = (
      input: unknown,
      draftId?: number,
      requirement?: { id: number; version: number },
      batch?: { key: string; index: number },
    ) => {
      check(me.roles.includes("tl"));
      // request_key 只在单项派发构造 publish 时用于幂等，不进入任务 spec；
      // projectId 是需求归属的服务端派生字段（需求 spec 里存有），派发时由
      // 项目解析重新计算，不能透传给 create 的严格校验，否则派发需求会 400
      if (requirement) {
        const state = db.prepare("SELECT stage FROM requirements WHERE id=? AND org=?").get(requirement.id, me.org);
        check(state && !["completed","archived"].includes(String(state.stage)),409,"已完成或归档的需求不可再派发");
      }
      const inputNoKey = { ...(input as Record<string, unknown>) };
      delete inputNoKey.request_key;
      delete inputNoKey.projectId;
      const raw = create.partial().parse(inputNoKey);
      check(raw.project, 400, "请选择有效项目");
      const project = projectRow(raw.project);
      check(project, 400, "请选择有效项目");
      // 未显式指定负责人时解析项目默认负责人：必须是在册且仍有开发角色的有效成员，
      // 默认人已离职或被移除时明确报错要求重新选择，绝不随机或静默换人（XT-104）
      if (raw.assignee === undefined)
        check(
          project.owner && validDev(project.owner),
          400,
          "项目默认负责人已离职或已无开发权限，请重新选择负责人",
        );
      const computedDue =
        raw.due ? workDue(raw.due) :
        (typeof raw.days === "number"
          ? addBusinessDays(chinaTodayIso(), raw.days, calendarFeed())
          : undefined);
      const data = create.parse({
        ...raw,
        assignee: raw.assignee ?? project.owner,
        ...(computedDue !== undefined ? { due: computedDue } : {}),
      });
      check(validDev(data.assignee), 400, "负责人无效");
      // 固化归属：spec 记录派发时解析的负责人与项目 ID 快照（及需求版本引用），
      // 之后变更项目默认负责人、改名或编辑需求生成新版本，都不重写历史任务
      const spec = {
        ...data,
        calendar: "CN",
        ...(raw.due && raw.due !== data.due ? { requestedDue: raw.due } : {}),
        projectId: project.id,
        ...(requirement
          ? { requirement: requirement.id, requirementVersion: requirement.version }
          : {}),
      };
      // 业务唯一性＝需求版本 + 交付项（第二阶段）：同一交付项在同一需求版本下
      // 至多建一个任务；不同交付项允许分别派发（如登录优化 v1 → Android/iOS/服务端）。
      // 未显式给交付项且引用了需求时，默认取交付项标题。这是业务层的“同一交付项
      // 不得重复创建”，与请求幂等（组织+操作者+操作类型+请求键）分开实现
      let deliverable: string | undefined = data.deliverable;
      if (requirement) {
        deliverable = deliverable ?? String(data.title ?? "").trim();
        const sameReq = (db.prepare("SELECT id,spec FROM tasks").all() as Task[])
          .map((t) => ({ id: t.id, s: JSON.parse(t.spec) as Record<string, unknown> }))
          .filter(
            (t) =>
              t.s.requirement === requirement.id &&
              t.s.requirementVersion === requirement.version &&
              (t.s.deliverable ?? String(t.s.title ?? "").trim()) === deliverable &&
              (!me.teamMode ||
                !!db
                  .prepare("SELECT org FROM task_orgs WHERE task=? AND org=?")
                  .get(t.id, me.org)),
          );
        check(
          sameReq.length === 0,
          409,
          `交付项「${deliverable}」在需求 #${requirement.id} 版本 ${requirement.version} 下已派发为任务 ${sameReq[0]?.id}，请勿重复派发；如需修改请编辑需求产生新版本`,
        );
      }
      if (deliverable) spec.deliverable = deliverable;
      const id = Number(
        db.prepare("INSERT INTO tasks(spec) VALUES(?)").run(JSON.stringify(spec))
          .lastInsertRowid,
      );
      if (me.teamMode)
        db.prepare("INSERT INTO task_orgs(task,org) VALUES(?,?)").run(
          id,
          me.org,
        );
      event(
        id,
        batch ? "batch_assign" : "assign",
        batch
          ? {
              note: "批量派发",
              batch_key: batch.key,
              index: batch.index,
              requirement: requirement?.id,
              requirementVersion: requirement?.version,
              deliverable: spec.deliverable,
            }
          : {
              note: "派发需求",
              draftId,
              requirement: requirement?.id,
              requirementVersion: requirement?.version,
              deliverable: spec.deliverable,
            },
      );
      if (draftId)
        db.prepare("UPDATE drafts SET task=? WHERE id=?").run(id, draftId);
      // 生命周期：派发后把被引用的需求置为已派发（原版本冻结，后续编辑生成新版本）
      if (requirement)
        db.prepare("UPDATE requirements SET stage='dispatched' WHERE id=?").run(
          requirement.id,
        );
      // 派发通知（XT-304）：assign 待发事件随派发同事务落库
      notify(id, "assign", data.assignee, {
        task: id,
        title: data.title,
        project: data.project,
        assignee: data.assignee,
        ...(batch ? { batch_key: batch.key } : {}),
      });
      return view(get(id)!);
    };
    // 按需求派发的统一入口（草稿 assign 与 requirements/{id}/publish 共用）：
    // 若请求体覆盖了“需求内容”字段且与当前版本不一致，先落一个新版本再派发，
    // 保证任务快照的 requirementVersion 与内容一致（P1-02）。交付归属字段
    // （负责人/项目/交付项）不生成新版本
    const publishRequirement = (
      reqId: number,
      currentVersion: number,
      rawBody: Record<string, unknown>,
    ) => {
      const { request_key: reqKey, ...restBody } = rawBody;
      const overrides = create.partial().parse(restBody);
      const curSpec = JSON.parse(
        (
          db
            .prepare(
              "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
            )
            .get(reqId, currentVersion) as { spec: string }
        ).spec,
      ) as Record<string, unknown>;
      const CONTENT = [
        "title",
        "goal",
        "acceptance",
        "priority",
        "difficulty",
        "days",
        "due",
      ] as const;
      const changedContent = CONTENT.some(
        (k) =>
          k in overrides &&
          JSON.stringify(overrides[k]) !== JSON.stringify(curSpec[k]),
      );
      let version = currentVersion;
      const merged = { ...curSpec, ...overrides };
      if (changedContent) {
        version = currentVersion + 1;
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(reqId, version, JSON.stringify(merged), me.id);
        db.prepare("UPDATE requirements SET current=? WHERE id=?").run(
          version,
          reqId,
        );
      }
      return publish(
        {
          ...merged,
          ...(reqKey !== undefined ? { request_key: String(reqKey) } : {}),
        },
        undefined,
        { id: reqId, version },
      );
    };
    if (path[0] === "drafts") {
      // 草稿统一到 requirements(stage='draft')（第二阶段：草稿作为需求生命周期的一个阶段）。
      // 对外保持旧的草稿接口形状：GET 返回本人草稿、POST 新建、/{id}/assign 派发、
      // 以及新增的 /{id} 编辑生成新版本与 DELETE 删除（仅作者、仅 draft 阶段）
      const dbyTask = (id: number) =>
        db
          .prepare("SELECT id,task FROM drafts WHERE id=?")
          .get(id) as { id: number; task: number | null } | undefined;
      const draftShape = (id: number, spec: unknown, task: number | null) => ({
        id,
        spec,
        task,
      });
      if (method === "GET" && path.length === 1) {
        // 兼容：草稿在 requirements(stage='draft') 中；旧 drafts 表若有历史行也一并列出
        const reqs = (
          db
            .prepare(
              "SELECT * FROM requirements WHERE org=? AND author=? AND stage='draft' ORDER BY id DESC",
            )
            .all(me.org, me.id) as Requirement[]
        ).map((r) => {
          const v = (
            db
              .prepare(
                "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
              )
              .get(r.id, r.current) as { spec: string } | undefined
          )!;
          return draftShape(r.id, JSON.parse(v.spec), null);
        });
        const legacy = (
          db
            .prepare(
              "SELECT * FROM drafts WHERE author=? AND task IS NULL ORDER BY id DESC",
            )
            .all(me.id) as { id: number; spec: string; task: number | null }[]
        ).map((row) => draftShape(row.id, JSON.parse(String(row.spec)), row.task));
        return [...reqs, ...legacy];
      }
      if (method === "POST" && path.length === 1) {
        // 草稿与正式需求同一套归属规则：必须写明项目，未命中则新建后归属，
        // 因此「先记一笔、回头派发」不会在派发时才暴露缺项目
        check(
          typeof (body as { project?: unknown })?.project === "string" &&
            String((body as { project?: string }).project).trim(),
          400,
          "请提供所属项目：填已有项目名即归属该项目，填新名称则由服务端新建后归属",
        );
        const parsed = draftSchema.parse(body);
        const owned = ensureProject(String(parsed.project));
        const spec = { ...parsed, projectId: owned.project.id };
        const id = Number(
          db
            .prepare(
              "INSERT INTO requirements(org,author,current,stage) VALUES(?,?,1,'draft')",
            )
            .run(me.org, me.id).lastInsertRowid,
        );
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(id, 1, JSON.stringify(spec), me.id);
        return draftShape(id, spec, null);
      }
      const id = Number(path[1]);
      check(Number.isSafeInteger(id) && id > 0, 404, "草稿编号错误");
      // 新模型草稿：requirements(stage='draft') 且作者本人
      const reqRowD = db
        .prepare(
          "SELECT * FROM requirements WHERE id=? AND org=? AND author=? AND stage='draft'",
        )
        .get(id, me.org, me.id) as Requirement | undefined;
      // 作者名下的任意阶段需求（用于已派发草稿的重复派发返回 409，而非误报 404）
      const reqRowAny = db
        .prepare(
          "SELECT * FROM requirements WHERE id=? AND org=? AND author=?",
        )
        .get(id, me.org, me.id) as Requirement | undefined;
      // 兼容旧 drafts 表（只读）
      const legacy = dbyTask(id);
      // 编辑生成新版本（POST /{id}）：仅作者、仅 draft 阶段
      if (reqRowD && method === "POST" && path.length === 2) {
        const input = reqEdit.parse(body);
        check(Object.keys(input).length > 0, 400, "请提供要修改的字段");
        const cur = (
          db
            .prepare(
              "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
            )
            .get(id, reqRowD.current) as { spec: string }
        ).spec;
        const spec = { ...JSON.parse(cur), ...input };
        const version = reqRowD.current + 1;
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(id, version, JSON.stringify(spec), me.id);
        db.prepare("UPDATE requirements SET current=? WHERE id=?").run(
          version,
          id,
        );
        return draftShape(id, spec, null);
      }
      // 删除（DELETE /{id}）：仅作者、仅 draft 阶段
      if (reqRowD && method === "DELETE" && path.length === 2) {
        db.prepare("DELETE FROM requirement_versions WHERE requirement=?").run(id);
        db.prepare("DELETE FROM requirement_sources WHERE requirement=?").run(id);
        db.prepare("DELETE FROM requirements WHERE id=?").run(id);
        return { ok: true, id };
      }
      // 派发（POST /{id}/assign）：新模型草稿派发当前版本，旧草稿沿用旧路径
      if (method === "POST" && path.length === 3 && path[2] === "assign") {
        check(me.roles.includes("tl"));
        const { request_key, ...fields } = (body ?? {}) as Record<string, unknown>;
        const key = z.string().trim().min(1).max(200).optional().parse(request_key);
        // 已成功的请求重放时，草稿状态已经改变，先按原始请求查回执。
        return idempotent("draft.assign", key, { id, fields }, () => {
          if (reqRowAny && !reqRowD) {
            // 已派发/待确认的需求再次走草稿派发：明确 409，提示改用需求派发
            const t = (
              db
                .prepare("SELECT id FROM tasks WHERE spec LIKE ?")
                .all(`%"requirement":${id}%`) as { id: number }[]
            )[0];
            check(false, 409, "此需求已派发，任务编号 " + (t?.id ?? "未知"));
          }
          if (reqRowD) {
            return publishRequirement(
              id,
              reqRowD.current,
              fields,
            );
          }
          const row = dbyTask(id);
          check(row, 404, "草稿不存在");
          check(row!.task === null, 409, "此需求已派发，任务编号 " + row!.task);
          const spec = JSON.parse(
            String(
              (
                db.prepare("SELECT spec FROM drafts WHERE id=?").get(id) as {
                  spec: string;
                }
              ).spec,
            ),
          );
          return publish({ ...spec, ...create.partial().parse(fields) }, id);
        });
      }
      // 读取单条草稿（GET /{id}）：作者名下任意阶段（派发后仍可回读，task 指向已建任务）
      if (reqRowAny && method === "GET" && path.length === 2) {
        const v = (
          db
            .prepare(
              "SELECT spec FROM requirement_versions WHERE requirement=? AND version=?",
            )
            .get(id, reqRowAny.current) as { spec: string }
        ).spec;
        const linked = (
          db
            .prepare("SELECT id FROM tasks WHERE spec LIKE ?")
            .all(`%"requirement":${id}%`) as { id: number }[]
        )[0];
        return draftShape(id, JSON.parse(v), linked?.id ?? null);
      }
      if (legacy && method === "GET" && path.length === 2) {
        const spec = JSON.parse(
          String(
            (db.prepare("SELECT spec FROM drafts WHERE id=?").get(id) as {
              spec: string;
            }).spec,
          ),
        );
        return draftShape(id, spec, legacy.task);
      }
      check(false, 404, "草稿不存在");
    }
    // 需求版本化（XT-201）：goal-only 快速入口、TL 编辑生成新版本（旧版本只读保留）、
    // 发布时冻结当前版本号写入任务快照、评审标记、组织模板与私有附件。
    // 旧 drafts API 行为保持不变。附件内容存 <数据目录>/attachments/<org>/<id>。
    const attDir = (org: string) =>
      join(dataDir(), "attachments", org.replace(/[^a-zA-Z0-9._-]/g, "_"));
    const reqRow = (id: number) =>
      db
        .prepare("SELECT * FROM requirements WHERE id=? AND org=?")
        .get(id, me.org) as Requirement | undefined;
    const verRow = (id: number, version: number) =>
      db
        .prepare(
          "SELECT * FROM requirement_versions WHERE requirement=? AND version=?",
        )
        .get(id, version) as RequirementVersion | undefined;
    const refsMe = (reqId: number) =>
      (db.prepare("SELECT id,spec,status FROM tasks").all() as Task[]).some(
        (t) => {
          const s = JSON.parse(t.spec);
          return (
            t.status !== WITHDRAWN && mine(t) && s.requirement === reqId &&
            (s.assignee === me.id ||
              (me.roles.includes("review") && t.status === 2))
          );
        },
      );
    // 可见性：私有草稿（stage='draft'）仅作者本人可见；其余阶段沿用旧规则——
// TL 全见，被派发成员经 refsMe 可见，审核者在任务进入验收中后可见
    const reqVisible = (row: Requirement) =>
      row.org === me.org &&
      (row.stage === "draft"
        ? row.author === me.id
        : me.roles.includes("tl") || refsMe(row.id));
    if (path[0] === "requirements") {
      if (method === "GET" && path.length === 1) {
        const rows = db
          .prepare("SELECT * FROM requirements WHERE org=? ORDER BY id DESC")
          .all(me.org) as Requirement[];
        return rows
          .filter((r) => r.stage !== "archived" && reqVisible(r))
          .map((row) => {
          const ver = verRow(row.id, row.current)!;
          return {
            id: row.id,
            author: row.author,
            current: row.current,
            stage: row.stage,
            review: ver.review,
            spec: JSON.parse(ver.spec),
            created: row.created,
          };
        });
      }
      if (method === "POST" && path.length === 1) {
        check(me.roles.includes("tl"), 403, "仅 TL 可创建需求");
        const input = create
          .partial()
          .extend({ template: z.string().trim().min(1).max(64).optional() })
          .parse(body);
        let spec: Record<string, unknown> = { ...input };
        if (input.template) {
          const tpl = db
            .prepare("SELECT * FROM org_templates WHERE id=? AND org=?")
            .get(input.template, me.org) as OrgTemplate | undefined;
          check(tpl, 404, "模板不存在");
          spec = { ...JSON.parse(tpl.spec), ...input };
        }
        delete spec.template;
        // goal 与 project 必填：来自请求体或所选模板。项目归属在本轮落定，
        // 名称命中已有项目即归属，未命中则新建同名项目，避免派发时才暴露缺项目。
        // 缺项目先给明确 400（Zod 的通用报错说不清要补什么）
        check(
          typeof spec.project === "string" && spec.project.trim(),
          400,
          "请提供所属项目：填已有项目名即归属该项目，填新名称则由服务端新建后归属",
        );
        spec = draftSchema.parse(spec);
        const owned = ensureProject(String(spec.project));
        // 归属快照：项目名供人读，projectId 供稳定引用（项目改名后仍可追溯）
        spec = { ...spec, projectId: owned.project.id };
        const reqId = Number(
          db
            .prepare("INSERT INTO requirements(org,author,current) VALUES(?,?,1)")
            .run(me.org, me.id).lastInsertRowid,
        );
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(reqId, 1, JSON.stringify(spec), me.id);
        return {
          id: reqId,
          version: 1,
          spec,
          project: { id: owned.project.id, name: owned.project.name, created: owned.created },
        };
      }
      // 需求标准化（XT-301）：文本或已上传附件经生成适配器产出结构化草稿与待确认项；
      // 结果一律停在待确认状态，绝不自动派发或通知；附件内容仅作为文本来源参与提取，
      // 不被解释为任何指令；人工与模型共用 create 的 Zod 校验，非法候选字段丢弃并列入提问
      if (path.length === 2 && path[1] === "standardize") {
        check(method === "POST", 404, "操作不存在");
        check(me.roles.includes("tl"), 403, "仅 TL 可标准化需求");
        const input = z
          .object({
            text: z.string().max(20000).optional(),
            attachment: z.string().trim().regex(/^[\w.-]{1,64}$/).optional(),
          })
          .strict()
          .parse(body);
        const text = (input.text ?? "").trim();
        check(text.length > 0 || !!input.attachment, 400, "请提供原文或附件");
        let sourceType = "text";
        let sourceName: string | null = null;
        const parts: string[] = [];
        if (text) parts.push(text);
        if (input.attachment) {
          const att = db
            .prepare("SELECT * FROM attachments WHERE id=? AND org=?")
            .get(input.attachment, me.org) as Attachment | undefined;
          check(att, 404, "附件不存在");
          const file = join(attDir(me.org), input.attachment);
          check(existsSync(file), 404, "附件文件不可读");
          sourceType = "attachment";
          sourceName = att.name;
          // 附件按纯文本参与提取，限长防超大输入
          parts.push(readFileSync(file, "utf8").slice(0, 100000));
        }
        const sourceText = parts.join("\n");
        let result;
        try {
          result = generateDraft({ text: sourceText });
        } catch (error) {
          // 失败可手动继续：明确报错，本次不产生任何写入
          if (error instanceof Failure) throw error;
          console.error(error);
          throw new Failure(502, "标准化生成失败，请手动创建或编辑需求继续");
        }
        // 字段级共用校验：非法候选丢弃并转为待确认项，不猜测修正
        const fieldLabels: Record<string, string> = {
          title: "标题",
          goal: "目标",
          acceptance: "验收标准",
          project: "项目",
          assignee: "负责人",
          priority: "优先级",
          difficulty: "难度",
          days: "工期",
          due: "截止日期",
        };
        const draft: Record<string, unknown> = {};
        const questions = [...result.open_questions];
        for (const [key, value] of Object.entries(result.draft)) {
          const shape = create.shape[key as keyof typeof create.shape];
          const single = shape?.safeParse(value);
          if (single?.success) draft[key] = single.data;
          else
            questions.push(
              `字段「${fieldLabels[key] ?? key}」无法识别，请人工确认`,
            );
        }
        if (!draft.goal || !draft.project) {
          // 归属项目与目标同为创建前提：缺任一即不落库，转提问交人工补齐，
          // 不在标准化环节猜测项目或静默新建
          if (!draft.project)
            questions.push("请确认该需求归属哪个项目（可填已有项目名或新项目名）");
          return {
            created: false,
            questions,
            draft,
            source: { type: sourceType, name: sourceName },
          };
        }
        const owned2 = ensureProject(String(draft.project));
        const spec = {
          ...draftSchema.parse(draft),
          projectId: owned2.project.id,
        };
        const reqId2 = Number(
          db
            .prepare("INSERT INTO requirements(org,author,current) VALUES(?,?,1)")
            .run(me.org, me.id).lastInsertRowid,
        );
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(reqId2, 1, JSON.stringify(spec), me.id);
        db.prepare(
          "INSERT INTO requirement_sources(requirement,source_type,source_name,source_text,questions) VALUES(?,?,?,?,?)",
        ).run(
          reqId2,
          sourceType,
          sourceName,
          sourceText,
          JSON.stringify(questions),
        );
        // 不记事件、不发通知：标准化本身对其他成员不可见
        return {
          created: true,
          id: reqId2,
          version: 1,
          spec,
          questions,
          source: { type: sourceType, name: sourceName },
        };
      }
      const reqId = Number(path[1]);
      check(Number.isSafeInteger(reqId) && reqId > 0, 404, "需求编号错误");
      const row = reqRow(reqId);
      // 评审者可对组织内需求标记评审结果；其余访问按可见性过滤
      check(
        row &&
          (reqVisible(row) ||
            (path[2] === "review" && me.roles.includes("review"))),
        404,
        "需求不存在或不可见",
      );
      if (method === "POST" && path.length===3 && path[2]==="complete") {
        check(me.roles.includes("tl"),403,"仅 TL 可整体验收");
        const input = z.object({version:z.number().int().positive(),scope:field,note:field,accept_baselines:z.boolean().optional()}).strict().parse(body);
        return signRequirement(db,row,mine,me.id,input.version,input.scope,input.note,false,input.accept_baselines);
      }
      if (method === "POST") check(row.stage!=="completed" && row.stage!=="archived",409,"已完成或归档的需求只读");
      // 拆解与估时建议（XT-302）：仅 TL，读取指定版本（缺省当前版本）spec 的
      // 验收标准逐行拆出候选子任务建议。纯数据返回：不落任何表、不建任务、
      // 不产生事件或通知——「未获 TL 授权不派发」意味着建议本身零写入，
      // TL 在前端/CLI 删改候选后经既有 publish/batches 端点才真正派发，
      // 服务端不缓存建议
      if (method === "POST" && path.length === 3 && path[2] === "plan") {
        check(me.roles.includes("tl"), 403, "仅 TL 可获取拆解建议");
        const input = planInput.parse(body ?? {});
        const version = input.version ?? row.current;
        const ver = verRow(reqId, version);
        check(ver, 404, "需求版本不存在");
        const spec = JSON.parse(ver.spec) as Record<string, unknown>;
        const project =
          typeof spec.project === "string" ? projectRow(spec.project) : undefined;
        // 建议负责人：优先需求指定 assignee，其次项目默认负责人，均无则留空列提问
        const assignee =
          typeof spec.assignee === "string" && spec.assignee
            ? spec.assignee
            : project?.owner ?? undefined;
        const assigneeSource = assignee
          ? typeof spec.assignee === "string" && spec.assignee
            ? "需求指定负责人"
            : `项目「${project!.name}」默认负责人`
          : null;
        // 负载：建议负责人在本组织未完成（未到已完成）的任务数，无建议人不统计
        const load = assignee
          ? (db.prepare("SELECT id,spec,status FROM tasks").all() as Task[]).filter(
              (t) => {
                const s = JSON.parse(t.spec);
                return s.assignee === assignee && t.status < 3 && mine(t);
              },
            ).length
          : null;
        const result = planBreakdown({
          goal: typeof spec.goal === "string" ? spec.goal : undefined,
          acceptance:
            typeof spec.acceptance === "string" ? spec.acceptance : undefined,
          assignee,
          assigneeSource,
          load,
        });
        return {
          requirement: reqId,
          version,
          project: project
            ? { id: project.id, name: project.name, owner: project.owner }
            : null,
          candidates: result.candidates,
          questions: result.questions,
        };
      }
      if (method === "GET" && path.length === 2) {
        const versions = (
          db
            .prepare(
              "SELECT version,spec,review,author,created FROM requirement_versions WHERE requirement=? ORDER BY version",
            )
            .all(reqId) as { version: number; spec: string; review: string | null; author: string; created: string }[]
        ).map((v) => ({ ...v, spec: JSON.parse(v.spec) }));
        const src = db
          .prepare(
            "SELECT source_type,source_name,questions,created FROM requirement_sources WHERE requirement=?",
          )
          .get(reqId) as
          | Pick<
              RequirementSource,
              "source_type" | "source_name" | "questions" | "created"
            >
          | undefined;
        return {
          id: row.id,
          author: row.author,
          current: row.current,
          stage: row.stage,
          created: row.created,
          versions,
          ...(me.roles.includes("tl") ? {
            delivery: deliveryScope(db,reqId,mine),
            acceptance_record: db.prepare("SELECT * FROM requirement_acceptances WHERE requirement=?").get(reqId) ?? null,
          } : {}),
          source: src
            ? {
                type: src.source_type,
                name: src.source_name,
                questions: JSON.parse(src.questions),
                created: src.created,
              }
            : null,
          tasks: (db
            .prepare("SELECT id,spec,status FROM tasks")
            .all() as Task[])
            .filter((t) => visible(t) && JSON.parse(t.spec).requirement === reqId)
            .map((t) => ({
              id: t.id,
              status: stages[t.status],
              assignee: JSON.parse(t.spec).assignee,
            })),
        };
      }
      if (method === "DELETE" && path.length === 2) {
        check(
          me.roles.includes("tl") || me.roles.includes("admin"),
          403,
          "仅 TL 或管理员可删除或归档需求",
        );
        check(row.stage !== "archived", 409, "该需求已归档");
        const delInput = requirementDelete.parse(body ?? {});
        const linked = (
          db.prepare("SELECT * FROM tasks").all() as Task[]
        ).filter((t) => mine(t) && JSON.parse(t.spec).requirement === reqId);
        const claimed = linked.filter((t) => t.status > 0);
        if (claimed.length > 0 && !delInput.confirm) {
          throw new Failure(
            409,
            `该需求存在 ${claimed.length} 个已认领/进行中/已完成任务（#${claimed.map((t) => t.id).join(", #")}），确认后将转为归档保留历史证据并通知开发，请二次确认（confirm=true）`,
          );
        }
        // A12：存在已认领、进行中或已验收任务时执行软归档，退出活跃列表但保留任务、提交证据与历史日报重建；
        // 仅从未被认领过的需求允许物理清理。
        if (claimed.length > 0) {
          const notified = new Set<string>();
          for (const t of claimed) {
            const sp = JSON.parse(t.spec) as {
              assignee?: string;
              title?: string;
              project?: string;
            };
            if (sp.assignee && sp.assignee !== me.id) {
              notify(t.id, "requirement_deleted", sp.assignee, {
                requirement: reqId,
                task: t.id,
                title: sp.title ?? null,
                project: sp.project ?? null,
                actor: me.id,
                reason: delInput.reason ?? null,
                archived: true,
              });
              notified.add(sp.assignee);
            }
          }
          for (const t of linked) {
            db.prepare(
              "UPDATE schedule_requests SET status='cancelled' WHERE task=? AND status='pending'",
            ).run(t.id);
            db.prepare(
              "UPDATE design_reviews SET status='rejected', note=COALESCE(note,'需求已归档') WHERE task=? AND status='pending'",
            ).run(t.id);
            db.prepare(
              "UPDATE transfer_requests SET status='cancelled', note=COALESCE(note,'需求已归档') WHERE task=? AND status='pending'",
            ).run(t.id);
            db.prepare(
              "UPDATE notifications SET status='skipped', last_error='需求已归档' WHERE org=? AND task=? AND event_kind='assign' AND status IN ('pending','failed')",
            ).run(me.org, t.id);
            db.prepare(
              "UPDATE tasks SET archived_at=CURRENT_TIMESTAMP, archive_reason=? WHERE id=?",
            ).run(delInput.reason ?? null, t.id);
            event(t.id, "archive", {
              requirement: reqId,
              reason: delInput.reason ?? null,
              previous_status: t.status,
            });
          }
          db.prepare(
            "UPDATE requirements SET stage='archived', archived_at=CURRENT_TIMESTAMP, archive_reason=? WHERE id=? AND org=?",
          ).run(delInput.reason ?? null, reqId, me.org);
          return {
            ok: true,
            id: reqId,
            archived: true,
            archived_tasks: linked.map((t) => t.id),
            deleted_tasks: [] as number[],
            notified: [...notified],
          };
        }
        for (const t of linked) {
          db.prepare("DELETE FROM task_dependencies WHERE task=? OR upstream=?").run(t.id,t.id);
          db.prepare("DELETE FROM events WHERE task=?").run(t.id);
          db.prepare("DELETE FROM submissions WHERE task=?").run(t.id);
          db.prepare("DELETE FROM schedule_requests WHERE task=?").run(t.id);
          db.prepare("DELETE FROM progress_reports WHERE task=?").run(t.id);
          db.prepare("DELETE FROM design_reviews WHERE task=?").run(t.id);
          db.prepare("DELETE FROM transfer_requests WHERE task=?").run(t.id);
          db.prepare("DELETE FROM task_orgs WHERE task=?").run(t.id);
          db.prepare("DELETE FROM tasks WHERE id=?").run(t.id);
        }
        db.prepare("DELETE FROM requirement_versions WHERE requirement=?").run(
          reqId,
        );
        db.prepare("DELETE FROM requirement_sources WHERE requirement=?").run(
          reqId,
        );
        db.prepare("DELETE FROM attachments WHERE requirement=?").run(reqId);
        db.prepare("DELETE FROM requirements WHERE id=? AND org=?").run(
          reqId,
          me.org,
        );
        return {
          ok: true,
          id: reqId,
          archived: false,
          archived_tasks: [] as number[],
          deleted_tasks: linked.map((t) => t.id),
          notified: [] as string[],
        };
      }
      if (method === "GET" && path.length === 3 && path[2] === "attachments")
        return db
          .prepare(
            "SELECT id,name,size,author,created FROM attachments WHERE requirement=? ORDER BY id",
          )
          .all(reqId);
      check(method === "POST" && path.length === 3, 404, "操作不存在");
      check(row.stage !== "archived", 409, "该需求已归档，记录仅供只读核查");
      if (path[2] === "versions") {
        check(me.roles.includes("tl"), 403, "仅 TL 可编辑需求");
        const input = reqEdit.parse(body);
        check(Object.keys(input).length > 0, 400, "请提供要修改的字段");
        const cur = verRow(reqId, row.current)!;
        const spec = { ...JSON.parse(cur.spec), ...input };
        const version = row.current + 1;
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(reqId, version, JSON.stringify(spec), me.id);
        db.prepare("UPDATE requirements SET current=? WHERE id=?").run(
          version,
          reqId,
        );
        return { id: reqId, version, spec };
      }
      if (path[2] === "publish") {
        check(me.roles.includes("tl"), 403, "仅 TL 可派发需求");
        return publishRequirement(
          reqId,
          row.current,
          (body ?? {}) as Record<string, unknown>,
        );
      }
      if (path[2] === "review") {
        // 评审状态仅作标记，不改变派发必填字段校验
        check(
          me.roles.includes("tl") || me.roles.includes("review"),
          403,
          "仅 TL 或审核者可标记评审",
        );
        const input = reviewMark.parse(body);
        const review = input.approved ? "approved" : "rejected";
        db.prepare(
          "UPDATE requirement_versions SET review=? WHERE requirement=? AND version=?",
        ).run(review, reqId, row.current);
        return { id: reqId, version: row.current, review, note: input.note ?? null };
      }
      if (path[2] === "attachments" && method === "POST") {
        check(me.roles.includes("tl"), 403, "仅 TL 可上传需求附件");
        const input = attachmentCreate.parse(body);
        const bytes = Buffer.from(input.data, "base64");
        check(bytes.length > 0, 400, "附件内容为空");
        const id = randomBytes(16).toString("hex");
        mkdirSync(attDir(me.org), { recursive: true, mode: 0o700 });
        writeFileSync(join(attDir(me.org), id), bytes, { mode: 0o600 });
        db.prepare(
          "INSERT INTO attachments(id,org,requirement,name,size,author) VALUES(?,?,?,?,?,?)",
        ).run(id, me.org, reqId, input.name, bytes.length, me.id);
        return { ok: true, id, name: input.name, size: bytes.length };
      }
      check(false, 404, "操作不存在");
    }
    // 批量派发（XT-202）：batch_key 幂等键按组织隔离；先逐项校验并汇总出错明细，
    // 任一无效即整批拒绝（无半批写入），全部有效才在同一事务内建单；
    // 成功批次落 batches 表（含归一化请求内容摘要），重复同 batch_key 且内容
    // 一致的请求直接返回既有产出；内容不一致返回 409 并列出差异要点，不返回旧产出
    if (path[0] === "batches") {
      const previewOnly = path.length === 2 && path[1] === "preview";
      check(method === "POST" && (path.length === 1 || previewOnly), 404, "接口不存在");
      check(me.roles.includes("tl"), 403, "仅 TL 可批量派发");
      const input = batchSchema.parse(body);
      // 幂等内容核对（验收修复）：键排序后由上方 canonical 归一化，
      // 重放时先比对请求摘要，相同才安全重试，不同即显式冲突
      const requestJson = JSON.stringify(canonical(input));
      const replay = db
        .prepare("SELECT tasks,request FROM batches WHERE org=? AND batch_key=?")
        .get(me.org, input.batch_key) as
        | { tasks: string; request: string | null }
        | undefined;
      // 幂等语义：内容一致时返回既有映射（200 + replayed 标记）而非 409，
      // 客户端可安全重试；内容不一致（含历史批次未记录摘要）按冲突拒绝
      if (replay) {
        check(!previewOnly,409,"该批次已经派发，请核对原回执");
        if (replay.request === requestJson)
          return {
            ok: true,
            batch_key: input.batch_key,
            replayed: true,
            tasks: JSON.parse(replay.tasks),
          };
        const diffs: string[] = [];
        let past: { items?: unknown[] } | null = null;
        try {
          past = replay.request
            ? (JSON.parse(replay.request) as { items?: unknown[] })
            : null;
        } catch {
          past = null;
        }
        if (!past || !Array.isArray(past.items))
          diffs.push("库内未记录可比对的请求内容（历史批次），请改用新的 batch_key");
        else if (past.items.length !== input.items.length)
          diffs.push(
            `条目数不同（库内 ${past.items.length} 项，本次 ${input.items.length} 项）`,
          );
        else
          past.items.forEach((item, i) => {
            if (
              JSON.stringify(canonical(item)) !==
              JSON.stringify(canonical(input.items[i]))
            )
              diffs.push(`第 ${i + 1} 项内容不同`);
          });
        throw new Failure(409, "batch_key 已被不同内容使用：" + diffs.join("；"));
      }
      const errors: string[] = [];
      // 批内防重复改为交付项级：两项引用同一需求版本但交付项相同才拒绝，
      // 不同交付项允许（如登录优化拆 Android/iOS/服务端三项）
      // 同一批次引用同一需求版本的交付项共用一份需求修订。
      const revisions = new Map<number, { version: number; spec: Record<string, unknown> }>();
      const seenDeliverable = new Map<string, number>();
      const plans: {
        merged: Record<string, unknown>;
        requirement?: { id: number; version: number };
      }[] = [];
      input.items.forEach((item, i) => {
        const no = `第 ${i + 1} 项`;
        try {
          let base: Record<string, unknown> = {};
          let requirement: { id: number; version: number } | undefined;
          if (item.requirement !== undefined) {
            const row = reqRow(item.requirement);
            check(row && reqVisible(row), 404, "需求不存在或不可见");
            check(row.stage !== "archived" && row.stage !== "completed",409,"该需求不可派发");
            const version = item.version ?? row.current;
            const ver = verRow(item.requirement, version);
            check(ver, 400, "需求版本不存在");
            base = JSON.parse(ver!.spec);
            // projectId 是需求归属的服务端派生字段，不进任务 spec 校验
            delete base.projectId;
            requirement = { id: item.requirement, version };
          }
          // 显式字段覆盖版本快照；缺省字段不得以 undefined 覆盖原有值
          const override = Object.fromEntries(
            Object.entries({
              title: item.title,
              goal: item.goal,
              acceptance: item.acceptance,
              priority: item.priority,
              difficulty: item.difficulty,
              days: item.days,
              due: item.due,
              assignee: item.assignee,
              project: item.project,
              deliverable: item.deliverable,
            }).filter(([, v]) => v !== undefined),
          );
          const merged = { ...base, ...override };
          const project = projectRow(item.project);
          check(project, 400, "请选择有效项目");
          const assignee = item.assignee ?? project.owner;
          check(
            assignee && validDev(assignee),
            400,
            assignee
              ? "负责人无效"
              : "项目默认负责人已离职或已无开发权限，请重新选择负责人",
          );
          merged.assignee = assignee;
          if (merged.due === undefined && typeof merged.days === "number") {
            merged.due = addBusinessDays(chinaTodayIso(), merged.days, calendarFeed());
          }
          check(create.safeParse(merged).success, 400, "缺少必填字段或字段格式有误");
          if (requirement && (merged.goal !== base.goal || merged.acceptance !== base.acceptance)) {
            const { id, version } = requirement;
            check(reqRow(id)?.current === version, 409, "不能基于历史版本修改需求，请刷新后重试");
            const prior = revisions.get(id);
            check(!prior || (prior.spec.goal === merged.goal && prior.spec.acceptance === merged.acceptance),
              409, "同一需求的业务目标或验收标准不一致，请统一后派发");
            revisions.set(id, {
              version: version + 1,
              spec: { ...base, goal: merged.goal, acceptance: merged.acceptance },
            });
          }
          // 批内交付项去重：同需求版本同交付项整批拒绝，不同交付项放行
          if (requirement) {
            const dv =
              (merged.deliverable as string | undefined) ??
              String(merged.title ?? "").trim();
            const dkey = `${requirement.id}:${requirement.version}:${dv}`;
            const prev = seenDeliverable.get(dkey);
            check(
              !prev,
              409,
              `需求 #${requirement.id} 版本 ${requirement.version} 交付项「${dv}」与第 ${prev} 项重复，请合并或区分交付项`,
            );
            seenDeliverable.set(dkey, i + 1);
          }
          plans.push({ merged, requirement });
        } catch (error) {
          errors.push(
            `${no} ${error instanceof Failure ? error.message : "参数错误"}`,
          );
        }
      });
      check(errors.length === 0, 400, "整批拒绝：" + errors.join("；"));
      // 先完成整批校验，再在建单事务内写版本。交付项属性只进入任务快照。
      for (const plan of plans) {
        const ref = plan.requirement;
        if (!ref) continue;
        const revision = revisions.get(ref.id);
        if (!revision || ref.version !== revision.version - 1) continue;
        check(plan.merged.goal === revision.spec.goal && plan.merged.acceptance === revision.spec.acceptance,
          409, "同一需求的业务目标或验收标准不一致，请统一后派发");
        ref.version = revision.version;
      }
      if (previewOnly || input.preview) {
        const items = plans.map(({merged, requirement},i) => {
          const project = projectRow(String(merged.project))!;
          const ref = input.items[i];
          const current = ref.requirement ? reqRow(ref.requirement)?.current : undefined;
          check(!ref.version || ref.version===current,409,"需求基线已变化，请重新预览");
          if (requirement) {
            const existing = db.prepare("SELECT id FROM tasks WHERE json_extract(spec,'$.requirement')=? AND json_extract(spec,'$.requirementVersion')=? AND COALESCE(json_extract(spec,'$.deliverable'),trim(json_extract(spec,'$.title')))=?")
              .get(requirement.id,requirement.version,String(merged.deliverable??merged.title).trim());
            check(!existing,409,"该交付项已派发，请重新核对");
          }
          const due = workDue(String(merged.due));
          return {...merged, due, ...(due !== merged.due ? { requestedDue: merged.due } : {}),
            calendar: "CN", requirement, current, project_id:project.id, project_name:project.name,
            default_owner:project.owner, info_version:project.info_version};
        });
        const preview = createHash("sha256").update(JSON.stringify(canonical({
          actor:me.id,org:me.org,key:input.batch_key,source:input.items,items
        }))).digest("hex");
        if (previewOnly) return {batch_key:input.batch_key,preview,items};
        check(input.preview===preview,409,"负责人、项目或需求已变化，请重新预览");
      }
      for (const [id, revision] of revisions) {
        db.prepare(
          "INSERT INTO requirement_versions(requirement,version,spec,author) VALUES(?,?,?,?)",
        ).run(id, revision.version, JSON.stringify(revision.spec), me.id);
        db.prepare("UPDATE requirements SET current=? WHERE id=?").run(revision.version, id);
      }
      const tasks = plans.map((p, i) =>
        publish(p.merged, undefined, p.requirement, {
          key: input.batch_key,
          index: i + 1,
        }),
      );
      const produced = tasks.map((t) => ({
        id: t.id,
        assignee: t.spec.assignee,
        projectId: t.spec.projectId,
        ...(t.spec.requirement
          ? {
              requirement: t.spec.requirement,
              requirementVersion: t.spec.requirementVersion,
            }
          : {}),
      }));
      db.prepare(
        "INSERT INTO batches(org,batch_key,tasks,request) VALUES(?,?,?,?)",
      ).run(me.org, input.batch_key, JSON.stringify(produced), requestJson);
      return {
        ok: true,
        batch_key: input.batch_key,
        replayed: false,
        tasks: produced,
      };
    }
    // 通知队列（XT-304）：发送端与查询。send 仅 TL，批量投递本组织
    // pending/failed 行：发送前重查 membership（已移除或非 active 的收件人
    // 一律跳过，不投任何内容），按 (event_kind, recipient, channel) 去重——
    // 同键已有 sent 记录不重复投；投递经 lib/notify.ts 渠道适配器（inbox
    // 恒成功不联网；webhook 在本请求内同步投递，单条上限 5 秒；其余渠道
    // 视为未接入返回模拟失败），失败只置 failed + last_error，不影响已派
    // 任务，failed 行随下次 send 重试（attempts+1）；查询按组织隔离
    if (path[0] === "notifications") {
      // 模拟收件箱：成员查看本人已送达通知的摘要，供联调断言送达状态
      if (method === "GET" && path.length === 2 && path[1] === "inbox")
        return (
          db
            .prepare(
              "SELECT id,task,event_kind,channel,payload,sent_at FROM notifications WHERE org=? AND recipient=? AND status='sent' ORDER BY id DESC",
            )
            .all(me.org, me.id) as {
            id: number;
            task: number | null;
            event_kind: string;
            channel: string;
            payload: string;
            sent_at: string | null;
          }[]
        ).map((row) => ({ ...row, payload: JSON.parse(row.payload) }));
      check(me.roles.includes("tl"), 403, "仅 TL 可管理通知");
      if (method === "GET" && path.length === 1)
        return (
          db
            .prepare(
              "SELECT id,task,event_kind,recipient,channel,payload,status,attempts,last_error,created,sent_at FROM notifications WHERE org=? ORDER BY id DESC LIMIT 500",
            )
            .all(me.org) as Notification[]
        ).map((row) => ({ ...row, payload: JSON.parse(row.payload) }));
      check(
        method === "POST" && path.length === 2 && path[1] === "send",
        404,
        "接口不存在",
      );
      const input = notifySend.parse(body ?? {});
      const rows = (
        input.channel
          ? db
              .prepare(
                "SELECT * FROM notifications WHERE org=? AND channel=? AND status IN ('pending','failed') ORDER BY id",
              )
              .all(me.org, input.channel)
          : db
              .prepare(
                "SELECT * FROM notifications WHERE org=? AND status IN ('pending','failed') ORDER BY id",
              )
              .all(me.org)
      ) as Notification[];
      const summary = { total: rows.length, sent: 0, skipped: 0, failed: 0 };
      for (const row of rows) {
        // 发送前重查成员状态：已移除或非 active 的收件人不再接收任何内容
        const ms = membership(db, row.recipient, me.org);
        if (!ms || ms.status !== "active") {
          db.prepare(
            "UPDATE notifications SET status='skipped', last_error=? WHERE id=?",
          ).run("收件人已移出组织或非 active，跳过投递", row.id);
          summary.skipped += 1;
          continue;
        }
        // 去重：同一任务的同一事件、同收件人、同渠道已有送达记录时不重复投递
        // （重试只重投同一行，这里兜底重复落行）；不同任务的派发各自送达。
        // 不挂任务的事件（如日报）按 payload 摘要去重，日报 payload 含幂等键
        const dupSql =
          "SELECT id FROM notifications WHERE org=? AND event_kind=? AND recipient=? AND channel=? AND status='sent' AND id<>?";
        const dup = row.task
          ? db
              .prepare(dupSql + " AND task=?")
              .get(me.org, row.event_kind, row.recipient, row.channel, row.id, row.task)
          : db
              .prepare(dupSql + " AND task IS NULL AND payload=?")
              .get(
                me.org,
                row.event_kind,
                row.recipient,
                row.channel,
                row.id,
                row.payload,
              );
        if (dup) {
          db.prepare(
            "UPDATE notifications SET status='skipped', last_error=? WHERE id=?",
          ).run("同一任务同一事件同收件人同渠道已送达，去重跳过", row.id);
          summary.skipped += 1;
          continue;
        }
        // email 渠道按成员真实邮箱动态分发：先查该成员的 email，查不到就跳过，
        // 不把任务通知误投到固定回退地址（宁可留待成员补邮箱，也不发错人）。
        // attempts 只在真正尝试投递时递增，无邮箱的跳过不污染重试计数
        let memberEmail: string | null = null;
        if (row.channel === "email") {
          const emailRow = db
            .prepare("SELECT email FROM members WHERE id=?")
            .get(row.recipient) as { email: string | null } | undefined;
          memberEmail = emailRow?.email?.trim() || null;
          if (!memberEmail) {
            db.prepare(
              "UPDATE notifications SET status='skipped', last_error=? WHERE id=?",
            ).run("收件人成员无邮箱，跳过投递（补全邮箱后重试）", row.id);
            summary.skipped += 1;
            continue;
          }
        }
        let resolvedAddress: string | null = null;
        let resolvedScope: "member" | "org" | "env" | null = null;
        if (getChannelPlugin(row.channel)) {
          const r = resolvePluginAddress(db, me.org, row.recipient, row.channel);
          resolvedAddress = r.address;
          resolvedScope = r.scope;
        }
        db.prepare("UPDATE notifications SET attempts=attempts+1 WHERE id=?").run(
          row.id,
        );
        const result = deliver({
          org: me.org,
          recipient: row.recipient,
          channel: row.channel,
          payload: JSON.parse(row.payload),
          event_kind: row.event_kind,
          email: memberEmail,
          address: resolvedAddress,
          addressScope: resolvedScope,
        });
        if (result.error)
          db.prepare(
            "UPDATE notifications SET status='failed', last_error=? WHERE id=?",
          ).run(result.error, row.id);
        else
          db.prepare(
            "UPDATE notifications SET status='sent', sent_at=CURRENT_TIMESTAMP, last_error=NULL WHERE id=?",
          ).run(row.id);
        summary[result.error ? "failed" : "sent"] += 1;
      }
      return { ok: true, ...summary };
    }
    // TL 日报（XT-305）：仅 TL，按组织时区自然日汇总昨日（或指定日期）的
    // 状态变化、阻塞、临期、延期、未更新与待审事项，接收人维度按任务快照
    // 负责人标注。报告为纯数据实时计算，服务端不缓存；send=true 时经既有
    // notifications 通道落一条 pending 发送记录（幂等键
    // report:{org}:{date}:{recipient}，重复执行不重复落行），发送仍由
    // /notifications/send 独立投递。可见范围与任务列表一致：teamMode 按
    // task_orgs 限定本组织，演示模式保持全量可见，跨组织数据一律不出现；
    // 「未更新」沿用 XT-204 定义（最近一条进度早于 progressStaleDays 天），
    // 无任何进度记录的任务如实标注「无记录」，不推测阻塞或预期日期。
    // 历史日报不包含未发生数据（验收修复）：任务存在性以最早
    // assign/batch_assign 事件 at <= to 为准（报告日之后才派发的任务整体
    // 排除）；最新进度取 created <= to 的最后一条；待审只统计 created <= to
    // 的 pending；临期/延期/未更新阈值均以报告日为比较基准
    if (path[0] === "reports") {
      check(
        method === "POST" && path.length === 2 && path[1] === "daily",
        404,
        "接口不存在",
      );
      check(me.roles.includes("tl"), 403, "仅 TL 可生成日报");
      const input = reportInput.parse(body ?? {});
      const tz = input.tz_offset ?? reportTzDefault;
      const date = input.date ?? zonedDay(Date.now() - 86400000, tz);
      const [from, to] = dayWindow(date, tz);
      const scopeArgs = me.teamMode ? [me.org] : [];
      const taskRows = db
        .prepare(
          me.teamMode
            ? "SELECT t.* FROM tasks t JOIN task_orgs g ON g.task=t.id WHERE g.org=? ORDER BY t.id"
            : "SELECT * FROM tasks ORDER BY id",
        )
        .all(...scopeArgs) as Task[];
      // 任务存在性：最早 assign/batch_assign 事件 at <= to 才视为报告日已存在；
      // 报告日之后才派发的任务整体排除（无派发事件的旧数据照常纳入）
      const assignAt = new Map(
        (
          db
            .prepare(
              me.teamMode
                ? "SELECT e.task AS task, MIN(e.at) AS at FROM events e JOIN task_orgs g ON g.task=e.task AND g.org=? WHERE e.kind IN ('assign','batch_assign') GROUP BY e.task"
                : "SELECT task, MIN(at) AS at FROM events WHERE kind IN ('assign','batch_assign') GROUP BY task",
            )
            .all(...scopeArgs) as { task: number; at: string }[]
        ).map((r) => [r.task, r.at]),
      );
      const existed = taskRows.filter((t) => {
        const at = assignAt.get(t.id);
        return at === undefined || at <= to;
      });
      const taskById = new Map(existed.map((t) => [t.id, t]));
      // 历史日报按报告日重建状态（验收修复）：逾期/临期/未更新反映的是报告日
      // 当时的状态，而非当前状态。用 assign/claim/submit/pass/fail/reject/accept
      // 事件在 to 之前的最末一条推断当时状态；无任何状态事件的旧数据回落到当前
      // 状态（历史数据不完整时保持既有行为）。状态机与 allowed 表一致：
      // claim→开发中、submit→验收中、fail/reject→开发中、accept→已完成
      const eventStatus = new Map(
        (
          db
            .prepare(
              me.teamMode
                ? "SELECT e.task AS task, e.kind AS kind, e.at AS at FROM events e JOIN task_orgs g ON g.task=e.task AND g.org=? WHERE e.at<? AND e.kind IN ('assign','batch_assign','claim','submit','pass','fail','reject','accept','withdraw','archive') ORDER BY e.at, e.id"
                : "SELECT task, kind, at FROM events WHERE at<? AND kind IN ('assign','batch_assign','claim','submit','pass','fail','reject','accept','withdraw','archive') ORDER BY at, id",
            )
            .all(...scopeArgs, to) as { task: number; kind: string; at: string }[]
        ).reduce((m, e) => {
          m.set(e.task, e.kind);
          return m;
        }, new Map<number, string>()),
      );
      const statusAt = (t: Task) => {
        const last = eventStatus.get(t.id);
        switch (last) {
          case "assign":
          case "batch_assign":
            return 0;
          case "claim":
          case "fail":
          case "reject":
            return 1;
          case "submit":
          case "pass":
            return 2;
          case "withdraw":
          case "archive":
            return WITHDRAWN;
          case "accept":
            return 3;
          default:
            return t.status;
        }
      };
      const open = existed.filter((t) => statusAt(t) < 3);
      const isToday = date === zonedDay(Date.now(), tz);
      const specs = new Map(
        existed.map((t) => [t.id, (isToday ? currentSpec(t) : JSON.parse(t.spec)) as Record<string, unknown>]),
      );
      const brief = (t: Task) => ({
        task: t.id,
        title: (specs.get(t.id)?.title as string | undefined) ?? null,
        assignee: (specs.get(t.id)?.assignee as string | undefined) ?? null,
      });
      // 状态变化：events 按 UTC 窗口与任务归属过滤，kind 分类计数与明细，
      // 每条明细附接收人（任务快照负责人）
      const evRows = (
        db
          .prepare(
            me.teamMode
              ? "SELECT e.task,e.actor,e.kind,e.detail,e.at FROM events e JOIN task_orgs g ON g.task=e.task AND g.org=? WHERE e.at>=? AND e.at<? ORDER BY e.id"
              : "SELECT e.task,e.actor,e.kind,e.detail,e.at FROM events e WHERE e.at>=? AND e.at<? ORDER BY e.id",
          )
          .all(...scopeArgs, from, to) as {
          task: number;
          actor: string;
          kind: string;
          detail: string;
          at: string;
        }[]
      ).map((e) => ({
        ...e,
        detail: JSON.parse(String(e.detail)) as Record<string, unknown>,
        recipient: (specs.get(e.task)?.assignee as string | undefined) ?? null,
      }));
      const kindCounts = new Map<string, number>();
      const byRecipient = new Map<string, number>();
      for (const e of evRows) {
        kindCounts.set(e.kind, (kindCounts.get(e.kind) ?? 0) + 1);
        if (e.recipient)
          byRecipient.set(e.recipient, (byRecipient.get(e.recipient) ?? 0) + 1);
      }
      // 阻塞：最新一条进度 blocked 非空的任务；进度按报告窗口截断
      // （取 created <= to 的最后一条，报告日之后的进度不参与），
      // 解除阻塞（最新条为空）不出现，历史阻塞记录保留不动
      // 阻塞：按报告窗口截断（created <= to），以 resolveActiveBlocked 还原截至报告日结束时的开放阻塞：
      // 仅同步其它进度（blocked_mode='keep'）不清除阻塞，显式解除（'clear'）或旧库空值（NULL）才清除，已归档/完成不纳入。
      const latestProgress = new Map<number, ProgressReport>();
      const reportsByTask = new Map<number, ProgressReport[]>();
      for (const p of db
        .prepare("SELECT * FROM progress_reports ORDER BY id")
        .all() as ProgressReport[]) {
        if (p.created <= to && taskById.has(p.task)) {
          latestProgress.set(p.task, p);
          const arr = reportsByTask.get(p.task) ?? [];
          arr.push(p);
          reportsByTask.set(p.task, arr);
        }
      }
      const openIds = new Set(open.map((t) => t.id));
      const blocked = [...reportsByTask.entries()]
        .filter(([tid]) => openIds.has(tid))
        .map(([tid, list]) => ({ tid, active: resolveActiveBlocked(list) }))
        .filter((x) => x.active !== null)
        .map(({ tid, active }) => ({
          ...brief(taskById.get(tid)!),
          blocked: active!.blocked,
          eta: active!.eta,
          note: active!.note,
          reporter: active!.reporter,
          created: active!.created,
        }));
      // 临期与延期：按报告日（组织时区）与 spec.due 的日历日差计；
      // 未完成（报告日状态<3）的任务才纳入，无 due 的任务跳过不推测
      const dayDiff = (due: string) =>
        Math.round(
          (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) /
            86400000,
        );
      const overdue: Record<string, unknown>[] = [];
      const dueSoon: Record<string, unknown>[] = [];
      for (const t of open) {
        const due = specs.get(t.id)?.due;
        if (typeof due !== "string") continue;
        const diff = dayDiff(due);
        if (diff < 0) overdue.push({ ...brief(t), due, days_overdue: -diff });
        else if (diff <= 1) dueSoon.push({ ...brief(t), due, due_in: diff });
      }
      // 未更新：无任何进度记录标注「无记录」，最近一条早于报告日前
      // progressStaleDays 天（组织时区日历日）标注「已过期」
      const staleCutoff = addDays(date, -progressStaleDays);
      const stale: Record<string, unknown>[] = [];
      for (const t of open) {
        const latest = latestProgress.get(t.id);
        if (!latest) {
          stale.push({ ...brief(t), progress_state: "无记录", latest_progress: null });
          continue;
        }
        const day = zonedDay(
          Date.parse(latest.created.replace(" ", "T") + "Z"),
          tz,
        );
        if (day < staleCutoff)
          stale.push({
            ...brief(t),
            progress_state: "已过期",
            latest_progress: {
              reporter: latest.reporter,
              created: latest.created,
              note: latest.note,
              blocked: latest.blocked,
            },
          });
      }
      // 待审：待初审与待验收的提交、待审批工期申请、待评审方案；
      // 按报告窗口截断，只统计 created <= to 的 pending（验收修复），
      // 提交类另按任务存在性过滤
      const pendingSubs = (
        db
          .prepare(
            "SELECT id,task,round,actor,status,created FROM submissions WHERE status IN ('submitted','passed') AND created <= ? ORDER BY id",
          )
          .all(to) as {
          id: number;
          task: number;
          round: number;
          actor: string;
          status: string;
          created: string;
        }[]
      ).filter((s) => taskById.has(s.task));
      const pendingSchedules = db
        .prepare(
          "SELECT id,task,actor,reason,created FROM schedule_requests WHERE org=? AND status='pending' AND created <= ? ORDER BY id",
        )
        .all(me.org, to) as {
        id: number;
        task: number;
        actor: string;
        reason: string;
        created: string;
      }[];
      const pendingDesigns = db
        .prepare(
          "SELECT id,task,author,created FROM design_reviews WHERE org=? AND status='pending' AND created <= ? ORDER BY id",
        )
        .all(me.org, to) as {
        id: number;
        task: number;
        author: string;
        created: string;
      }[];
      const pendingTransfers = db
        .prepare(
          "SELECT id,task,requester,from_assignee,to_assignee,reason,created FROM transfer_requests WHERE org=? AND status='pending' AND created <= ? ORDER BY id",
        )
        .all(me.org, to) as {
        id: number;
        task: number;
        requester: string;
        from_assignee: string;
        to_assignee: string;
        reason: string;
        created: string;
      }[];
      // 可选发送：经既有 notifications 通道落一条 pending，按
      // report:{org}:{date}:{recipient} 幂等去重，重复执行不重复落行
      let delivery: Record<string, unknown> | null = null;
      if (input.send) {
        const recipient = input.recipient ?? me.id;
        check(
          recipient === me.id || me.users.some((u) => u.id === recipient),
          400,
          "接收人须为本组织有效成员",
        );
        const key = `report:${me.org}:${date}:${recipient}`;
        const dup = (
          db
            .prepare(
              "SELECT payload FROM notifications WHERE org=? AND event_kind='daily_report' AND recipient=?",
            )
            .all(me.org, recipient) as { payload: string }[]
        ).some((r) => {
          try {
            return (
              (JSON.parse(r.payload) as { report_key?: string }).report_key ===
              key
            );
          } catch {
            return false;
          }
        });
        if (dup)
          delivery = {
            requested: true,
            queued: false,
            deduped: true,
            recipient,
            report_key: key,
          };
        else {
          db.prepare(
            "INSERT INTO notifications(org,task,event_kind,recipient,channel,payload) VALUES(?,?,?,?,?,?)",
          ).run(
            me.org,
            null,
            "daily_report",
            recipient,
            defaultChannel(),
            JSON.stringify({
              report_key: key,
              kind: "daily_report",
              date,
              org: me.org,
              summary: {
                status_changes: evRows.length,
                blocked: blocked.length,
                due_soon: dueSoon.length,
                overdue: overdue.length,
                stale: stale.length,
                pending:
                  pendingSubs.length +
                  pendingSchedules.length +
                  pendingDesigns.length +
                  pendingTransfers.length,
              },
            }),
          );
          delivery = {
            requested: true,
            queued: true,
            deduped: false,
            recipient,
            report_key: key,
          };
        }
      }
      return {
        org: me.org,
        date,
        tz_offset: tz,
        window: { from, to },
        generated_at: new Date().toISOString(),
        status_changes: {
          total: evRows.length,
          by_kind: [...kindCounts].map(([kind, count]) => ({ kind, count })),
          by_recipient: [...byRecipient].map(([recipient, count]) => ({
            recipient,
            count,
          })),
          items: evRows,
        },
        blocked,
        due_soon: dueSoon,
        overdue,
        stale,
        pending: {
          counts: {
            submissions: pendingSubs.length,
            schedule_requests: pendingSchedules.length,
            design_reviews: pendingDesigns.length,
            transfer_requests: pendingTransfers.length,
          },
          submissions: pendingSubs,
          schedule_requests: pendingSchedules,
          design_reviews: pendingDesigns,
          transfer_requests: pendingTransfers,
        },
        ...(delivery ? { delivery } : {}),
      };
    }
    if (path[0] === "templates") {
      check(me.roles.includes("tl"), 403, "仅 TL 可管理组织模板");
      if (method === "GET" && path.length === 1)
        return db
          .prepare(
            "SELECT id,name,created FROM org_templates WHERE org=? ORDER BY id DESC",
          )
          .all(me.org);
      if (method === "GET" && path.length === 2) {
        const tpl = db
          .prepare("SELECT * FROM org_templates WHERE id=? AND org=?")
          .get(path[1], me.org) as OrgTemplate | undefined;
        check(tpl, 404, "模板不存在");
        return {
          id: tpl.id,
          name: tpl.name,
          spec: JSON.parse(tpl.spec),
          created: tpl.created,
        };
      }
      if (method === "POST" && path.length === 1) {
        const input = templateCreate.parse(body);
        const id = randomBytes(8).toString("hex");
        const spec: Record<string, unknown> = { ...input };
        delete spec.name;
        db.prepare(
          "INSERT INTO org_templates(id,org,name,spec,author) VALUES(?,?,?,?,?)",
        ).run(id, me.org, input.name, JSON.stringify(spec), me.id);
        return { ok: true, id, name: input.name };
      }
      check(false, 404, "接口不存在");
    }
    if (path[0] === "attachments") {
      // 下载前每次重新校验访问权：仅 TL 及被派发到该需求的成员可见
      check(method === "GET" && path.length === 2, 404, "接口不存在");
      const id = path[1];
      check(/^[0-9a-f]{32}$/.test(id), 404, "附件不存在");
      const att = db
        .prepare("SELECT * FROM attachments WHERE id=?")
        .get(id) as Attachment | undefined;
      check(att && att.org === me.org && reqRow(att.requirement), 404, "附件不存在");
      check(
        me.roles.includes("tl") || refsMe(att.requirement),
        403,
        "无权下载此附件",
      );
      const bytes = readFileSync(join(attDir(att.org), id));
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename="${encodeURIComponent(att.name)}"`,
          "cache-control": "no-store",
        },
      });
    }
    if (method === "POST" && path.length === 1) return publish(body);
    const id = Number(path[1]);
    check(Number.isSafeInteger(id) && id > 0, 404, "编号错误");
    const row = get(id);
    check(row && visible(row), 404, "任务不存在或不可见");
    if (method === "GET" && path.length === 2) return view(row);
    check(row.status !== WITHDRAWN, 409, "任务已撤回");
    check(!row.archived_at, 409, "任务已归档，记录仅供只读核查");
    if (path[0] === "tasks" && path[2] === "dependencies" && path.length===3 && method==="POST") {
      check(me.roles.includes("tl"),403,"仅 TL 可设置依赖");
      const input = z.object({version:z.number().int(), upstream:z.number().int().positive()}).strict().parse(body);
      const upstream = get(input.upstream);
      check(upstream && mine(upstream) && !upstream.archived_at && upstream.status!==WITHDRAWN,404,"前置任务不可用");
      check(row.version===input.version && row.status<3,409,"任务已更新或结束");
      if (linkDependency(db,id,input.upstream,me.id)) {
        db.prepare("UPDATE tasks SET version=version+1 WHERE id=?").run(id);
        event(id, "dependency", { coordinator: me.id });
      }
      return view(get(id)!);
    }
    if (path[0] === "tasks" && path[2] === "withdraw" && path.length === 3 && method === "POST") {
      const input = action.pick({ version: true, note: true }).parse(body);
      const assigned = db.prepare(
        "SELECT actor FROM events WHERE task=? AND kind IN ('assign','batch_assign') ORDER BY id LIMIT 1",
      ).get(id) as { actor: string } | undefined;
      check(me.roles.includes("tl") && assigned?.actor === me.id, 403, "仅原派发 TL 可撤回任务");
      check(row.version === input.version, 409, "任务已更新，请重新读取");
      check(row.status === 0, 409, "只能撤回尚未领取的待办任务");
      // 与领取共享 BEGIN IMMEDIATE 事务，状态、历史和待处理副作用一起提交。
      db.prepare("UPDATE tasks SET status=?, version=version+1 WHERE id=?").run(WITHDRAWN, id);
      db.prepare(
        "UPDATE schedule_requests SET status='cancelled' WHERE task=? AND org=? AND status='pending'",
      ).run(id, me.org);
      db.prepare(
        "UPDATE transfer_requests SET status='cancelled' WHERE task=? AND org=? AND status='pending'",
      ).run(id, me.org);
      db.prepare(
        "UPDATE notifications SET status='skipped', last_error='任务已撤回' WHERE org=? AND task=? AND event_kind='assign' AND status IN ('pending','failed')",
      ).run(me.org, id);
      event(id, "withdraw", { note: input.note });
      return view(get(id)!);
    }
    // 任务移动项目（XT-408）：TL 或管理员把未完成任务移到另一已存在项目，直接生效。
    // - POST /{id}/move：{version, project, reason?}，project 为目标项目 ID 或名称，不自动新建；
    // - 仅改写 spec.project/projectId 并 version+1，不改负责人与排期，关联需求仍属原项目；
    // - 记录 move_project 事件，通知原项目与新项目负责人（排除操作者本人）。
    if (path[2] === "move" && path.length === 3) {
      check(method === "POST", 404, "操作不存在");
      check(
        me.roles.includes("tl") || me.roles.includes("admin"),
        403,
        "仅 TL 或管理员可移动任务所属项目",
      );
      const input = moveProject.parse(body);
      const spec = JSON.parse(row.spec) as {
        project?: string;
        projectId?: string;
        title?: string;
      };
      check(row.version === input.version, 409, "任务已更新，请重新读取");
      check(row.status < 3, 409, "已完成任务不可移动项目");
      const target = projectRow(input.project);
      check(target, 404, "目标项目不存在");
      const current = projectsOf().find(
        (p) =>
          p.id === spec.projectId ||
          p.id === spec.project ||
          p.name === spec.project,
      );
      check(current?.id !== target.id, 400, "任务已属于该项目，无需移动");
      const fromProject = current?.id ?? spec.project ?? null;
      db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?").run(
        JSON.stringify({ ...spec, project: target.name, projectId: target.id }),
        id,
      );
      event(id, "move_project", {
        from_project: fromProject,
        to_project: target.id,
        reason: input.reason,
      });
      const payload = {
        task: id,
        title: spec.title ?? null,
        from_project: fromProject,
        to_project: target.id,
        to_project_name: target.name,
        actor: me.id,
        reason: input.reason,
      };
      for (const owner of new Set([current?.owner, target.owner])) {
        const ownerId = owner == null ? "" : String(owner);
        if (ownerId && ownerId !== me.id)
          notify(id, "move_project", ownerId, payload);
      }
      return view(get(id)!);
    }
    // 任务转接（交接）：换开发执行人（与项目默认负责人相互独立）。
    // - TL 或管理员发起 POST /{id}/transfer：无需审批直接生效，通知原开发与新开发；
    // - 开发者（当前任务执行人）发起 POST /{id}/transfer：创建待审批申请并通知 TL；
    // - TL 或管理员审批 /{id}/transfer/approve 或 /{id}/transfer/reject；
    // - 申请人撤回 /{id}/transfer/cancel。
    if (path[2] === "transfer") {
      check(method === "POST", 404, "操作不存在");
      const spec = JSON.parse(row.spec) as {
        assignee?: string;
        title?: string;
        project?: string;
      };
      if (path.length === 3) {
        const input = transferApply.parse(body);
        check(row.version === input.version, 409, "任务已更新，请重新读取");
        check(row.status < 3, 409, "已完成任务不可转接");
        const isManager =
          me.roles.includes("tl") || me.roles.includes("admin");
        const isCurrentAssignee = spec.assignee === me.id;
        check(
          isManager || isCurrentAssignee,
          403,
          "仅当前任务开发、TL 或管理员可发起转接",
        );
        check(validDev(input.to_assignee), 400, "目标开发无效或非本组织成员");
        check(
          input.to_assignee !== spec.assignee,
          400,
          "目标开发与当前执行人相同，无需转接",
        );
        const fromAssignee = spec.assignee ?? "";
        if (isManager) {
          // TL 或管理员发起：无需审批，直接生效
          db.prepare(
            "UPDATE transfer_requests SET status='cancelled', note='管理员直接转接覆盖' WHERE task=? AND status='pending'",
          ).run(id);
          db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?").run(
            JSON.stringify({ ...spec, assignee: input.to_assignee }),
            id,
          );
          const reqId = Number(
            db
              .prepare(
                "INSERT INTO transfer_requests(task,org,requester,from_assignee,to_assignee,reason,status,decided_by,decided_at) VALUES(?,?,?,?,?,?,'approved',?,CURRENT_TIMESTAMP)",
              )
              .run(
                id,
                me.org,
                me.id,
                fromAssignee,
                input.to_assignee,
                input.reason,
                me.id,
              ).lastInsertRowid,
          );
          event(id, "transfer", {
            request: reqId,
            direct: true,
            from_assignee: fromAssignee,
            to_assignee: input.to_assignee,
            reason: input.reason,
          });
          const payload = {
            task: id,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: me.id,
            from_assignee: fromAssignee,
            to_assignee: input.to_assignee,
            reason: input.reason,
          };
          if (fromAssignee && fromAssignee !== me.id)
            notify(id, "transfer", fromAssignee, payload);
          if (input.to_assignee !== me.id)
            notify(id, "transfer", input.to_assignee, payload);
          return { ...view(get(id)!), direct: true };
        }
        // 开发者发起：创建 pending 申请，待 TL/管理员审批
        check(
          !db
            .prepare(
              "SELECT id FROM transfer_requests WHERE task=? AND status='pending'",
            )
            .get(id),
          409,
          "已有待审批的转接申请，请等待审批或先撤回",
        );
        const reqId = Number(
          db
            .prepare(
              "INSERT INTO transfer_requests(task,org,requester,from_assignee,to_assignee,reason) VALUES(?,?,?,?,?,?)",
            )
            .run(
              id,
              me.org,
              me.id,
              fromAssignee,
              input.to_assignee,
              input.reason,
            ).lastInsertRowid,
        );
        event(id, "transfer_request", {
          request: reqId,
          from_assignee: fromAssignee,
          to_assignee: input.to_assignee,
          reason: input.reason,
        });
        notifyTLs(id, "transfer_request", {
          task: id,
          request: reqId,
          title: spec.title ?? null,
          project: spec.project ?? null,
          actor: me.id,
          from_assignee: fromAssignee,
          to_assignee: input.to_assignee,
          reason: input.reason,
        });
        return { ...view(get(id)!), direct: false };
      }
      check(path.length === 4, 404, "操作不存在");
      const verdict = path[3];
      check(
        ["approve", "reject", "cancel"].includes(verdict),
        404,
        "操作不存在",
      );
      const verdictInput = transferVerdict.parse(body);
      if (verdict !== "cancel") {
        check(
          typeof verdictInput.request === "number",
          400,
          "请指定要审批的转接申请编号（request），旧客户端请先升级 Skill 或在网页端操作",
        );
      }
      check(row.version === verdictInput.version, 409, "任务已更新，请重新读取");
      const latestPendingTr = db
        .prepare(
          "SELECT * FROM transfer_requests WHERE task=? AND status='pending' ORDER BY id DESC LIMIT 1",
        )
        .get(id) as TransferRequest | undefined;
      const req =
        verdictInput.request !== undefined
          ? (db
              .prepare("SELECT * FROM transfer_requests WHERE task=? AND id=?")
              .get(id, verdictInput.request) as TransferRequest | undefined)
          : latestPendingTr;
      if (verdictInput.request !== undefined) {
        check(req, 404, "转接申请记录不存在");
        if (req!.status !== "pending") {
          const hint =
            latestPendingTr && latestPendingTr.id !== req!.id
              ? `；另有待审转接申请 #${latestPendingTr.id}（目标 ${latestPendingTr.to_assignee}），请单独审阅`
              : "";
          throw new Failure(
            409,
            req!.status === "cancelled"
              ? `原转接申请 #${req!.id} 已撤回，未变更执行人${hint}`
              : `该转接申请 #${req!.id} 已处理（${req!.status}），请勿重复审批${hint}`,
          );
        }
      } else {
        check(req, 409, "没有待审批的转接申请");
      }
      if (verdict === "cancel") {
        check(req.requester === me.id, 403, "仅申请人可撤回转接申请");
        db.prepare(
          "UPDATE transfer_requests SET status='cancelled' WHERE id=?",
        ).run(req.id);
        event(id, "transfer_cancel", { request: req.id });
        return view(get(id)!);
      }
      check(
        me.roles.includes("tl") || me.roles.includes("admin"),
        403,
        "仅 TL 或管理员可审批转接申请",
      );
      if (verdict === "reject") {
        db.prepare(
          "UPDATE transfer_requests SET status='rejected', note=?, decided_by=?, decided_at=CURRENT_TIMESTAMP WHERE id=?",
        ).run(verdictInput.note ?? null, me.id, req.id);
        event(id, "transfer_reject", {
          request: req.id,
          note: verdictInput.note ?? null,
        });
        if (req.requester !== me.id)
          notify(id, "transfer_reject", req.requester, {
            task: id,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: me.id,
            to_assignee: req.to_assignee,
            note: verdictInput.note ?? null,
          });
        return view(get(id)!);
      }
      check(row.status < 3, 409, "已完成任务不可转接");
      check(validDev(req.to_assignee), 400, "目标开发已无效，无法批准转接");
      db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?").run(
        JSON.stringify({ ...spec, assignee: req.to_assignee }),
        id,
      );
      db.prepare(
        "UPDATE transfer_requests SET status='approved', note=?, decided_by=?, decided_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(verdictInput.note ?? null, me.id, req.id);
      event(id, "transfer", {
        request: req.id,
        direct: false,
        from_assignee: req.from_assignee,
        to_assignee: req.to_assignee,
        reason: req.reason,
        note: verdictInput.note ?? null,
      });
      const payload = {
        task: id,
        title: spec.title ?? null,
        project: spec.project ?? null,
        actor: me.id,
        from_assignee: req.from_assignee,
        to_assignee: req.to_assignee,
        reason: req.reason,
        note: verdictInput.note ?? null,
      };
      if (req.from_assignee && req.from_assignee !== me.id)
        notify(id, "transfer", req.from_assignee, payload);
      if (req.to_assignee !== me.id)
        notify(id, "transfer", req.to_assignee, payload);
      return view(get(id)!);
    }
    // 工期申请（XT-203）：/{id}/schedule 提交申请，/{id}/schedule/{approve|reject|cancel}
    // 审批、驳回或撤回。每个任务同时只允许一个 pending 申请（重复提交 409，
    // 显式冲突而非自动取消，撤回/驳回后可重新申请）；只有审批通过才以审批时
    // 最新 spec 为基准写回 days/due 并 version+1（事件 kind=schedule，含前后值），
    // 未审批、驳回、撤回一律保留派发时的原日期；已处理申请不能再次审批，
    // 携带旧版本号的审批请求按数据库最新状态返回 409
    if (path[2] === "schedule") {
      check(method === "POST", 404, "操作不存在");
      const spec = currentSpec(row);
      const direct = path.length === 4 && path[3] === "direct";
      if (path.length === 3 || direct) {
        const input = scheduleApply.parse(body);
        check(row.status < 2, 409, "仅待办或开发中任务可以调期");
        check(row.version === input.version, 409, "任务已更新，请重新读取");
        // TL 包含 dev 逻辑：负责人（dev 或被派发给 TL 本人）均可申请工期
        check(
          direct ? me.roles.includes("tl") :
            (me.roles.includes("dev") || me.roles.includes("tl")) && spec.assignee === me.id,
          403,
          direct ? "仅 TL 可直接调期" : "仅任务负责人可申请调整工期",
        );
        check(
          input.days !== undefined || input.due !== undefined,
          400,
          "请提供新估时或新截止日",
        );
        check(
          input.days === undefined ||
            (input.days >= 0 && input.days <= scheduleMaxDays),
          400,
          `新估时范围为 0–${scheduleMaxDays} 天`,
        );
        check(
          !db
            .prepare(
              "SELECT id FROM schedule_requests WHERE task=? AND status='pending'",
            )
            .get(id),
          409,
          "已有待审批的工期申请，请等待审批或先撤回",
        );
        const before = { days: spec.days, due: spec.due };
        const due = input.due && workDue(input.due);
        if (direct) {
          const after = { days: input.days ?? spec.days, due: due ?? spec.due };
          if (input.due) spec.requestedDue = due !== input.due ? input.due : undefined;
          db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?")
            .run(JSON.stringify({...spec,...after}), id);
          event(id, "schedule", { direct:true, reason:input.reason, before, after, reviewer:me.id });
          return view(get(id)!);
        }
        const reqId = Number(
          db
            .prepare(
              "INSERT INTO schedule_requests(task,org,actor,reason,new_days,new_due,before) VALUES(?,?,?,?,?,?,?)",
            )
            .run(
              id,
              me.org,
              me.id,
              input.reason,
              input.days ?? null,
              input.due ?? null,
              JSON.stringify(before),
            ).lastInsertRowid,
        );
        event(id, "schedule_request", {
          request: reqId,
          reason: input.reason,
          ...(input.days !== undefined ? { days: input.days } : {}),
          ...(due ? { due, requestedDue: input.due } : {}),
          before,
        });
        return view(get(id)!);
      }
      check(path.length === 4, 404, "操作不存在");
      const verdict = path[3];
      check(
        ["approve", "reject", "cancel"].includes(verdict),
        404,
        "操作不存在",
      );
      const verdictInput = scheduleVerdict.parse(body);
      if (verdict !== "cancel") {
        check(
          typeof verdictInput.request === "number",
          400,
          "请指定要审批的工期申请编号（request），旧客户端请先升级 Skill 或在网页端操作",
        );
      }
      check(row.version === verdictInput.version, 409, "任务已更新，请重新读取");
      const latestPendingSch = db
        .prepare(
          "SELECT * FROM schedule_requests WHERE task=? AND status='pending' ORDER BY id DESC LIMIT 1",
        )
        .get(id) as ScheduleRequest | undefined;
      const req =
        verdictInput.request !== undefined
          ? (db
              .prepare("SELECT * FROM schedule_requests WHERE task=? AND id=?")
              .get(id, verdictInput.request) as ScheduleRequest | undefined)
          : latestPendingSch;
      if (verdictInput.request !== undefined) {
        check(req, 404, "工期申请记录不存在");
        if (req!.status !== "pending") {
          const hint =
            latestPendingSch && latestPendingSch.id !== req!.id
              ? `；另有待审工期申请 #${latestPendingSch.id}${latestPendingSch.new_due ? `（申请截止 ${latestPendingSch.new_due}）` : ""}，需要单独审阅`
              : "";
          throw new Failure(
            409,
            req!.status === "cancelled"
              ? `原工期申请 #${req!.id} 已撤回，未修改排期${hint}`
              : `该工期申请 #${req!.id} 已处理（${req!.status}），请勿重复审批${hint}`,
          );
        }
      } else {
        check(req, 409, "没有待审批的工期申请");
      }
      if (verdict === "cancel") {
        check(req.actor === me.id, 403, "仅申请人可撤回工期申请");
        db.prepare(
          "UPDATE schedule_requests SET status='cancelled' WHERE id=?",
        ).run(req.id);
        event(id, "schedule_cancel", { request: req.id });
        return view(get(id)!);
      }
      check(me.roles.includes("tl"), 403, "仅 TL 可审批工期申请");
      if (verdict === "reject") {
        // 驳回不改任务：spec 与 version 均保持原值，仅落审批结论
        db.prepare(
          "UPDATE schedule_requests SET status='rejected', reviewer=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?",
        ).run(me.id, req.id);
        event(id, "schedule_reject", {
          request: req.id,
          note: verdictInput.note ?? null,
        });
        return view(get(id)!);
      }
      // 审批通过：after 以当前 spec 为基准（未申请字段保留原值），
      // 前后值随审批记录与事件可追溯
      const after = {
        days: req.new_days ?? spec.days,
        due: req.new_due ? workDue(req.new_due) : spec.due,
      };
      if (req.new_due) spec.requestedDue = after.due !== req.new_due ? req.new_due : undefined;
      db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?").run(
        JSON.stringify({ ...spec, ...after }),
        id,
      );
      db.prepare(
        "UPDATE schedule_requests SET status='approved', after=?, reviewer=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(JSON.stringify(after), me.id, req.id);
      event(id, "schedule", {
        request: req.id,
        reason: req.reason,
        before: JSON.parse(req.before),
        after,
        reviewer: me.id,
      });
      return view(get(id)!);
    }
    // 技术方案评审（XT-205）：/{id}/design 提交方案，/{id}/design/{approve|reject}
    // TL 审批。方案退回（reject）只改方案状态，任务保持在开发中，
    // version 与 returns 均不变（方案退回 ≠ 交付打回）；同一任务同时只允许
    // 一个 pending 方案，退回或批准后可按新版本重提
    if (path[2] === "design") {
      check(method === "POST", 404, "操作不存在");
      const spec = JSON.parse(row.spec);
      if (path.length === 3) {
        const input = designCreate.parse(body);
        check(row.version === input.version, 409, "任务已更新，请重新读取");
        check(row.status === 1, 409, "仅开发中的任务可提交技术方案");
        // TL 包含 dev 逻辑：负责人（dev 或被派发给 TL 本人）均可提交方案
        check(
          (me.roles.includes("dev") || me.roles.includes("tl")) &&
            spec.assignee === me.id,
          403,
          "仅任务负责人可提交技术方案",
        );
        // 方案按版本：缺省关联任务快照引用的需求版本；未关联需求的任务
        // 方案不绑定版本（组织启用 T+N 后同样需要 approved 方案才能交付）
        let requirement: number | null = null;
        let version: number | null = null;
        if (spec.requirement) {
          requirement = spec.requirement;
          version = input.requirement_version ?? spec.requirementVersion;
          check(
            version !== undefined && verRow(requirement, version),
            400,
            "需求版本不存在",
          );
        } else {
          check(
            input.requirement_version === undefined,
            400,
            "任务未关联需求版本",
          );
        }
        check(
          !db
            .prepare(
              "SELECT id FROM design_reviews WHERE task=? AND status='pending'",
            )
            .get(id),
          409,
          "已有待评审的技术方案，请等待 TL 评审",
        );
        db.prepare(
          "INSERT INTO design_reviews(task,org,requirement,version,content,attachment,author) VALUES(?,?,?,?,?,?,?)",
        ).run(
          id,
          me.org,
          requirement,
          version,
          input.content,
          input.attachment ?? null,
          me.id,
        );
        event(id, "design_submit", {
          content: input.content,
          attachment: input.attachment ?? null,
          requirement,
          version,
        });
        return view(get(id)!);
      }
      check(path.length === 4, 404, "操作不存在");
      const verdict = path[3];
      check(["approve", "reject"].includes(verdict), 404, "操作不存在");
      const verdictInput = designVerdict.parse(body);
      check(
        typeof verdictInput.request === "number",
        400,
        "请指定要评审的技术方案编号（request），旧客户端请先升级 Skill 或在网页端操作",
      );
      check(row.version === verdictInput.version, 409, "任务已更新，请重新读取");
      const latestPendingDes = db
        .prepare(
          "SELECT * FROM design_reviews WHERE task=? AND status='pending' ORDER BY id DESC LIMIT 1",
        )
        .get(id) as DesignReview | undefined;
      const design = db
        .prepare("SELECT * FROM design_reviews WHERE task=? AND id=?")
        .get(id, verdictInput.request) as DesignReview | undefined;
      check(design, 404, "技术方案记录不存在");
      if (design.status !== "pending") {
        const hint =
          latestPendingDes && latestPendingDes.id !== design.id
            ? `；另有新提交的待审方案 #${latestPendingDes.id}，请重新审阅后再决定`
            : "";
        throw new Failure(
          409,
          `该技术方案 #${design.id} 已处理（${design.status}），请勿重复评审${hint}`,
        );
      }
      check(me.roles.includes("tl"), 403, "仅 TL 可评审技术方案");
      check(design.author !== me.id, 403, "不能评审本人提交的技术方案");
      db.prepare(
        "UPDATE design_reviews SET status=?, note=?, reviewer=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(verdict === "approve" ? "approved" : "rejected", verdictInput.note ?? null, me.id, design.id);
      event(id, verdict === "approve" ? "design_approve" : "design_reject", {
        design: design.id,
        version: design.version,
        note: verdictInput.note ?? null,
      });
      return view(get(id)!);
    }
    // 独立 Agent 审核建议（XT-303）：读取指定提交的 revision/tests/evidence 与
    // 任务快照验收标准，经审核适配器逐项产出 covered/unverifiable + 依据 + 缺口。
    // 审核身份独立于交付身份：交付人（提交者/任务负责人）不能调用；TL 可调用但
    // 建议不等于决定——纯数据返回，不落库、不改 submission 状态、零事件零通知
    // （通知归 XT-304），pass/fail 仍由独立审核人经既有端点人工确认。
    // 迟到结果不覆盖新轮：指定的提交不是最新一轮时 409，不产出对新轮的建议；
    // 适配器失败（含未来真实模型超时）不落任何行，明确报错可人工继续。
    if (path.length === 3 && path[2] === "review-agent") {
      check(method === "POST", 404, "操作不存在");
      check(
        me.roles.includes("tl") || me.roles.includes("review"),
        403,
        "仅 TL 或独立审核角色可获取 Agent 审核建议",
      );
      const input = reviewAgentInput.parse(body);
      const submission = db
        .prepare("SELECT * FROM submissions WHERE task=? AND id=?")
        .get(id, input.submission) as Submission | undefined;
      check(submission, 404, "提交记录不存在");
      check(
        submission.actor !== me.id,
        403,
        "审核身份须独立于交付身份，不能审核本人提交的交付",
      );
      check(
        JSON.parse(row.spec).assignee !== me.id,
        403,
        "审核身份须独立于交付身份，任务负责人不能审核本人交付的任务",
      );
      const latest = db
        .prepare(
          "SELECT id FROM submissions WHERE task=? ORDER BY round DESC, id DESC LIMIT 1",
        )
        .get(id) as { id: number };
      check(
        submission.id === latest.id,
        409,
        "此轮提交已失效，已有更新一轮，请审核最新一轮",
      );
      const spec = JSON.parse(row.spec) as { acceptance?: string };
      let result;
      try {
        result = reviewSuggestion({
          acceptance:
            typeof spec.acceptance === "string" ? spec.acceptance : undefined,
          revision: submission.revision,
          tests: submission.tests,
          evidence: submission.evidence,
        });
      } catch (error) {
        // 失败可人工继续：明确报错，本次不产生任何写入
        if (error instanceof Failure) throw error;
        console.error(error);
        throw new Failure(502, "审核建议生成失败，请人工经既有 pass/fail 端点继续审核");
      }
      return {
        task: id,
        submission: submission.id,
        round: submission.round,
        actor: submission.actor,
        status: submission.status,
        items: result.items,
        questions: result.questions,
      };
    }
    check(method === "POST" && path.length === 3, 404, "接口不存在");
    const kind = path[2];
    // 结构化进度（XT-204）：progress 拒绝 days/due/status——调整工期走 schedule
    // 接口，推进状态走 claim/submit 等动作接口，服务端显式拒绝而非静默忽略
    if (kind === "progress") {
      const raw = body as Record<string, unknown> | null;
      check(
        raw !== null &&
          typeof raw === "object" &&
          !["days", "due", "status"].some((k) => Object.hasOwn(raw, k)),
        400,
        "进度上报不支持 days/due/status：调整工期请走 schedule 接口，推进状态请走对应动作接口",
      );
    }
    const data = (kind === "progress" ? progressAction : action).parse(body);
    check(row.version === data.version, 409, "任务已更新，请重新读取");
    if (kind === "progress") {
      const p = data as ProgressInput;
      const rawObj = body as Record<string, unknown>;
      check(
        !(p.unblock && typeof p.blocked === "string" && p.blocked.length > 0),
        400,
        "不能同时设置阻塞原因与解除阻塞",
      );
      check(
        ["note", "done", "next", "eta", "risk"].some(
          (k) => p[k as keyof ProgressInput] !== undefined,
        ) ||
          Object.hasOwn(rawObj, "blocked") ||
          p.unblock === true,
        400,
        "请提供进度内容：note 或已完成/下一步/阻塞/解除阻塞/预期日期/风险至少一项",
      );
    }
    // 开发动作（claim/progress/submit）由任务负责人执行：TL 与 dev 是包含关系，
    // TL 也能领任务、报进度、提交交付，故 role 校验放宽为「dev 或 tl」。
    // 初审通过/打回（pass/fail）由独立审核角色与 TL 共同承担：TL 是当前最终把关人，
    // 拥有全部任务权限；独立审核角色保留初审职责（产品承诺「初审独立于 TL」不撤销）。
    // 两者都不能对自己交付的任务做初审，独立性校验见下方 assignee 判断
    const allowed: Record<string, [string | string[], number, number]> = {
      // 开发动作：负责人可执行。TL 与 dev 是包含关系（TL 也能领任务/开发），
      // 故角色放宽为 dev 或 tl；归属约束见下方 assignee 校验
      claim: [["dev", "tl"], 0, 1],
      progress: [["dev", "tl"], 1, 1],
      submit: [["dev", "tl"], 1, 2],
      pass: [["review", "tl"], 2, 2],
      fail: [["review", "tl"], 2, 1],
      reject: ["tl", 2, 1],
      accept: ["tl", 2, 3],
    };
    check(Object.hasOwn(allowed, kind), 404, "操作不存在");
    // 结构为 [role, from, to]；role 是单角色字符串或角色数组（多角色任一即可）
    const [role, from, to] = allowed[kind];
    const roleSpec = Array.isArray(role) ? role : [role];
    // 权限判定只在服务端：客户端（含 Skill）只需发起操作，不得自行推断谁有权
    const permitted = roleSpec.some((r) => me.roles.includes(r));
    check(permitted, 403, "无权执行此操作");
    // A03：任何开发动作（claim/progress/submit）一律严格校验本人归属——
    // 即使兼任 TL+dev 或 admin+dev，只要 assignee 不是本人均拒绝代领、代报或代交
    if (kind === "claim" || kind === "progress" || kind === "submit")
      check(
        JSON.parse(row.spec).assignee === me.id,
        403,
        me.roles.includes("tl") && !me.roles.includes("dev")
          ? "TL 只能操作派发给自己本人的任务"
          : "仅任务负责人本人可执行此操作",
      );
    // 交付人不能对本人交付的任务做独立审核或最终验收，即使兼任审核或 TL
    if (kind !== "claim" && kind !== "progress" && kind !== "submit")
      check(
        JSON.parse(row.spec).assignee !== me.id,
        403,
        "不能审核或验收本人交付的任务",
      );
    check(row.status === from, 409, "当前状态不允许此操作");
    // 结构化进度（XT-204 + XT-402 S06）：逐条追加进度记录，不改任务 spec 与主状态；
    // 区分显式设置阻塞（set）、显式解除阻塞（clear）与未提及阻塞（keep）
    if (kind === "progress") {
      const p = data as ProgressInput;
      const rawObj = body as Record<string, unknown>;
      const hasBlockedProp = Object.hasOwn(rawObj, "blocked");
      let blockedVal: string | null = null;
      let blockedMode: "set" | "clear" | "keep" = "keep";
      if (p.unblock === true) {
        blockedVal = null;
        blockedMode = "clear";
      } else if (hasBlockedProp) {
        if (p.blocked === null || p.blocked === "") {
          blockedVal = null;
          blockedMode = "clear";
        } else {
          blockedVal = p.blocked ?? null;
          blockedMode = blockedVal ? "set" : "clear";
        }
      }
      if (p.submission !== undefined)
        check(
          db
            .prepare("SELECT id FROM submissions WHERE task=? AND id=?")
            .get(id, p.submission),
          400,
          "提交记录不存在",
        );
      db.prepare(
        "INSERT INTO progress_reports(task,submission,reporter,note,done,next,blocked,blocked_mode,eta,risk) VALUES(?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        p.submission ?? null,
        me.id,
        p.note ?? null,
        p.done ?? null,
        p.next ?? null,
        blockedVal,
        blockedMode,
        p.eta ?? null,
        p.risk ?? null,
      );
    }
    let target: Submission | undefined;
    let subId: number | undefined;
    let subRound: number | undefined;
    if (kind === "submit") {
      check(data.revision && data.tests, 400, "必须提供交付版本与测试结果");
      // 技术方案评审（XT-205）：组织启用 T+N 规则（design_review_days=N>0）时，
      // 任务工期 T 达到门槛（T 即任务快照的预计工期 spec.days，>= N 即拦截，
      // PRD「状态与估时」：T+2 建议要求方案，T+3 要求提交方案、架构图并完成评审）
      // 的任务提交交付前必须有与任务快照需求版本一致的 approved 方案（缺图或
      // 未通过、版本过期均不能提交）；工期未填写按保守拦截；N=0 时不拦截
      const setting = db
        .prepare("SELECT design_review_days FROM org_settings WHERE org=?")
        .get(me.org) as { design_review_days: number } | undefined;
      const reviewDays = setting?.design_review_days ?? 0;
      if (reviewDays > 0) {
        const spec = JSON.parse(row.spec) as {
          days?: number;
          requirement?: number;
          requirementVersion?: number;
        };
        if (spec.days === undefined || spec.days >= reviewDays) {
          const design = db
            .prepare(
              "SELECT id FROM design_reviews WHERE task=? AND status='approved' AND requirement IS ? AND version IS ?",
            )
            .get(id, spec.requirement ?? null, spec.requirementVersion ?? null);
          check(
            design,
            400,
            spec.days === undefined
              ? `已启用 T+${reviewDays} 方案评审：任务工期未填写，按方案评审门槛保守要求，请先提交技术方案并通过 TL 评审后再交付`
              : `已启用 T+${reviewDays} 方案评审：任务工期 ${spec.days} 天达到 T+${reviewDays} 门槛，请先提交技术方案并通过 TL 评审后再交付`,
          );
        }
      }
      // 新一轮提交：旧轮（含已过初审未验收的）一律标记失效，重提后必须重新初审
      subRound =
        (
          db
            .prepare("SELECT MAX(round) AS round FROM submissions WHERE task=?")
            .get(id) as { round: number | null }
        ).round ?? 0;
      subRound += 1;
      db.prepare(
        "UPDATE submissions SET status='superseded' WHERE task=? AND status IN ('submitted','passed')",
      ).run(id);
      subId = Number(
        db
          .prepare(
            "INSERT INTO submissions(task,round,actor,revision,tests,evidence) VALUES(?,?,?,?,?,?)",
          )
          .run(
            id,
            subRound,
            me.id,
            data.revision,
            data.tests,
            data.evidence ?? null,
          ).lastInsertRowid,
      );
    } else if (kind !== "claim" && kind !== "progress") {
      // 初审与最终验收绑定具体提交（XT-206）：显式指定 submission 或缺省取最新一轮；
      // 旧任务无提交记录时保持原有行为，不做绑定
      const latest = db
        .prepare(
          "SELECT * FROM submissions WHERE task=? ORDER BY round DESC, id DESC LIMIT 1",
        )
        .get(id) as Submission | undefined;
      target = data.submission
        ? (db
            .prepare("SELECT * FROM submissions WHERE task=? AND id=?")
            .get(id, data.submission) as Submission | undefined)
        : latest;
      if (target || latest) {
        check(target, 404, "提交记录不存在");
        check(
          target!.id === latest!.id,
          409,
          "此轮提交已失效，请审核最新一轮",
        );
        check(
          target!.status === "submitted" || target!.status === "passed",
          409,
          "该次提交已处理或已失效",
        );
        if (kind === "pass" || kind === "fail")
          check(
            target!.status === "submitted",
            409,
            "该次提交已处理或已失效",
          );
        if (kind === "accept")
          check(target!.status === "passed", 409, "等待独立初审通过后才能验收");
        check(target!.actor !== me.id, 403, "不能审核或验收本人提交的交付");
        // 初审与最终验收可由同一人完成（TL 是当前最终把关人，允许一人走完两关）；
        // 仍保留的独立性约束只有两条：不能审本人交付、开发者不能初审（见上方角色判定）
      } else {
        target = undefined;
        // 旧任务无 submissions 行时，另按最后一条 submit 事件拦截转接后本人自审（A03）
        const lastSubEv = db
          .prepare(
            "SELECT actor FROM events WHERE task=? AND kind='submit' ORDER BY id DESC LIMIT 1",
          )
          .get(id) as { actor: string } | undefined;
        if (lastSubEv)
          check(
            lastSubEv.actor !== me.id,
            403,
            "不能审核或验收本人提交的交付",
          );
      }
    }
    if (kind === "accept") check(row.approved, 409, "等待本轮独立审核通过");
    if (kind === "pass" || kind === "fail")
      check(!row.approved, 409, "本轮已审核");
    const back = from === 2 && to === 1;
    // 终验时冻结本次实际日期，后续日历更新不能改变历史。
    if (kind === "accept")
      db.prepare("UPDATE tasks SET spec=? WHERE id=?").run(JSON.stringify(currentSpec(row)), id);
    db.prepare(
      "UPDATE tasks SET status=?, version=version+1, returns=returns+?, approved=? WHERE id=?",
    ).run(to, Number(back), Number(kind === "pass" || kind === "accept"), id);
    // 审核结论落到提交记录：同一次审核只计一次（状态机约束，重复操作 409）；
    // 旧任务无提交记录时只走原有任务状态与事件，不落提交表
    if (target && (kind === "pass" || kind === "fail"))
      db.prepare(
        "UPDATE submissions SET status=?, reviewer=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(kind === "pass" ? "passed" : "failed", me.id, target.id);
    if (target && kind === "reject")
      db.prepare("UPDATE submissions SET status='rejected' WHERE id=?").run(
        target.id,
      );
    if (target && kind === "accept")
      db.prepare(
        "UPDATE submissions SET status='accepted', acceptor=?, accepted_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(me.id, target.id);
    event(
      id,
      kind,
      kind === "submit"
        ? { ...data, submission: subId, round: subRound }
        : target
          ? { ...data, submission: target.id }
          : data,
    );
    if ("complete_requirement" in data && data.complete_requirement !== undefined) {
      check(kind==="accept" && me.roles.includes("tl"),403,"仅 TL 终验可合并确认");
      const spec = JSON.parse(row.spec);
      const requirement = spec.requirement && reqRow(spec.requirement);
      check(requirement && spec.requirementVersion===data.complete_requirement,409,"请单独核对需求版本并验收");
      signRequirement(db,requirement,mine,me.id,data.complete_requirement,
        id+":"+(row.version+1),data.note!,true);
    }
    // 状态变更通知：
    // - 打回（reject/fail）与验收通过（accept）通知任务开发；
    // - 领取（claim）、提交交付（submit）、上报阻塞（progress blocked）通知 TL
    {
      const spec = JSON.parse(row.spec) as {
        assignee?: string;
        title?: string;
        project?: string;
      };
      const note = (data as { note?: string }).note ?? null;
      if (kind === "reject" || kind === "fail") {
        notify(id, kind, spec.assignee ?? "", {
          task: id,
          title: spec.title ?? null,
          project: spec.project ?? null,
          actor: me.id,
          note,
        });
      } else if (kind === "accept") {
        if (spec.assignee && spec.assignee !== me.id)
          notify(id, "accept", spec.assignee, {
            task: id,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: me.id,
            note,
          });
      } else if (kind === "claim") {
        notifyTLs(id, "claim", {
          task: id,
          title: spec.title ?? null,
          project: spec.project ?? null,
          actor: me.id,
          note,
        });
      } else if (kind === "submit") {
        notifyTLs(id, "submit", {
          task: id,
          title: spec.title ?? null,
          project: spec.project ?? null,
          actor: me.id,
          revision: data.revision ?? null,
          tests: data.tests ?? null,
          note,
        });
      } else if (kind === "progress") {
        const blocked = (data as ProgressInput).blocked;
        if (typeof blocked === "string" && blocked.trim()) {
          notifyTLs(id, "progress_blocked", {
            task: id,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: me.id,
            blocked: blocked.trim(),
            note,
          });
        }
      }
    }
    return view(get(id)!);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    try {
      if (db.isTransaction) db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
}
export function failure(error: unknown) {
  if (error instanceof Failure)
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return Response.json(
      { error: "参数错误，请检查必填项和格式" },
      { status: 400 },
    );
  console.error(error);
  return Response.json(
    { error: "服务异常，请检查本地初始化和服务日志" },
    { status: 500 },
  );
}
