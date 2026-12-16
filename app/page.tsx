"use client";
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
type Me = User & { orgName: string };
type Spec = {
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
  submissions: Submission[];
  schedule_requests: ScheduleRequest[];
  history: HistoryEntry[];
};
type Board = {
  me: Me;
  users: User[];
  projects: { id: string; name: string; owner: string | null }[];
  tasks: TaskView[];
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
type AuthConfig = { mode: "local" | "supabase"; url: string; anonKey: string };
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
type Dialog =
  | { kind: "detail"; id: number }
  | { kind: "action"; id: number; type: string }
  | { kind: "edit"; draft?: Draft }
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
  | Conflict;

const stages = ["待办", "开发中", "验收中", "已完成"];
const sections = ["日程", "需求", "看板", "审核", "项目"];
const order = [0, 2, 4, 1, 3];
const tabIcons = ["cal", "doc", "board", "review", "box"];
const actLabel: Record<string, string> = {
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
const isoDay = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
const startOf = (t: TaskView) =>
  endOf(t) - Math.max((t.spec.days ?? 1) - 1, 0);
function fmtTime(s?: string | null) {
  if (!s) return "";
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
  if (isNaN(+d)) return s;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}
const isReturned = (t: TaskView) =>
  t.status === 1 &&
  ["reject", "fail"].includes(t.history[t.history.length - 1]?.kind);
const isBlocked = (t: TaskView) =>
  t.status !== 3 && !!t.latest_progress?.blocked;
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
    [dialog, setDialog] = useState<Dialog>(),
    [formError, setFormError] = useState(""),
    [page, setPage] = useState(0),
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
    [mode, setMode] = useState<AuthConfig["mode"] | null>(null);
  const supabase = useRef<SupabaseClient | null>(null),
    loaded = useRef(""),
    org = useRef(""),
    dlgRef = useRef<HTMLDialogElement>(null),
    formCache = useRef<Record<string, Record<string, unknown>>>({});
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
    loaded.current = "";
    org.current = "";
    setBoard(undefined);
    setDrafts([]);
    setInbox([]);
    setLoadError(undefined);
    setDialog(undefined);
    setFormError("");
    setOwner("");
    setPage(0);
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
    setPage(0);
    setProject(-1);
    setPerson("");
    setPriority(-1);
    setSort(0);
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
  const projectIndex = (t: TaskView) => {
    let i = projects.findIndex((p) => p.id === t.spec.projectId);
    if (i < 0) i = projects.findIndex((p) => p.name === t.spec.project);
    return i < 0 ? hash(t.spec.project ?? "") % 3 : i;
  };
  // spec.project 可能是项目名（Skill/CLI）或项目 ID（页面表单），显示时统一解析为项目名
  const projectName = (t: TaskView) =>
    projects.find((p) => p.id === t.spec.projectId || p.name === t.spec.project)
      ?.name ??
    t.spec.project;
  const rows = (() => {
    let a = visible.filter((t) => project < 0 || projectIndex(t) === project);
    if (person) a = a.filter((t) => t.spec.assignee === person);
    if (priority >= 0)
      a = a.filter((t) => priIndex(t.spec.priority) === priority);
    if (page === 3) a = a.filter((t) => t.status === 2);
    if (sort === 1) a = [...a].sort((x, y) => x.spec.due.localeCompare(y.spec.due));
    if (sort === 2)
      a = [...a].sort(
        (x, y) => priIndex(x.spec.priority) - priIndex(y.spec.priority),
      );
    return a;
  })();
  const todayN = dayNum(isoDay(new Date()));
  const late = (t: TaskView) => t.status !== 3 && endOf(t) < todayN;
  const reviews = visible.filter((t) => t.status === 2).length;
  const mobile = width > 0 && width <= 730;
  const cols = width > 730 && width <= 900 ? 3 : 5;
  const selectedId =
    dialog && (dialog.kind === "detail" || dialog.kind === "action")
      ? dialog.id
      : undefined;
  const task = board?.tasks.find((t) => t.id === selectedId);
  const actions = isDev
    ? [["claim"], ["progress", "submit"], [], []][task?.status ?? 0]
    : task?.status !== 2
      ? []
      : isReview
        ? task.approved
          ? []
          : ["pass", "fail"]
        : isTl
          ? task.approved
            ? ["accept", "reject"]
            : ["reject"]
          : [];
  const title =
    page === 0
      ? devScoped
        ? "我的日程"
        : "团队日程"
      : page === 1
        ? "需求"
        : page === 2
          ? (projects[project]?.name ?? "任务看板")
          : sections[page];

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
  async function request(url: string, payload?: object, override?: string) {
    const send = (token: string) =>
      fetch(url, {
        method: payload ? "POST" : "GET",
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
  async function refresh(override?: string) {
    const next = (await request("/api/tasks", undefined, override)) as Board;
    // 组织变化（换账号或被调整组织）时重置选择与过滤，不残留上一组织的数据
    if (org.current && org.current !== next.me.orgName) resetFilters();
    org.current = next.me.orgName;
    setBoard(next);
    setLoadError(undefined);
    setOwner((o) => o || (next.projects[0]?.owner ?? ""));
    // 草稿与动态属于辅助信息：失败不阻断看板
    await Promise.all([
      next.me.roles.includes("tl")
        ? request("/api/drafts")
            .then((d) => setDrafts(d as Draft[]))
            .catch(() => setDrafts([]))
        : Promise.resolve(setDrafts([])),
      request("/api/notifications/inbox")
        .then((n) => setInbox(n as InboxItem[]))
        .catch(() => setInbox([])),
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
      text: "请检查本地服务是否已启动（默认 3100 端口）以及网络连接，然后重试。",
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
          !board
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
    setDialog(undefined);
    setFormError("");
  }
  function go(n: number, p = -1) {
    setPage(n);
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
      // 当前处于阻塞且本次留空：显式上报解除阻塞
      if (!("blocked" in data) && isBlocked(task)) data.blocked = null;
      if (Object.keys(data).length === 1) {
        setFormError(
          "请至少填写一项进度内容（已完成、阻塞、下一步、预计完成、风险或备注）",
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
    const run = (url: string, payload: object, done: string, next: number) =>
      guarded(
        async () => {
          await request(url, payload);
          await refresh();
          close();
          toast(done);
          setPage(next);
        },
        (er) => setFormError(message(er)),
      );
    if (save) {
      // 草稿：goal 必填，其余字段可选；只提交已填写字段
      if (!fields.goal) {
        setFormError("请先填写需求描述");
        return;
      }
      const draft: Record<string, unknown> = { goal: fields.goal };
      for (const k of [
        "title",
        "acceptance",
        "project",
        "assignee",
        "priority",
        "difficulty",
        "due",
      ] as const)
        if (fields[k]) draft[k] = fields[k];
      if (f.days !== "" && !isNaN(fields.days)) draft.days = fields.days;
      void run("/api/drafts", draft, "已保存私有草稿", 1);
    } else if (d) {
      if (!fields.title || !fields.acceptance || !fields.due) {
        setFormError("请填写标题、验收标准和截止日期");
        return;
      }
      void run(
        `/api/drafts/${d.id}/assign`,
        fields,
        `已派发给 ${nameOf(fields.assignee)} · 草稿 #${d.id}`,
        2,
      );
    } else {
      if (!fields.title || !fields.acceptance || !fields.due) {
        setFormError("请填写标题、验收标准和截止日期");
        return;
      }
      void run(
        "/api/tasks",
        fields,
        `已派发给 ${nameOf(fields.assignee)}`,
        2,
      );
    }
  }

  useEffect(() => {
    let cancelled = false,
      unsubscribe: (() => void) | undefined;
    void (async () => {
      const cfg = (await fetch("/api/auth/config").then((r) =>
        r.json(),
      )) as AuthConfig;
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
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!dialog) setDialog({ kind: "search" });
      }
      if (e.key === "Escape" && wall && !dialog) setWall(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dialog, wall]);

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
  async function logout() {
    if (mode !== "supabase") {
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
    return (
      <button
        className="card"
        onClick={() => detail(t.id)}
        aria-label={`打开任务 #${t.id}：${t.spec.title}`}
      >
        <span className="row between">
          <span className="project">
            <ProjectMark i={projectIndex(t)} sm />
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
    );
  }
  function ListRow({ t }: { t: TaskView }) {
    const ns = nextStep(t, users, tlUser);
    return (
      <button
        className="listitem"
        onClick={() => detail(t.id)}
        aria-label={`打开任务 #${t.id}：${t.spec.title}`}
      >
        <span className="id">#{t.id}</span>
        <b>{t.spec.title}</b>
        <span className="project">
          <ProjectMark i={projectIndex(t)} sm />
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
              <button onClick={() => go(0, i)}>
                查看日程<Icon name="arrow" />
              </button>
            </div>
          );
        })}
      </div>
    );
  }
  function ScheduleView() {
    const start = mondayOf(todayN) + weekOffset,
      // 五天视图按整周切换，保持周一到周五对齐；三天视图按三天切换
      step = cols === 3 ? 3 : 7,
      days = Array.from({ length: cols }, (_, i) => start + i),
      last = start + cols - 1,
      g = !!group && !mobile;
    const scope = rows
      .filter((t) => validDue(t.spec.due) && endOf(t) >= start && startOf(t) <= last)
      .sort((a, b) => startOf(a) - startOf(b));
    const members = users.filter(
      (u) =>
        u.roles.includes("dev") &&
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
        const b = Math.max(startOf(t), start),
          e = Math.min(endOf(t), last);
        let l = lanes.findIndex((x) => x < b);
        if (l < 0) l = lanes.length;
        lanes[l] = e;
        return { ...t, lane: l + 1 };
      });
    };
    const bars = (list: Lane[]) =>
      list.map((t) => {
        const b = Math.max(startOf(t), start),
          e = Math.min(endOf(t), last),
          n = e - b + 1,
          blocked = isBlocked(t),
          ready = t.status === 2 && !!t.approved,
          overdue = late(t);
        const label = blocked
          ? "阻塞中"
          : overdue
            ? `逾期 ${todayN - endOf(t)} 天`
            : ready
              ? "待验收"
              : stages[t.status];
        const icon =
          blocked ? "stop" : overdue ? "risk" : ["cal", "work", "clock", "check"][t.status];
        const hint = n > 1 && !mobile && (blocked || ready || t.status === 2),
          // 多日条显示实际阻塞原因，与设计稿中的副标题一致
          reason = t.latest_progress?.blocked?.trim();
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
        return (
          <button
            key={t.id}
            className={`task p${projectIndex(t)}${cls ? " " + cls : ""}${n === 1 ? " single" : ""}${hint ? " withhint" : ""}`}
            style={{
              gridColumn: `${2 + b - start} / span ${n}`,
              gridRow: t.lane,
            }}
            title={`${t.spec.title} · ${t.spec.due}`}
            aria-label={`${t.spec.title}，${label}，${t.spec.due} 起共 ${n} 天`}
            onClick={() => detail(t.id)}
          >
            <b>{t.spec.title}</b>
            <span className="by">
              {mobile ? `${domOf(b)}${b === e ? "" : "–" + domOf(e)}日 · ` : ""}
              {hint ? "" : <Icon name={icon} />}
              {sub}
              <span className="pip">·</span>
              <span className="brandtext">
                {g ? nameOf(t.spec.assignee) : projectName(t)}
              </span>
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
          <span className="footnote">空白表示暂无排期</span>
        </div>
      </>
    );
  }
  function RequirementsView() {
    return (
      <>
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
        <h3 className="section">已派发需求</h3>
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
            <select
              name="project"
              defaultValue={s.projectId ?? s.project ?? projects[0]?.id}
              onChange={(e) =>
                setOwner(
                  projects[e.target.selectedIndex]?.owner ??
                    devs[0]?.id ??
                    "",
                )
              }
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
            <select
              name="assignee"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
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
            <select name="days" defaultValue={String(s.days ?? 1)}>
              {["0", "1", "2", "3"].map((v) => (
                <option key={v} value={v}>
                  T+{v}
                </option>
              ))}
            </select>
          </label>
          <label>
            截止日期
            <input type="date" name="due" required defaultValue={s.due ?? ""} />
          </label>
        </div>
      </>
    );
  }
  function actionForm(type: string) {
    const cached = formCache.current[`${task?.id}:${type}`] ?? {};
    const v = (k: string) => (typeof cached[k] === "string" ? (cached[k] as string) : "");
    const placeholder: Record<string, string> = {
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
                placeholder="当前阻塞；留空表示未阻塞"
              />
            </label>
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
            {ns.userId && <Avatar user={userOf(ns.userId)} users={users} />}
            <span className="who">{ns.name}</span>
            <span>{ns.text}</span>
            {ns.agent && <AgentTag />}
          </div>
        )}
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
  function SearchBody() {
    const [q, setQ] = useState("");
    const query = q.trim().toLowerCase();
    const list = query
      ? visible.filter((t) =>
          `#${t.id} ${t.spec.title} ${projectName(t)}`
            .toLowerCase()
            .includes(query),
        )
      : [];
    return (
      <>
        <input
          data-autofocus
          placeholder="输入标题、项目名或编号"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="搜索任务"
        />
        <div className="results">
          {list.length ? (
            list.map((t) => (
              <button key={t.id} className="option" onClick={() => detail(t.id)}>
                <span className="id">#{t.id}</span>
                <span className="txt">{t.spec.title}</span>
                <small>{projectName(t)}</small>
              </button>
            ))
          ) : (
            <p className="empty">{query ? "未找到任务" : "输入关键词开始搜索"}</p>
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
                <ProjectMark i={projectIndex(t)} />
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
                      (a === "reject" ? " danger" : a === "submit" || a === "accept" ? " primary" : "")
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
                确认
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
      case "members":
        return {
          label: "团队成员",
          title: "团队成员",
          body: users.map((u) => {
            const open = visible.filter(
              (t) => t.spec.assignee === u.id && t.status !== 3,
            ).length;
            return (
              <div className="option" key={u.id}>
                <Avatar user={u} users={users} />
                <span className="txt">
                  <b>{u.name}</b>
                  <small className="role">{roleLabel(u.roles)}</small>
                </span>
                <small>
                  {u.roles.includes("dev")
                    ? `${open} 项未完成`
                    : u.roles.includes("tl")
                      ? "团队负责人"
                      : u.roles.includes("review")
                        ? "独立审核"
                        : ""}
                </small>
              </div>
            );
          }),
          footer: (
            <button className="btn" onClick={close}>
              关闭
            </button>
          ),
        };
      case "connect":
        return {
          label: "Agent 接入",
          title: "Agent 接入",
          body: (
            <>
              <h2>使用 Xteam Skill</h2>
              <p style={{ margin: "12px 0" }}>
                在 Claude Code、Codex 或 DSH 中加载同一份 Skill（skills/xteam），使用本人的访问凭据。凭据只经环境变量
                XTEAM_TOKEN 传递，不要贴入聊天、日志或配置文件。
              </p>
              <div className="proof">
                “
                {devScoped
                  ? "看看分给我的任务，领取优先级最高的一项。"
                  : "把移动端的登录回跳需求派给项目负责人，遇到阻塞时提醒我。"}
                ”
              </div>
              <h3>开发者可用的命令</h3>
              <div className="proof">
                <p>
                  list · get · claim · progress · submit
                  <br />
                  progress 可附 --done / --next / --blocked / --eta / --risk；submit
                  需 --revision 与 --tests，可选 --evidence。
                </p>
                <small>
                  领取、同步进度与提交验收由开发者（或其
                  Agent）执行；初审与打回/验收需人工独立审核或 TL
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
      case "search":
        return {
          label: "搜索任务",
          title: "搜索任务",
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
              {order.map((n) => (
                <button key={n} className="option" onClick={() => go(n)}>
                  <Icon name={tabIcons[n]} />
                  <span className="txt">{sections[n]}</span>
                  {n === 3 && reviews > 0 && <em className="count">{reviews}</em>}
                </button>
              ))}
              <button className="option" onClick={() => setDialog({ kind: "connect" })}>
                <Icon name="agent" />
                <span className="txt">Agent 接入</span>
              </button>
              <button className="option" onClick={() => setDialog({ kind: "members" })}>
                <Icon name="user" />
                <span className="txt">团队成员</span>
                <em className="count">{users.length}</em>
              </button>
              <button className="option" onClick={() => void logout()}>
                <Icon name="x" />
                <span className="txt">退出登录</span>
              </button>
            </>
          ),
        };
      case "shortlist": {
        const list = rows.filter((t) => d.ids.includes(t.id));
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
              <div className="row">
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() => reload()}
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
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault();
                reload();
              }}
            >
              <small>XTEAM / {mode === "supabase" ? "CLOUD" : "LOCAL"}</small>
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
              ) : mode === "local" ? (
                <>
                  <label>
                    个人访问凭据
                    <input
                      type="password"
                      required
                      value={key}
                      onChange={(e) => setKey(e.target.value)}
                      placeholder="输入本地演示凭据"
                    />
                  </label>
                  <button disabled={busy} className="btn primary">
                    进入工作台 →
                  </button>
                </>
              ) : (
                <p>正在连接…</p>
              )}
            </form>
          </div>
        ) : (
          <>
            <div className="head">
              <div className="frame mast">
                <button
                  className="mark"
                  onClick={() => go(0)}
                  aria-label="Xteam 首页"
                >
                  {logo}
                  Xteam
                </button>
                <div className="row tabs" role="tablist" aria-label="工作区">
                  {order.map((n) => (
                    <button
                      key={n}
                      role="tab"
                      aria-selected={page === n}
                      aria-label={
                        n === 3 && reviews > 0 ? `审核，${reviews} 项待审` : sections[n]
                      }
                      className={page === n ? "selected" : ""}
                      onClick={() => go(n)}
                    >
                      {sections[n]}
                      {n === 3 && reviews > 0 && <em>{reviews}</em>}
                    </button>
                  ))}
                </div>
                <div className="row space atend">
                  <button
                    className="ico"
                    title="搜索 ⌘K"
                    aria-label="搜索任务"
                    onClick={() => setDialog({ kind: "search" })}
                  >
                    <Icon name="search" />
                  </button>
                  <button
                    className={"ico bell" + (unread ? "" : " quiet")}
                    title="动态"
                    aria-label="动态"
                    onClick={openInbox}
                  >
                    <Icon name="bell" />
                  </button>
                  <button
                    className="ico desktop"
                    title="展示模式"
                    aria-label="进入展示模式"
                    onClick={() => setWall(true)}
                  >
                    <Icon name="expand" />
                  </button>
                  <i className="line" />
                  <div className="user">
                    <Avatar user={board.me} users={users} />
                    <span className="txt">
                      <b>{board.me.name}</b>
                      <small>
                        {roleNames[board.me.role] ?? board.me.role}
                      </small>
                    </span>
                    <button
                      className="tiny logout"
                      disabled={busy}
                      onClick={() => void logout()}
                    >
                      退出
                    </button>
                  </div>
                  <button
                    className="ico mobile"
                    title="菜单"
                    aria-label="菜单"
                    onClick={() => setDialog({ kind: "more" })}
                  >
                    <Icon name="menu" />
                  </button>
                </div>
              </div>
            </div>
            <div className="frame stage">
              <div className="row heading">
                <h1>{title}</h1>
                {page === 0 && (
                  <>
                    <i className="line desktop" />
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
                            <span
                              className="icocolor"
                              style={{ color }}
                            >
                              <Icon name={icon} />
                            </span>
                            {text} <b>{count()}</b>
                          </button>
                        ))}
                    </div>
                  </>
                )}
                <div className="row mainButtons space">
                  <button
                    className="tiny hide"
                    onClick={() => setDialog({ kind: "members" })}
                  >
                    <Icon name="user" />
                    成员
                  </button>
                  {isTl ? (
                    <button
                      className="btn primary"
                      onClick={() => setDialog({ kind: "edit" })}
                    >
                      <Icon name="plus" />
                      新建需求
                    </button>
                  ) : devScoped ? (
                    <button
                      className="btn"
                      onClick={() => setDialog({ kind: "connect" })}
                    >
                      Agent 接入
                    </button>
                  ) : null}
                </div>
                {wall && (
                  <button className="exit btn space" onClick={() => setWall(false)}>
                    <Icon name="x" />
                    退出展示
                  </button>
                )}
              </div>
              {err && (
                <p className="alert" role="alert">
                  {err}
                  <button className="tiny" onClick={() => error("")}>
                    关闭
                  </button>
                </p>
              )}
              <div id="body">
                {page === 0 ? (
                  <ScheduleView />
                ) : page === 1 ? (
                  <RequirementsView />
                ) : page === 4 ? (
                  <ProjectsView />
                ) : (
                  <>
                    <Tools />
                    {page === 2 && boardMode === 0 ? <BoardView /> : <ListView list={rows} />}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </main>
      <dialog
        ref={dlgRef}
        className={dlg?.side ? "side" : undefined}
        aria-label={dlg?.label}
        onClose={() => {
          setDialog(undefined);
          setFormError("");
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
