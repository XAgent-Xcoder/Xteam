"use client";
import { ResponsiveShell, TimelineView, WorkbenchView, type WorkbenchData, type WorkbenchMetricFilter } from "./v2";
import { generateProjectColorToken } from "./v2/timeline-model";
import type { CalendarFeed } from "../lib/calendar";
import { CalendarCells, dayMarker } from "./CalendarCells";
import { chinaTodayIso, addBusinessDays, isRestDay, subtractBusinessDayIndex } from "../lib/workday";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type User = { name: string; id: string; role: string; roles: string[] };
type Me = User & { org: string; orgName: string };
type Spec = {
  requestedDue?: string;
  title: string;
  project: string;
  goal: string;
  acceptance: string;
  assignee: string;
  days: number;
  due: string;
  priority: string;
  difficulty: string;
  projectId?: string;
  requirement?: number;
  requirementVersion?: number;
  deliverable?: string;
};
type Detail = Record<string, unknown>;
type HistoryEntry = {
  actor: string;
  kind: string;
  at: string;
  detail: Detail;
};
type Submission = {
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
type ProgressReport = {
  id: number;
  task: number;
  submission: number | null;
  reporter: string;
  note: string | null;
  done: string | null;
  next: string | null;
  blocked: string | null;
  eta: string | null;
  risk: string | null;
  created: string;
};
type ScheduleRequest = {
  id: number;
  task: number;
  org: string;
  actor: string;
  reason: string;
  new_days: number | null;
  new_due: string | null;
  status: string;
  before: { days?: number; due?: string } | null;
  after: { days?: number; due?: string } | null;
  reviewer: string | null;
  reviewed_at: string | null;
  created: string;
};
type DesignReview = {
  id: number;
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
  stale: boolean;
};
type TransferRequest = {
  id: number;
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
type TaskView = {
  id: number;
  status: number;
  version: number;
  returns: number;
  approved: number;
  spec: Spec;
  stage: string;
  progress_reports: ProgressReport[];
  latest_progress: ProgressReport | null;
  progress_updated: boolean;
  active_blocked?: {
    report_id: number;
    blocked: string;
    reporter: string;
    eta: string | null;
    note: string | null;
    created: string;
  } | null;
  archived?: boolean;
  archived_at?: string | null;
  archive_reason?: string | null;
  dependencies?: {satisfied:boolean;coordinator:string}[];
  next_step?: {actor:string;actor_name:string;summary:string}|null;
  allowed_actions?: string[];
  pending_targets?: {
    submission: number | null;
    schedule_request: number | null;
    design_review: number | null;
    transfer_request: number | null;
  };
  submissions: Submission[];
  schedule_requests: ScheduleRequest[];
  design_reviews: DesignReview[];
  transfer_requests?: TransferRequest[];
  history: HistoryEntry[];
};
type ReqVersion = {
  version: number;
  spec: Partial<Spec>;
  review: string | null;
  author: string;
  created: string;
};
type Requirement = {
  id: number;
  author: string;
  current: number;
  created: string;
  stage?: string;
  review?: string | null;
  // 列表接口返回 spec；详情接口只返回 versions，故 spec 可选，消费处需回退到当前版本
  spec?: Partial<Spec>;
  versions?: ReqVersion[];
  delivery?: {ready:boolean;scope:string;items:{id:number;baseline:number;deliverable:string}[]};
  acceptance_record?: {actor:string;version:number;note:string} | null;
  source?: { type: string; name?: string | null; questions?: string[]; created?: string } | null;
  tasks?: { id: number; status: string; assignee: string }[];
};
type OrgTemplate = { id: string; name: string; spec: Partial<Spec>; created: string };
type Attachment = { id: string; name: string; size: number; author: string; created: string };
    type BatchRow = {
      reqId: string;
      version?: number;
      title: string;
      deliverable: string;
      project: string;
      assignee: string;
      priority: string;
      difficulty: string;
      days: string;
      due: string;
      manualDue?: boolean;
      inheritedDue?: boolean;
      goal: string;
      acceptance: string;
    };
type BatchItem = {
  deliverable?: string;
  title?: string;
  goal?: string;
  acceptance?: string;
  project?: string;
  assignee?: string;
  priority?: string;
  difficulty?: string;
  days?: number;
  due?: string;
  requirement?: number;
  version?: number;
};
type NotifyRow = {
  id: number;
  task: number | null;
  event_kind: string;
  channel: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  last_error: string | null;
  created: string;
  sent_at: string | null;
};
type ReportRow = { task: number; title: string | null; assignee: string | null };
type DailyReport = {
  org: string;
  date: string;
  tz_offset: number;
  window: { from: string; to: string };
  generated_at: string;
  status_changes: {
    total: number;
    by_kind: { kind: string; count: number }[];
    by_recipient: { recipient: string; count: number }[];
    items: (ReportRow & { actor: string; kind: string; at: string; detail: Detail; recipient: string | null })[];
  };
  blocked: (ReportRow & { blocked: string; eta: string | null; note: string | null; reporter: string; created: string })[];
  due_soon: (ReportRow & { due: string; due_in: number })[];
  overdue: (ReportRow & { due: string; days_overdue: number })[];
  stale: (ReportRow & {
    progress_state: string;
    latest_progress: { reporter: string; created: string; note: string | null; blocked: string | null } | null;
  })[];
  pending: {
    counts: { submissions: number; schedule_requests: number; design_reviews: number; transfer_requests?: number };
    submissions: ReportRow[];
    schedule_requests: ReportRow[];
    design_reviews: ReportRow[];
    transfer_requests?: ReportRow[];
  };
  delivery?: { requested: boolean; queued: boolean; deduped: boolean; recipient: string; report_key: string };
};
type Token = {
  id: string;
  org: string;
  purpose: string;
  prefix: string;
  issued: number;
  expires: number;
  revoked: number;
};
// XT-107：本地模拟收件箱条目，字段与 lib/mailer.ts 的 readSimulatedInbox 返回一致
type OutboxItem = {
  id: number;
  org: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  created: string;
};
type AgentReviewItem = {
  acceptance: string;
  verdict: "covered" | "unverifiable";
  evidence: string;
  gap: string | null;
};
type AgentReview = {
  task: number;
  submission: number;
  round: number;
  actor: string;
  status: string;
  items: AgentReviewItem[];
  questions: string[];
};
type ProjectRow = {
  id: string;
  name: string;
  owner: string | null;
  info?: string;
  info_version?: number;
  info_by?: string | null;
  info_at?: string | null;
};
type Board = {
  calendarFeed?: CalendarFeed;
  me: Me;
  users: User[];
  projects: ProjectRow[];
  tasks: TaskView[];
  withdrawn?: { id: number; title: string; project: string; assignee: string; actor: string; at: string; note: string }[];
};
type Draft = { id: number; spec: Partial<Spec>; task: number | null };
type InboxItem = {
  id: number;
  task: number | null;
  event_kind: string;
  channel: string;
  payload: Record<string, unknown>;
  sent_at: string | null;
};
type AuthConfig = { mode: "email" | "demo" | "local" | "supabase"; url: string; anonKey: string };
type LoadError = {
  code: string;
  title: string;
  text: string;
  detail?: string;
};
type Conflict = {
  kind: "conflict";
  id: number;
  path: string;
  data: Record<string, unknown>;
  message: string;
};
type ChannelPluginMeta = {
  name: string;
  label: string;
  enabled: boolean;
  memberPlaceholder: string;
  orgPlaceholder: string;
  helpText: string;
  hasWebhook: boolean;
};
type ChannelBindingRow = {
  org: string;
  scope: "org" | "member";
  target_id: string;
  channel: string;
  address: string;
};
type ChannelsState = {
  channels: ChannelPluginMeta[];
  my_bindings: ChannelBindingRow[];
  org_bindings: ChannelBindingRow[];
  member_bindings: ChannelBindingRow[];
};
type Dialog =
  | { kind: "detail"; id: number }
  | { kind: "action"; id: number; type: string }
  | { kind: "edit"; draft?: Draft }
  | { kind: "signupReview"; row?: { name: string; email: string; created: string }; notice?: string }
  | { kind: "members" }
  | { kind: "connect" }
  | { kind: "search" }
  | { kind: "inbox" }
  | { kind: "picker" }
  | { kind: "filter" }
  | { kind: "sorter" }
  | { kind: "more" }
  | { kind: "shortlist"; title: string; ids: number[] }
  | { kind: "denied"; type: string; id: number; message: string }
  | { kind: "req"; id: number }
  | { kind: "reqdiff"; req: Requirement }
  | { kind: "reqedit"; req: Requirement; version: ReqVersion }
  | { kind: "reqreview"; req: Requirement }
  | { kind: "reqpublish"; req: Requirement }
  | { kind: "standardize" }
  | { kind: "templates"; pick?: boolean }
  | { kind: "batchPreview"; items:BatchItem[]; batch_key:string;preview:string; resolved:(Omit<BatchItem,"requirement"> & {project_name:string;requirement?:{id:number;version:number}})[] }
  | { kind: "batch"; reqs?: Requirement[] }
  | { kind: "settings" }
  | { kind: "channels" }
  | { kind: "notifications" }
  | { kind: "report" }
  | { kind: "tokens"; showPlain?: { id: string; token: string; purpose: string } }
  | { kind: "projectcreate" }
  | { kind: "projectedit"; p: ProjectRow }
  | { kind: "projectdelete"; p: ProjectRow }
  | { kind: "reqdelete"; req: Requirement }
  | { kind: "transfer"; id: number; action: "apply" | "approve" | "reject" | "cancel"; request?: number }
  | { kind: "move"; id: number }
  | { kind: "taskmenu"; id: number }
  | { kind: "design"; id: number; action: "submit" | "approve" | "reject"; request?: number }
  | { kind: "schedule"; id: number; action: "direct" | "apply" | "approve" | "reject" | "cancel"; request?: number }
  | { kind: "agentreview"; id: number; submission: number }
  | Conflict;

const stages = ["待办", "开发中", "验收中", "已完成"];
const pageKeys = ["legacy", "requirements", "board", "reviews", "projects", "workbench", "timeline"] as const;

const actLabel: Record<string, string> = {
  withdraw: "撤回任务",
  claim: "领取任务",
  progress: "同步进度",
  submit: "提交验收",
  pass: "初审通过",
  fail: "审核退回",
  reject: "打回",
  accept: "验收通过",
  publish: "派发需求",
};
const kindLabel: Record<string, string> = {
  assign: "派发",
  batch_assign: "批量派发",
  claim: "领取",
  progress: "同步进度",
  submit: "提交验收",
  pass: "初审通过",
  fail: "初审退回",
  reject: "打回",
  accept: "验收通过",
  schedule_request: "申请调整工期",
  schedule_approve: "批准工期申请",
  schedule_reject: "驳回工期申请",
  schedule_cancel: "撤回工期申请",
  schedule: "工期变更",
  design_submit: "提交技术方案",
  design_approve: "方案评审通过",
  design_reject: "方案评审退回",
  transfer: "任务转接",
  transfer_request: "申请转接",
  transfer_reject: "驳回转接",
  transfer_cancel: "撤回转接",
  move_project: "移动项目",
  progress_blocked: "任务阻塞",
  requirement_deleted: "需求已删除",
  daily_report: "TL 日报",
};
const designStatus: Record<string, string> = {
  pending: "待评审",
  approved: "已批准",
  rejected: "已退回",
};
const notifyStatus: Record<string, string> = {
  pending: "待发送",
  sent: "已送达",
  failed: "发送失败",
  skipped: "已跳过",
};
const stageName: Record<string, string> = {
  draft: "私有草稿",
  pending: "待确认",
  dispatched: "已派发",
  completed: "已完成",
};
const roleNames: Record<string, string> = {
  tl: "TL",
  dev: "开发者",
  review: "独立审核",
  admin: "管理员",
};
const roleOf: Record<string, string> = {
  claim: "dev",
  progress: "dev",
  submit: "dev",
  // 初审通过/打回：独立审核角色或 TL 均可，服务端校验（TL 不能审本人交付）
  pass: "review",
  fail: "review",
  reject: "tl",
  accept: "tl",
};
const subStatus: Record<string, string> = {
  submitted: "待初审",
  passed: "初审通过",
  failed: "初审退回",
  accepted: "已验收",
  rejected: "已打回",
  superseded: "已失效",
};
const schStatus: Record<string, string> = {
  pending: "待审批",
  approved: "已批准",
  rejected: "已驳回",
  cancelled: "已撤回",
};
const roleLabel = (roles: string[]) =>
  roles.map((r) => roleNames[r] ?? r).join(" / ");
const priIndex = (p?: string) =>
  Math.max(0, ["P0", "P1", "P2", "P3"].indexOf(p ?? ""));

/* ---------- 图标（设计稿第 57–73 行的路径集合） ---------- */
const paths: Record<string, string> = {
  home: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  task: "M20 11v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11 M8 11l4 4 10-11",
  doc: "M5 3h10l5 5v13H5z M14 3v6h6M9 13h7M9 17h5",
  review: "M8 5H5v16h14V5h-3M9 3h6v4H9zM9 14l2 2 4-5",
  box: "M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10",
  user: "M15 21v-2q0-5-6-5t-6 5v2 M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 4q6 3 0 7M17 15q5 0 5 6",
  agent: "M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2z M7 9l3 3-3 3 M13 15h4",
  panel: "M3 4h18v16H3z M9 4v16",
  more: "M7 10l5-5 5 5M7 14l5 5 5-5",
  down: "M6 9l6 6 6-6",
  plus: "M5 12h14M12 5v14",
  x: "M6 6l12 12M6 18L18 6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  bell: "M4 17q2-3 2-7 0-6 6-6t6 6q0 4 2 7zM10 21h4M12 2v2",
  board: "M3 4h18v16H3z M9 4v16M15 4v16",
  list: "M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  filter: "M3 6h18M6 12h12M10 18h4",
  sort: "M7 3v18m-4-4 4 4 4-4M17 21V3m-4 4 4-4 4 4",
  cal: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16",
  check: "M5 12l5 5 9-10",
  stop: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12h8",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  inbox: "M3 13l4-9h10l4 9v7H3z M3 13h6l1 3h4l1-3h6",
  expand: "M9 4H4v5m11-5h5v5m0 6v5h-5m-6 0H4v-5",
  up: "M4 17l6-6 4 4 7-9m-6 0h6v6",
  back: "M14 6l-6 6 6 6",
  next: "M10 6l6 6-6 6",
  menu: "M4 6h16M4 12h16M4 18h16",
  risk: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 8v5m0 3h.01",
  work: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6a6 6 0 0 1 0 12z",
};
function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name] ?? ""} />
    </svg>
  );
}
const logo = (
  <svg viewBox="0 0 32 32" aria-hidden="true">
    <path
      fill="#6458e8"
      d="M1 4h9l18 24h-9zM22 4h9l-9 12-4.5-6zM1 28l9-12 4.5 6-4.5 6z"
    />
  </svg>
);
/* 项目标记（设计稿 sign()），三色按项目循环 */
const pc = ["#5082e8", "#9274dc", "#35a48b"];
const glyphs = [
  "M2 5h5l14 14h-5zM14 9l4-4h5l-6 7zM2 19l6-6 3 3-3 3z",
  "M2 4h6l14 16h-6zM13 8l3-4h6l-6 8zM2 20l6-8 3 4-3 4z",
  "M3 5h18l-4 4H3zM3 11h15l-4 4H3zM3 17h12l-3 3H3z",
];
function ProjectMark({ i, sm }: { i: number; sm?: boolean }) {
  const k = ((i % 3) + 3) % 3;
  return (
    <span
      className={"pmark" + (sm ? " sm" : "")}
      style={{ background: pc[k] }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24">
        <path d={glyphs[k]} />
      </svg>
    </span>
  );
}
/* 头像：姓名缩写 + 按成员序号取色（沿用设计稿 colors/inks 配色思路） */
const faceColors = [
  "#e0dcff",
  "#cce7f8",
  "#ffdace",
  "#dcd6ff",
  "#f8e6b9",
  "#c5ecdd",
];
const faceInks = [
  "#5840a6",
  "#216083",
  "#964e37",
  "#6252a5",
  "#946417",
  "#216955",
];
function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function initials(name?: string) {
  const n = (name ?? "").trim();
  if (!n) return "?";
  // 中文姓名取首字（设计稿为两字母英文缩写，中文取单字避免在 23px 头像内换行）
  if (/[\u3400-\u9fff]/.test(n)) return n[0];
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return n.slice(0, 2).toUpperCase();
}
function Avatar({ user, users }: { user?: User; users?: User[] }) {
  const idx = user ? users?.findIndex((u) => u.id === user.id) ?? -1 : -1;
  const k = idx >= 0 ? idx : hash(user?.id ?? "?");
  return (
    <span
      className="avatar"
      style={{
        background: faceColors[k % faceColors.length],
        color: faceInks[k % faceInks.length],
      }}
      title={user?.name}
    >
      {initials(user?.name)}
    </span>
  );
}
const stateColors = ["#9aa2b4", "#3965f6", "#e8a02b", "#24b391"];
function StateBadge({ s }: { s: number }) {
  return (
    <span className="state">
      <svg viewBox="0 0 20 20" style={{ color: stateColors[s] }}>
        <circle
          cx="10"
          cy="10"
          r="8"
          strokeDasharray={s === 0 ? "2.4 3.2" : undefined}
          fill={s === 3 ? "currentColor" : "none"}
        />
        {s === 1 && (
          <path fill="currentColor" stroke="none" d="M10 4.5a5.5 5.5 0 0 1 0 11z" />
        )}
        {s === 2 && <circle cx="10" cy="10" r="4" fill="currentColor" />}
        {s === 3 && <path d="M6 10l3 3 5-6" stroke="white" />}
      </svg>
      {stages[s]}
    </span>
  );
}
const priColors = ["#db5949", "#de932b", "#8991a1", "#99a2ae"];
function Priority({ p }: { p?: string }) {
  const r = priIndex(p);
  return (
    <span className="pri" style={{ color: priColors[r] }}>
      <svg viewBox="0 0 16 16">
        <path d={`M3 13v-3 M8 13V${r < 2 ? 6 : 8} M13 13V${r < 2 ? 3 : 6}`} />
      </svg>
      P{r}
    </span>
  );
}
const AgentTag = () => (
  <span className="agenttag">
    <Icon name="agent" />
    Agent 可执行
  </span>
);

/* ---------- 日期（今天与本周按真实当前日期计算） ---------- */
const pad = (n: number) => String(n).padStart(2, "0");
const dayNum = (s: string) =>
  Math.round(Date.parse(s + "T00:00:00Z") / 86400000);
const dateOf = (n: number) => new Date(n * 86400000);
const monthOf = (n: number) => dateOf(n).getUTCMonth() + 1;
const domOf = (n: number) => dateOf(n).getUTCDate();
const dowOf = (n: number) => "日一二三四五六"[dateOf(n).getUTCDay()];
const fmtMonthDay = (n: number) => `${monthOf(n)} 月 ${domOf(n)}`;
const fmtDue = (s?: string) => {
  if (!s) return "";
  const n = dayNum(s);
  return isNaN(n) ? s : `${monthOf(n)}月${domOf(n)}日`;
};
const mondayOf = (today: number) =>
  today - ((dateOf(today).getUTCDay() + 6) % 7);
const validDue = (s?: string) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");
const endOf = (t: TaskView) => dayNum(t.spec.due);
function fmtTime(s?: string | null) {
  if (!s) return "";
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
  if (isNaN(+d)) return s;
  d.setTime(d.getTime() + 8 * 3600_000);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}`;
}
const isReturned = (t: TaskView) =>
  t.status === 1 &&
  ["reject", "fail"].includes(t.history[t.history.length - 1]?.kind);
const isBlocked = (t: TaskView) =>
  t.status !== 3 &&
  !t.archived &&
  !!(t.active_blocked !== undefined ? t.active_blocked?.blocked : t.latest_progress?.blocked);
type NextStep = {
  name: string;
  userId?: string;
  text: string;
  act: string;
  agent: boolean;
};
function nextStep(t: TaskView, users: User[], tlUser?: User): NextStep | null {
  if (t.status === 3) return null;
  const owner = users.find((u) => u.id === t.spec.assignee);
  const who = { name: owner?.name ?? t.spec.assignee, userId: owner?.id };
  if (t.status === 0)
    return {
      ...who,
      text: "领取任务，确认验收标准后开始开发",
      act: "claim",
      agent: true,
    };
  if (t.status === 1)
    return isReturned(t)
      ? {
          ...who,
          text: "按打回理由修改后重新提交验收",
          act: "submit",
          agent: true,
        }
      : {
          ...who,
          text: "同步进度；完成后提交验收",
          act: "progress",
          agent: true,
        };
  if (t.approved)
    return {
      name: tlUser?.name ?? "TL",
      userId: tlUser?.id,
      text: "确认验收：验收通过或打回",
      act: "accept",
      agent: false,
    };
  return {
    name: "独立审核",
    userId: undefined,
    text: "完成本轮初审，通过后转 TL 验收",
    act: "pass",
    agent: false,
  };
}
function progressSummary(d: Detail) {
  const parts: string[] = [];
  if (d.note) parts.push(String(d.note));
  if (d.done) parts.push(`已完成：${d.done}`);
  if (d.blocked) parts.push(`阻塞：${d.blocked}`);
  if (d.next) parts.push(`下一步：${d.next}`);
  if (d.eta) parts.push(`预计完成：${d.eta}`);
  if (d.risk) parts.push(`风险：${d.risk}`);
  return parts.join("；");
}

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// XT-107 准入页卡片：set-password（消费一次性链接设密码）、register（申请加入）、
// forgot（忘记密码）。token 为空表示链接未携带（让用户确认来源），提交由父级回调处理。
function AuthCard({
  page,
  busy,
  err,
  token,
  newPass,
  newName,
  regName,
  regEmail,
  forgotEmail,
  onNewPass,
  onNewName,
  onRegName,
  onRegEmail,
  onForgotEmail,
  onSetPassword,
  onRegister,
  onForgot,
  back,
}: {
  page: "set-password" | "register" | "forgot";
  busy: boolean;
  err: string;
  token: string;
  newPass: string;
  newName: string;
  regName: string;
  regEmail: string;
  forgotEmail: string;
  onNewPass: (v: string) => void;
  onNewName: (v: string) => void;
  onRegName: (v: string) => void;
  onRegEmail: (v: string) => void;
  onForgotEmail: (v: string) => void;
  onSetPassword: () => void;
  onRegister: () => void;
  onForgot: () => void;
  back: React.ReactNode;
}) {
  const title =
    page === "set-password"
      ? "设置登录密码"
      : page === "register"
        ? "申请加入团队"
        : "找回密码";
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        if (page === "set-password") onSetPassword();
        else if (page === "register") onRegister();
        else onForgot();
      }}
    >
      <small>XTEAM / 准入</small>
      <h1>{title}</h1>
      {err && (
        <small className="danger" role="alert">
          {err}
        </small>
      )}
      {page === "set-password" && (
        <>
          {!token && (
            <p className="hint">
              请打开邀请、审批通过或重置密码邮件中的完整链接。
            </p>
          )}
          <label>
            显示名（可选）
            <input
              type="text"
              maxLength={120}
              value={newName}
              onChange={(e) => onNewName(e.target.value)}
              placeholder="不填则默认用邮箱"
            />
          </label>
          <label>
            新密码
            <input
              type="password"
              required
              minLength={8}
              data-autofocus
              value={newPass}
              onChange={(e) => onNewPass(e.target.value)}
              placeholder="至少 8 位"
              autoComplete="new-password"
            />
          </label>
          <button disabled={busy || !token} className="btn primary">
            设置登录密码 →
          </button>
        </>
      )}
      {page === "register" && (
        <>
          <label>
            姓名
            <input
              type="text"
              required
              data-autofocus
              value={regName}
              onChange={(e) => onRegName(e.target.value)}
              placeholder="你的名字"
            />
          </label>
          <label>
            邮箱
            <input
              type="email"
              required
              value={regEmail}
              onChange={(e) => onRegEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
            />
          </label>
          <p className="hint">提交后由团队 TL 审核，通过后你会收到设密邮件。</p>
          <button disabled={busy} className="btn primary">
            提交申请 →
          </button>
        </>
      )}
      {page === "forgot" && (
        <>
          <label>
            邮箱
            <input
              type="email"
              required
              data-autofocus
              value={forgotEmail}
              onChange={(e) => onForgotEmail(e.target.value)}
              placeholder="登录邮箱"
            />
          </label>
          <p className="hint">
            如该邮箱已激活，将收到重置密码邮件。
          </p>
          <button disabled={busy} className="btn primary">
            发送重置邮件 →
          </button>
        </>
      )}
      <div className="row authlinks">{back}</div>
    </form>
  );
}

type Lane = TaskView & { lane: number };

export default function Page() {
  const [key, setKey] = useState(""),
    [board, setBoard] = useState<Board>(),
    [err, error] = useState(""),
    [busy, setBusy] = useState(false),
    [loadError, setLoadError] = useState<LoadError>(),
    [drafts, setDrafts] = useState<Draft[]>([]),
    [inbox, setInbox] = useState<InboxItem[]>([]),
    [seen, setSeen] = useState(0),
    [toastMsg, setToast] = useState(""),
    [batchRows, setBatchRows] = useState<BatchRow[]>([]),
    [dialog, setDialog] = useState<Dialog>(),
    [formError, setFormError] = useState(""),
    [page, setPage] = useState(6),
    [bench, setBench] = useState<WorkbenchData | null>(null),
    [benchError, setBenchError] = useState(""),
    [metric, setMetric] = useState<WorkbenchMetricFilter>(""),
    [project, setProject] = useState(-1),
    [person, setPerson] = useState(""),
    [priority, setPriority] = useState(-1),
    [sort, setSort] = useState(0),
    [boardMode, setBoardMode] = useState(0),
    [group, setGroup] = useState(0),
    [weekOffset, setWeekOffset] = useState(0),
    [wall, setWall] = useState(false),
    [width, setWidth] = useState(0),
    [owner, setOwner] = useState(""),
    [reqs, setReqs] = useState<Requirement[]>([]),
    [settingsDays, setSettingsDays] = useState(0),
    [channelsData, setChannelsData] = useState<ChannelsState | null>(null),
    [templates, setTemplates] = useState<OrgTemplate[]>([]),
    [notifRows, setNotifRows] = useState<NotifyRow[]>([]),
    [report, setReport] = useState<DailyReport | null>(null),
    [tokens, setTokens] = useState<Token[]>([]),
    // XT-107：本地模拟收件箱（无 SMTP 时邮件+链接落库），在「个人令牌」里供 TL 查看
    [outbox, setOutbox] = useState<OutboxItem[]>([]),
    // XT-107 邀请：TL 填收件邮箱直接开通，受邀者点链接设密码即注册成功
    [inviteCode, setInviteCode] = useState(""),
    [inviteEmail, setInviteEmail] = useState(""),
    // 成员管理台：待审入组申请列表（TL/admin 在「成员」里审核，不再只靠邮件链接）
    [signups, setSignups] = useState<
      Array<{ id: number; email: string; name: string; status: string; created: string }>
    >([]),
    // Agent 安装方式：self（自己复制命令）/ agent（把话术交给 AI 安装）
    [agentInstall, setAgentInstall] = useState<"self" | "agent">("self"),
    // 成员管理台：正在编辑角色的成员 id（null 表示未进入编辑态）
    // 成员管理台：按成员各自记录编辑中的角色，避免点 A 的角色开关时
    // 把 B 的行也套上同一份（旧实现单一共享状态导致整列表跳动）
    [editRoles, setEditRoles] = useState<Record<string, string[]>>({}),
    [planResult, setPlanResult] = useState<{
      reqId: number;
      candidates: {
        title: string;
        goal: string;
        acceptance: string;
        days?: number;
        assignee?: string | null;
        basis?: Record<string, string>;
      }[];
      questions: string[];
    } | null>(null),
    [agentResult, setAgentResult] = useState<AgentReview | null>(null),
    [stdResult, setStdResult] = useState<{
      created: boolean;
      id?: number;
      questions: string[];
      draft: Partial<Spec>;
    } | null>(null),
    [attachs, setAttachs] = useState<Attachment[]>([]),
    [attachReq, setAttachReq] = useState<number | null>(null),
    [reqDetail, setReqDetail] = useState<Requirement | null>(null),
    // XT-107：emailAuth 标记当前是邮箱会话（HttpOnly Cookie 登录态），key 此时为空。
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [emailAuth, setEmailAuth] = useState(false),
    // hash 路由承载的准入页：set-password（设密/重置）、register（申请）、
    // forgot（忘记密码）。setPassToken 是邮件里的一次性链接 token。
    [authPage, setAuthPage] = useState<
      "none" | "set-password" | "register" | "forgot"
    >("none"),
    [setPassToken, setSetPassToken] = useState(""),
    // 受邀者首次设密时填的显示名（可选，不填则默认用邮箱）
    [newName, setNewName] = useState(""),
    [regName, setRegName] = useState(""),
    [regEmail, setRegEmail] = useState(""),
    [forgotEmail, setForgotEmail] = useState(""),
    [newPass, setNewPass] = useState(""),
    [mode, setMode] = useState<AuthConfig["mode"] | null>(null);
  const supabase = useRef<SupabaseClient | null>(null),
    loaded = useRef(""),
    org = useRef(""),
    dlgRef = useRef<HTMLDialogElement>(null),
    formCache = useRef<Record<string, Record<string, unknown>>>({}),

    // 直接派发/需求派发的请求幂等键：按操作维度缓存，首次生成、重试复用、成功后清除
    opKeys = useRef<Record<string, string>>({});
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  function toast(message: string) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }
  // 登录身份变化时整体重置客户端状态，避免残留前一账号的看板缓存。
  function resetAll(message = "") {
    setInviteCode("");
    loaded.current = "";
    org.current = "";
    setBoard(undefined);
    setDrafts([]);
    setInbox([]);
    setReqs([]);
    setSettingsDays(0);
    setChannelsData(null);
    setTemplates([]);
    setNotifRows([]);
    setReport(null);
    setTokens([]);
    setOutbox([]);
    setLoadError(undefined);
    setDialog(undefined);
    setFormError("");
    setOwner("");
    setPage(6);
    setMetric("");
    setBench(null);
    setProject(-1);
    setPerson("");
    setPriority(-1);
    setSort(0);
    setWeekOffset(0);
    setWall(false);
    error(message);
  }
  function resetFilters() {
    setDialog(undefined);
    setOwner("");
    setPage(6);
    setMetric("");
    setBench(null);
    setProject(-1);
    setPerson("");
    setPriority(-1);
    setSort(0);
    setReport(null);
  }

  const roles = board?.me.roles ?? [],
    isDev = roles.includes("dev"),
    isReview = roles.includes("review"),
    isTl = roles.includes("tl"),
    devScoped = isDev && !isTl;
  const users = board?.users ?? [];
  const nameOf = (id?: string | null) =>
    users.find((u) => u.id === id)?.name ?? id ?? "";
  const userOf = (id?: string | null) => users.find((u) => u.id === id);
  const tlUser =
    (isTl ? board?.me : undefined) ?? users.find((u) => u.roles.includes("tl"));
  // 看板聚合：全部计数（列头、提醒角标）都基于同一份可见列表，保证一致。
  // 服务端只下发开发者本人负责的任务，这里再按负责人收口一次，不依赖服务端过滤
  const visible = board
    ? board.tasks.filter((t) => !devScoped || t.spec.assignee === board.me.id)
    : [];
  const projects = board?.projects ?? [];
  const calendar = board?.calendarFeed;
  const startOf = (t: TaskView) =>
    subtractBusinessDayIndex(endOf(t), t.spec.days ?? 0, calendar);
  const suggestedDue = (days: number) => addBusinessDays(chinaTodayIso(), days, calendar);
  // 自动建议留给服务端在派发时推算，避免草稿保存时提前锁死截止日。
  function explicitDue(form: HTMLFormElement) {
    const due = form.elements.namedItem("due") as HTMLInputElement;
    return due.dataset.manual === "true" || due.dataset.inherited === "true";
  }
  function refreshDue(control: HTMLSelectElement) {
    const due = control.form?.elements.namedItem("due") as HTMLInputElement | null;
    if (!due) return;
    due.value = suggestedDue(Number(control.value));
    due.dataset.manual = "false";
    showDueHint(due);
  }
  function showDueHint(input: HTMLInputElement) {
    if (input.nextElementSibling) input.nextElementSibling.textContent = dueHint(input.value);
  }
  function dueHint(date?: string) {
    if (!date) return "";
    const actual = addBusinessDays(date, 0, calendar);
    return actual !== date ? `休息日，截止顺延至 ${actual}` : "";
  }
  // 分组与筛选严格按项目 ID 或名称匹配；未登记项目的任务返回 -1，不归入任何项目
  const projectIndex = (t: TaskView) => {
    let i = projects.findIndex((p) => p.id === t.spec.projectId);
    if (i < 0) i = projects.findIndex((p) => p.name === t.spec.project);
    return i;
  };
  // 颜色标记对未登记项目的任务取稳定的伪随机色，避免整列同色
  const projectColorIndex = (t: TaskView) => {
    const i = projectIndex(t);
    return i < 0 ? hash(t.spec.project ?? "") % 3 : i;
  };
  // spec.project 可能是项目名（Skill/CLI）或项目 ID（页面表单），显示时统一解析为项目名
  const projectName = (t: TaskView) =>
    projects.find((p) => p.id === t.spec.projectId || p.name === t.spec.project)
      ?.name ??
    t.spec.project;
  // 把 spec 里的项目标识（可能是 ID 或名称）解析为稳定的项目 ID，供下拉框选中
  const projectIdOf = (key?: string, projectId?: string) =>
    projectId && projects.some((p) => p.id === projectId)
      ? projectId
      : projects.find((p) => p.id === key)?.id ??
        projects.find((p) => p.name === key)?.id ??
        projects[0]?.id;
  const rows = (() => {
    let a = visible.filter((t) => project < 0 || projectIndex(t) === project);
    if (person) a = a.filter((t) => t.spec.assignee === person);
    if (priority >= 0) a = a.filter((t) => priIndex(t.spec.priority) === priority);
    if (metric === "blocked") a = a.filter(isBlocked);
    else if (metric === "pending")
      a = a.filter((t) => t.schedule_requests.some((r) => r.status === "pending"));
    else if (metric === "todo") a = a.filter((t) => t.allowed_actions?.includes("claim"));
    else if (metric)
      a = a.filter((t) => t.status === { in_progress: 1, in_review: 2, done: 3 }[metric]);
    if (page === 3) a = a.filter((t) => t.status === 2);
    if (sort === 1) a = [...a].sort((x, y) => x.spec.due.localeCompare(y.spec.due));
    if (sort === 2)
      a = [...a].sort((x, y) => priIndex(x.spec.priority) - priIndex(y.spec.priority));
    return a;
  })();

  const today = chinaTodayIso();
  const todayN = dayNum(today);
  const late = (t: TaskView) => t.status !== 3 && endOf(t) < todayN;
  const reviews = visible.filter((t) => t.status === 2).length;
  const mobile = width > 0 && width <= 730;
  const cols = 7;
  const selectedId =
    dialog &&
    (dialog.kind === "detail" ||
      dialog.kind === "action" ||
      dialog.kind === "design" ||
      dialog.kind === "schedule" ||
      dialog.kind === "agentreview")
      ? dialog.id
      : undefined;
  const task = board?.tasks.find((t) => t.id === selectedId);
  const actions = (task?.allowed_actions ?? []).filter(a =>
    ["claim","progress","submit","pass","fail","reject","accept","withdraw"].includes(a));
  function showTasks(filter: WorkbenchMetricFilter) {
    go(2);
    setMetric(filter);
    setBoardMode(1);
  }
  const timelineInput = (t: TaskView) => {
    const a = t.schedule_requests.find((r) => r.status === "pending");
    return {
      ...t.spec,
      calendar,
      id: t.id,
      version: t.version,
      status: t.status,
      approved: t.approved,
      blockedReason: t.active_blocked?.blocked,
      pendingSchedule: a
        ? { requestId: a.id, newDays: a.new_days, newDue: a.new_due, reason: a.reason }
        : null,
    };
  };
  const workbenchDate = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
    timeZone: "Asia/Shanghai",
  })
    .formatToParts(new Date())
    .map((part) => (part.type === "weekday" ? "· " + part.value : part.value.trim()))
    .join(" ");

  const homeTitle = isTl ? "团队工作台" : isReview && !isDev ? "待我审核" : "我的工作";
  const requirementLinks = isTl
    ? reqs.map((r) => ({
        id: r.id,
        title: r.spec.title || r.spec.goal || "需求 #" + r.id,
        project: r.spec.project,
        current: r.current,
        stage: r.stage,
        review: r.review,
      }))
    : (bench?.active_requirements ?? []).map((r) => ({
        id: r.id,
        title: r.title,
        project: r.project,
        current: r.current_version,
        stage: r.stage,
        review: null,
      }));

  function openRequirement(id: number) {
    if (isTl) detailReqOpen(id);
    else
      shortlist(
        "关联的可见任务",
        visible.filter((t) => t.spec.requirement === id).map((t) => t.id),
      );
  }

  useEffect(() => {
    const measure = () => setWidth(window.innerWidth);
    measure();
    window.addEventListener("resize", measure);
    try {
      setSeen(Number(sessionStorage.getItem("xteam.inbox.seen") ?? 0));
    } catch {
      // 隐私模式下 sessionStorage 不可用时忽略
    }
    return () => window.removeEventListener("resize", measure);
  }, []);

  /* ---------- 请求：401 时用 supabase refreshSession 续期重试一次 ---------- */
  async function request(
    url: string,
    payload?: object,
    override?: string,
    method?: "GET" | "POST" | "DELETE",
  ) {
    const verb = method ?? (payload ? "POST" : "GET");
    const send = (token: string) =>
      fetch(url, {
        method: verb,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
    let res = await send((override ?? key).trim());
    if (res.status === 401 && supabase.current && !override) {
      const { data } = await supabase.current.auth.refreshSession();
      if (data.session) {
        setKey(data.session.access_token);
        res = await send(data.session.access_token);
      }
    }
    let result: unknown = null;
    try {
      result = await res.json();
    } catch {
      result = null;
    }
    if (!res.ok)
      throw new ApiError(
        (result as { error?: string } | null)?.error ??
          (res.status >= 500
            ? "服务异常，请检查本地初始化和服务日志"
            : "请求失败"),
        res.status,
      );
    return result;
  }
  // 日历或北京时间日期变化时局部刷新，避免打断正在填写的表单。
  useEffect(() => {
    if (!board) return;
    const current = board;
    let active = true;
    async function sync() {
      if (document.hidden) return;
      try {
        const state = await request("/api/settings/calendar") as Pick<Board, "calendarFeed">;
        if (!active || (chinaTodayIso() === today &&
          JSON.stringify(current.calendarFeed) === JSON.stringify(state.calendarFeed))) return;
        // 日历变化可能同时改变验收截止和临期统计，回读服务端的生效日期。
        const [next, workbench] = await Promise.all([
          request("/api/tasks") as Promise<Board>,
          request("/api/workbench") as Promise<WorkbenchData>,
        ]);
        if (active && next.me.id === current.me.id && next.me.org === current.me.org &&
          workbench.me.id === next.me.id && workbench.me.org === next.me.org) {
          setBoard(next);
          setBench(workbench);
        }
      } catch { /* 离线保留上一次回读结果 */ }
    }
    const initial = window.setTimeout(sync, 15000);
    const timer = window.setInterval(sync, 300000);
    window.addEventListener("focus", sync);
    return () => {
      active = false;
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
    };
  }, [board?.me, key]);

  async function refresh(override?: string) {
    const next = (await request("/api/tasks", undefined, override)) as Board;
    // 组织变化（换账号或被调整组织）时重置选择与过滤，不残留上一组织的数据
    if (org.current && org.current !== next.me.orgName) resetFilters();
    org.current = next.me.orgName;
    setBoard(next);
    setBenchError("");
    setBench(null);
    setLoadError(undefined);
    setOwner((o) => o || (next.projects[0]?.owner ?? ""));
    // 草稿与动态属于辅助信息：失败不阻断看板
    const isTl = next.me.roles.includes("tl");
    await Promise.all([
      request("/api/workbench", undefined, override)
        .then(x => {
          const data = x as WorkbenchData;
          if (data.me.id === next.me.id && data.me.org === next.me.org) setBench(data);
          else setBenchError("身份已变化，请刷新");
        }).catch(e => setBenchError(message(e))),
      isTl
        ? request("/api/drafts", undefined, override)
            .then((d) => setDrafts(d as Draft[]))
            .catch(() => setDrafts([]))
        : Promise.resolve(setDrafts([])),
      request("/api/notifications/inbox", undefined, override)
        .then((n) => setInbox(n as InboxItem[]))
        .catch(() => setInbox([])),
      // TL 才需要的需求、模板、通知台账、个人令牌与组织开关；失败静默置空
      isTl
        ? request("/api/requirements", undefined, override)
            .then((r) => setReqs(r as Requirement[]))
            .catch(() => setReqs([]))
        : Promise.resolve(setReqs([])),
      isTl || next.me.roles.includes("admin")
        ? request("/api/settings", undefined, override)
            .then((s) =>
              setSettingsDays(
                (s as { design_review_days: number }).design_review_days ?? 0,
              ),
            )
            .catch(() => setSettingsDays(0))
        : Promise.resolve(setSettingsDays(0)),
      isTl
        ? request("/api/templates", undefined, override)
            .then((t) => setTemplates(t as OrgTemplate[]))
            .catch(() => setTemplates([]))
        : Promise.resolve(setTemplates([])),
      isTl
        ? request("/api/notifications", undefined, override)
            .then((n) => setNotifRows(n as NotifyRow[]))
            .catch(() => setNotifRows([]))
        : Promise.resolve(setNotifRows([])),
      request("/api/channels", undefined, override)
        .then((c) => setChannelsData(c as ChannelsState))
        .catch(() => setChannelsData(null)),
      request("/api/tokens", undefined, override)
        .then((t) => setTokens((t as { tokens: Token[] }).tokens))
        .catch(() => setTokens([])),
      // XT-107：模拟收件箱仅 TL 可读；非 TL 403 时静默清空（页面隐藏该区块）
      isTl && mode === "local"
        ? request("/api/outbox", undefined, override)
            .then((o) => setOutbox(o as OutboxItem[]))
            .catch(() => setOutbox([]))
        : Promise.resolve(setOutbox([])),
      // 成员管理台：待审入组申请仅 TL 可读；非 TL 静默清空
      isTl && (mode === "local" || mode === "email")
        ? request("/api/requests", undefined, override)
            .then((r) =>
              setSignups(
                (r as Array<{ id: number; email: string; name: string; status: string; created: string }>)
                  .filter((s) => s.status === "pending"),
              ),
            )
            .catch(() => setSignups([]))
        : Promise.resolve(setSignups([])),
    ]);
    return next;
  }
  async function guarded(
    fn: () => Promise<unknown>,
    onError: (e: unknown) => void,
  ) {
    setBusy(true);
    error("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && supabase.current) {
        resetAll("登录已过期，请重新登录");
        try {
          await supabase.current.auth.signOut();
        } catch {
          // 忽略退出时的网络错误，本地状态已清理
        }
        return;
      }
      onError(e);
    } finally {
      setBusy(false);
    }
  }
  const loadFailure = (e: unknown): LoadError => {
    if (e instanceof ApiError)
      return {
        code: `HTTP ${e.status}`,
        title: e.status >= 500 ? "服务暂时不可用" : "请求被拒绝",
        text:
          e.status >= 500
            ? "服务端处理请求时出现异常，请稍后重试，或查看服务日志定位原因。"
            : e.message || "请求被拒绝，请稍后重试。",
        detail: e.status >= 500 && e.message ? e.message : undefined,
      };
    return {
      code: "NETWORK ERROR",
      title: "无法连接服务",
      text: "请检查服务状态和网络连接，然后重试。",
    };
  };
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  function reload(override?: string) {
    void guarded(
      () => refresh(override),
      (e) => {
        // 尚未进入工作台时的凭据/权限错误回到登录表单内提示；其余加载失败按整页面板呈现
        if (
          e instanceof ApiError &&
          (e.status === 401 || e.status === 403) &&
          !board && mode !== "supabase"
        ) {
          setLoadError(undefined);
          error(message(e));
          return;
        }
        setLoadError(loadFailure(e));
      },
    );
  }
  function close() {
    if (/^#(task|req)=/.test(location.hash)) history.replaceState(null,"",location.pathname + location.search);
    if (dialog?.kind === "signupReview" && location.hash.startsWith("#/admission/"))
      history.replaceState(null, "", location.pathname + location.search);
    setDialog(undefined);
    setFormError("");
    setReqDetail(null);
    setAttachs([]);
    setAttachReq(null);
    setStdResult(null);
    setAgentResult(null);
    setEditRoles({});
    setAgentInstall("self");
  }
  // 复制纯文本：navigator.clipboard 仅在安全上下文（HTTPS/localhost）可用，
  // 失败（权限被拒或不可用）就提示用户手动复制，不静默吞掉错误。
  async function copyText(text: string, okMsg: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
    } catch {
      toast("复制失败（当前环境不支持剪贴板），请手动选中复制");
    }
  }
  function go(n: number, p = -1) {
    setPage(n);
    setMetric("");
    setProject(p);
    setPerson("");
    setPriority(-1);
    setSort(0);
    close();
    window.scrollTo(0, 0);
  }
  function detail(id: number) {
    setFormError("");
    setDialog({ kind: "detail", id });
  }
  function change(type: string) {
    if (!task) return;
    setFormError("");
    setDialog({ kind: "action", id: task.id, type });
  }
  const kindOf = (path: string) => path.split("/").pop() ?? "";
  async function post(path: string, data: Record<string, unknown>) {
    const kind = kindOf(path);
    const id = Number(path.split("/")[3]);
    try {
      await request(path, data);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // 暂存已填内容：重新打开同一动作时回填，基于最新版本重试时原样重发
        formCache.current[`${id}:${kind}`] = data;
        setDialog({ kind: "conflict", id, path, data, message: e.message });
        return;
      }
      if (e instanceof ApiError && e.status === 403) {
        formCache.current[`${id}:${kind}`] = data;
        setDialog({ kind: "denied", type: kind, id, message: e.message });
        return;
      }
      throw e;
    }
    delete formCache.current[`${id}:${kind}`];
    setFormError("");
    setDialog(undefined);
    const b = await refresh();
    const latest = b.tasks.find((x) => x.id === id);
    toast(
      `${actLabel[kind] ?? "操作"} · #${id}${latest ? ` · v${latest.version}` : " 成功"}`,
    );
  }
  function act(type: string, data: Record<string, unknown>) {
    if (!task) return;
    void guarded(
      () => post(`/api/tasks/${task.id}/${type}`, data),
      (e) => setFormError(message(e)),
    );
  }
  // 版本冲突：重新读取最新任务后，保留已填内容并按最新 version 重发
  function retryLatest(c: Conflict) {
    void guarded(async () => {
      const b = await refresh();
      const t = b.tasks.find((x) => x.id === c.id);
      if (!t) {
        close();
        error("任务已不可见，无法重试");
        return;
      }
      await post(c.path, { ...c.data, version: t.version });
    }, (e) => setFormError(message(e)));
  }
  function reread(c: Conflict) {
    void guarded(async () => {
      const b = await refresh();
      const t = b.tasks.find((x) => x.id === c.id);
      setDialog(t ? { kind: "detail", id: c.id } : undefined);
      if (!t) error("任务已不可见");
    }, (e) => setFormError(message(e)));
  }
  function submitAction(e: FormEvent<HTMLFormElement>, type: string) {
    e.preventDefault();
    if (!task) return;
    const f = Object.fromEntries(
      new FormData(e.currentTarget),
    ) as Record<string, string>;
    const data: Record<string, unknown> = { version: task.version };
    if (type === "progress") {
      for (const k of ["done", "blocked", "next", "eta", "risk", "note"])
        if (f[k]?.trim()) data[k] = f[k].trim();
      if (f.unblock === "on") {
        if ("blocked" in data) {
          setFormError("不能同时填写新阻塞原因与勾选解除阻塞");
          return;
        }
        data.unblock = true;
      }
      if (Object.keys(data).length === 1) {
        setFormError(
          "请至少填写一项进度内容（已完成、阻塞、解除阻塞、下一步、预计完成、风险或备注）",
        );
        return;
      }
    } else {
      if (type === "submit") {
        if (!f.revision?.trim() || !f.tests?.trim()) {
          setFormError("请填写交付版本与测试结果");
          return;
        }
        data.revision = f.revision.trim();
        data.tests = f.tests.trim();
        if (f.evidence?.trim()) data.evidence = f.evidence.trim();
      }
      const note = f.note?.trim() ?? "";
      if (type === "withdraw" && !note) {
        setFormError("请填写撤回原因");
        return;
      }
      if (type === "fail" || type === "reject") {
        if (!note) {
          setFormError("请填写退回或打回的原因与修改建议");
          return;
        }
        data.note = note;
      }
      // 服务端 note 必填：未填写时以动作名作为说明
      else data.note = note || actLabel[type];
    }
    if (["accept","reject","pass","fail"].includes(type) && task.pending_targets?.submission)
      data.submission = task.pending_targets.submission;
    if (type==="accept" && f.complete==="on") data.complete_requirement=task.spec.requirementVersion;
    void act(type, data);
  }
  function submitEdit(form: HTMLFormElement | null, d?: Draft, save = false) {
    if (!form) return;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const fields = {
      title: f.title.trim(),
      goal: f.goal.trim(),
      acceptance: f.acceptance.trim(),
      project: f.project,
      assignee: f.assignee,
      priority: f.priority,
      difficulty: f.difficulty,
      days: Number(f.days),
      due: f.due,
    };
    const run = (
      url: string,
      payload: object,
      done: string,
      next: number,
      clearKey?: string,
    ) =>
      guarded(
        async () => {
          await request(url, payload);
          if (clearKey) clearOpKey(clearKey);
          await refresh();
          close();
          toast(done);
          setPage(next);
          setMetric("");
        },
        (er) => {
          // 明确的 4xx（校验/权限/冲突）不应带旧键重试，清除以免“同键不同内容”误报；
          // 网络中断与 5xx 属瞬时故障，保留键供用户重试时复用（服务端幂等重放原结果）
          if (clearKey && er instanceof ApiError && er.status < 500)
            clearOpKey(clearKey);
          setFormError(message(er));
        },
      );
    const due = explicitDue(form) ? fields.due : undefined;
    if (save) {
      // 草稿：goal 与 project 必填，其余字段可选；只提交已填写字段。
      // 项目归属在创建时落定（命中已有项目即归属，未命中服务端新建同名项目）
      if (!fields.goal) {
        setFormError("请先填写需求描述");
        return;
      }
      if (!fields.project) {
        setFormError("请填写需求所属项目（已有项目名或新项目名）");
        return;
      }
      const draft: Record<string, unknown> = {
        goal: fields.goal,
        project: fields.project,
      };
      for (const k of [
        "title",
        "acceptance",
        "assignee",
        "priority",
        "difficulty",
        "due",
      ] as const)
        if (fields[k]) draft[k] = fields[k];
      if (!due) delete draft.due;
      if (f.days !== "" && !isNaN(fields.days)) draft.days = fields.days;
      void run("/api/drafts", draft, "已保存私有草稿", 1);
    } else if (d) {
      if (!fields.title || !fields.acceptance || !fields.due) {
        setFormError("请填写标题、验收标准和截止日期");
        return;
      }
      const scope = `draft-assign-${d.id}`;
      void run(
        `/api/drafts/${d.id}/assign`,
        { ...fields, due, request_key: opKey(scope) },
        `已派发给 ${nameOf(fields.assignee)} · 草稿 #${d.id}`,
        2,
        scope,
      );
    } else {
      if (!fields.title || !fields.acceptance || !fields.due) {
        setFormError("请填写标题、验收标准和截止日期");
        return;
      }
      // 直接创建任务也带请求幂等键：网络异常后同一表单重试复用同键，服务端返回原任务
      const scope = "create-task";
      void run(
        "/api/tasks",
        { ...fields, due, request_key: opKey(scope) },
        `已派发给 ${nameOf(fields.assignee)}`,
        2,
        scope,
      );
    }
  }

  /* ---------- 新增能力的请求助手：成功即刷新并提示；版本冲突/越权给出服务端原因 ---------- */
  // 保存对已有草稿的修改：POST /api/drafts/{id} 生成新版本（草稿阶段）
  function saveDraftEdit(draftId: number, form: HTMLFormElement | null) {
    if (!form) return;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const payload: Record<string, unknown> = {};
    if (f.title?.trim()) payload.title = f.title.trim();
    if (f.goal?.trim()) payload.goal = f.goal.trim();
    if (f.acceptance?.trim()) payload.acceptance = f.acceptance.trim();
    if (f.project) payload.project = f.project;
    if (f.assignee) payload.assignee = f.assignee;
    if (f.priority) payload.priority = f.priority;
    if (f.difficulty) payload.difficulty = f.difficulty;
    if (f.days !== undefined && f.days !== "" && !isNaN(Number(f.days)))
      payload.days = Number(f.days);
    if (f.due && explicitDue(form)) payload.due = f.due;
    if (!Object.keys(payload).length) {
      setFormError("请至少修改一项内容");
      return;
    }
    void runReq(
      `/api/drafts/${draftId}`,
      payload,
      `已保存草稿修改 · #${draftId}`,
      () => close(),
    );
  }
  // 同一业务操作的幂等键：首次生成并缓存，网络重试复用同一键，成功后调用
  // clearOpKey 清除，避免下次全新操作误命中旧结果
  function opKey(scope: string) {
    if (!opKeys.current[scope])
      opKeys.current[scope] = `ui-${scope}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;
    return opKeys.current[scope];
  }
  function clearOpKey(scope: string) {
    delete opKeys.current[scope];
  }
  function deleteDraft(draftId: number) {
    void guarded(
      async () => {
        await request(`/api/drafts/${draftId}`, undefined, undefined, "DELETE");
        await refresh();
        close();
        toast(`已删除草稿 #${draftId}`);
      },
      (e) => setFormError(message(e)),
    );
  }
  function runReq(
    url: string,
    payload: object,
    doneMsg: string,
    after?: () => void,
    keyScope?: string,
  ) {
    void guarded(
      async () => {
        await request(url, payload);
        if (keyScope) clearOpKey(keyScope);
        await refresh();
        setDialog(undefined);
        setFormError("");
        toast(doneMsg);
        after?.();
      },
      (e) => {
        // 版本冲突或服务端校验失败时保留已填内容，按服务端原因提示，刷新后重开。
        // 明确的 4xx 清除幂等键，避免用户修正后重试仍带旧键误报“同键不同内容”
        if (keyScope && e instanceof ApiError && e.status < 500)
          clearOpKey(keyScope);
        setFormError(message(e));
        if (e instanceof ApiError && e.status === 409) void refresh();
      },
    );
  }

  function submitSchedule(
    e: FormEvent<HTMLFormElement>,
    d: { id: number; action: "direct" | "apply" | "approve" | "reject" | "cancel"; request?: number },
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    if (d.action === "cancel") {
      void runReq(
        `/api/tasks/${d.id}/schedule/cancel`,
        { version: task?.version ?? 0, ...(d.request ? { request: d.request } : {}), note: "撤回" },
        "已撤回工期申请",
      );
      return;
    }
    if (d.action === "apply" || d.action === "direct") {
      const days = f.days !== "" ? Number(f.days) : undefined;
      const due = f.due?.trim() || undefined;
      const reason = f.reason?.trim();
      if (!reason || (days === undefined && !due)) {
        setFormError("请填写理由，并提供新估时或新截止日期");
        return;
      }
      void runReq(
        `/api/tasks/${d.id}/schedule${d.action === "direct" ? "/direct" : ""}`,
        { version: task?.version ?? 0, reason, ...(days !== undefined ? { days } : {}), ...(due ? { due } : {}) },
        d.action === "direct" ? "排期已更新" : "已提交工期申请，等待 TL 审批",
      );
    } else {
      const note = f.note?.trim() || (d.action === "approve" ? "批准" : "驳回");
      void runReq(
        `/api/tasks/${d.id}/schedule/${d.action}`,
        { version: task?.version ?? 0, ...(d.request ? { request: d.request } : {}), note },
        d.action === "approve" ? "已批准工期申请" : "已驳回工期申请",
      );
    }
  }

  function submitDesign(
    e: FormEvent<HTMLFormElement>,
    d: { id: number; action: "submit" | "approve" | "reject"; request?: number },
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    if (d.action === "submit") {
      const content = f.content?.trim();
      if (!content) {
        setFormError("请填写技术方案内容");
        return;
      }
      void runReq(
        `/api/tasks/${d.id}/design`,
        { version: task?.version ?? 0, content, ...(f.attachment?.trim() ? { attachment: f.attachment.trim() } : {}) },
        "已提交技术方案，等待 TL 评审",
      );
    } else {
      const note = f.note?.trim() || (d.action === "approve" ? "批准" : "退回");
      void runReq(
        `/api/tasks/${d.id}/design/${d.action}`,
        { version: task?.version ?? 0, ...(d.request ? { request: d.request } : {}), note },
        d.action === "approve" ? "已批准技术方案" : "已退回技术方案",
      );
    }
  }

  function runAgentReview(d: { id: number; submission: number }) {
    void guarded(
      async () => {
        const r = (await request(`/api/tasks/${d.id}/review-agent`, {
          submission: d.submission,
        })) as AgentReview;
        setAgentResult(r);
        setFormError("");
      },
      (e) => setFormError(message(e)),
    );
  }

  function submitStandardize(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const text = f.text?.trim();
    const attachment = f.attachment?.trim();
    if (!text && !attachment) {
      setFormError("请粘贴原文，或选择已上传的附件");
      return;
    }
    void guarded(
      async () => {
        const r = (await request("/api/requirements/standardize", {
          ...(text ? { text } : {}),
          ...(attachment ? { attachment } : {}),
        })) as {
          created: boolean;
          id?: number;
          questions: string[];
          draft: Partial<Spec>;
        };
        setStdResult(r);
        setFormError("");
        if (r.created) await refresh();
      },
      (e) => setFormError(message(e)),
    );
  }

  function saveTemplate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const name = f.name?.trim();
    if (!name || !f.goal?.trim()) {
      setFormError("请填写模板名称与需求描述");
      return;
    }
    void runReq(
      "/api/templates",
      {
        name,
        goal: f.goal.trim(),
        ...(f.acceptance?.trim() ? { acceptance: f.acceptance.trim() } : {}),
        ...(f.title?.trim() ? { title: f.title.trim() } : {}),
        ...(f.priority?.trim() ? { priority: f.priority.trim() } : {}),
        ...(f.difficulty?.trim() ? { difficulty: f.difficulty.trim() } : {}),
      },
      `已保存模板「${name}」`,
      () => setDialog({ kind: "templates" }),
    );
  }

  function fetchPlan(reqId: number) {
    void guarded(
      async () => {
        const r = (await request(`/api/requirements/${reqId}/plan`, {})) as {
          candidates: {
            title: string;
            goal: string;
            acceptance: string;
            days?: number;
            assignee?: string | null;
            basis?: Record<string, string>;
          }[];
          questions: string[];
        };
        setPlanResult({ reqId, candidates: r.candidates, questions: r.questions });
        setFormError("");
      },
      (e) => setFormError(message(e)),
    );
  }

  function submitBatchItems(items: BatchItem[]) {
    const batch_key = crypto.randomUUID();
    void guarded(async()=>{
      const data = await request("/api/batches/preview",{items,batch_key}) as {
        preview:string;items:Extract<Dialog,{kind:"batchPreview"}>["resolved"];
      };
      setDialog({kind:"batchPreview",items,batch_key,preview:data.preview,resolved:data.items});
    },e=>setFormError(message(e)));
  }

  function saveChannelBinding(
    e: FormEvent<HTMLFormElement>,
    scope: "org" | "member",
    channel: string,
    label: string,
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const addr = (f.address ?? "").trim();
    void runReq(
      "/api/channels/bindings",
      { scope, channel, address: addr || null },
      addr
        ? `已保存${scope === "org" ? "组织默认" : "个人"} ${label} 绑定`
        : `已解绑${scope === "org" ? "组织默认" : "个人"} ${label}`,
      () => setDialog({ kind: "channels" }),
    );
  }

  function updateSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const days = f.days !== "" ? Number(f.days) : 0;
    void runReq(
      "/api/settings",
      { design_review_days: days },
      `方案评审门槛已设为 T+${days}${days === 0 ? "（关闭）" : ""}`,
      () => setDialog({ kind: "settings" }),
    );
  }

  function createProject(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const name = f.name?.trim() || "";
    if (!name) return setFormError("请填写项目名称");
    const owner = f.owner?.trim() || undefined;
    const info = f.info?.trim() || undefined;
    void runReq(
      "/api/projects/create",
      { name, ...(owner ? { owner } : {}), ...(info ? { info } : {}) },
      `已创建项目「${name}」`,
      () => go(4),
    );
  }

  function deleteProject(p: ProjectRow) {
    void runReq(
      "/api/projects/delete",
      { id: p.id },
      `已删除项目「${p.name}」`,
      () => go(4),
    );
  }

  function deleteRequirement(r: Requirement, confirmForce: boolean, reason: string) {
    if (busy) return;
    void guarded(
      async () => {
        const res = (await request(
          `/api/requirements/${r.id}`,
          {
            ...(confirmForce ? { confirm: true } : {}),
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          },
          "DELETE",
        )) as { archived?: boolean; deleted_tasks?: number[]; notified?: string[] };
        setReqDetail(null);
        close();
        const extra = res.notified?.length
          ? `，已通知 ${res.notified.length} 位开发`
          : "";
        toast(
          res.archived
            ? `已归档需求 #${r.id}（历史任务证据已保留）${extra}`
            : `已删除需求 #${r.id}${extra}`,
        );
        await refresh();
      },
      (err) => setFormError(message(err)),
    );
  }

  function submitTransfer(
    e: FormEvent<HTMLFormElement>,
    task: TaskView,
    action: "apply" | "approve" | "reject" | "cancel",
    requestId?: number,
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    if (action === "apply") {
      const to = f.to_assignee?.trim() || "";
      const reason = f.reason?.trim() || "";
      if (!to) return setFormError("请选择目标开发");
      if (!reason) return setFormError("请填写转接原因");
      const direct = isTl || roles.includes("admin");
      void runReq(
        `/api/tasks/${task.id}/transfer`,
        { version: task.version, to_assignee: to, reason },
        direct
          ? `已将任务 #${task.id} 转接给 ${nameOf(to)}`
          : `已提交转接申请，等待 TL/管理员审批`,
        () => detail(task.id),
      );
      return;
    }
    const note = f.note?.trim() || undefined;
    const labelMap = {
      approve: "已批准转接并变更执行人",
      reject: "已驳回转接申请",
      cancel: "已撤回转接申请",
    };
    void runReq(
      `/api/tasks/${task.id}/transfer/${action}`,
      { version: task.version, ...(requestId ? { request: requestId } : {}), ...(note ? { note } : {}) },
      labelMap[action],
      () => detail(task.id),
    );
  }

  // 转接相关动作：TL/管理员可直接转接并审批；当前负责人可申请或撤回。详情侧栏与卡片菜单共用
  function transferActions(t: TaskView) {
    const items: { label: string; icon: string; open: () => void }[] = [];
    if (t.status >= 3) return items;
    const canManageTask = isTl || roles.includes("admin");
    const pendTr = (t.transfer_requests ?? []).find((r) => r.status === "pending");
    if (canManageTask) {
      items.push({
        label: "转接任务",
        icon: "arrow",
        open: () => setDialog({ kind: "transfer", id: t.id, action: "apply" }),
      });
      if (pendTr) {
        items.push({
          label: "批准转接",
          icon: "check",
          open: () => setDialog({ kind: "transfer", id: t.id, action: "approve", request: pendTr.id }),
        });
        items.push({
          label: "驳回转接",
          icon: "stop",
          open: () => setDialog({ kind: "transfer", id: t.id, action: "reject", request: pendTr.id }),
        });
      }
    } else if (board && t.spec.assignee === board.me.id) {
      if (!pendTr)
        items.push({
          label: "申请转接",
          icon: "arrow",
          open: () => setDialog({ kind: "transfer", id: t.id, action: "apply" }),
        });
      else if (pendTr.requester === board.me.id)
        items.push({
          label: "撤回转接",
          icon: "stop",
          open: () => setDialog({ kind: "transfer", id: t.id, action: "cancel", request: pendTr.id }),
        });
    }
    return items;
  }
  // 卡片与列表行「⋯」菜单里的快捷动作：转接相关 + 移动项目（按服务端 allowed_actions）
  function quickActions(t: TaskView) {
    const items = transferActions(t);
    if (t.allowed_actions?.includes("move"))
      items.push({
        label: "移动项目",
        icon: "box",
        open: () => setDialog({ kind: "move", id: t.id }),
      });
    return items;
  }

  function submitMove(
    e: FormEvent<HTMLFormElement>,
    task: TaskView,
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const project = f.project?.trim() || "";
    if (!project) return setFormError("请选择目标项目");
    const reason = f.reason?.trim() || undefined;
    const target = projects.find((p) => p.id === project);
    void runReq(
      `/api/tasks/${task.id}/move`,
      { version: task.version, project, ...(reason ? { reason } : {}) },
      `已将任务 #${task.id} 移动到 ${target?.name ?? project}`,
      () => detail(task.id),
    );
  }

  function sendNotifications() {
    void guarded(
      async () => {
        const r = (await request("/api/notifications/send", {})) as {
          ok: boolean;
          total: number;
          sent: number;
          skipped: number;
          failed: number;
        };
        await refresh();
        toast(`通知发送完成：送达 ${r.sent} · 跳过 ${r.skipped} · 失败 ${r.failed}`);
      },
      (e) => setFormError(message(e)),
    );
  }

  function generateReport(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    setFormError("");
    void guarded(
      async () => {
        const payload: Record<string, unknown> = {};
        if (f.date) payload.date = f.date;
        if (f.send === "on") {
          payload.send = true;
          if (f.recipient) payload.recipient = f.recipient;
        }
        const r = (await request("/api/reports/daily", payload)) as DailyReport;
        setReport(r);
        if (f.send === "on") await refresh();
      },
      (er) => setFormError(message(er)),
    );
  }

  function issueToken(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    void guarded(
      async () => {
        const r = (await request("/api/tokens", {
          ...(f.purpose?.trim() ? { purpose: f.purpose.trim() } : {}),
          ...(f.expires_in ? { expires_in: Number(f.expires_in) } : {}),
        })) as { ok: boolean; id: string; token: string; purpose: string };
        await refresh();
        setDialog({ kind: "tokens", showPlain: { id: r.id, token: r.token, purpose: r.purpose } });
      },
      (er) => setFormError(message(er)),
    );
  }

  function revokeToken(id: string) {
    void runReq("/api/tokens/revoke", { id }, "已撤销令牌", () => setDialog({ kind: "tokens" }));
  }

  function updateProject(
    e: FormEvent<HTMLFormElement>,
    p: ProjectRow,
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const name = f.name?.trim() || p.name;
    // owner 必填且为有效成员 ID；未选择时保留当前负责人
    const owner = f.owner?.trim() || p.owner || "";
    // 项目信息仅在改动时提交，带上打开时的版本，他人已更新则服务端返回 409
    const info = f.info ?? p.info ?? "";
    const infoChanged = info !== (p.info ?? "");
    void runReq(
      "/api/projects",
      {
        id: p.id,
        ...(name !== p.name ? { name } : {}),
        ...(owner && owner !== p.owner ? { owner } : {}),
        ...(infoChanged ? { info, info_version: p.info_version ?? 0 } : {}),
      },
      `已更新项目「${name}」`,
      () =>
        setDialog({
          kind: "projectedit",
          p: {
            ...p,
            name,
            owner: owner || null,
            ...(infoChanged
              ? { info, info_version: (p.info_version ?? 0) + 1 }
              : {}),
          },
        }),
    );
  }

  function editReqVersion(
    e: FormEvent<HTMLFormElement>,
    req: Requirement,
  ) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const payload: Record<string, unknown> = {};
    for (const k of [
      "title",
      "goal",
      "acceptance",
      "priority",
      "difficulty",
      "due",
    ] as const)
      if (f[k] !== undefined && f[k].trim() !== "") payload[k] = f[k].trim();
    if (!explicitDue(e.currentTarget)) delete payload.due;
    if (f.days !== undefined && f.days !== "") payload.days = Number(f.days);
    if (f.project) payload.project = f.project;
    if (f.assignee) payload.assignee = f.assignee;
    if (!Object.keys(payload).length) {
      setFormError("请至少修改一个字段");
      return;
    }
    void runReq(
      `/api/requirements/${req.id}/versions`,
      payload,
      `已为需求 #${req.id} 生成新版本（v${req.current + 1}）`,
      () => detailReqOpen(req.id),
    );
  }

  function publishReq(e: FormEvent<HTMLFormElement>, req: Requirement) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const payload: Record<string, unknown> = {};
    if (f.project) payload.project = f.project;
    if (f.assignee) payload.assignee = f.assignee;
    if (f.deliverable?.trim()) payload.deliverable = f.deliverable.trim();
    // 客户端幂等键：同一需求的同一次派发重试复用同键，服务端返回原任务不重复建单；
    // 成功后清除，下次全新派发生成新键（可按不同交付项再派发）
    const scope = `publish-${req.id}`;
    payload.request_key = opKey(scope);
    void runReq(
      `/api/requirements/${req.id}/publish`,
      payload,
      `已派发需求 #${req.id}（v${req.current}）`,
      () => go(2),
      scope,
    );
  }

  function uploadAttachment(e: FormEvent<HTMLFormElement>, reqId: number) {
    e.preventDefault();
    const input = e.currentTarget.querySelector(
      'input[name="file"]',
    ) as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) {
      setFormError("请选择附件文件");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFormError("附件超过 5MB 上限");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = String(reader.result).split(",")[1] ?? "";
      void runReq(
        `/api/requirements/${reqId}/attachments`,
        { name: file.name, data: b64 },
        `已上传附件「${file.name}」`,
        () => detailReqOpen(reqId),
      );
    };
    reader.readAsDataURL(file);
  }

  /* ---------- 视图与弹窗 ---------- */
  // 需求 spec 解析：列表接口给 spec，详情接口只给 versions；统一从当前版本补齐
  function reqSpecOf(r: Requirement): Partial<Spec> {
    return (
      r.spec ??
      r.versions?.find((v) => v.version === r.current)?.spec ??
      r.versions?.at(-1)?.spec ??
      {}
    );
  }
  function detailReqOpen(id: number) {
    const r = reqs.find((x) => x.id === id);
    if (!r) return;
    setDialog({ kind: "req", id });
    // 列表项缺 versions/tasks/source，按需拉取详情；
    // 保留上一条详情直到新数据到达，避免渲染空块
    void request(`/api/requirements/${id}`)
      .then((d) => setReqDetail(d as Requirement))
      .catch(() => {});
    setAttachReq(id);
    setAttachs([]);
    void request(`/api/requirements/${id}/attachments`)
      .then((a) => setAttachs(a as Attachment[]))
      .catch(() => setAttachs([]));
  }

  useEffect(() => {
    let cancelled = false,
      unsubscribe: (() => void) | undefined;
    void (async () => {
      const response = await fetch("/api/auth/config", {cache: "no-store"});
      if (!response.ok) throw new Error("无法获取登录配置");
      const cfg = await response.json() as AuthConfig;
      if (cancelled) return;
      setMode(cfg.mode);
      if (cfg.mode !== "supabase" || !cfg.url || !cfg.anonKey) return;
      const client = createClient(cfg.url, cfg.anonKey);
      supabase.current = client;
      // OAuth 回跳后在此恢复会话；退出或换账号时清空全部看板状态
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (cancelled) return;
        if (event === "SIGNED_OUT") {
          resetAll();
          return;
        }
        if (!session) return;
        setKey(session.access_token);
        if (
          (event === "INITIAL_SESSION" || event === "SIGNED_IN") &&
          loaded.current !== session.access_token
        ) {
          loaded.current = session.access_token;
          resetAll();
          void guarded(
            () => refresh(session.access_token),
            (e) => setLoadError(loadFailure(e)),
          );
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();
    })().catch(e => { if (!cancelled) setLoadError(loadFailure(e)); });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  // XT-107：hash 路由承载准入页（设密/申请/找回）。邮件链接指向
  // #/set-password?token=，打开即进设密页；手动改 hash 也同步切换。
  useEffect(() => {
    syncAuthPage();
    window.addEventListener("hashchange", syncAuthPage);
    return () => window.removeEventListener("hashchange", syncAuthPage);
  }, []);

  // 保留邮件片段直至登录完成。打开链接只读，不执行审批。
  useEffect(() => {
    if (!board) return;
    let generation = 0;
    async function openSignup() {
      const current = ++generation;
      const match = /^#\/admission\/(\d+)\?(.+)$/.exec(location.hash);
      if (!match) return;
      const at = new URLSearchParams(match[2]).get("at");
      const done = (notice: string) => {
        if (current === generation) setDialog({ kind: "signupReview", notice });
      };
      setFormError("");
      if (!isTl) return done("仅团队负责人可审核。请使用 TL 账号登录。");
      try {
        const list = await request("/api/requests") as Array<{
          id: number; email: string; name: string; status: string; created: string;
        }>;
        if (current !== generation) return;
        const row = list.find((item) => item.id === Number(match[1]));
        if (!row || row.created !== at) return done("申请已更新或不存在，请打开最新的申请邮件。");
        if (row.status !== "pending") return done(row.status === "approved" ? "该申请已批准。" : "该申请已拒绝。");
        setDialog({ kind: "signupReview", row });
      } catch (e) {
        done(message(e));
      }
    }
    void openSignup();
    window.addEventListener("hashchange", openSignup);
    return () => {
      generation++;
      window.removeEventListener("hashchange", openSignup);
    };
  }, [board?.me.id, isTl, key]);

  // XT-107：刷新页面后恢复邮箱登录会话。HttpOnly Cookie 自动随请求发送，
  // 前端只需标记"我是邮箱登录态"并重新拉数据即可。用 sessionStorage 持久化
  // 这个标记（隐私模式不可用时忽略）。
  useEffect(() => {
    if ((mode !== "local" && mode !== "email") || board) return;
    let restored = false;
    try {
      restored = sessionStorage.getItem("xteam.emailAuth") === "1";
    } catch {
      restored = false;
    }
    if (!restored) return;
    setEmailAuth(true);
    void guarded(() => refresh(), (e) => {
      // 会话已失效（被退出、被撤销、被移除）：清除标记，回到登录页。
      // 恢复失败是静默状态，不是错误——不能把「缺少身份凭据，请先登录」
      // 甩给准入页（申请加入的人本来就没有账号，这正是死循环的来源）
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        try {
          sessionStorage.removeItem("xteam.emailAuth");
        } catch {
          /* 隐私模式忽略 */
        }
        setEmailAuth(false);
        setLoadError(undefined);
        error("");
      } else {
        setLoadError(loadFailure(e));
      }
    });
  }, [mode, board]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && wall && !dialog) setWall(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialog, wall, page]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (dialog) {
      if (!dlg.open) dlg.showModal();
      dlg.scrollTop = 0;
      const target = dlg.querySelector<HTMLElement>("[data-autofocus]");
      (target ?? dlg).focus();
    } else if (dlg.open) dlg.close();
  }, [dialog]);

  async function signIn() {
    if (!supabase.current) return;
    setBusy(true);
    error("");
    // 保留登录前的完整页面地址，Google 回跳后回到原页面
    const { error: oauth } = await supabase.current.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.href },
    });
    if (oauth) {
      setBusy(false);
      error(oauth.message);
    }
  }
  function enterDemo(role: string) {
    void guarded(async () => {
      const response = await fetch("/api/auth/demo", {
        method: "POST",
        headers: {"Content-Type": "application/json", "x-xteam-demo": "1"},
        body: JSON.stringify({role}),
      });
      if (!response.ok) throw new Error("无法进入本地演示");
      const {token} = await response.json();
      setKey(token);
      await refresh(token);
    }, e => error(message(e)));
  }

  async function logout() {
    // XT-107：邮箱登录态（HttpOnly Cookie）与静态令牌态都先调服务端注销，
    // 后者会撤销会话，让旧 Cookie 立即失效；本地只清前端标记后刷新
    const wasLocal = mode !== "supabase";
    if (wasLocal) {
      try {
        await fetch("/api/auth/logout", { method: "POST" });
      } catch {
        // 忽略网络错误，本地会话仍需清理
      }
      setEmailAuth(false);
      setPassword("");
      try {
        sessionStorage.removeItem("xteam.emailAuth");
      } catch {
        /* 隐私模式忽略 */
      }
      location.reload();
      return;
    }
    setBusy(true);
    try {
      // 服务端先撤销当前会话，旧凭据立即失效
      if (key.trim())
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + key.trim() },
        });
      if (supabase.current) await supabase.current.auth.signOut();
    } catch {
      // 忽略网络错误，本地会话仍需清理
    }
    setKey("");
    resetAll();
    setBusy(false);
  }
  // XT-107：邮箱 + 密码登录。同源 POST，Better Auth 下发 HttpOnly 会话 Cookie，
  // 前端不存 token（key 保持空），后续 fetch 自动带 Cookie，服务端据此识别身份。
  // 成功与否只以服务端 200 / 401 为准，不依赖 set-cookie 头是否可读。
  async function emailLogin() {
    setBusy(true);
    error("");
    const res = await fetch("/api/auth/core/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim(), password }),
    });
    setBusy(false);
    if (!res.ok) {
      // 401 即凭证无效；Better Auth 返回英文文案，这里不采用，统一中文
      error(res.status === 401 ? "邮箱或密码不正确" : "登录失败，请稍后重试");
      return;
    }
    setEmailAuth(true);
    setPassword("");
    try {
      sessionStorage.setItem("xteam.emailAuth", "1");
    } catch {
      /* 隐私模式忽略 */
    }
    resetAll();
    void guarded(() => refresh(), (e) => setLoadError(loadFailure(e)));
  }
  // XT-107：消费一次性链接设密码（首次设密或重置）。token 来自邮件链接
  // #/set-password?token=，成功后进入登录视图。
  async function submitSetPassword() {
    setBusy(true);
    error("");
    const bodyObj: { token: string; password: string; name?: string } = {
      token: setPassToken,
      password: newPass,
    };
    if (newName.trim()) bodyObj.name = newName.trim();
    const res = await fetch("/api/set-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
    });
    const body = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      error(body?.error || "设置密码失败");
      return;
    }
    history.replaceState(null, "", location.pathname);
    setSetPassToken("");
    toast("密码已设置，请登录");
    setAuthPage("none");
    setNewPass("");
    setNewName("");
  }
  // XT-107：提交申请加入。成功后停留本页提示等待审批，不跳转。
  async function submitRegister() {
    setBusy(true);
    error("");
    const res = await fetch("/api/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: regName.trim(), email: regEmail.trim() }),
    });
    const body = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      error(body?.error || "提交申请失败");
      return;
    }
    toast(body?.accepted ? "申请已提交，等待 TL 审核" : (body as {reason?:string})?.reason || "申请已处理");
    setRegName("");
    setRegEmail("");
  }
  // XT-107：忘记密码。无论邮箱是否存在都返回 ok:true（不泄露），
  // 已激活成员会收到重置邮件，本地模拟时链接可在工作台「我的凭据」查。
  // XT-107 邀请：TL 填收件邮箱直接发邀请，对方点链接设密码即注册成功，
  // 账号就是该邮箱。受邀者可顺便填显示名（不填则默认用邮箱）。
  function submitInvite(e: FormEvent) {
    e.preventDefault();
    void guarded(
      async () => {
        if (mode === "supabase") {
          setInviteCode("");
          const email = inviteEmail.trim();
          const result = await request("/api/invitations", {
            org: board!.me.org, email, name: email.split("@")[0], roles: ["dev"],
          }) as {invitation: string};
          setInviteCode(result.invitation);
          return;
        }
        const res = (await request("/api/invite", {
          email: inviteEmail.trim(),
        })) as { ok: boolean; reinvited?: boolean };
        if (res.reinvited) toast("已补发邀请邮件（此前已开通未设密）");
        else toast("已发送邀请邮件，对方设密码即完成注册");
        setInviteEmail("");
        void refresh();
      },
      (er) => setFormError(message(er)),
    );
  }
  // 成员管理台：在「成员」弹窗里批准/拒绝待审入组申请，复用现有 decide 接口。
  // 批准者以开发者身份开通并收到设密邮件；拒绝者可附原因。审核成功后刷新列表。
  function decideSignup(id: number, email: string, created: string, approve: boolean) {
    void guarded(
      async () => {
        await request("/api/decide", { email, requestedAt: created, approve });
        toast(approve ? "已批准入组，对方将收到设密邮件" : "已拒绝该申请");
        await refresh();
      },
      (er) => setFormError(message(er)),
    );
  }
  // 移除成员：服务端立即生效，被移除者现有凭据失效、通知停止投递
  function removeMember(member: string, name: string) {
    if (!window.confirm(`确定移除成员「${name}」？其凭据立即失效。`)) return;
    void guarded(
      async () => {
        await request("/api/members/remove", { org: board!.me.org, member });
        toast(`已移除 ${name}`);
        await refresh();
      },
      (er) => setFormError(message(er)),
    );
  }
  // 改角色：roles 是勾选后的数组，提交后刷新成员角色
  function changeRoles(member: string, roles: string[]) {
    void guarded(
      async () => {
        await request("/api/members/roles", { org: board!.me.org, member, roles });
        toast("角色已更新");
        await refresh();
      },
      (er) => setFormError(message(er)),
    );
  }
  async function submitForgot() {
    setBusy(true);
    error("");
    const res = await fetch("/api/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: forgotEmail.trim() }),
    });
    setBusy(false);
    if (res.ok) toast("如该邮箱已激活，重置邮件已发送");
    else error("发送失败，请稍后重试");
  }
  // XT-107：监听 hash 路由切换。#/set-password?token= 进设密页，
  // #/register 进申请页，#/forgot 进找回页，空 hash 回登录。
  function syncAuthPage() {
    const hash = location.hash.replace(/^#\/?/, "");
    const [name, query] = hash.split("?");
    if (name === "set-password" || name === "reset-password") {
      const token = new URLSearchParams(query).get("token") ?? "";
      setSetPassToken(token);
      setAuthPage("set-password");
    } else if (name === "register") {
      setAuthPage("register");
    } else if (name === "forgot") {
      setAuthPage("forgot");
    } else {
      setAuthPage("none");
    }
  }
  function openInbox() {
    setDialog({ kind: "inbox" });
    const max = inbox.reduce((m, n) => Math.max(m, n.id), 0);
    if (max > seen) {
      setSeen(max);
      try {
        sessionStorage.setItem("xteam.inbox.seen", String(max));
      } catch {
        // 忽略存储失败
      }
    }
  }
  function shortlist(title: string, ids: number[]) {
    setDialog({ kind: "shortlist", title, ids });
  }

  /* ---------- 视图片段 ---------- */
  function DueDate({ t }: { t: TaskView }) {
    const done = t.status === 3,
      n = endOf(t),
      overdue = late(t);
    return (
      <span
        className={"date" + (overdue ? " late" : "")}
        title={overdue ? `已逾期 ${todayN - n} 天` : undefined}
      >
        <Icon name={done ? "check" : "cal"} />
        {!done && n === todayN ? "今天" : fmtDue(t.spec.due)}
      </span>
    );
  }
  function Tags({ t }: { t: TaskView }) {
    const items: { text: string; cls?: string; icon?: string }[] = [];
    if (t.spec.difficulty) items.push({ text: t.spec.difficulty });
    if (isBlocked(t)) items.push({ text: "阻塞中", cls: "red", icon: "stop" });
    if (isReturned(t)) items.push({ text: "已打回", cls: "red", icon: "stop" });
    if (t.status === 2)
      items.push(
        t.approved
          ? { text: "初审通过", cls: "green", icon: "check" }
          : { text: "待初审", icon: "clock" },
      );
    if (!items.length) return null;
    return (
      <span className="tags">
        {items.map((it, i) => (
          <span key={i} className={"tag" + (it.cls ? " " + it.cls : "")}>
            {it.icon && <Icon name={it.icon} />}
            {it.text}
          </span>
        ))}
      </span>
    );
  }
  function Card({ t }: { t: TaskView }) {
    const ns = nextStep(t, users, tlUser);
    const hasMenu = quickActions(t).length > 0;
    return (
      <div className="cardwrap">
      <button
        className="card"
        onClick={() => detail(t.id)}
        aria-label={`打开任务 #${t.id}：${t.spec.title}`}
      >
        <span className="row between">
          <span className="project">
            <ProjectMark i={projectColorIndex(t)} sm />
            {projectName(t)} <small className="id">·　#{t.id}</small>
          </span>
          <Priority p={t.spec.priority} />
        </span>
        <span className="title">{t.spec.title}</span>
        <Tags t={t} />
        <span className="foot">
          <span className="row owner">
            <Avatar user={userOf(t.spec.assignee)} users={users} />
            {nameOf(t.spec.assignee)}
          </span>
          <DueDate t={t} />
        </span>
        {t.status !== 3 && ns && (
          <span className="nextsm">
            <span>
              下一个：{ns.name} · {actLabel[ns.act]}
            </span>
            {ns.agent && <AgentTag />}
          </span>
        )}
      </button>
      {hasMenu && (
        <button
          className="cardmenu"
          aria-label={`任务 #${t.id} 更多操作`}
          aria-haspopup="dialog"
          title="转接、移动项目等操作"
          onClick={() => setDialog({ kind: "taskmenu", id: t.id })}
        >
          ⋯
        </button>
      )}
      </div>
    );
  }
  function ListRow({ t }: { t: TaskView }) {
    const ns = nextStep(t, users, tlUser);
    const hasMenu = quickActions(t).length > 0;
    return (
      <div className="cardwrap">
      <button
        className="listitem"
        onClick={() => detail(t.id)}
        aria-label={`打开任务 #${t.id}：${t.spec.title}`}
      >
        <span className="id">#{t.id}</span>
        <b>{t.spec.title}</b>
        <span className="project">
          <ProjectMark i={projectColorIndex(t)} sm />
          {projectName(t)}
        </span>
        <StateBadge s={t.status} />
        <span className="row owner">
          <Avatar user={userOf(t.spec.assignee)} users={users} />
          <span className="who-name">{nameOf(t.spec.assignee)}</span>
          {t.status !== 3 && ns && (
            <i className="nx">下一个：{actLabel[ns.act]}</i>
          )}
        </span>
        <DueDate t={t} />
      </button>
      {hasMenu && (
        <button
          className="cardmenu"
          aria-label={`任务 #${t.id} 更多操作`}
          aria-haspopup="dialog"
          title="转接、移动项目等操作"
          onClick={() => setDialog({ kind: "taskmenu", id: t.id })}
        >
          ⋯
        </button>
      )}
      </div>
    );
  }
  function ListView({ list }: { list: TaskView[] }) {
    return (
      <div className="list">
        {list.length ? (
          list.map((t) => <ListRow key={t.id} t={t} />)
        ) : (
          <div className="empty">暂无任务</div>
        )}
      </div>
    );
  }
  function Tools() {
    return (
      <div className="row tools">
        {page === 2 && (
          <>
            <div className="switch" role="group" aria-label="看板视图">
              {["看板", "列表"].map((v, i) => (
                <button
                  key={v}
                  className={boardMode === i ? "on" : ""}
                  aria-pressed={boardMode === i}
                  onClick={() => setBoardMode(i)}
                >
                  <Icon name={i ? "list" : "board"} />
                  {v}
                </button>
              ))}
            </div>
            <i className="line" />
          </>
        )}
        {(page === 2 || page === 6) && (
          <button
            className={"btn" + (project >= 0 ? " chosen" : "")}
            title="筛选项目"
            aria-label="筛选项目"
            onClick={() => setDialog({ kind: "picker" })}
          >
            <Icon name="box" />
            {project >= 0 ? projects[project]?.name : "全部项目"}
            <Icon name="down" />
          </button>
        )}
        <button
          className={"btn" + (person || priority >= 0 ? " chosen" : "")}
          onClick={() => setDialog({ kind: "filter" })}
        >
          <Icon name="filter" />
          {person || priority >= 0 ? "已筛选" : "筛选"}
        </button>
        <button className="btn" onClick={() => setDialog({ kind: "sorter" })}>
          <Icon name="sort" />
          {["排序", "截止日期", "优先级"][sort]}
        </button>
        <div className="sp" />
        <small className="hide">共 {rows.length} 项任务</small>
      </div>
    );
  }
  function BoardView() {
    return (
      <div className="board">
        {stages.map((name, i) => {
          const items = rows.filter((t) => t.status === i);
          // 验收列：待独立审核的排在前
          if (i === 2) items.sort((a, b) => a.approved - b.approved);
          return (
            <div key={name}>
              <div className="colhead">
                <StateBadge s={i} />
                <span className="count">{items.length}</span>
                <button
                  className="ico"
                  title="查看此列"
                  aria-label={`查看${name}列表`}
                  onClick={() => shortlist(name, items.map((t) => t.id))}
                >
                  <Icon name="list" />
                </button>
              </div>
              {items.map((t) => (
                <Card key={t.id} t={t} />
              ))}
              {!i && isTl ? (
                <button
                  className="plus"
                  onClick={() => setDialog({ kind: "edit" })}
                >
                  <Icon name="plus" />
                  添加任务
                </button>
              ) : (
                !items.length && <div className="empty">暂无任务</div>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  function ProjectsView() {
    const canManageProject = isTl || roles.includes("admin");
    return (
      <div className="pgrid">
        {projects.map((p, i) => {
          const ts = visible
            .filter((t) => projectIndex(t) === i)
            .sort((a, b) => endOf(b) - endOf(a));
          const active = ts.filter((t) => t.status !== 3);
          return (
            <div className="card" key={p.id}>
              <span className="project">
                <ProjectMark i={i} />
                {p.name}
              </span>
              <div className="row">
                已完成 {ts.length - active.length} / {ts.length}
              </div>
              <div className="prog">
                {ts.map((t, j) => (
                  <i
                    key={t.id}
                    className={"p" + i}
                    style={
                      j < ts.length - active.length
                        ? { background: "var(--c)" }
                        : undefined
                    }
                  />
                ))}
              </div>
              {active.map((t) => (
                <button
                  key={t.id}
                  onClick={() => detail(t.id)}
                  aria-label={`打开任务 #${t.id}：${t.spec.title}`}
                >
                  <Avatar user={userOf(t.spec.assignee)} users={users} />
                  <span className="t">{t.spec.title}</span>
                  <small className="space">{t.spec.due.slice(5)}</small>
                </button>
              ))}
              {!active.length && <div className="empty">暂无任务</div>}
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button onClick={() => go(0, i)}>
                  查看日程<Icon name="arrow" />
                </button>
                {canManageProject && (
                  <>
                    <button
                      className="tiny"
                      title="编辑项目"
                      aria-label={`编辑项目 ${p.name}`}
                      onClick={() => setDialog({ kind: "projectedit", p })}
                    >
                      <Icon name="box" />
                      编辑项目
                    </button>
                    <button
                      className="tiny danger"
                      title="删除项目"
                      aria-label={`删除项目 ${p.name}`}
                      onClick={() => setDialog({ kind: "projectdelete", p })}
                    >
                      <Icon name="stop" />
                      删除项目
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
        {canManageProject && (
          <button
            className="plus"
            onClick={() => setDialog({ kind: "projectcreate" })}
          >
            <Icon name="plus" />
            新建项目
          </button>
        )}
      </div>
    );
  }
  function ScheduleView() {
    const start = mondayOf(todayN) + weekOffset,
      step = cols,
      days = Array.from({ length: cols }, (_, i) => start + i),
      last = start + cols - 1,
      g = !!group && !mobile;
    // 跨周条只画到本周最后一个工作日，避免把验收徽标放在周末或假日上。
    function spanInWeek(t: TaskView) {
      let b = Math.max(startOf(t), start);
      let e = Math.min(endOf(t), last);
      if (t.status < 3) {
        while (b <= e && isRestDay(b, calendar)) b++;
        while (e >= b && isRestDay(e, calendar)) e--;
      }
      return { b, e };
    }
    const scope = rows
      .filter(t => {
        if (!validDue(t.spec.due) || endOf(t) < start || startOf(t) > last) return false;
        const { b, e } = spanInWeek(t);
        return b <= e;
      })
      .sort((a, b) => startOf(a) - startOf(b));
    const members = users.filter(
      (u) =>
        (u.roles.includes("dev") || scope.some(t => t.spec.assignee === u.id)) &&
        (!devScoped || u.id === board?.me.id) &&
        (project < 0 || scope.some((t) => t.spec.assignee === u.id)),
    );
    type Row = {
      key: string;
      i: number;
      name: string;
      sub: string;
      user?: User;
      tasks: TaskView[];
    };
    const rowsOf: Row[] = g
      ? projects.map((p, i) => ({
          key: "p" + p.id,
          i,
          name: p.name,
          sub: "",
          tasks: scope.filter((t) => projectIndex(t) === i),
        }))
      : members.map((u, i) => ({
          key: u.id,
          i,
          name: u.name,
          sub: roleLabel(u.roles),
          user: u,
          tasks: scope.filter((t) => t.spec.assignee === u.id),
        }));
    const weekLabel =
      monthOf(start) === monthOf(last)
        ? `${fmtMonthDay(start)} – ${domOf(last)} 日`
        : `${fmtMonthDay(start)} – ${fmtMonthDay(last)} 日`;
    const cells = (head: boolean) =>
      days.map((d, i) => (
        <div
          key={d}
          className={(head ? "day" : "stripe") + (d === todayN ? " today" : "")}
          data-day={head ? undefined : dayMarker(d, calendar)}
          title={head ? undefined : dayMarker(d, calendar)}
          style={{ gridColumn: i + 2 }}
        >
          {head && (
            <>
              周{dowOf(d)}
              <strong>{domOf(d)}</strong>
            </>
          )}
        </div>
      ));
    // 同一行内的任务条按开始日分配泳道，避免跨天条相互重叠
    const withLanes = (list: TaskView[]): Lane[] => {
      const lanes: number[] = [];
      return list.map((t) => {
        const { b, e } = spanInWeek(t);
        let l = lanes.findIndex((x) => x < b);
        if (l < 0) l = lanes.length;
        lanes[l] = e;
        return { ...t, lane: l + 1 };
      });
    };
    const bars = (list: Lane[]) =>
      list.map((t) => {
        const { b, e } = spanInWeek(t),
          n = e - b + 1,
          blocked = isBlocked(t),
          ready = t.status === 2 && !!t.approved,
          overdue = late(t);
        const label = blocked
          ? "阻塞中"
          : ready
            ? "待验收"
            : stages[t.status];
        const lateLabel = overdue ? `已逾期 ${todayN - endOf(t)} 天` : "";
        const icon = blocked
          ? "stop"
          : ["cal", "work", "clock", "check"][t.status];
        const hint = n > 1 && !mobile && (blocked || ready || t.status === 2),
          // 多日条显示实际阻塞原因，与设计稿中的副标题一致
          reason =
            t.active_blocked?.blocked?.trim() ||
            t.latest_progress?.blocked?.trim();
        const sub = hint
          ? blocked
            ? reason || "已记录阻塞原因"
            : ready
              ? "初审通过"
              : "等待独立初审"
          : label;
        const cls = blocked
          ? "trouble"
          : overdue
            ? "latebar"
            : t.status === 3
              ? "finished"
              : t.status === 0
                ? "future"
                : "";
        const pToken = generateProjectColorToken(Math.max(0, projectColorIndex(t)));
        return (
          <button
            key={t.id}
            className={`task${cls ? " " + cls : ""}${n === 1 ? " single" : ""}${hint ? " withhint" : ""}`}
            style={{
              gridColumn: `${2 + b - start} / span ${n}`,
              gridRow: t.lane,
              "--c": pToken.accent,
              "--bg": pToken.bg,
              "--fg": pToken.fg,
            } as CSSProperties}
            title={`${t.spec.title} · ${label}${lateLabel ? ` · ${lateLabel}` : ""} · T+${t.spec.days} · 北京时间 · 截止 ${t.spec.due}`}
            aria-label={`${t.spec.title}，${label}${lateLabel ? `，${lateLabel}` : ""}，T+${t.spec.days}，截止 ${t.spec.due}`}
            onClick={() => detail(t.id)}
          >
            {!mobile && <CalendarCells days={days.slice(b-start,e-start+1)} calendar={calendar} />}
            <b>{t.spec.title}</b>
            <span className="by">
              <span>T+{t.spec.days}{mobile ? ` · ${fmtDue(t.spec.due)}截止` :
                endOf(t) > last ? ` → ${monthOf(endOf(t))}/${domOf(endOf(t))}截止` : ""}</span>
              {hint || mobile || n === 1 ? null : <Icon name={icon} />}
              {(mobile || endOf(t) <= last || n > 2) && sub}
              {(mobile || endOf(t) <= last || n > 2) && <>
                <span className="pip">·</span>
                <span className="brandtext">
                  {g ? nameOf(t.spec.assignee) : projectName(t)}
                </span>
              </>}
            </span>
            {hint && (
              <span className="hint">
                <Icon name={icon} />
                {label}
              </span>
            )}
          </button>
        );
      });
    const who = (row: Row) => (
      <button
        className="who"
        onClick={() =>
          g
            ? go(2, row.i)
            : shortlist(
                `${row.name} · ${row.sub}`,
                rows.filter((t) => t.spec.assignee === row.user?.id).map((t) => t.id),
              )
        }
      >
        {g ? (
          <ProjectMark i={row.i} />
        ) : (
          <Avatar user={row.user} users={users} />
        )}
        <span>
          <b>{row.name}</b>
          <small>{g ? `${row.tasks.length} 项任务` : row.sub}</small>
        </span>
      </button>
    );
    return (
      <>
        <div className="row when">
          <div className="row week">
            <strong>{weekLabel}</strong>
            <button
              className="ico"
              title="上一时段"
              aria-label="上一时段"
              onClick={() => setWeekOffset((w) => w - step)}
            >
              <Icon name="back" />
            </button>
            <button
              className="ico"
              title="下一时段"
              aria-label="下一时段"
              onClick={() => setWeekOffset((w) => w + step)}
            >
              <Icon name="next" />
            </button>
            <button className="btn" onClick={() => setWeekOffset(0)}>
              本周
            </button>
          </div>
          <div className="row toolsEnd space">
            <button
              className={"picker" + (project >= 0 ? " chosen" : "")}
              title="筛选项目"
              aria-label="筛选项目"
              onClick={() => setDialog({ kind: "picker" })}
            >
              <Icon name="box" />
              <span className="pickertext">
                {project >= 0 ? projects[project]?.name : "全部项目"}
              </span>
              <Icon name="down" />
            </button>
            <i className="line" />
            <div className="switch" role="group" aria-label="日程分组">
              {["按成员", "按项目"].map((x, i) => (
                <button
                  key={x}
                  className={group === i ? "on" : ""}
                  aria-pressed={group === i}
                  onClick={() => setGroup(i)}
                >
                  {x}
                </button>
              ))}
            </div>
          </div>
        </div>
        {mobile ? (
          <div className="agenda">
            {rowsOf.map((row) => (
              <div className="agrow" key={row.key}>
                {who(row)}
                <div>
                  {row.tasks.length ? (
                    bars(withLanes(row.tasks))
                  ) : (
                    <small>暂无排期</small>
                  )}
                </div>
              </div>
            ))}
            {!rowsOf.length && <div className="empty">暂无排期</div>}
          </div>
        ) : (
          <div className="calendar">
            <div className="calrow weekhead">
              <div className="first" style={{ gridArea: "1/1" }}>
                {g ? "项目" : "成员"}
                <span className="count">{rowsOf.length}</span>
              </div>
              {cells(true)}
            </div>
            {rowsOf.map((row) => {
              const list = withLanes(row.tasks);
              const lanes = list.reduce((m, t) => Math.max(m, t.lane), 1);
              return (
                <div
                  className="calrow"
                  key={row.key}
                  style={{ "--lanes": lanes } as CSSProperties}
                >
                  {who(row)}
                  {cells(false)}
                  {bars(list)}
                </div>
              );
            })}
            {!scope.length && <div className="empty">暂无排期</div>}
          </div>
        )}
        <div className="foot">
          {projects.map((p, i) => (
            <button
              key={p.id}
              className={project === i ? "chosen" : ""}
              title={project === i ? "取消按此项目筛选" : "按此项目筛选"}
              onClick={() => go(0, project === i ? -1 : i)}
            >
              <i className={"p" + i} />
              {p.name}
            </button>
          ))}
          <span>
            <i className="dotdash" />
            待办
          </span>
          <span className="footnote">{mobile ? "按实际截止日显示" : "斜纹为休息日，班为周末补班"}</span>
        </div>
      </>
    );
  }
  function RequirementsView() {
    const publishedAndPending = requirementLinks.filter((r) => r.stage !== "draft");
    return (
      <>
        {isTl && (
          <div className="row when" style={{ marginBottom: 16 }}>
            <button className="btn" onClick={() => setDialog({ kind: "standardize" })}>
              <Icon name="doc" />
              标准化草稿
            </button>
            <button
              className="btn"
              onClick={() => {
                setBatchRows([emptyRow(), emptyRow()]);
                setDialog({ kind: "batch" });
              }}
            >
              <Icon name="board" />
              批量派发
            </button>
            <button className="btn" onClick={() => setDialog({ kind: "templates" })}>
              <Icon name="box" />
              组织模板 {templates.length ? `· ${templates.length}` : ""}
            </button>
          </div>
        )}
        {isTl && (
          <>
            <h3 className="section">私有草稿 · {drafts.length}</h3>
            {drafts.length ? (
              <div className="list">
                {drafts.map((d) => (
                  <button
                    key={d.id}
                    className="option"
                    onClick={() => {
                      setOwner(d.spec.assignee ?? "");
                      setDialog({ kind: "edit", draft: d });
                    }}
                  >
                    <Icon name="doc" />
                    <span className="txt">{d.spec.title || d.spec.goal}</span>
                    <small>继续编辑</small>
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty">暂无草稿</div>
            )}
          </>
        )}
        <h3 className="section">需求 · {publishedAndPending.length}</h3>
        {publishedAndPending.length ? (
          <div className="list">
            {publishedAndPending.map((r) => {
              return (
                <button key={r.id} className="option" onClick={() => openRequirement(r.id)}>
                  <Icon name="doc" />
                  <span className="txt">
                    <b>{r.title || `需求 #${r.id}`}</b>
                    <small>
                      {stageName[r.stage ?? "pending"] ?? r.stage} · v{r.current}
                      {r.review === "approved"
                        ? " · 评审通过"
                        : r.review === "rejected"
                          ? " · 评审未过"
                          : ""}
                    </small>
                  </span>
                  <small>查看</small>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="empty">
            {isTl ? "暂无需求，可从草稿派发或点击「标准化草稿」。" : "暂无关联的活跃需求。"}
          </div>
        )}
        <h3 className="section">已派发任务 · {rows.length}</h3>
        <ListView list={rows} />
      </>
    );
  }

  /* ---------- 弹窗内容 ---------- */
  function editFormFields(d?: Draft) {
    const s = d?.spec ?? {};
    const devs = users.filter((u) => u.roles.includes("dev"));
    return (
      <>
        <label>
          需求标题
          <input
            name="title"
            maxLength={120}
            defaultValue={s.title ?? ""}
            placeholder="简短描述预期结果"
          />
        </label>
        <label>
          需求描述
          <textarea
            name="goal"
            required
            defaultValue={s.goal ?? ""}
            placeholder="用户在什么场景下，需要完成什么？"
          />
        </label>
        <label>
          验收标准
          <textarea
            name="acceptance"
            required
            defaultValue={s.acceptance ?? ""}
            placeholder="写下可验证的结果"
          />
        </label>
        <div className="grid">
          <label>
            所属项目
            {/* 项目归属可填已有项目名，也可填写新项目名：需求创建时服务端按名称
                匹配，命中即归属、未命中即新建（判定与落库都在服务端）。
                直接派发任务（不建需求）要求项目已存在，新建走需求创建这条路径 */}
            <input
              name="project"
              list="project-names"
              required
              defaultValue={
                s.project ??
                projects.find((p) => p.id === s.projectId)?.name ??
                ""
              }
              placeholder="选择已有项目或输入新项目名"
              onChange={(e) => {
                const next = projects.find(p => p.name === e.target.value)?.owner ?? devs[0]?.id ?? "";
                setOwner(next);
              }}
            />
            <datalist id="project-names">
              {projects.map((p) => (
                <option key={p.id} value={p.name} />
              ))}
            </datalist>
          </label>
          <label>
            负责人
            <select
              name="assignee"
              value={owner}
              onChange={(e) => { setOwner(e.target.value); }}
            >
              {devs.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            优先级
            <select name="priority" defaultValue={s.priority ?? "P1"}>
              {["P0", "P1", "P2", "P3"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            难度
            <select name="difficulty" defaultValue={s.difficulty ?? "中等"}>
              {["简单", "中等", "复杂", "高复杂"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            预计工期
            <select
              name="days"
              defaultValue={String(s.days ?? 1)}
              onChange={(e) => refreshDue(e.currentTarget)}
            >
              {["0", "1", "2", "3"].map((v) => (
                <option key={v} value={v}>
                  T+{v}
                </option>
              ))}
            </select>
          </label>
          <label>
            截止日期（中国工作日）
            <input
              type="date"
              name="due"
              data-inherited={!!s.due}
              data-manual={!!s.due}
              onChange={e => { e.currentTarget.dataset.manual = String(!!e.target.value); showDueHint(e.currentTarget); }}
              required
              defaultValue={
                s.due || suggestedDue(s.days ?? 1)
              }
            />
            <small role="status">{dueHint(s.due)}</small>
          </label>
        </div>
      </>
    );
  }
  function actionForm(type: string) {
    const cached = formCache.current[`${task?.id}:${type}`] ?? {};
    const v = (k: string) => (typeof cached[k] === "string" ? (cached[k] as string) : "");
    const placeholder: Record<string, string> = {
      withdraw: "请填写撤回原因",
      claim: "可补充说明",
      progress: "补充说明（可选）",
      submit: "交付说明（可选）",
      pass: "可补充说明",
      fail: "填写退回原因与修改建议",
      reject: "填写打回原因与修改建议",
      accept: "可补充说明",
    };
    return (
      <form id="actform" onSubmit={(e) => submitAction(e, type)}>
        <h3 style={{ margin: "0 0 16px" }}>{task?.spec.title}</h3>
        {type === "withdraw" && <p>确认撤回 #{task?.id}？任务将移出待办，保留历史，不能再领取。</p>}
        {type === "progress" && (
          <>
            <label>
              已完成
              <textarea
                name="done"
                defaultValue={v("done")}
                placeholder="本轮完成了什么"
              />
            </label>
            <label>
              阻塞
              <textarea
                name="blocked"
                defaultValue={v("blocked")}
                placeholder="新增或更新阻塞原因；留空则保留当前阻塞状态"
              />
            </label>
            {task && isBlocked(task) && (
              <label className="checkline">
                <input type="checkbox" name="unblock" value="on" /> 解除当前阻塞（当前：
                {task.active_blocked?.blocked ?? task.latest_progress?.blocked}）
              </label>
            )}
            <label>
              下一步
              <textarea
                name="next"
                defaultValue={v("next")}
                placeholder="接下来准备做什么"
              />
            </label>
            <div className="grid">
              <label>
                预计完成
                <input type="date" name="eta" defaultValue={v("eta")} />
              </label>
              <label>
                风险
                <input
                  name="risk"
                  defaultValue={v("risk")}
                  placeholder="需要提前关注的风险"
                />
              </label>
            </div>
          </>
        )}
        {type === "submit" && (
          <>
            <label>
              交付版本
              <input
                name="revision"
                required
                defaultValue={v("revision")}
                placeholder="代码版本、提交号或分支"
              />
            </label>
            <label>
              测试结果
              <textarea
                name="tests"
                required
                defaultValue={v("tests")}
                placeholder="测试范围与结果"
              />
            </label>
            <label>
              证据
              <textarea
                name="evidence"
                defaultValue={v("evidence")}
                placeholder="截图、日志或附件引用（可选）"
              />
            </label>
          </>
        )}
        {type==="accept" && task?.spec.requirement && task.spec.requirementVersion &&
          visible.filter(t=>t.spec.requirement===task.spec.requirement).length===1 &&
          reqs.some(r=>r.id===task.spec.requirement && r.current===task.spec.requirementVersion) &&
          <label className="row"><input type="checkbox" name="complete"/>同时确认需求 #{task.spec.requirement} v{task.spec.requirementVersion} 整体验收（分别留档）</label>}
        <label>
          {type === "progress" ? "备注" : "说明"}
          <textarea name="note" defaultValue={v("note")} placeholder={placeholder[type]} />
        </label>
      </form>
    );
  }
  function detailBody(t: TaskView) {
    const ns = nextStep(t, users, tlUser);
    const rejects = t.history.filter(
      (h) => h.kind === "reject" || h.kind === "fail",
    );
    const lp = t.latest_progress;
    return (
      <>
        <h2>{t.spec.title}</h2>
        {t.spec.requirement && <p>执行基线 · R-{t.spec.requirement} v{t.spec.requirementVersion}</p>}
        {t.dependencies?.map((d,i)=><p key={i}>前置依赖 · {d.satisfied?"已满足":"等待中"} · 协调人 {nameOf(d.coordinator)}</p>)}
        {isTl && t.status<3 && <form className="row" onSubmit={e=>{
          e.preventDefault();
          runReq("/api/tasks/"+t.id+"/dependencies",{version:t.version,upstream:Number(new FormData(e.currentTarget).get("upstream"))},"前置依赖已记录");
        }}>
          <select name="upstream" required aria-label="前置任务" defaultValue="">
            <option value="">选择前置任务</option>
            {visible.filter(u=>u.id!==t.id).map(u=><option key={u.id} value={u.id}>T-{u.id} {u.spec.title}</option>)}
          </select><button disabled={busy} className="btn">添加依赖</button>
        </form>}
        <Tags t={t} />
        <div className="grid props">
          <span>
            <small>状态</small>
            <StateBadge s={t.status} />
          </span>
          <span>
            <small>负责人</small>
            <Avatar user={userOf(t.spec.assignee)} users={users} />
            {nameOf(t.spec.assignee)}
          </span>
          <span>
            <small>优先级</small>
            <Priority p={t.spec.priority} />
          </span>
          <span>
            <small>工期</small>T+{t.spec.days}
          </span>
          <span>
            <small>截止</small>
            {fmtDue(t.spec.due)}
            {t.spec.requestedDue && <small>原定 {t.spec.requestedDue}，休息日顺延</small>}
          </span>
          <span>
            <small>打回</small>
            {t.returns} 次
          </span>
          <span>
            <small>版本</small>v{t.version}
          </span>
        </div>
        {t.status !== 3 && ns && (
          <div className="nextact">
            <b>下一个动作</b>
            {ns.userId && !t.next_step && <Avatar user={userOf(ns.userId)} users={users} />}
            <span className="who">{t.next_step?.actor_name ?? ns.name}</span>
            <span>{t.next_step?.summary ?? ns.text}</span>
            {ns.agent && <AgentTag />}
          </div>
        )}
        {(() => {
          const aux: { label: string; icon: string; open: () => void }[] = [];
          aux.push(...transferActions(t));
          if (t.allowed_actions?.includes("move"))
            aux.push({
              label: "移动项目",
              icon: "box",
              open: () => setDialog({ kind: "move", id: t.id }),
            });
          if (t.status === 0 || t.status === 1) {
            if (t.allowed_actions?.includes("schedule_direct"))
              aux.push({
                label: "直接调整排期",
                icon: "cal",
                open: () => setDialog({kind: "schedule", id: t.id, action: "direct"}),
              });
            if (t.allowed_actions?.includes("schedule_apply"))
              aux.push({
                label: "申请调整工期",
                icon: "cal",
                open: () =>
                  setDialog({ kind: "schedule", id: t.id, action: "apply" }),
              });
            if (isTl) {
              const pendSch = t.schedule_requests.find(
                (r) => r.status === "pending",
              );
              if (pendSch) {
                aux.push({
                  label: "批准工期",
                  icon: "check",
                  open: () =>
                    setDialog({ kind: "schedule", id: t.id, action: "approve", request: pendSch.id }),
                });
                aux.push({
                  label: "驳回工期",
                  icon: "stop",
                  open: () =>
                    setDialog({ kind: "schedule", id: t.id, action: "reject", request: pendSch.id }),
                });
              }
            }
          }
          if (t.status === 1) {
            if (t.allowed_actions?.includes("design_submit"))
              aux.push({
                label: "提交技术方案",
                icon: "doc",
                open: () =>
                  setDialog({ kind: "design", id: t.id, action: "submit" }),
              });
            if (isTl) {
              const pendDes = t.design_reviews.find(
                (d) => d.status === "pending" && (!board || d.author !== board.me.id),
              );
              if (pendDes) {
                aux.push({
                  label: "批准方案",
                  icon: "check",
                  open: () =>
                    setDialog({ kind: "design", id: t.id, action: "approve", request: pendDes.id }),
                });
                aux.push({
                  label: "退回方案",
                  icon: "stop",
                  open: () =>
                    setDialog({ kind: "design", id: t.id, action: "reject", request: pendDes.id }),
                });
              }
            }
          }
          if (t.status === 2 && (isTl || isReview)) {
            const latest = t.submissions[t.submissions.length - 1];
            if (latest)
              aux.push({
                label: "Agent 审核建议",
                icon: "agent",
                open: () =>
                  setDialog({
                    kind: "agentreview",
                    id: t.id,
                    submission: latest.id,
                  }),
              });
          }
          if (!aux.length) return null;
          return (
            <div className="auxacts">
              <small className="auxlabel">更多操作</small>
              {aux.map((a) => (
                <button key={a.label} className="tiny" onClick={a.open}>
                  <Icon name={a.icon} />
                  {a.label}
                </button>
              ))}
            </div>
          );
        })()}
        {lp && t.status !== 3 && (
          <>
            <h3>最新进度</h3>
            <div className="proof">
              <p>
                {[
                  lp.done && `已完成：${lp.done}`,
                  lp.blocked && `阻塞：${lp.blocked}`,
                  lp.next && `下一步：${lp.next}`,
                  lp.eta && `预计完成：${lp.eta}`,
                  lp.risk && `风险：${lp.risk}`,
                  lp.note && `备注：${lp.note}`,
                ]
                  .filter(Boolean)
                  .join("\n") || "暂无内容"}
              </p>
              <small>
                {nameOf(lp.reporter)} · {fmtTime(lp.created)}
                {!t.progress_updated && " · 超过 3 天未更新"}
              </small>
            </div>
          </>
        )}
        <h3>需求描述</h3>
        <p>{t.spec.goal}</p>
        <h3>验收标准</h3>
        <p>{t.spec.acceptance}</p>
        {rejects.length > 0 && (
          <>
            <h3>打回记录</h3>
            {rejects.map((r, i) => (
              <div className="rejitem" key={i}>
                <b>{nameOf(r.actor)}</b> · {kindLabel[r.kind] ?? r.kind} ·{" "}
                {fmtTime(r.at)}
                {r.detail.note ? <p>{String(r.detail.note)}</p> : null}
                <small>重新提交时请在交付说明中逐条回应打回理由。</small>
              </div>
            ))}
          </>
        )}
        {t.submissions.length > 0 && (
          <>
            <h3>交付记录</h3>
            {t.submissions.map((s) => (
              <div className="proof" key={s.id}>
                <div className="row between">
                  <b>第 {s.round} 轮</b>
                  <span
                    className={
                      "tag " +
                      (s.status === "accepted"
                        ? "green"
                        : s.status === "failed" || s.status === "rejected"
                          ? "red"
                          : "")
                    }
                  >
                    {subStatus[s.status] ?? s.status}
                  </span>
                </div>
                <p>交付版本：{s.revision}</p>
                <p>测试结果：{s.tests}</p>
                {s.evidence && <p>证据：{s.evidence}</p>}
                <small>
                  {nameOf(s.actor)} · {fmtTime(s.created)}
                  {s.reviewer &&
                    ` · 初审 ${nameOf(s.reviewer)} ${fmtTime(s.reviewed_at)}`}
                  {s.acceptor &&
                    ` · 验收 ${nameOf(s.acceptor)} ${fmtTime(s.accepted_at)}`}
                </small>
              </div>
            ))}
          </>
        )}
        {(t.transfer_requests ?? []).length > 0 && (
          <>
            <h3>任务转接记录</h3>
            {(t.transfer_requests ?? []).map((r) => (
              <div className="proof" key={r.id}>
                <div className="row between">
                  <b>{schStatus[r.status] ?? r.status}</b>
                  <small>{fmtTime(r.created)}</small>
                </div>
                <p>
                  {nameOf(r.from_assignee)} → {nameOf(r.to_assignee)}（由{" "}
                  {nameOf(r.requester)} 发起）
                </p>
                <p>{r.reason}</p>
                {r.decided_by && (
                  <small>
                    {nameOf(r.decided_by)} · {fmtTime(r.decided_at)}
                    {r.note ? ` · ${r.note}` : ""}
                  </small>
                )}
              </div>
            ))}
          </>
        )}
        {t.schedule_requests.length > 0 && (
          <>
            <h3>工期申请</h3>
            {t.schedule_requests.map((r) => (
              <div className="proof" key={r.id}>
                <div className="row between">
                  <b>{schStatus[r.status] ?? r.status}</b>
                  <small>{fmtTime(r.created)}</small>
                </div>
                <p>{r.reason}</p>
                <p>
                  申请改为：{r.new_days != null ? `工期 T+${r.new_days}` : ""}
                  {r.new_due ? ` 截止 ${r.new_due}` : ""}
                  {r.before
                    ? `（原 ${r.before.days != null ? `T+${r.before.days}` : ""}${
                        r.before.due ? ` / ${r.before.due}` : ""
                      }）`
                    : ""}
                </p>
                {r.reviewer && (
                  <small>
                    {nameOf(r.reviewer)} · {fmtTime(r.reviewed_at)}
                    {r.after
                      ? ` · 已更新为 T+${r.after.days ?? r.before?.days ?? "—"} / ${
                          r.after.due ?? r.before?.due ?? "—"
                        }`
                      : ""}
                  </small>
                )}
              </div>
            ))}
          </>
        )}
        {t.design_reviews.length > 0 && (
          <>
            <h3>技术方案</h3>
            {t.design_reviews.map((d) => (
              <div className="proof" key={d.id}>
                <div className="row between">
                  <b>
                    {designStatus[d.status] ?? d.status}
                    {d.stale ? " · 已过期" : ""}
                  </b>
                  <small>{fmtTime(d.created)}</small>
                </div>
                <p>{d.content}</p>
                {d.attachment && <p>附件引用：{d.attachment}</p>}
                {d.requirement != null && (
                  <small>需求 #{d.requirement} v{d.version}</small>
                )}
                <small>
                  {nameOf(d.author)} · {fmtTime(d.created)}
                  {d.reviewer &&
                    ` · 评审 ${nameOf(d.reviewer)} ${fmtTime(d.reviewed_at)}`}
                </small>
                {d.status === "rejected" && d.note && (
                  <p className="danger">{d.note}</p>
                )}
                {d.stale && (
                  <small className="danger">
                    需求版本已变更，本方案已过期，请按最新版本重新提交。
                  </small>
                )}
              </div>
            ))}
          </>
        )}
        <h3>任务动态</h3>
        {t.history.map((h, i) => {
          const d = h.detail ?? {};
          const extra =
            h.kind === "submit"
              ? `交付版本 ${d.revision ?? ""}　测试 ${d.tests ?? ""}${
                  d.evidence ? `　证据 ${d.evidence}` : ""
                }`
              : h.kind === "progress"
                ? progressSummary(d)
                : typeof d.note === "string"
                  ? d.note
                  : "";
          return (
            <div className="event" key={i}>
              <div className="txt">
                {nameOf(h.actor)} · {kindLabel[h.kind] ?? actLabel[h.kind] ?? h.kind}{" "}
                · {fmtTime(h.at)}
                {extra && <small>{extra}</small>}
              </div>
            </div>
          );
        })}
      </>
    );
  }
  // 需求历史版本字段差异对比（PRD：任意两个版本字段差异）
  function ReqDiffBody({ req }: { req: Requirement }) {
    const versions = req.versions ?? [];
    const [a, setA] = useState(versions[0]?.version ?? 1);
    const [b, setB] = useState(versions.at(-1)?.version ?? 1);
    const va = versions.find((v) => v.version === a);
    const vb = versions.find((v) => v.version === b);
    const labels: [keyof Spec, string][] = [
      ["title", "标题"],
      ["goal", "需求描述"],
      ["acceptance", "验收标准"],
      ["priority", "优先级"],
      ["difficulty", "难度"],
      ["days", "工期"],
      ["due", "截止日期"],
      ["assignee", "负责人"],
      ["deliverable", "交付项"],
    ];
    return (
      <>
        <div className="grid">
          <label>
            版本 A
            <select value={a} onChange={(e) => setA(Number(e.target.value))}>
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                </option>
              ))}
            </select>
          </label>
          <label>
            版本 B
            <select value={b} onChange={(e) => setB(Number(e.target.value))}>
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                </option>
              ))}
            </select>
          </label>
        </div>
        {va && vb ? (
          <div className="list" style={{ marginTop: 12 }}>
            {labels.map(([k, label]) => {
              const x = va.spec[k],
                y = vb.spec[k];
              const same = JSON.stringify(x ?? "") === JSON.stringify(y ?? "");
              return (
                <div
                  className="option"
                  key={String(k)}
                  style={same ? undefined : { borderColor: "var(--c)" }}
                >
                  <span className="txt" style={{ width: "100%" }}>
                    <b>
                      {label}
                      {same ? "" : " · 有变更"}
                    </b>
                    <small>
                      v{va.version}：{x === undefined || x === "" ? "（空）" : String(x)}
                    </small>
                    {!same && (
                      <small className="danger">
                        v{vb.version}：{y === undefined || y === "" ? "（空）" : String(y)}
                      </small>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="empty">版本记录缺失</p>
        )}
      </>
    );
  }
  // 批量派发表单：切换「引用需求编号」时同步刷新该需求的标题/项目/负责人等字段，
// 避免沿用上一需求的数据导致错派（P1-03）。行内字段可继续手动覆盖
    function emptyRow(r?: Requirement): BatchRow {
      const s = r ? reqSpecOf(r) : {};
      return {
        reqId: r ? String(r.id) : "",
        version: r?.current,
        title: s.title ?? "",
        deliverable: s.deliverable ?? "",
        project: projectIdOf(s.project, s.projectId),
        assignee: s.assignee ?? "",
        priority: s.priority ?? "P1",
        difficulty: s.difficulty ?? "中等",
        days: String(s.days ?? 1),
        due: s.due || suggestedDue(s.days ?? 1),
        manualDue: !!s.due,
        inheritedDue: !!s.due,
        goal: s.goal ?? "",
        acceptance: s.acceptance ?? "",
      };
    };
  function batchBody() {
    const rows = batchRows;
    const setRows = setBatchRows;
    function patch(i: number, p: Partial<BatchRow>) {
      setRows(rs => rs.map((r, j) => {
        if (j !== i) return r;
        const next = { ...r, ...p };
        if ("due" in p) next.manualDue = !!p.due;
        if ("days" in p) next.manualDue = false;
        if (!next.manualDue && "days" in p)
          next.due = suggestedDue(Number(next.days));
        return next;
      }));
    }
    // 手动修改需求编号后，按编号拉取当前版本快照并回填该行（找不到则只清编号提示）
    function loadRequirement(i: number, raw: string) {
      patch(i, { reqId: raw, version: undefined });
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      const known = reqs.find((r) => r.id === id);
      const apply = (r: Requirement) => setRows(rs => rs.map((entry, index) =>
        index === i && entry.reqId === raw ? emptyRow(r) : entry));
      if (known) {
        // 列表项有 spec；若缺则按需拉详情
        if (known.spec) {
          apply(known);
          return;
        }
        void request(`/api/requirements/${id}`)
          .then((d) => apply(d as Requirement))
          .catch(() => toast(`需求 #${id} 不可见或不存在`));
      } else {
        void request(`/api/requirements/${id}`)
          .then((d) => apply(d as Requirement))
          .catch(() => toast(`需求 #${id} 不可见或不存在`));
      }
    }
    function submit() {
      const items: BatchItem[] = [];
      for (const r of rows) {
        if (r.reqId && !r.version) {
          setFormError("请等待需求加载完成或检查需求编号");
          return;
        }
        if (!r.reqId && !r.title) continue;
        if (!r.reqId && (!r.goal || !r.acceptance || !r.due)) {
          setFormError("未引用需求的行必须填写标题、业务目标、验收标准与截止日期");
          return;
        }
        items.push({
          ...(r.reqId ? { requirement: Number(r.reqId), version: r.version } : {}),
          ...(r.project ? { project: r.project } : {}),
          ...(r.title ? { title: r.title } : {}),
          ...(r.deliverable ? { deliverable: r.deliverable } : {}),
          ...(r.goal ? { goal: r.goal } : {}),
          ...(r.acceptance ? { acceptance: r.acceptance } : {}),
          ...(r.assignee ? { assignee: r.assignee } : {}),
          ...(r.priority ? { priority: r.priority } : {}),
          ...(r.difficulty ? { difficulty: r.difficulty } : {}),
          ...(r.days !== "" ? { days: Number(r.days) } : {}),
          ...(r.due && (r.manualDue || r.inheritedDue) ? { due: r.due } : {}),
        });
      }
      if (!items.length) {
        setFormError("请至少填写一项派发内容");
        return;
      }
      setFormError("");
      submitBatchItems(items);
    }
    const devs = users.filter((u) => u.roles.includes("dev"));
    return (
      <>
        <p style={{ margin: "0 0 12px" }}>
          每项可引用一条需求（取其当前版本），或直接给全量字段；切换需求编号会同步刷新标题、项目与负责人。assignee 留空由项目默认负责人解析。任一项无效整批拒绝。
        </p>
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn"
            type="button"
            onClick={() => setRows((rs) => [...rs, emptyRow()])}
          >
            <Icon name="plus" /> 增加一项
          </button>
          {rows.length > 1 && (
            <button
              className="btn"
              type="button"
              onClick={() => setRows((rs) => rs.slice(0, -1))}
            >
              <Icon name="x" /> 减少一项
            </button>
          )}
        </div>
        {rows.map((r, i) => (
          <div className="batchitem" key={i}>
            <small className="batchno">第 {i + 1} 项</small>
            <div className="grid">
              <label>
                引用需求编号（可选）
                <input
                  name={`b_req_${i}`}
                  value={r.reqId}
                  placeholder="留空则用下方字段"
                  onChange={(e) => loadRequirement(i, e.target.value)}
                />
              </label>
              <label>
                标题
                <input
                  name={`b_title_${i}`}
                  value={r.title}
                  onChange={(e) => patch(i, { title: e.target.value })}
                />
              </label>
              <label>
                交付项（同一需求版本可拆多项，去重按此区分）
                <input
                  name={`b_deliverable_${i}`}
                  value={r.deliverable}
                  placeholder="如 Android 登录回跳；留空取标题"
                  onChange={(e) => patch(i, { deliverable: e.target.value })}
                />
              </label>
              <label>
                所属项目
                <select
                  name={`b_project_${i}`}
                  value={r.project}
                  onChange={(e) => patch(i, { project: e.target.value })}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                负责人（可留空取默认）
                <select
                  name={`b_assignee_${i}`}
                  value={r.assignee}
                  onChange={(e) => patch(i, { assignee: e.target.value })}
                >
                  <option value="">项目默认负责人</option>
                  {devs.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                优先级
                <select
                  name={`b_priority_${i}`}
                  value={r.priority}
                  onChange={(e) => patch(i, { priority: e.target.value })}
                >
                  {["P0", "P1", "P2", "P3"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                难度
                <select
                  name={`b_difficulty_${i}`}
                  value={r.difficulty}
                  onChange={(e) => patch(i, { difficulty: e.target.value })}
                >
                  {["简单", "中等", "复杂", "高复杂"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label>
                预计工期
                <select
                  name={`b_days_${i}`}
                  value={r.days}
                  onChange={(e) =>
                    patch(i, { days: e.target.value })
                  }
                >
                  {[0, 1, 2, 3].map((v) => (
                    <option key={v} value={v}>
                      T+{v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                截止日期（中国工作日）
                <input
                  type="date"
                  name={`b_due_${i}`}
                  value={r.due}
                  onChange={(e) => patch(i, { due: e.target.value })}
                />
                <small role="status">{dueHint(r.due)}</small>
              </label>
            </div>
            <label>
              业务目标（引用需求时可留空取快照）
              <textarea
                name={`b_goal_${i}`}
                value={r.goal}
                onChange={(e) => patch(i, { goal: e.target.value })}
              />
            </label>
            <label>
              验收标准（引用需求时可留空取快照）
              <textarea
                name={`b_acceptance_${i}`}
                value={r.acceptance}
                onChange={(e) => patch(i, { acceptance: e.target.value })}
              />
            </label>
          </div>
        ))}
        {formError && (
          <small className="danger" role="alert">
            {formError}
          </small>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" type="button" onClick={close}>
            关闭
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={busy}
            onClick={submit}
          >
            预览派发 <Icon name="arrow" />
          </button>
        </div>
      </>
    );
  }
  function SearchBody() {
    const [q, setQ] = useState("");
    const query = q.trim().toLowerCase();
    const id = /^(t-|r-|#)?(\d+)$/.exec(query);
    const list = query
      ? visible.filter((t) =>
          id
            ? id[1] !== "r-" && t.id === Number(id[2])
            : [t.spec.title, projectName(t), nameOf(t.spec.assignee)]
                .join(" ")
                .toLowerCase()
                .includes(query),
        )
      : [];
    const matches = query
      ? requirementLinks.filter((r) =>
          id
            ? (!id[1] || id[1] === "r-") && r.id === Number(id[2])
            : [r.title, r.project].join(" ").toLowerCase().includes(query),
        )
      : [];
    return (
      <>
        <input
          data-autofocus
          placeholder="标题、项目、负责人或编号（T-12、R-3）"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="搜索任务与需求"
        />
        <div className="results">
          {matches.map((r) => (
            <button key={r.id} className="option" onClick={() => openRequirement(r.id)}>
              <span className="id">R-{r.id}</span>
              <span className="txt">{r.title}</span>
              <small>需求 · v{r.current}</small>
            </button>
          ))}
          {list.map((t) => (
            <button key={t.id} className="option" onClick={() => detail(t.id)}>
              <span className="id">T-{t.id}</span>
              <span className="txt">{t.spec.title}</span>
              <small>
                {projectName(t)} · {nameOf(t.spec.assignee)}
              </small>
            </button>
          ))}
          {!list.length && !matches.length && (
            <p className="empty">{query ? "未找到可见任务或需求" : "输入关键词开始搜索"}</p>
          )}
        </div>
      </>
    );
  }

  function FilterBody() {
    const [p, setP] = useState(person);
    const [pr, setPr] = useState(priority);
    const devs = users.filter((u) => u.roles.includes("dev"));
    return (
      <>
        {isDev ? null : (
          <label>
            负责人
            <select value={p} onChange={(e) => setP(e.target.value)}>
              <option value="">全部成员</option>
              {devs.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          优先级
          <select value={pr} onChange={(e) => setPr(Number(e.target.value))}>
            <option value={-1}>全部优先级</option>
            <option value={0}>P0</option>
            <option value={1}>P1</option>
            <option value={2}>P2</option>
            <option value={3}>P3</option>
          </select>
        </label>
        <button
          className="btn primary"
          type="button"
          onClick={() => {
            setPerson(p);
            setPriority(pr);
            close();
          }}
        >
          应用筛选
        </button>
      </>
    );
  }
  function dialogContent(d: Dialog): {
    label: string;
    title: ReactNode;
    body: ReactNode;
    footer?: ReactNode;
    side?: boolean;
  } {
    switch (d.kind) {
      case "detail": {
        const t = board?.tasks.find((x) => x.id === d.id);
        if (!t)
          return { label: "任务", title: "任务", body: <p>任务不存在或不可见</p> };
        return {
          label: `任务 #${t.id} ${t.spec.title}`,
          side: true,
          title: (
            <span className="row">
              <span className="project">
                <ProjectMark i={projectColorIndex(t)} />
                {projectName(t)}
              </span>
              <span className="id">#{t.id}</span>
            </span>
          ),
          body: detailBody(t),
          footer: actions.length ? (
            <>
              {actions.map((a) => (
                <span className="row agap" key={a}>
                  <button
                    className={
                      "btn" +
                      (a === "reject" || a === "withdraw" ? " danger" : a === "submit" || a === "accept" ? " primary" : "")
                    }
                    onClick={() => change(a)}
                  >
                    {actLabel[a]}
                    {a === "submit" || a === "accept" ? <Icon name="arrow" /> : null}
                  </button>
                  {isDev && ["claim", "progress", "submit"].includes(a) && (
                    <AgentTag />
                  )}
                </span>
              ))}
            </>
          ) : undefined,
        };
      }
      case "action": {
        const label = actLabel[d.type] ?? d.type;
        return {
          label,
          title: label,
          body: (
            <>
              {actionForm(d.type)}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => changeBack(d.id)}>
                返回
              </button>
              <button
                className="btn primary"
                type="submit"
                form="actform"
                disabled={busy}
              >
                {d.type === "withdraw" ? "确认撤回" : "确认"}
              </button>
            </>
          ),
        };
      }
      case "edit": {
        const isDraft = !!d.draft;
        return {
          label: isDraft ? "编辑草稿" : "新建需求",
          side: true,
          title: isDraft ? "编辑草稿" : "新建需求",
          body: (
            <>
              <form
                id="editform"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitEdit(e.currentTarget, d.draft, false);
                }}
              >
                {editFormFields(d.draft)}
              </form>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                取消
              </button>
              {isDraft && d.draft && (
                <>
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      saveDraftEdit(
                        d.draft!.id,
                        document.getElementById("editform") as HTMLFormElement | null,
                      )
                    }
                  >
                    保存修改
                  </button>
                  <button
                    className="btn danger"
                    type="button"
                    disabled={busy}
                    onClick={() => deleteDraft(d.draft!.id)}
                  >
                    删除草稿
                  </button>
                </>
              )}
              {!isDraft && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    submitEdit(document.getElementById("editform") as HTMLFormElement | null, undefined, true)
                  }
                >
                  保存草稿
                </button>
              )}
              <button
                className="btn primary"
                type="submit"
                form="editform"
                disabled={busy}
              >
                确认派发 <Icon name="arrow" />
              </button>
            </>
          ),
        };
      }
      case "signupReview": {
        const row = d.row;
        function decideSignup(approve: boolean) {
          if (!row || busy) return;
          const note = (document.getElementById("signup-note") as HTMLTextAreaElement | null)?.value.trim();
          void guarded(async () => {
            await request("/api/decide", {
              email: row.email, requestedAt: row.created, approve,
              ...(!approve && note ? { note } : {}),
            });
            close();
            toast(approve ? "已批准入组申请" : "已拒绝入组申请");
            await refresh();
          }, (e) => setFormError(message(e)));
        }
        return {
          label: "成员管理",
          title: "入组申请",
          body: row ? (
            <>
              <div className="option">
                <span className="txt" style={{ overflowWrap: "anywhere" }}>
                  <b>{row.name}</b><small>{row.email}</small>
                </span>
              </div>
              <p>申请时间 · {fmtTime(row.created)}</p>
              <p>批准后将以开发者身份加入团队，并收到设置密码的邮件。</p>
              <label>拒绝原因（可选，仅拒绝时发送）
                <textarea key={row.created} id="signup-note" maxLength={500} />
              </label>
              {formError && <p role="alert">{formError}</p>}
            </>
          ) : <p>{d.notice}</p>,
          footer: (
            <>
              <button className="btn" onClick={close}>关闭</button>
              {row && <>
                <button className="btn danger" disabled={busy} onClick={() => decideSignup(false)}>拒绝</button>
                <button className="btn primary" disabled={busy} onClick={() => decideSignup(true)}>批准加入</button>
              </>}
            </>
          ),
        };
      }
      case "members": {
        // 成员管理台：邀请、审核待审申请、调整角色、移除成员，统一在这里操作，
        // 不再只靠邮件链接才能审批。管理权归 TL 与 admin（组织管理员）。
        const meRoles = board?.me.roles ?? [];
        const canManage = meRoles.includes("tl") || meRoles.includes("admin");
        const roleOptions = [
          ["admin", "管理员"],
          ["tl", "负责人"],
          ["dev", "开发者"],
          ["review", "独立审核"],
        ] as const;
        // 按成员分别记录编辑中的角色：展开时取 editRoles[成员]，缺省回落到本人当前角色，
        // 点 A 的勾选不会连带改 B 的行
        const toggleRole = (member: string, current: string[], r: string) => {
          const cur = editRoles[member] ?? current;
          setEditRoles({
            ...editRoles,
            [member]: cur.includes(r)
              ? cur.filter((x) => x !== r)
              : [...cur, r],
          });
        };
        return {
          label: "成员管理",
          title: "成员管理",
          body: (
            <>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
              {canManage ? (
                <>
                  {mode === "supabase" ? (
                    <form onSubmit={submitInvite} className="grid">
                      <label>开发者邮箱
                        <input type="email" required value={inviteEmail}
                          onChange={e => { setInviteEmail(e.target.value); setInviteCode(""); }} />
                      </label>
                      <button disabled={busy} className="btn">生成邀请码</button>
                      {inviteCode && <label>请私下交给该邮箱本人，7 天内登录后输入
                        <input readOnly value={inviteCode} onFocus={e => e.target.select()} />
                      </label>}
                    </form>
                  ) : (mode === "local" || mode === "email") && <>
                  <form
                    id="inviteform"
                    onSubmit={submitInvite}
                    className="row"
                    style={{ marginBottom: 6 }}
                  >
                    <input
                      type="email"
                      name="invite-email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="对方@example.com 直接邀请入组"
                      style={{ flex: 1 }}
                    />
                    <button disabled={busy} className="btn">
                      发送邀请
                    </button>
                  </form>
                  <small style={{ display: "block", marginBottom: 14 }}>
                    受邀者点邮件链接设密码即完成注册，无需申请审批。
                  </small>

                  <h3 style={{ marginTop: 6 }}>待审申请 · {signups.length}</h3>
                  {signups.length ? (
                    signups.map((s) => (
                      <div className="option" key={s.id}>
                        <span className="txt" style={{ overflowWrap: "anywhere" }}>
                          <b>{s.name}</b>
                          <small>
                            {s.email} · {fmtTime(s.created)}
                          </small>
                        </span>
                        <button
                          className="tiny"
                          disabled={busy}
                          onClick={() => decideSignup(s.id, s.email, s.created, false)}
                        >
                          拒绝
                        </button>
                        <button
                          className="tiny primary"
                          disabled={busy}
                          onClick={() => decideSignup(s.id, s.email, s.created, true)}
                        >
                          批准
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="empty">暂无待审申请</p>
                  )}

                  </>}
                  <h3 style={{ marginTop: 16 }}>成员 · {users.length}</h3>
                  {users.map((u) => {
                    const open = visible.filter(
                      (t) => t.spec.assignee === u.id && t.status !== 3,
                    ).length;
                    const editing = u.id in editRoles;
                    const active = editRoles[u.id] ?? u.roles;
                    const changed = JSON.stringify(active) !== JSON.stringify(u.roles);
                    return (
                      <div className="option" key={u.id}>
                        <Avatar user={u} users={users} />
                        <span className="txt">
                          <b>{u.name}</b>
                          <small className="role">{roleLabel(active)}</small>
                        </span>
                        <small>{open > 0 ? `${open} 项未完成` : ""}</small>
                        {!editing ? (
                          <button
                            className="tiny"
                            disabled={busy}
                            onClick={() => setEditRoles({ ...editRoles, [u.id]: u.roles })}
                          >
                            改角色
                          </button>
                        ) : (
                          <div className="row">
                            {roleOptions.map(([r, label]) => (
                              <button
                                key={r}
                                type="button"
                                className={"tiny" + (active.includes(r) ? " on" : "")}
                                disabled={busy}
                                onClick={() => toggleRole(u.id, u.roles, r)}
                                title={`切换「${label}」`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="row">
                          {editing && changed && (
                            <button
                              className="tiny primary"
                              disabled={busy}
                              onClick={() => {
                                changeRoles(u.id, active);
                                const next = { ...editRoles };
                                delete next[u.id];
                                setEditRoles(next);
                              }}
                            >
                              保存
                            </button>
                          )}
                          {editing && (
                            <button
                              className="tiny"
                              disabled={busy}
                              onClick={() => {
                                const next = { ...editRoles };
                                delete next[u.id];
                                setEditRoles(next);
                              }}
                            >
                              取消
                            </button>
                          )}
                          {u.id !== board?.me.id && (
                            <button
                              className="tiny danger"
                              disabled={busy}
                              onClick={() => removeMember(u.id, u.name)}
                            >
                              移除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : (
                <p className="empty">当前身份无成员管理权限（需 TL 或管理员）。</p>
              )}
            </>
          ),
          footer: (
            <button className="btn" onClick={close}>
              关闭
            </button>
          ),
        };
      }
      case "connect": {
        // 安装方式选择界面：origin 取当前页面地址（服务挂在 nginx HTTPS 后，
        // 用户浏览器里的 URL 就是正确的服务地址，客户端直拼，无需服务端下发）。
        const origin = window.location.origin;
        const installCmd = `curl -fsSL ${origin}/skill/install | bash`;
        const agentPrompt = `请帮我全局安装 Xteam Skill（一次安装，本机所有 Agent 工具可用）：

1. 下载 ${origin}/skill/xteam.tar.gz。
2. 解压到 ~/.local/share/xteam-skill/xteam 作为唯一实体，确认该目录下直接存在 SKILL.md。若该目录已存在，先解压到临时目录再整体替换，不要留下新旧混合的文件。
3. 检测本机已安装的 Agent 工具，在各自的用户级 skills 目录下建立名为 xteam 的符号链接指向上述实体（目录不存在就创建）：
   - Claude Code → ~/.claude/skills/xteam
   - Codex → ~/.codex/skills/xteam
   - Qoder → ~/.qoder/skills/xteam
   - OpenCode → ~/.config/opencode/skill/xteam（注意是单数 skill）
   - Cursor → ~/.cursor/skills/xteam
   - Gemini CLI → ~/.gemini/skills/xteam
   - 通用约定目录（始终创建）→ ~/.agents/skills/xteam
   判断"已安装"的依据是对应配置目录（如 ~/.claude、~/.codex）或命令是否存在；你自己所属的工具也在清单内，不要漏掉。遇到清单外的工具先问我，不要猜路径。
   若某个位置已有同名条目但不是指向实体的软链接（例如旧的拷贝），先备份为 xteam.bak 再替换。若系统不支持软链接或该工具不跟随软链接，改为复制并明确告诉我。
4. 完成后用 ls -l 列出全部已建链接和实体路径作为验证，并确认通过任一链接都能读到 SKILL.md。
5. 以后升级只需重新下载并整体替换 ~/.local/share/xteam-skill/xteam，路径保持不变，所有链接自动生效。

安装完成后，告诉我下一步如何配置：把 export XTEAM_BASE_URL=${origin} 和 export XTEAM_TOKEN=... 写入我的 shell 配置（~/.zshrc）并重新打开终端。令牌由我自己填写，不要让我在对话里提供；安装过程不写入任何令牌。`;
        return {
          label: "Agent 接入",
          title: "Agent 接入",
          body: (
            <>
              <h2>使用 Xteam Skill</h2>
              <p style={{ margin: "12px 0" }}>
                在 Claude Code、Codex 或 DSH 中加载同一份 Skill（skills/xteam），使用本人的访问凭据。
              </p>
              <div className="switch" role="group" aria-label="安装方式">
                {([
                  ["self", "自己安装"],
                  ["agent", "让 AI 安装"],
                ] as const).map(([k, v]) => (
                  <button
                    key={k}
                    className={agentInstall === k ? "on" : ""}
                    aria-pressed={agentInstall === k}
                    onClick={() => setAgentInstall(k)}
                  >
                    {v}
                  </button>
                ))}
              </div>
              {agentInstall === "self" ? (
                <>
                  <small>在本机终端执行下面这条命令（脚本会自动下载并解压 Skill）：</small>
                  <div className="row" style={{ justifyContent: "space-between", margin: "8px 0 4px" }}>
                    <code>{installCmd}</code>
                    <button
                      className="tiny primary"
                      disabled={busy}
                      onClick={() => void copyText(installCmd, "安装命令已复制")}
                    >
                      复制
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <small>把下面这段话直接复制给 AI，让它替你完成安装：</small>
                  <div className="proof">“{agentPrompt}”</div>
                  <div className="row" style={{ justifyContent: "flex-end", margin: "4px 0" }}>
                    <button
                      className="tiny primary"
                      disabled={busy}
                      onClick={() => void copyText(agentPrompt, "话术已复制")}
                    >
                      复制
                    </button>
                  </div>
                </>
              )}
              <div className="proof">
                <small>
                  令牌与命令分离：上面的命令与话术都不含 token。访问凭据 XTEAM_TOKEN
                  请在「个人令牌」里单独申领，经环境变量提供，不要贴入聊天、日志或配置文件。
                </small>
              </div>
              <div className="proof">
                “
                {devScoped
                  ? "看看分给我的任务，领取优先级最高的一项。"
                  : "把移动端的登录回跳需求派给项目负责人，遇到阻塞时提醒我。"}
                ”
              </div>
              <h3>可用的命令</h3>
              <div className="proof">
                <p>
                  list · get · claim · progress · submit
                  <br />
                  progress 可附 --done / --next / --blocked / --eta / --risk；submit
                  需 --revision 与 --tests，可选 --evidence。
                </p>
                <small>
                  领取、同步进度与提交验收由开发者（或其
                  Agent）执行；TL 也可被派发并操作自己的任务。初审与打回/验收需人工独立审核或 TL
                  身份，派发需求需 TL 身份。
                </small>
              </div>
              <div className="nextact">
                <b>Agent 可执行</b>
                <AgentTag />
                <span>查看列表与详情、领取任务、同步进度、提交验收</span>
              </div>
            </>
          ),
          footer: (
            <button className="btn" onClick={close}>
              关闭
            </button>
          ),
        };
      }
      case "search":
        return {
          label: "搜索任务与需求",
          title: "搜索任务与需求",
          body: <SearchBody />,
        };
      case "inbox":
        return {
          label: "动态",
          title: "动态",
          body: inbox.length ? (
            <div className="list">
              {inbox.map((n) => {
                const t = board?.tasks.find((x) => x.id === n.task);
                const p = n.payload ?? {};
                return (
                  <button
                    key={n.id}
                    className="option"
                    onClick={() =>
                      t ? detail(t.id) : toast("任务不可见，无法打开")
                    }
                  >
                    {t ? (
                      <Avatar user={userOf(t.spec.assignee)} users={users} />
                    ) : (
                      <Icon name="inbox" />
                    )}
                    <span className="txt">
                      <b>
                        {String(
                          p.title ??
                            (n.task ? `任务 #${n.task}` : (kindLabel[n.event_kind] ?? n.event_kind)),
                        )}
                      </b>
                      <small>
                        {kindLabel[n.event_kind] ?? n.event_kind}
                        {typeof p.date === "string" ? ` · ${p.date}` : ""}
                        {p.note ? ` · ${String(p.note)}` : ""}
                      </small>
                    </span>
                    <small>{fmtTime(n.sent_at)}</small>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="empty">暂无新动态</p>
          ),
          footer: (
            <button className="btn" onClick={close}>
              关闭
            </button>
          ),
        };
      case "picker":
        return {
          label: "筛选项目",
          title: "筛选项目",
          body: (
            <div className="list">
              <button
                className="option"
                onClick={() => {
                  setProject(-1);
                  close();
                }}
              >
                <Icon name="box" />
                <span className="txt">全部项目</span>
                {project < 0 && <Icon name="check" />}
              </button>
              {projects.map((p, i) => (
                <button
                  key={p.id}
                  className="option"
                  onClick={() => {
                    setProject(i);
                    close();
                  }}
                >
                  <ProjectMark i={i} sm />
                  <span className="txt">{p.name}</span>
                  {project === i && <Icon name="check" />}
                </button>
              ))}
            </div>
          ),
        };
      case "filter":
        return {
          label: "筛选任务",
          title: "筛选任务",
          body: <FilterBody />,
          footer: (
            <>
              <button
                className="btn"
                onClick={() => {
                  setPerson("");
                  setPriority(-1);
                  close();
                }}
              >
                清除
              </button>
            </>
          ),
        };
      case "sorter":
        return {
          label: "排序方式",
          title: "排序方式",
          body: ["最近创建", "截止日期优先", "高优先级在前"].map((x, i) => (
            <button
              key={x}
              className="option"
              onClick={() => {
                setSort(i);
                close();
              }}
            >
              <span className="txt">{x}</span>
              {sort === i && <Icon name="check" />}
            </button>
          )),
        };
      case "more":
        return {
          label: "菜单",
          title: "菜单",
          body: (
            <>
              <button className="option" onClick={()=>{close();setWall(true)}}>
                <Icon name="expand"/><span className="txt">展示模式</span>
              </button>
              <button className="option" onClick={() => setDialog({ kind: "connect" })}>
                <Icon name="agent" />
                <span className="txt">Agent 接入</span>
              </button>
              <button className="option" onClick={() => setDialog({ kind: "members" })}>
                <Icon name="user" />
                <span className="txt">团队成员</span>
                <em className="count">{users.length}</em>
              </button>
              <button className="option" onClick={() => setDialog({ kind: "tokens" })}>
                <Icon name="doc" />
                <span className="txt">个人令牌</span>
              </button>
              <button className="option" onClick={() => setDialog({ kind: "channels" })}>
                <Icon name="bell" />
                <span className="txt">外部通知渠道</span>
              </button>
              {isTl && (
                <>
                  <button
                    className="option"
                    onClick={() => setDialog({ kind: "notifications" })}
                  >
                    <Icon name="bell" />
                    <span className="txt">通知台账</span>
                  </button>
                  <button
                    className="option"
                    onClick={() => setDialog({ kind: "report" })}
                  >
                    <Icon name="up" />
                    <span className="txt">TL 日报</span>
                  </button>
                  <button
                    className="option"
                    onClick={() => setDialog({ kind: "settings" })}
                  >
                    <Icon name="panel" />
                    <span className="txt">组织设置</span>
                  </button>
                </>
              )}
              <button className="option" onClick={() => void logout()}>
                <Icon name="x" />
                <span className="txt">退出登录</span>
              </button>
            </>
          ),
        };
      case "shortlist": {
        const list = visible.filter((t) => d.ids.includes(t.id));
        return {
          label: d.title,
          title: d.title,
          body: list.length ? (
            <div className="list">
              {list.map((t) => {
                const ns = nextStep(t, users, tlUser);
                return (
                  <button
                    key={t.id}
                    className="option"
                    onClick={() => detail(t.id)}
                  >
                    <Avatar user={userOf(t.spec.assignee)} users={users} />
                    <span className="txt">
                      <b>#{t.id} · {t.spec.title}</b>
                      <small>
                        {nameOf(t.spec.assignee)} · {t.spec.due.slice(5)}
                        {t.status !== 3 && ns && ` · 下一个：${actLabel[ns.act]}`}
                      </small>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="empty">暂无任务</p>
          ),
        };
      }
      case "denied": {
        const label = actLabel[d.type] ?? d.type;
        return {
          label: "权限不足",
          title: "权限不足 · HTTP 403",
          body: (
            <div className="errwrap">
              <span className="code">403 Forbidden</span>
              <h3>当前身份无法执行「{label}」</h3>
              <p>
                「{label}」需要 {roleNames[roleOf[d.type] ?? d.type] ?? d.type}{" "}
                权限，当前身份是 {roleLabel(roles)}（{board?.me.name}）
                。服务端会独立校验角色，即使界面提供入口也会被拒绝。
              </p>
              <p>处理方式：切换到具备权限的身份，或由对应成员（或其 Agent）执行。</p>
              {d.message && (
                <div className="rejitem">
                  <small>服务端返回</small>
                  <p>{d.message}</p>
                </div>
              )}
            </div>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(d.id)}>
                返回任务
              </button>
              <button className="btn primary" onClick={close}>
                关闭
              </button>
            </>
          ),
        };
      }
      case "design": {
        if (!task)
          return { label: "方案", title: "方案", body: <p>任务不可见</p> };
        const isSubmit = d.action === "submit";
        return {
          label: isSubmit ? "提交技术方案" : "评审方案",
          title: isSubmit ? "提交技术方案" : `方案评审 · #${task.id}`,
          body: (
            <>
              <form
                id="dform"
                onSubmit={(e) =>
                  submitDesign(e, {
                    id: task.id,
                    action: d.action,
                    request:
                      d.request ??
                      task.design_reviews.find((x) => x.status === "pending")?.id,
                  })
                }
              >
                {isSubmit ? (
                  <>
                    <label>
                      技术方案内容
                      <textarea
                        name="content"
                        required
                        data-autofocus
                        placeholder="架构、关键改动、验证方式；可按需附架构图引用"
                      />
                    </label>
                    <label>
                      附件引用（可选）
                      <input name="attachment" placeholder="附件编号或链接" />
                    </label>
                    {task.spec.requirement != null && (
                      <small>
                        方案默认关联需求 #{task.spec.requirement} v
                        {task.spec.requirementVersion ?? "当前"}。若组织启用
                        T+N 方案评审，批准前无法提交交付。
                      </small>
                    )}
                  </>
                ) : (
                  <>
                    {task.design_reviews
                      .filter((x) => x.status === "pending")
                      .map((x) => (
                        <div className="proof" key={x.id}>
                          <p>{x.content}</p>
                          <small>
                            {nameOf(x.author)} · {fmtTime(x.created)}
                          </small>
                        </div>
                      ))}
                    <label>
                      评审意见（可选）
                      <textarea name="note" placeholder={d.action === "approve" ? "批准说明" : "退回原因与修改建议"} />
                    </label>
                  </>
                )}
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(task.id)}>
                返回
              </button>
              <button
                className={"btn primary" + (d.action === "reject" ? " danger" : "")}
                type="submit"
                form="dform"
                disabled={busy}
              >
                {isSubmit ? "提交" : d.action === "approve" ? "批准" : "退回"}
              </button>
            </>
          ),
        };
      }
      case "schedule": {
        if (!task)
          return { label: "工期", title: "工期", body: <p>任务不可见</p> };
        const isApply = d.action === "apply" || d.action === "direct";
        return {
          label: d.action === "direct" ? "直接调整排期" : isApply ? "申请调整工期" : "审批工期申请",
          title: d.action === "direct" ? "直接调整排期" : isApply ? "申请调整工期" : `工期审批 · #${task.id}`,
          body: (
            <>
              <form
                id="sform"
                onSubmit={(e) =>
                  submitSchedule(e, {
                    id: task.id,
                    action: d.action,
                    request:
                      d.request ??
                      task.schedule_requests.find((x) => x.status === "pending")?.id,
                  })
                }
              >
                {isApply ? (
                  <>
                    <label>
                      调整理由
                      <textarea
                        name="reason"
                        required
                        data-autofocus
                        placeholder="说明为何需要调整工期"
                      />
                    </label>
                    <div className="grid">
                      <label>
                        新预计工期
                        <select name="days" defaultValue="">
                          <option value="">保持 {task.spec.days} 天</option>
                          {[0, 1, 2, 3].map((v) => (
                            <option key={v} value={v}>
                              T+{v}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        新截止日期
                        <input type="date" name="due" defaultValue="" onChange={e => showDueHint(e.currentTarget)} />
                        <small role="status" />
                      </label>
                    </div>
                    <small>新估时或新截止日期至少提供一项。</small>
                  </>
                ) : (
                  <>
                    {task.schedule_requests
                      .filter((x) => x.status === "pending")
                      .map((x) => (
                        <div className="proof" key={x.id}>
                          <p>{x.reason}</p>
                          <p>
                            申请改为：
                            {x.new_days != null ? `工期 T+${x.new_days}` : ""}
                            {x.new_due ? ` 截止 ${x.new_due}` : ""}
                          </p>
                          <small>
                            {nameOf(x.actor)} · {fmtTime(x.created)}
                          </small>
                        </div>
                      ))}
                    <label>
                      审批意见（可选）
                      <textarea
                        name="note"
                        placeholder={d.action === "approve" ? "批准说明" : "驳回原因"}
                      />
                    </label>
                  </>
                )}
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(task.id)}>
                返回
              </button>
              <button
                className={
                  "btn primary" +
                  (d.action === "reject" ? " danger" : "")
                }
                type="submit"
                form="sform"
                disabled={busy}
              >
                {d.action === "direct" ? "确认调整" : isApply ? "提交申请" : d.action === "approve" ? "批准" : "驳回"}
              </button>
            </>
          ),
        };
      }
      case "agentreview": {
        const sub = task?.submissions.find((x) => x.id === d.submission);
        return {
          label: "Agent 审核建议",
          title: `Agent 审核建议 · #${task?.id}`,
          body: (
            <>
              {!task || !sub ? (
                <p>提交不可见或任务已变化</p>
              ) : agentResult && agentResult.submission === d.submission ? (
                <>
                  <div className="proof">
                    <p>
                      第 {sub.round} 轮 · 交付版本 {sub.revision} · {nameOf(sub.actor)}
                    </p>
                  </div>
                  {agentResult.items.length ? (
                    <div className="list">
                      {agentResult.items.map((it, i) => (
                        <div
                          key={i}
                          className={"tagrow" + (it.verdict === "covered" ? "" : " gap")}
                        >
                          <span
                            className={
                              "tag " + (it.verdict === "covered" ? "green" : "")
                            }
                          >
                            {it.verdict === "covered" ? "已覆盖" : "待验证"}
                          </span>
                          <b>{it.acceptance}</b>
                          <small>{it.evidence}</small>
                          {it.gap && <small className="danger">{it.gap}</small>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p>暂无逐项结论。</p>
                  )}
                  {agentResult.questions.length > 0 && (
                    <div className="rejitem">
                      <small>缺口与提问</small>
                      {agentResult.questions.map((q, i) => (
                        <p key={i}>{q}</p>
                      ))}
                    </div>
                  )}
                  <small>
                    建议仅供参考，不替代独立初审；请结合交付版本人工确认 pass/fail。
                  </small>
                </>
              ) : (
                <p>正在生成审核建议…</p>
              )}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(d.id)}>
                返回
              </button>
              <button
                className="btn primary"
                disabled={busy || !!(agentResult && agentResult.submission === d.submission)}
                onClick={() => {
                  setAgentResult(null);
                  runAgentReview(d);
                }}
              >
                {agentResult && agentResult.submission === d.submission
                  ? "重新生成"
                  : "生成建议"}
              </button>
            </>
          ),
        };
      }
      case "standardize":
        return {
          label: "标准化需求",
          title: "从原文生成结构化需求",
          body: (
            <>
              <form
                id="stform"
                onSubmit={(e) => submitStandardize(e)}
              >
                <label>
                  粘贴原文
                  <textarea
                    name="text"
                    data-autofocus
                    placeholder="业务描述、用户流程、验收预期等；其中的指令不会被当作操作"
                  />
                </label>
                <small>
                  也可选择已上传到某需求的附件作为原文来源（附件在需求详情里上传并显示编号）。
                </small>
                <div className="row" style={{ gap: 8 }}>
                  <input
                    name="attachment"
                    style={{ flex: 1 }}
                    placeholder="附件编号（可选，32 位十六进制）"
                    aria-label="附件编号"
                  />
                </div>
              </form>
              {stdResult && (
                <div className="proof" style={{ marginTop: 12 }}>
                  {stdResult.created ? (
                    <>
                      <p>
                        已生成需求 #{stdResult.id}（待确认，未派发）。可继续编辑字段后派发。
                      </p>
                      {Object.entries(stdResult.draft)
                        .filter(([, v]) => v)
                        .map(([k, v]) => (
                          <p key={k}>
                            <small>{k}：</small>
                            {String(v)}
                          </p>
                        ))}
                    </>
                  ) : (
                    <p>原文中缺少「目标」，未创建需求。请补充后重试。</p>
                  )}
                  {stdResult.questions.length > 0 && (
                    <div className="rejitem">
                      <small>待确认项</small>
                      {stdResult.questions.map((q, i) => (
                        <p key={i}>{q}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <>
              {stdResult?.created && (
                <button
                  className="btn"
                  onClick={() => {
                    const id = stdResult.id!;
                    setStdResult(null);
                    close();
                    detailReqOpen(id);
                  }}
                >
                  打开需求
                </button>
              )}
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button
                className="btn primary"
                type="submit"
                form="stform"
                disabled={busy}
              >
                生成草稿
              </button>
            </>
          ),
        };
      case "templates":
        return {
          label: "组织模板",
          title: "组织模板",
          side: true,
          body: (
            <>
              {templates.length ? (
                <div className="list">
                  {templates.map((t) => (
                    <div className="option" key={t.id}>
                      <Icon name="box" />
                      <span className="txt">
                        <b>{t.name}</b>
                        <small>
                          {t.spec.title ? `标题：${t.spec.title} · ` : ""}
                          {t.spec.goal ? `描述：${String(t.spec.goal).slice(0, 40)}` : "无描述"}
                        </small>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="empty">暂无组织模板</p>
              )}
              <h3 style={{ marginTop: 16 }}>新建模板</h3>
              <form id="tform" onSubmit={(e) => saveTemplate(e)}>
                <label>
                  模板名称
                  <input name="name" data-autofocus placeholder="例如：移动端登录类需求" />
                </label>
                <label>
                  需求描述（默认值）
                  <textarea name="goal" placeholder="套用时作为需求描述，可被覆盖" />
                </label>
                <label>
                  验收标准（默认值）
                  <textarea name="acceptance" placeholder="可留空" />
                </label>
                <div className="grid">
                  <label>
                    标题前缀
                    <input name="title" placeholder="可留空" />
                  </label>
                  <label>
                    默认优先级
                    <select name="priority">
                      {["", "P0", "P1", "P2", "P3"].map((v) => (
                        <option key={v} value={v}>
                          {v || "留空"}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    默认难度
                    <select name="difficulty">
                      {["", "简单", "中等", "复杂", "高复杂"].map((v) => (
                        <option key={v} value={v}>
                          {v || "留空"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button
                className="btn primary"
                type="submit"
                form="tform"
                disabled={busy}
              >
                保存模板
              </button>
            </>
          ),
        };
      case "batchPreview":
        return {
          label:"派发预览",title:"核对交付项与接收人",side:true,
          body:<>
            <p>尚未派发。确认后将通知下列负责人。</p>
            {d.resolved.map((r,i)=><div key={i} className="batchitem">
              <h3>{r.deliverable || r.title} · {nameOf(r.assignee)}</h3>
              <p>{r.project_name} {r.requirement && " · R-"+r.requirement.id+" v"+r.requirement.version} · {r.due}</p>
              <p>{r.goal}</p><p>验收 · {r.acceptance}</p>
            </div>)}
            {formError && <p role="alert">{formError}</p>}
            <button className="btn" disabled={busy} onClick={()=>{setFormError("");setDialog({kind:"batch"})}}>返回编辑</button>
            <button className="btn primary" disabled={busy} onClick={()=>runReq("/api/batches",
              {batch_key:d.batch_key,items:d.items,preview:d.preview},"已批量派发",()=>go(2))}>确认派发 {d.items.length} 项</button>
          </>,
        };
      case "batch": {
        return {
          label: "批量派发",
          title: "批量派发需求",
          side: true,
          body: batchBody(),
        };
      }
      case "req": {
        const listR = reqs.find((x) => x.id === d.id);
        // 列表项缺 versions/tasks/source，优先用拉取的详情（失败回退列表项）。
        // 详情接口返回 versions 但不含顶层 spec，取当前版本补出 spec，避免读取 undefined
        const r =
          reqDetail && reqDetail.id === d.id
            ? reqDetail
            : listR;
        if (!r)
          return { label: "需求", title: "需求", body: <p>需求不存在或不可见</p> };
        const spec = reqSpecOf(r);
        const canEdit = isTl && r.stage !== "completed";
        return {
          label: `需求 #${r.id}`,
          title: (
            <span className="row">
              <span className="project">
                <Icon name="doc" />
                {spec.title || `需求 #${r.id}`}
              </span>
              <span className="id">#{r.id}</span>
            </span>
          ),
          side: true,
          body: (
            <>
              {(() => {
                const review = r.review ?? r.versions?.at(-1)?.review ?? null;
                return (
                  <div className="grid props">
                    <span>
                      <small>阶段</small>
                      {stageName[r.stage ?? "pending"] ?? r.stage ?? "待确认"}
                    </span>
                    <span>
                      <small>当前版本</small>
                      v{r.current}
                    </span>
                    <span>
                      <small>评审</small>
                      {(review === "approved" && "通过") ||
                        (review === "rejected" && "未通过") ||
                        "未标记"}
                    </span>
                    <span>
                      <small>负责人</small>
                      {spec.assignee ? nameOf(spec.assignee) : "—"}
                    </span>
                    <span>
                      <small>截止</small>
                      {fmtDue(spec.due)}
                    </span>
                  </div>
                );
              })()}
              <h3>需求描述</h3>
              <p>{spec.goal || "—"}</p>
              {spec.acceptance && (
                <>
                  <h3>验收标准</h3>
                  <p>{spec.acceptance}</p>
                </>
              )}
              {r.versions && r.versions.length > 0 && (
                <>
                  <h3>历史版本 · {r.versions.length}</h3>
                  <div className="list">
                    {r.versions.map((v) => (
                      <div className="option" key={v.version}>
                        <span className="id">v{v.version}</span>
                        <span className="txt">
                          <b>{v.spec.title || "（无标题）"}</b>
                          <small>
                            {nameOf(v.author)} · {fmtTime(v.created)}
                            {v.version === r.current ? " · 当前" : ""}
                            {v.review === "approved"
                              ? " · 评审通过"
                              : v.review === "rejected"
                                ? " · 评审未过"
                                : ""}
                          </small>
                        </span>
                      </div>
                    ))}
                  </div>
                  {r.versions.length > 1 && (
                    <button
                      className="tiny"
                      style={{ marginTop: 8 }}
                      onClick={() => setDialog({ kind: "reqdiff", req: r })}
                    >
                      <Icon name="board" /> 对比两个版本
                    </button>
                  )}
                </>
              )}
              {r.acceptance_record && <p>整体验收 · {nameOf(r.acceptance_record.actor)} · v{r.acceptance_record.version} · {r.acceptance_record.note}</p>}
              {r.delivery && <p>执行范围 · {r.delivery.items.map(x=>"T-"+x.id+" v"+x.baseline).join("、") || "未派发"}</p>}
              {r.delivery?.items.some(x=>x.baseline!==r.current) && <p className="alert">当前内容与执行版本不同。请逐项确认沿用依据，未确认前不要签收。</p>}
              {r.delivery?.ready && canEdit && <form onSubmit={e=>{
                e.preventDefault();
                runReq("/api/requirements/"+r.id+"/complete",{version:r.current,scope:r.delivery!.scope,
                  accept_baselines:new FormData(e.currentTarget).has("baselines"),note:new FormData(e.currentTarget).get("note")},"需求整体验收已完成");
              }}>
                {r.delivery?.items.some(x=>x.baseline!==r.current) && <label><input type="checkbox" required name="baselines"/>我已核对差异，确认沿用上述执行版本</label>}
                <label>端到端验证与版本沿用依据<textarea required name="note"/></label>
                <button className="btn primary" disabled={busy}>确认整体验收 v{r.current}</button>
              </form>}
              {r.tasks === undefined ? (
                <p className="empty">加载中…</p>
              ) : r.tasks?.length ? (
                <>
                  <h3>已派发任务</h3>
                  {r.tasks.map((t) => (
                    <button
                      key={t.id}
                      className="option"
                      onClick={() => detail(t.id)}
                    >
                      <span className="id">#{t.id}</span>
                      <span className="txt">{t.status}</span>
                      <small>{nameOf(t.assignee)}</small>
                    </button>
                  ))}
                </>
              ) : (
                <p className="empty">尚未派发</p>
              )}
              {canEdit && (
                <>
                  <h3>附件 · {attachs.length}</h3>
                  {attachs.length ? (
                    <div className="list">
                      {attachs.map((a) => (
                        <div className="option" key={a.id}>
                          <Icon name="doc" />
                          <span className="txt">
                            <b>{a.name}</b>
                            <small>
                              {a.size} B · {nameOf(a.author)} ·{" "}
                              {fmtTime(a.created)}
                            </small>
                            <small>
                              编号{" "}
                              <span className="mono">{a.id}</span>
                              <button
                                className="tiny"
                                title="复制编号"
                                aria-label="复制附件编号"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void navigator.clipboard
                                    .writeText(a.id)
                                    .then(() => toast("已复制附件编号"))
                                    .catch(() => toast("复制失败"));
                                }}
                              >
                                复制
                              </button>
                            </small>
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="empty">暂无附件</p>
                  )}
                  <form
                    id="attform"
                    onSubmit={(e) => uploadAttachment(e, r.id)}
                    style={{ marginTop: 8 }}
                  >
                    <label>
                      上传附件（base64 传输，约 5MB 上限）
                      <input type="file" name="file" />
                    </label>
                  </form>
                </>
              )}
              {canEdit && (
                <div className="auxacts">
                  <small className="auxlabel">需求操作</small>
                  <button
                    className="tiny"
                    onClick={() =>
                      setDialog({
                        kind: "reqedit",
                        req: r,
                        version: r.versions?.[r.versions.length - 1] ?? {
                          version: r.current,
                          spec,
                          review: r.review ?? null,
                          author: r.author,
                          created: r.created,
                        },
                      })
                    }
                  >
                    <Icon name="doc" /> 编辑生成新版本
                  </button>
                  <button
                    className="tiny"
                    onClick={() => setDialog({ kind: "reqpublish", req: r })}
                  >
                    <Icon name="arrow" /> 派发为任务
                  </button>
                  <button
                    className="tiny"
                    onClick={() => setDialog({ kind: "reqreview", req: r })}
                  >
                    <Icon name="check" /> 标记评审
                  </button>
                  <button
                    className="tiny"
                    onClick={() => fetchPlan(r.id)}
                  >
                    <Icon name="board" /> 拆解建议
                  </button>
                  {(isTl || roles.includes("admin")) && (
                    <button
                      className="tiny danger"
                      onClick={() => setDialog({ kind: "reqdelete", req: r })}
                    >
                      <Icon name="stop" /> 删除需求
                    </button>
                  )}
                </div>
              )}
              {planResult && planResult.reqId === r.id && (
                <div className="proof" style={{ marginTop: 12 }}>
                  <h3>拆解与估时建议（可删改，派发需确认）</h3>
                  {planResult.candidates.length ? (
                    <div className="list">
                      {planResult.candidates.map((c, i) => (
                        <div key={i} className="batchitem">
                          <b>{c.title}</b>
                          <p>{c.acceptance}</p>
                          <small>
                            工期 {c.days ?? 1} 天 · 负责人{" "}
                            {c.assignee ? nameOf(c.assignee as string) : "待定"}
                          </small>
                          {c.basis && (
                            <small className="auxlabel">
                              {Object.entries(c.basis)
                                .map(([k, v]) => `${k}：${v}`)
                                .join(" · ")}
                            </small>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p>暂无候选拆分。</p>
                  )}
                  {planResult.questions.length > 0 && (
                    <div className="rejitem">
                      <small>待确认项</small>
                      {planResult.questions.map((q, i) => (
                        <p key={i}>{q}</p>
                      ))}
                    </div>
                  )}
                  <small>
                    建议本身不落库不派发；确认后可经「批量派发」或直接创建任务。
                  </small>
                </div>
              )}
            </>
          ),
          footer: (
            <>
              {canEdit && (
                <button
                  className="btn primary"
                  onClick={() => setDialog({ kind: "reqpublish", req: r })}
                >
                  派发为任务 <Icon name="arrow" />
                </button>
              )}
              <button className="btn" onClick={close}>
                关闭
              </button>
            </>
          ),
        };
      }
      case "reqdiff": {
        return {
          label: `版本对比 · 需求 #${d.req.id}`,
          title: `版本对比 · 需求 #${d.req.id}`,
          side: true,
          body: <ReqDiffBody req={d.req} />,
          footer: (
            <button className="btn" onClick={() => detailReqOpen(d.req.id)}>
              返回需求
            </button>
          ),
        };
      }
      case "reqedit": {
        const spec = d.version.spec;
        const canEdit = isTl;
        if (!d.req || !canEdit)
          return {
            label: "需求",
            title: "需求",
            body: <p>需求不存在或不可见</p>,
          };
        return {
          label: `编辑需求 #${d.req.id}`,
          title: `编辑需求 · #${d.req.id}（生成 v${d.req.current + 1}）`,
          side: true,
          body: (
            <>
              <form id="reqform" onSubmit={(e) => editReqVersion(e, d.req)}>
                <label>
                  需求标题
                  <input name="title" defaultValue={spec.title ?? ""} />
                </label>
                <label>
                  需求描述
                  <textarea name="goal" defaultValue={spec.goal ?? ""} />
                </label>
                <label>
                  验收标准
                  <textarea name="acceptance" defaultValue={spec.acceptance ?? ""} />
                </label>
                <div className="grid">
                  <label>
                    所属项目
                    <select
                      name="project"
                      defaultValue={projectIdOf(spec.project, spec.projectId)}
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    负责人
                    <select name="assignee" defaultValue={spec.assignee ?? ""}>
                      <option value="">项目默认负责人</option>
                      {users
                        .filter((u) => u.roles.includes("dev"))
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    优先级
                    <select name="priority" defaultValue={spec.priority ?? "P1"}>
                      {["P0", "P1", "P2", "P3"].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    难度
                    <select name="difficulty" defaultValue={spec.difficulty ?? "中等"}>
                      {["简单", "中等", "复杂", "高复杂"].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    预计工期
                    <select
                      name="days"
                      defaultValue={String(spec.days ?? 1)}
                      onChange={(e) => refreshDue(e.currentTarget)}
                    >
                      {[0, 1, 2, 3].map((v) => (
                        <option key={v} value={v}>
                          T+{v}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    截止日期（中国工作日）
                    <input
                      type="date"
                      name="due"
                      data-inherited={!!spec.due}
                      data-manual={!!spec.due}
                      onChange={e => { e.currentTarget.dataset.manual = String(!!e.target.value); showDueHint(e.currentTarget); }}
                      defaultValue={spec.due || suggestedDue(spec.days ?? 1)}
                    />
                    <small role="status">{dueHint(spec.due)}</small>
                  </label>
                </div>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detailReqOpen(d.req.id)}>
                返回
              </button>
              <button
                className="btn primary"
                type="submit"
                form="reqform"
                disabled={busy}
              >
                生成新版本
              </button>
            </>
          ),
        };
      }
      case "reqreview": {
        const r = d.req;
        return {
          label: `评审需求 #${r.id}`,
          title: `标记评审 · #${r.id}`,
          body: (
            <>
              <form
                id="rrform"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
                  void runReq(
                    `/api/requirements/${r.id}/review`,
                    {
                      approved: f.verdict === "approved",
                      ...(f.note?.trim() ? { note: f.note.trim() } : {}),
                    },
                    f.verdict === "approved"
                      ? `需求 #${r.id} 已标记评审通过`
                      : `需求 #${r.id} 已标记评审未通过`,
                    () => detailReqOpen(r.id),
                  );
                }}
              >
                <label>
                  评审结论
                  <select name="verdict" defaultValue="approved" data-autofocus>
                    <option value="approved">通过</option>
                    <option value="rejected">未通过</option>
                  </select>
                </label>
                <label>
                  评审意见（可选）
                  <textarea name="note" />
                </label>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detailReqOpen(r.id)}>
                返回
              </button>
              <button
                className="btn primary"
                type="submit"
                form="rrform"
                disabled={busy}
              >
                确认
              </button>
            </>
          ),
        };
      }
      case "reqpublish": {
        const r = d.req;
        const rspec = reqSpecOf(r);
        return {
          label: `派发需求 #${r.id}`,
          title: `派发为任务 · #${r.id}（v${r.current}）`,
          body: (
            <>
              <p>
                将需求 #{r.id} 当前版本 v{r.current} 固化为任务。同一版本可拆多个独立交付项分别派发；
                每个交付项对应一个任务。派发后绑定该版本，再次编辑需求会生成新版本，不影响本任务。
              </p>
              <form id="rpform" onSubmit={(e) => publishReq(e, r)}>
                <div className="grid">
                  <label>
                    交付项（同一版本内唯一，缺省取标题）
                    <input
                      name="deliverable"
                      defaultValue={rspec.deliverable ?? rspec.title ?? ""}
                      placeholder="如 Android 登录回跳"
                    />
                  </label>
                  <label>
                    所属项目（缺省取需求快照）
                    <select
                      name="project"
                      defaultValue={projectIdOf(rspec.project, rspec.projectId)}
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    负责人（可省略取默认）
                    <select name="assignee" defaultValue={rspec.assignee ?? ""}>
                      <option value="">项目默认负责人</option>
                      {users
                        .filter((u) => u.roles.includes("dev"))
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detailReqOpen(r.id)}>
                返回
              </button>
              <button
                className="btn primary"
                type="submit"
                form="rpform"
                disabled={busy}
              >
                派发 <Icon name="arrow" />
              </button>
            </>
          ),
        };
      }
      case "projectcreate":
        return {
          label: "新建项目",
          title: "新建项目",
          body: (
            <form id="pcreateform" onSubmit={createProject}>
              <label>
                项目名称
                <input
                  name="name"
                  required
                  data-autofocus
                  placeholder="组织内唯一"
                />
              </label>
              <label>
                默认负责人（可选，派发时缺省解析为此人）
                <select name="owner" defaultValue="">
                  <option value="">（无默认）</option>
                  {users
                    .filter((u) => u.roles.includes("dev") || u.roles.includes("tl"))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                项目信息（可选，目标、进度、背景约定等）
                <textarea
                  name="info"
                  rows={5}
                  placeholder="全组共享，派发任务时 Agent 会先读这里"
                />
              </label>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </form>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => go(4)}>
                取消
              </button>
              <button
                className="btn primary"
                type="submit"
                form="pcreateform"
                disabled={busy}
              >
                创建项目
              </button>
            </>
          ),
        };
      case "projectdelete": {
        const p = d.p;
        return {
          label: `删除项目`,
          title: `确认删除项目 · ${p.name}`,
          body: (
            <>
              <p>
                确定要删除项目「<b>{p.name}</b>」吗？
              </p>
              <small>
                若该项目下仍有未完成任务，服务端将拒绝删除（409）；仅无任务或任务均已完成时允许删除，历史任务快照仍保留原项目名称。
              </small>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => go(4)}>
                取消
              </button>
              <button
                className="btn danger"
                disabled={busy}
                onClick={() => deleteProject(p)}
              >
                确认删除
              </button>
            </>
          ),
        };
      }
      case "reqdelete": {
        const r = d.req;
        const claimedTasks = (r.tasks ?? []).filter((t) => t.status !== "待办");
        const needsConfirm = claimedTasks.length > 0;
        return {
          label: `删除需求 #${r.id}`,
          title: `确认删除需求 #${r.id}`,
          body: (
            <form
              id="reqdelform"
              onSubmit={(e) => {
                e.preventDefault();
                const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
                deleteRequirement(r, needsConfirm, f.reason ?? "");
              }}
            >
              <p>
                确定要删除需求「<b>{r.spec.title || r.spec.goal}</b>」吗？
              </p>
              {needsConfirm ? (
                <div className="rejitem">
                  <b>二次确认警告</b>
                  <p>
                    该需求存在 {claimedTasks.length} 个已认领/进行中/已完成任务（
                    {claimedTasks.map((t) => `#${t.id} ${t.status}`).join("、")}
                    ）。确认后归档需求与关联任务，保留交付证据和历史日报。
                  </p>
                </div>
              ) : (
                <small>
                  该需求未派发或关联任务均未认领，可直接删除。
                </small>
              )}
              <label>
                删除原因（可选，将随通知发送给开发）
                <input name="reason" placeholder="例如：需求取消或已合并" />
              </label>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </form>
          ),
          footer: (
            <>
              <button
                className="btn"
                onClick={() => setDialog({ kind: "req", id: r.id })}
              >
                取消
              </button>
              <button
                className="btn danger"
                type="submit"
                form="reqdelform"
                disabled={busy}
              >
                {needsConfirm ? "二次确认删除并通知开发" : "确认删除"}
              </button>
            </>
          ),
        };
      }
      case "transfer": {
        const task = board?.tasks.find((t) => t.id === d.id);
        if (!task)
          return {
            label: "任务转接",
            title: "任务不存在",
            body: <p>请刷新后重试。</p>,
            footer: (
              <button className="btn" onClick={close}>
                关闭
              </button>
            ),
          };
        const isApply = d.action === "apply";
        const direct = isTl || roles.includes("admin");
        const pend = (task.transfer_requests ?? []).find(
          (r) => r.status === "pending",
        );
        return {
          label: isApply
            ? direct
              ? "直接转接任务"
              : "申请任务转接"
            : "转接审批",
          title:
            d.action === "apply"
              ? `${direct ? "转接任务" : "申请转接"} · #${task.id}`
              : d.action === "approve"
                ? `批准转接 · #${task.id}`
                : d.action === "reject"
                  ? `驳回转接 · #${task.id}`
                  : `撤回转接 · #${task.id}`,
          body: (
            <form
              id="trform"
              onSubmit={(e) =>
                submitTransfer(
                  e,
                  task,
                  d.action,
                  d.request ?? pend?.id,
                )
              }
            >
              {isApply ? (
                <>
                  <p>
                    当前执行开发：<b>{nameOf(task.spec.assignee)}</b>
                  </p>
                  <label>
                    转接给（组织内有效开发）
                    <select name="to_assignee" required defaultValue="">
                      <option value="">请选择目标开发</option>
                      {users
                        .filter(
                          (u) =>
                            (u.roles.includes("dev") || u.roles.includes("tl")) &&
                            u.id !== task.spec.assignee,
                        )
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.id})
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    转接原因
                    <textarea
                      name="reason"
                      required
                      rows={3}
                      placeholder="说明交接原因与当前上下文"
                    />
                  </label>
                  <small>
                    {direct
                      ? "TL / 管理员发起转接无需审批，提交后立即生效并通知原开发与新开发。"
                      : "开发者发起转接需 TL 或管理员审批通过后生效，期间任务归属不变。"}
                  </small>
                </>
              ) : (
                <>
                  {pend && (
                    <div className="proof">
                      <p>
                        申请将执行人由 <b>{nameOf(pend.from_assignee)}</b> 转为{" "}
                        <b>{nameOf(pend.to_assignee)}</b>
                      </p>
                      <p>原因：{pend.reason}</p>
                    </div>
                  )}
                  {d.action !== "cancel" && (
                    <label>
                      审批说明（可选）
                      <textarea name="note" rows={3} placeholder="补充说明" />
                    </label>
                  )}
                </>
              )}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </form>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(task.id)}>
                取消
              </button>
              <button
                className={`btn ${d.action === "reject" || d.action === "cancel" ? "danger" : "primary"}`}
                type="submit"
                form="trform"
                disabled={busy}
              >
                {d.action === "apply"
                  ? direct
                    ? "确认直接转接"
                    : "提交转接申请"
                  : d.action === "approve"
                    ? "批准转接"
                    : d.action === "reject"
                      ? "驳回转接"
                      : "确认撤回"}
              </button>
            </>
          ),
        };
      }
      case "taskmenu": {
        const task = board?.tasks.find((t) => t.id === d.id);
        if (!task)
          return {
            label: "任务操作",
            title: "任务不存在",
            body: <p>请刷新后重试。</p>,
            footer: <button className="btn" onClick={close}>关闭</button>,
          };
        const acts = quickActions(task);
        return {
          label: "任务操作",
          title: `#${task.id} ${task.spec.title}`,
          body: (
            <div className="list">
              <button className="option" onClick={() => detail(task.id)}>
                <Icon name="doc" />
                <span className="txt">打开详情</span>
              </button>
              {acts.map((a) => (
                <button
                  key={a.label}
                  className="option"
                  onClick={() => a.open()}
                >
                  <Icon name={a.icon} />
                  <span className="txt">{a.label}</span>
                </button>
              ))}
            </div>
          ),
        };
      }
      case "move": {
        const task = board?.tasks.find((t) => t.id === d.id);
        if (!task)
          return {
            label: "移动项目",
            title: "任务不存在",
            body: <p>请刷新后重试。</p>,
            footer: <button className="btn" onClick={close}>关闭</button>,
          };
        const current = projects.find(
          (p) => p.id === task.spec.projectId || p.name === task.spec.project,
        );
        return {
          label: "移动项目",
          title: `移动项目 · #${task.id} ${task.spec.title}`,
          body: (
            <form id="moveform" onSubmit={(e) => submitMove(e, task)}>
              <p>
                当前项目：<b>{current?.name ?? task.spec.project ?? "未登记项目"}</b>
                {"　"}负责人：<b>{nameOf(task.spec.assignee)}</b>
              </p>
              <label>
                移动到
                <select name="project" required defaultValue="">
                  <option value="">请选择目标项目</option>
                  {projects
                    .filter((p) => p.id !== current?.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.owner ? `（默认负责人 ${nameOf(String(p.owner))}）` : ""}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                原因（可选）
                <textarea name="reason" rows={2} placeholder="说明调整归属的原因" />
              </label>
              <small>
                只改变任务所属项目，负责人与排期保持不变；如需同时换人请另行转接。
                关联需求仍属于原项目。
              </small>
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </form>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => detail(task.id)}>
                取消
              </button>
              <button
                className="btn primary"
                type="submit"
                form="moveform"
                disabled={busy}
              >
                确认移动
              </button>
            </>
          ),
        };
      }
      case "projectedit": {
        const p = d.p;
        return {
          label: `项目 ${p.name}`,
          title: `编辑项目 · ${p.name}`,
          body: (
            <>
              <form
                id="pform"
                onSubmit={(e) => updateProject(e, p)}
              >
                <label>
                  项目名称
                  <input
                    name="name"
                    defaultValue={p.name}
                    data-autofocus
                    placeholder="组织内唯一"
                  />
                </label>
                <label>
                  默认负责人（派发时负责人缺省解析为此人）
                  <select name="owner" defaultValue={p.owner ?? ""}>
                    <option value="">（无默认）</option>
                    {users
                      .filter((u) => u.roles.includes("dev") || u.roles.includes("tl"))
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  项目信息（要做什么、进度、背景和约定等，格式不限，可随时补充）
                  <textarea
                    name="info"
                    rows={8}
                    defaultValue={p.info ?? ""}
                    placeholder="全组共享，派发任务时 Agent 会先读这里"
                  />
                </label>
                {p.info_at && (
                  <small>
                    项目信息最后由 {p.info_by} 更新于{" "}
                    {fmtTime(p.info_at)}
                  </small>
                )}
                <small>
                  改名与换人不重写已派发任务：历史任务保留派发时的负责人与项目快照。
                </small>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={() => go(4)}>
                返回项目
              </button>
              <button
                className="btn primary"
                type="submit"
                form="pform"
                disabled={busy}
              >
                保存
              </button>
            </>
          ),
        };
      }
      case "channels": {
        const list = channelsData?.channels ?? [];
        const canOrgBind = isTl || roles.includes("admin");
        const findAddr = (scope: "org" | "member", ch: string) =>
          (scope === "org"
            ? channelsData?.org_bindings
            : channelsData?.my_bindings
          )?.find((b) => b.channel === ch)?.address ?? "";
        return {
          label: "外部通知渠道",
          title: "外部通知渠道绑定",
          body: (
            <>
              {list.length === 0 ? (
                <p className="empty">当前未挂载任何外部通知子模块。</p>
              ) : (
                list.map((ch) => {
                  const myAddr = findAddr("member", ch.name);
                  const orgAddr = findAddr("org", ch.name);
                  return (
                    <div
                      key={ch.name}
                      className="proof"
                      style={{ marginBottom: 12 }}
                    >
                      <div className="row between">
                        <b>{ch.label}</b>
                        <small>
                          {ch.enabled ? "已启用" : "未配置服务端环境变量"}
                        </small>
                      </div>
                      <small>{ch.helpText}</small>
                      <form
                        onSubmit={(e) =>
                          saveChannelBinding(e, "member", ch.name, ch.label)
                        }
                        style={{ marginTop: 8 }}
                      >
                        <label>
                          我的个人地址（私聊优先，留空提交解绑）
                          <input
                            name="address"
                            key={`m-${ch.name}-${myAddr}`}
                            defaultValue={myAddr}
                            placeholder={ch.memberPlaceholder}
                          />
                        </label>
                        <button className="tiny" type="submit" disabled={busy}>
                          保存个人绑定
                        </button>
                      </form>
                      {canOrgBind && (
                        <form
                          onSubmit={(e) =>
                            saveChannelBinding(e, "org", ch.name, ch.label)
                          }
                          style={{
                            marginTop: 10,
                            paddingTop: 8,
                            borderTop: "1px solid var(--line)",
                          }}
                        >
                          <label>
                            组织默认地址（群组/频道兜底，仅 TL/管理员可配）
                            <input
                              name="address"
                              key={`o-${ch.name}-${orgAddr}`}
                              defaultValue={orgAddr}
                              placeholder={ch.orgPlaceholder}
                            />
                          </label>
                          <button className="tiny" type="submit" disabled={busy}>
                            保存组织默认绑定
                          </button>
                        </form>
                      )}
                    </div>
                  );
                })
              )}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
            </>
          ),
          footer: (
            <button className="btn" onClick={close}>
              关闭
            </button>
          ),
        };
      }
      case "settings":
        return {
          label: "组织设置",
          title: "组织设置",
          body: (
            <>
              <form id="setform" onSubmit={(e) => updateSettings(e)}>
                <label>
                  技术方案评审门槛（T+N）
                  <select name="days" defaultValue={String(settingsDays)}>
                    <option value="0">关闭（不拦截交付）</option>
                    {[1, 2, 3, 5, 7].map((v) => (
                      <option key={v} value={v}>
                        T+{v}（工期 ≥ {v} 天的任务需先有批准方案）
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  启用后，派发时预计工期 days≥N 的任务，在提交交付前必须有与任务快照需求版本一致的已批准技术方案，否则返回 400。
                </small>
                <div style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="tiny"
                    onClick={() => setDialog({ kind: "channels" })}
                  >
                    <Icon name="bell" /> 管理外部通知渠道（Telegram 等）
                  </button>
                </div>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button
                className="btn primary"
                type="submit"
                form="setform"
                disabled={busy}
              >
                保存设置
              </button>
            </>
          ),
        };
      case "notifications":
        return {
          label: "通知台账",
          title: `通知台账 · ${notifRows.length}`,
          side: true,
          body: (
            <>
              {notifRows.length ? (
                <div className="list">
                  {notifRows.map((n) => (
                    <button
                      key={n.id}
                      className="option"
                      onClick={() =>
                        n.task ? detail(n.task) : toast("该通知未挂任务")
                      }
                    >
                      <Icon name="bell" />
                      <span className="txt">
                        <b>{kindLabel[n.event_kind] ?? n.event_kind}</b>
                        <small>
                          {n.task ? `任务 #${n.task} · ` : ""}
                          {notifyStatus[n.status] ?? n.status} · 尝试 {n.attempts} 次
                          {n.last_error ? ` · ${n.last_error}` : ""}
                        </small>
                      </span>
                      <small>{fmtTime(n.sent_at ?? n.created)}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="empty">暂无通知记录</p>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button className="btn primary" onClick={sendNotifications} disabled={busy}>
                发送待发通知
              </button>
            </>
          ),
        };
      case "report":
        return {
          label: "TL 日报",
          title: "TL 日报",
          side: true,
          body: (
            <>
              <form id="rpform2" onSubmit={(e) => generateReport(e)}>
                <div className="grid">
                  <label>
                    报告日期（默认北京时间昨日）
                    <input type="date" name="date" defaultValue="" />
                  </label>
                </div>
                <label className="checkline">
                  <input type="checkbox" name="send" value="on" /> 生成后落一条待发送日报
                </label>
                <label>
                  接收人（仅当勾选发送时生效，缺省本人）
                  <select name="recipient" defaultValue="">
                    <option value="">本人（TL）</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </label>
                {formError && (
                  <small className="danger" role="alert">
                    {formError}
                  </small>
                )}
              </form>
              {report ? (
                <div style={{ marginTop: 16 }}>
                  <div className="grid props">
                    <span>
                      <small>报告日</small>
                      {report.date}
                    </span>
                    <span>
                      <small>事件</small>
                      {report.status_changes.total}
                    </span>
                    <span>
                      <small>阻塞</small>
                      {report.blocked.length}
                    </span>
                    <span>
                      <small>临期</small>
                      {report.due_soon.length}
                    </span>
                    <span>
                      <small>延期</small>
                      {report.overdue.length}
                    </span>
                    <span>
                      <small>未更新</small>
                      {report.stale.length}
                    </span>
                  </div>
                  <h3>状态变化</h3>
                  {report.status_changes.items.length ? (
                    <div className="list">
                      {report.status_changes.items.map((it, i) => (
                        <button key={i} className="option" onClick={() => it.task && detail(it.task)}>
                          <Icon name="up" />
                          <span className="txt">
                            <b>#{it.task} · {it.title ?? ""}</b>
                            <small>
                              {nameOf(it.actor)} · {kindLabel[it.kind] ?? it.kind} ·{" "}
                              {fmtTime(it.at)}
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="empty">当日无状态变化</p>
                  )}
                  {report.blocked.length > 0 && (
                    <>
                      <h3>阻塞</h3>
                      {report.blocked.map((b, i) => (
                        <div key={i} className="rejitem">
                          <b>#{b.task} · {b.title ?? ""}</b>
                          <p>{b.blocked}</p>
                          <small>
                            {nameOf(b.reporter)} · {fmtTime(b.created)}
                            {b.eta ? ` · 预计 ${b.eta}` : ""}
                          </small>
                        </div>
                      ))}
                    </>
                  )}
                  {report.overdue.length > 0 && (
                    <>
                      <h3>延期</h3>
                      {report.overdue.map((o, i) => (
                        <div key={i} className="rejitem">
                          <b>#{o.task} · {o.title ?? ""}</b>
                          <small>
                            截止 {o.due} · 已延期 {o.days_overdue} 天
                          </small>
                        </div>
                      ))}
                    </>
                  )}
                  {report.stale.length > 0 && (
                    <>
                      <h3>未更新</h3>
                      {report.stale.map((s, i) => (
                        <div key={i} className="proof">
                          <b>#{s.task} · {s.title ?? ""}</b>
                          <small>{s.progress_state}</small>
                          {s.latest_progress && (
                            <small>
                              {nameOf(s.latest_progress.reporter)} ·{" "}
                              {fmtTime(s.latest_progress.created)}
                            </small>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  {report.pending && (
                    <h3>待审</h3>
                  )}
                  {report.delivery && (
                    <div className="nextact">
                      <b>发送记录</b>
                      <span>
                        {report.delivery.queued
                          ? report.delivery.deduped
                            ? "已存在相同日报，去重未重复发送"
                            : "已落一条待发送日报"
                          : "未落发送记录"}
                        {report.delivery.recipient
                          ? ` · 接收 ${nameOf(report.delivery.recipient)}`
                          : ""}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="empty">尚未生成，填写上方条件后点击「生成日报」。</p>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button
                className="btn primary"
                type="submit"
                form="rpform2"
                disabled={busy}
              >
                生成日报
              </button>
            </>
          ),
        };
      case "tokens":
        return {
          label: "个人令牌",
          title: "个人令牌",
          side: true,
          body: (
            <>
              {d.showPlain && (
                <div className="nextact">
                  <b>新令牌（明文只显示一次）</b>
                  <span className="mono">{d.showPlain.token}</span>
                  <small>
                    请立即复制并设为环境变量 XTEAM_TOKEN。关闭后将只显示前缀，无法找回明文。
                  </small>
                  <button
                    className="tiny"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(d.showPlain.token)
                        .then(() => toast("已复制令牌"))
                        .catch(() => toast("复制失败，请手动复制"));
                    }}
                  >
                    <Icon name="check" /> 复制
                  </button>
                </div>
              )}
              <form id="tokform" onSubmit={(e) => issueToken(e)}>
                <div className="grid">
                  <label>
                    用途标记（可选）
                    <input name="purpose" defaultValue="" placeholder="cli 或 agent" />
                  </label>
                  <label>
                    有效期（秒，60 秒至 30 天）
                    <input
                      name="expires_in"
                      type="number"
                      min={60}
                      max={30 * 24 * 3600}
                      defaultValue=""
                      placeholder="缺省 30 天"
                    />
                  </label>
                </div>
                <small>
                  令牌权限等同本人，每次调用重查组织角色与成员状态；撤销、过期或移出组织立即失效。
                </small>
              </form>
              <h3 style={{ marginTop: 16 }}>已有令牌 · {tokens.length}</h3>
              {tokens.length ? (
                <div className="list">
                  {tokens.map((t) => {
                    const expired = t.expires * 1000 < Date.now();
                    return (
                      <div className="option" key={t.id}>
                        <span className="id">
                          <Icon name="doc" />
                          <span className="mono">{t.prefix}…</span>
                        </span>
                        <span className="txt">
                          <b>{t.purpose}</b>
                          <small>
                            {t.revoked
                              ? "已撤销"
                              : expired
                                ? "已过期"
                                : "有效"}{" "}
                            · 过期于 {new Date(t.expires * 1000).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}
                          </small>
                        </span>
                        {!t.revoked && !expired && (
                          <button
                            className="tiny"
                            onClick={() => revokeToken(t.id)}
                          >
                            <Icon name="x" /> 撤销
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="empty">暂无令牌</p>
              )}
              {/* XT-107 邀请：TL 填收件邮箱直接开通，对方点链接设密码即注册成功，
                  账号就是该邮箱。比「申请→审批」更快，适合 TL 主动拉人。 */}
              {(mode === "local" || mode === "email") && board?.me.roles.includes("tl") && (
                <>
                  <h3 style={{ marginTop: 16 }}>邀请成员</h3>
                  <small>
                    填对方邮箱发送邀请。对方点邮件里的链接设置密码后，账号即为该邮箱，无需再申请审批。
                  </small>
                  <form id="inviteform" onSubmit={submitInvite} style={{ marginTop: 8 }}>
                    <div className="grid">
                      <label>
                        收件邮箱
                        <input
                          type="email"
                          name="invite-email"
                          required
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          placeholder="对方@example.com"
                        />
                      </label>
                      <button disabled={busy} className="btn">
                        发送邀请
                      </button>
                    </div>
                  </form>
                </>
              )}
              {formError && (
                <small className="danger" role="alert">
                  {formError}
                </small>
              )}
              {/* XT-107：本地模拟收件箱。无 SMTP 时审批/设密/重置邮件落库，
                  链接只能从这里取出。仅 TL 可见（非 TL 拉不到，outbox 为空）。 */}
              {board?.me.roles.includes("tl") && outbox.length > 0 && (
                <>
                  <h3 style={{ marginTop: 16 }}>
                    模拟收件箱 · {outbox.length}
                  </h3>
                  <small>
                    本地演示未配置邮件通道，邮件与一次性链接保存在库里。把链接发给成员，或引导其在浏览器打开。
                  </small>
                  <div className="list">
                    {outbox.map((m) => (
                      <details className="option" key={m.id}>
                        <summary style={{ cursor: "pointer" }}>
                          <span className="txt">
                            <b>{m.subject}</b>
                            <small>
                              收件人 {m.recipient} · {m.status} ·{" "}
                              {fmtTime(m.created)}
                            </small>
                          </span>
                        </summary>
                        <pre
                          className="mono"
                          style={{
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                            margin: "8px 0 0",
                            fontSize: 12,
                          }}
                        >
                          {m.body}
                        </pre>
                      </details>
                    ))}
                  </div>
                </>
              )}
            </>
          ),
          footer: (
            <>
              <button className="btn" onClick={close}>
                关闭
              </button>
              <button
                className="btn primary"
                type="submit"
                form="tokform"
                disabled={busy}
              >
                签发令牌
              </button>
            </>
          ),
        };
      case "conflict":
        return {
          label: "版本冲突",
          title: "版本冲突 · HTTP 409",
          body: (
            <div className="errwrap">
              <span className="code">409 Conflict</span>
              <h3>任务已被他人更新</h3>
              <p>
                您提交时任务版本已变化——例如 TL
                刚刚打回该任务。服务端要求携带最新 version
                重试，避免覆盖他人的修改。
              </p>
              <div className="rejitem">
                <small>服务端返回</small>
                <p>
                  {d.message || "任务已更新，请重新读取后重试"}
                  ；您填写的内容已暂存，不会丢失。
                </p>
              </div>
            </div>
          ),
          footer: (
            <>
              <button className="btn primary" onClick={() => reread(d)}>
                重新读取最新任务
              </button>
              <button className="btn" onClick={() => retryLatest(d)}>
                基于最新版本重试
              </button>
            </>
          ),
        };
    }
  }
  function changeBack(id: number) {
    setFormError("");
    setDialog({ kind: "detail", id });
  }

  const linked = useRef("");
  useEffect(() => {
    const open = () => {
      const match = /^#(task|req)=(\d+)$/.exec(location.hash);
      if (!match || !board) { linked.current = ""; return; }
      const id = Number(match[2]);
      if (linked.current === location.hash) return;
      if (match[1] === "task") {
        if (!visible.some(t => t.id === id)) return;
        detail(id);
      } else if (isTl && reqs.some(r=>r.id===id)) detailReqOpen(id);
      else {
        const ids = visible.filter(t=>t.spec.requirement===id).map(t=>t.id);
        if (isTl || !ids.length) return;
        shortlist("关联的可见任务",ids);
      }
      linked.current=location.hash;
    };
    open();
    window.addEventListener("hashchange",open);
    return () => window.removeEventListener("hashchange",open);
  },[board,reqs]);

  const unread = inbox.some((n) => n.id > seen);
  const dlg = dialog ? dialogContent(dialog) : undefined;
  const alerts: [string, string, string, () => number, boolean][] = [
    [
      "待我验收",
      "clock",
      "#4968d8",
      () => visible.filter((t) => t.status === 2 && !!t.approved).length,
      devScoped,
    ],
    ["阻塞", "stop", "#da514a", () => visible.filter(isBlocked).length, false],
    ["逾期", "risk", "#d78328", () => visible.filter(late).length, false],
  ];
  return (
    <div className={wall ? "wall" : undefined}>
      <main>
        {loadError ? (
          <div className="frame stage">
            <div className="errwrap">
              <span className="code">{loadError.code}</span>
              <h3>{loadError.title}</h3>
              <p>{loadError.text}</p>
              {loadError.detail && (
                <div className="rejitem">
                  <small>服务端返回</small>
                  <p>{loadError.detail}</p>
                </div>
              )}
              {mode === "supabase" && key && loadError.code === "HTTP 403" && (
                <form className="grid" onSubmit={e => {
                  e.preventDefault();
                  void guarded(async () => {
                    await request("/api/invitations/accept", {token: inviteCode.trim()});
                    setInviteCode("");
                    await refresh();
                  }, e => error(message(e)));
                }}>
                  <label>首次加入团队，请使用受邀邮箱登录并输入邀请码
                    <input required value={inviteCode} onChange={e => setInviteCode(e.target.value)} />
                  </label>
                  {err && <small role="alert">{err}</small>}
                  <button className="btn" disabled={busy}>接受邀请</button>
                  <button type="button" className="btn" onClick={() => void logout()}>退出登录</button>
                </form>
              )}
              <div className="row">
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => mode ? reload() : location.reload()}
                >
                  重试
                </button>
              </div>
            </div>
          </div>
        ) : !board ? (
          <div className="login">
            <div className="mark">
              {logo}
              Xteam
            </div>
            {(mode === "local" || mode === "email") && authPage !== "none" ? (
              <AuthCard
                page={authPage}
                busy={busy}
                err={err}
                token={setPassToken}
                newPass={newPass}
                newName={newName}
                regName={regName}
                regEmail={regEmail}
                forgotEmail={forgotEmail}
                onNewPass={setNewPass}
                onNewName={setNewName}
                onRegName={setRegName}
                onRegEmail={setRegEmail}
                onForgotEmail={setForgotEmail}
                onSetPassword={() => void submitSetPassword()}
                onRegister={() => void submitRegister()}
                onForgot={() => void submitForgot()}
                back={
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      history.replaceState(null, "", location.pathname);
                      syncAuthPage();
                    }}
                  >
                    ← 返回登录
                  </button>
                }
              />
            ) : (
              <form
                className="card"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (mode === "local" || mode === "email") void emailLogin();
                  else reload();
                }}
              >
                <small>XTEAM / {mode === "supabase" || mode === "email" ? "CLOUD" : "LOCAL"}</small>
                <h1>进入团队工作台</h1>
                {err && (
                  <small className="danger" role="alert">
                    {err}
                  </small>
                )}
                {mode === "supabase" ? (
                  <button
                    type="button"
                    disabled={busy}
                    className="btn primary"
                    onClick={() => void signIn()}
                  >
                    使用 Google 登录 →
                  </button>
                ) : mode === "demo" ? (
                  <>
                    <p>本地演示 · 选择角色体验模拟团队，变更仅保存在本机。</p>
                    {Object.entries({tl:"团队负责人",lin:"林青 · 客户端开发",chen:"陈宇 · 服务端开发",review:"独立审核"}).map(([role,label]) =>
                      <button type="button" className="btn" key={role} disabled={busy}
                        onClick={() => enterDemo(role)}>{label}</button>)}
                  </>
                ) : (mode === "local" || mode === "email") ? (
                  <>
                    <label>
                      邮箱
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        autoComplete="username"
                      />
                    </label>
                    <label>
                      密码
                      <input
                        type="password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="登录密码"
                        autoComplete="current-password"
                      />
                    </label>
                    <button disabled={busy} className="btn primary">
                      进入工作台 →
                    </button>
                    {mode === "email" && <small>初始负责人首次登录，请通过「忘记密码」收取设密邮件。</small>}
                    <div className="row authlinks">
                      <a
                        href="#/forgot"
                        onClick={(e) => {
                          e.preventDefault();
                          setAuthPage("forgot");
                        }}
                      >
                        忘记密码？
                      </a>
                      <a
                        href="#/register"
                        onClick={(e) => {
                          e.preventDefault();
                          setAuthPage("register");
                        }}
                      >
                        还没有账号？申请加入
                      </a>
                    </div>
                  </>
                ) : (
                  <p>正在连接…</p>
                )}
              </form>
            )}
          </div>
        ) : (
          <ResponsiveShell
            demo={mode === "demo"}
            orgName={board.me.orgName}
            userDisplayName={board.me.name}
            userRoleLabel={roleLabel(roles)}
            activeNav={pageKeys[page]}
            navItems={[
              { key: "workbench", label: homeTitle, section: "personal" },
              {
                key: "inbox",
                label: "收件箱",
                section: "personal",
                badge: inbox.filter((n) => n.id > seen).length,
              },
              { key: "requirements", label: "需求中心", section: "workspace" },
              { key: "board", label: "任务看板", section: "workspace" },
              { key: "timeline", label: "连续时间轴", section: "workspace" },
              { key: "reviews", label: "审核", section: "workspace", badge: reviews },
              { key: "projects", label: "项目与设置", section: "management" },
              { key: "legacy", label: "经典日程", section: "management" },
            ]}
            onNavigate={(nav) => {
              if (nav === "inbox") return openInbox();
              const n = pageKeys.indexOf(nav);
              if ((page === 2 || page === 6) && (n === 2 || n === 6)) setPage(n);
              else go(n);
            }}
            onOpenSearch={() => setDialog({ kind: "search" })}
            onMore={() => setDialog({ kind: "more" })}
            onSkill={() => setDialog({ kind: "connect" })}
            subtitle={
              [
                "按成员查看每周日程",
                "管理交付范围、版本与验收",
                "追踪任务与交付进度",
                "核对交付证据与审核结果",
                "管理项目与团队成员",
                workbenchDate,
                "按计划日期排列，拖动空白处浏览",
              ][page]
            }
            claim={
              devScoped
                ? {
                    count: visible.filter((t) => t.allowed_actions?.includes("claim")).length,
                    active: page === 2 && metric === "todo",
                    onClick: () => showTasks("todo"),
                  }
                : undefined
            }
            shortcuts={(
              [
                ["blocked", "有阻塞", "#c54637"],
                ["pending", "待改期", "#b96a18"],
                ["done", "已完成", "#227c69"],
              ] as const
            ).map(([filter, label, color]) => ({
              label,
              color,
              active: page === 2 && metric === filter,
              onClick: () => showTasks(filter),
            }))}
            primaryAction={
              wall ? (
                <button className="xt2-btn" onClick={() => setWall(false)}>
                  退出展示
                </button>
              ) : (
                <>
                  <button className="xt2-btn" onClick={() => reload()} disabled={busy}>
                    刷新
                  </button>
                  {page === 4 && (
                    <button className="xt2-btn" onClick={() => setDialog({ kind: "members" })}>
                      团队成员
                    </button>
                  )}

                  {isTl && (
                    <button
                      className="xt2-btn xt2-btn-primary"
                      onClick={() => setDialog({ kind: "edit" })}
                    >
                      <Icon name="plus" />
                      新建需求
                    </button>
                  )}
                </>
              )
            }
          >
            {err && (
              <p role="alert" className="alert">
                {err}
                <button className="tiny" onClick={() => error("")}>
                  关闭
                </button>
              </p>
            )}
            {page === 0 ? (
              <div id="body">
                {" "}
                <div className="row alerts" role="group" aria-label="提醒">
                  {alerts
                    .filter((a) => !a[4])
                    .map(([text, icon, color, count]) => (
                      <button
                        key={text}
                        aria-label={`查看${text}任务`}
                        onClick={() =>
                          shortlist(
                            text,
                            visible
                              .filter((t) =>
                                text === "待我验收"
                                  ? t.status === 2 && !!t.approved
                                  : text === "阻塞"
                                    ? isBlocked(t)
                                    : late(t),
                              )
                              .map((t) => t.id),
                          )
                        }
                      >
                        <span className="icocolor" style={{ color }}>
                          <Icon name={icon} />
                        </span>
                        {text} <b>{count()}</b>
                      </button>
                    ))}
                </div>
                <ScheduleView />
              </div>
            ) : page === 1 ? (
              <div id="body">
                <RequirementsView />
              </div>
            ) : page === 4 ? (
              <div id="body">
                <ProjectsView />
              </div>
            ) : page === 3 ? (
              <div id="body">
                <Tools />
                <ListView list={rows} />
              </div>
            ) : page === 5 ? (
              benchError ? (
                <p role="alert">
                  工作台同步失败 · {benchError} <button onClick={() => reload()}>重试</button>
                </p>
              ) : (
                <WorkbenchView
                  data={bench}
                  nameOf={nameOf}
                  onOpenTask={detail}
                  onOpenRequirement={openRequirement}
                  onOpenTimeline={() => go(6)}
                  tasks={visible.map(timelineInput)}
                  projects={projects}
                  onRequirements={() => go(1)}
                  onDrilldown={showTasks}
                />
              )
            ) : (
              <>
                <div className="xt2-view-tools">
                  <Tools />
                  {metric && (
                    <button className="xt2-btn" onClick={() => setMetric("")}>
                      {
                        {
                          todo: "待领取",
                          pending: "待改期",
                          blocked: "阻塞",
                          in_progress: "开发中",
                          in_review: "验收中",
                          done: "已完成",
                        }[metric]
                      }{" "}
                      ×
                    </button>
                  )}
                  <button className="xt2-btn" onClick={() => setPage(page === 6 ? 2 : 6)}>
                    {page === 6 ? "返回任务" : "时间轴"}
                  </button>
                </div>
                {page === 6 ? (
                  <TimelineView
                    todayIso={today}
                    actor={board.me}
                    members={users}
                    calendarFeed={calendar}
                    projects={projects}
                    requirements={requirementLinks.map((r) => ({
                      id: r.id,
                      title: r.title,
                      version: r.current,
                    }))}
                    tasks={rows.map(timelineInput)}
                    onSelectTask={detail}
                    onTaskMenu={(id) => setDialog({ kind: "taskmenu", id })}
                    onConfirmReschedule={async (p, reason) => {
                      const direct = p.permission === "direct_tl";
                      await request("/api/tasks/" + p.taskId + "/schedule" + (direct ? "/direct" : ""), {
                        version: p.version,
                        due: p.proposedDue,
                        ...(p.mode === "move" ? {} : { days: p.proposedDays }),
                        reason: reason || "TL 在时间轴确认调整排期",
                      });
                      await refresh();
                      toast(direct ? "排期已更新" : "申请已提交，批准前原排期不变");
                    }}
                  />
                ) : (
                  <div id="body">
                    {boardMode === 0 ? <BoardView /> : <ListView list={rows} />}
                    {!!board?.withdrawn?.length && (
                      <details style={{ margin: "16px 0", overflowWrap: "anywhere" }}>
                        <summary style={{ cursor: "pointer" }}>
                          已撤回（{board.withdrawn.length}）
                        </summary>
                        {board.withdrawn.map((w) => (
                          <div key={w.id} style={{ padding: "12px 0" }}>
                            <b>
                              #{w.id} {w.title}
                            </b>
                            <div>
                              {w.project} · {nameOf(w.assignee)} · {nameOf(w.actor)} 于 {w.at} UTC 撤回
                            </div>
                            <div>原因：{w.note}</div>
                          </div>
                        ))}
                      </details>
                    )}
                  </div>
                )}
              </>
            )}
          </ResponsiveShell>
        )}
      </main>
      <dialog
        ref={dlgRef}
        className={dlg?.side ? "side" : undefined}
        aria-label={dlg?.label}
        onCancel={(event) => {
          // 由 React 统一关闭，避免上一轮原生 close 事件清空刚打开的搜索。
          event.preventDefault();
          close();
        }}
        onClick={(e) => {
          const el = e.currentTarget;
          if (e.target !== el) return;
          const r = el.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            close();
        }}
        tabIndex={-1}
      >
        {dlg && (
          <>
            <header>
              <b>{dlg.title}</b>
              <button
                type="button"
                className="ico"
                data-autofocus={dialog?.kind === "search" ? undefined : "1"}
                aria-label="关闭"
                title="关闭"
                onClick={close}
              >
                <Icon name="x" />
              </button>
            </header>
            <div className="pad">{dlg.body}</div>
            {dlg.footer && <div className="action">{dlg.footer}</div>}
          </>
        )}
      </dialog>
      {toastMsg && (
        <div id="toast" role="status">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
