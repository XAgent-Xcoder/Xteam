"use client";

import React from "react";
import { Glyph } from "./ResponsiveShell";
import { TimelineView } from "./TimelineView";
import type { TimelineProject, TimelineTaskInput } from "./timeline-model";

export type WorkbenchMetricFilter =
  "" | "pending" | "todo" | "in_progress" | "blocked" | "in_review" | "done";

export interface WorkbenchNextStep {
  actor: string | null;
  actor_name: string;
  action: string;
  summary: string;
}

export interface WorkbenchMyWorkItem {
  id: number;
  title: string;
  project: string;
  status: number;
  stage: string;
  version: number;
  due: string | null;
  requirement: number | null;
  requirementVersion: number | null;
  reasons: string[];
  active_blocked: {
    report_id: number;
    blocked: string;
    reporter: string;
    eta: string | null;
    created: string;
  } | null;
  last_return_reason: string | null;
  allowed_actions: string[];
  next_step: WorkbenchNextStep | null;
  link: string;
}

export interface WorkbenchPriorityItem {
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
  next_step: WorkbenchNextStep | null;
  link: string;
}

export interface WorkbenchRequirementSummary {
  id: number;
  title: string;
  project: string | null;
  stage: string;
  current_version: number;
  total_tasks: number;
  accepted_tasks: number;
  blocked_tasks: number;
  link: string;
}

export interface WorkbenchData {
  me: {
    id: string;
    name: string;
    role: string;
    roles: string[];
    org: string;
    orgName: string;
    tz_offset: number;
  };
  capabilities: string[];
  metrics: {
    todo: number;
    in_progress: number;
    blocked: number;
    in_review: number;
    done: number;
  };
  my_work: WorkbenchMyWorkItem[];
  priority_items: WorkbenchPriorityItem[];
  active_requirements: WorkbenchRequirementSummary[];
}

export interface WorkbenchViewProps {
  data: WorkbenchData | null;
  nameOf: (userId: string) => string;
  onDrilldown: (filter: WorkbenchMetricFilter) => void;
  onOpenTask: (taskId: number) => void;
  onOpenRequirement: (reqId: number) => void;
  tasks: TimelineTaskInput[];
  projects?: TimelineProject[];
  onRequirements: () => void;
  onOpenTimeline: () => void;
}

const PRIORITY_BADGE: Record<
  WorkbenchPriorityItem["kind"],
  { label: string; tone: "coral" | "amber" | "violet" }
> = {
  blocked: { label: "阻塞", tone: "coral" },
  submission_review: { label: "待初审", tone: "violet" },
  submission_accept: { label: "待验收", tone: "violet" },
  schedule_request: { label: "待改期", tone: "amber" },
  design_review: { label: "方案待审", tone: "amber" },
  transfer_request: { label: "转接待批", tone: "amber" },
};

const metrics = [
  ["in_progress", "开发中", "clock", "violet"],
  ["blocked", "阻塞任务", "alert", "coral"],
  ["in_review", "验收中", "task", "amber"],
  ["done", "已完成", "check", "green"],
] as const;
interface QueueRow {
  id: number;
  title: string;
  subject: string;
  summary: string;
  label: string;
  tone: "violet" | "coral" | "amber";
  key: string;
}
const previewCount = 4;
function PanelRows({
  count,
  children,
}: {
  count: number;
  children: (limit: number) => React.ReactNode;
}) {
  const [expanded, setExpanded] = React.useState(false);
  return (
    <>
      {children(expanded ? count : previewCount)}
      {count > previewCount && (
        <button
          className="xt2-show-rest"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : "展开其余 " + (count - previewCount) + " 项"}{" "}
          <Glyph name="down" />
        </button>
      )}
    </>
  );
}

export function WorkbenchView({
  data,
  tasks,
  projects = [],
  nameOf,
  onDrilldown,
  onOpenTask,
  onOpenRequirement,
  onRequirements,
  onOpenTimeline,
}: WorkbenchViewProps) {
  if (!data) return <p role="status">正在同步工作台…</p>;
  const { me } = data;
  const personal = me.roles.includes("dev") && !me.roles.includes("tl");
  const reviewOnly =
    !personal && me.roles.includes("review") && !me.roles.includes("tl");
  const queue: QueueRow[] = data.priority_items.map((item) => ({
    key: [item.kind, item.task, item.target_id].join("-"),
    id: item.task,
    title: item.title,
    subject: item.assignee,
    summary: item.summary,
    ...PRIORITY_BADGE[item.kind],
  }));
  // 兼任 TL 时保留本人工作，避免将同一任务的阻塞重复展示。
  const prioritized = new Set(queue.map((item) => item.id));
  for (const item of data.my_work) {
    if (prioritized.has(item.id)) continue;
    const blocked = item.active_blocked?.blocked;
    const returned = item.last_return_reason;
    queue.push({
      key: "mine-" + item.id,
      id: item.id,
      title: item.title,
      subject: me.id,
      summary:
        blocked ||
        returned ||
        [
          item.next_step?.summary,
          item.due && item.due.slice(5).replace("-", "/") + " 截止",
        ]
          .filter(Boolean)
          .join(" · "),
      label: blocked ? "阻塞" : item.reasons.join(" · ") || item.stage,
      tone:
        blocked || returned ? "coral" : item.status === 2 ? "amber" : "violet",
    });
  }
  // 将阻塞和被打回的任务放在首屏，保留同类事项的服务端顺序。
  queue.sort((a, b) => Number(b.tone === "coral") - Number(a.tone === "coral"));
  const members = [...new Set(tasks.map((t) => t.assignee))].map((id) => ({
    id,
    name: nameOf(id),
  }));
  const requirements = data.active_requirements;
  return (
    <div className="xt2-work">
      <div className="xt2-metrics">
        {metrics.map(([filter, label, icon, tone]) => (
          <button
            className="xt2-metric"
            key={filter}
            onClick={() => onDrilldown(filter)}
          >
            <span>
              {label}
              <i className={"xt2-symbol " + tone}>
                <Glyph name={icon} />
              </i>
            </span>
            <strong>{data.metrics[filter]}</strong>
          </button>
        ))}
      </div>
      <div className="xt2-dash">
        <section className="xt2-panel">
          <div className="xt2-panel-head">
            <h2>
              优先处理 <small>{queue.length} 项</small>
            </h2>
            <button onClick={() => onDrilldown("")}>全部任务 →</button>
          </div>
          <PanelRows count={queue.length}>
            {(limit) => (
              <>
                {queue.length === 0 && (
                  <p className="empty">当前没有待处理事项</p>
                )}
                {queue.slice(0, limit).map((item) => (
                  <button
                    key={item.key}
                    className="xt2-queue"
                    onClick={() => onOpenTask(item.id)}
                  >
                    <i className={"xt2-symbol " + item.tone}>
                      <Glyph
                        name={
                          item.tone === "coral"
                            ? "alert"
                            : item.label === "待改期"
                              ? "cal"
                              : "task"
                        }
                      />
                    </i>
                    <span className="xt2-queue-text">
                      <b>{item.title}</b>
                      <small title={item.summary}>
                        T-{item.id} · {item.summary}
                      </small>
                    </span>
                    <span className="xt2-avatar" title={nameOf(item.subject)}>
                      {nameOf(item.subject).slice(-1)}
                    </span>
                    <span className={"xt2-state " + item.tone}>
                      {item.label}
                    </span>
                    <Glyph name="go" />
                  </button>
                ))}
              </>
            )}
          </PanelRows>
        </section>
        <section className="xt2-panel">
          <div className="xt2-panel-head">
            <h2>
              {personal ? "我的交付" : reviewOnly ? "关联需求" : "需求交付"}
            </h2>
            <button onClick={onRequirements}>查看需求 →</button>
          </div>
          <PanelRows count={requirements.length}>
            {(limit) => (
              <>
                {!requirements.length && (
                  <p className="empty">暂无关联的活跃需求</p>
                )}
                {requirements.slice(0, limit).map((r, index) => {
                  const pct = r.total_tasks
                    ? (100 * r.accepted_tasks) / r.total_tasks
                    : 0;
                  return (
                    <button
                      key={r.id}
                      className="xt2-delivery"
                      onClick={() => onOpenRequirement(r.id)}
                    >
                      <span>
                        <i
                          style={{
                            background: [
                              "#6255ce",
                              "#227c69",
                              "#306aca",
                              "#b96a18",
                              "#9942ac",
                            ][index % 5],
                          }}
                        />
                        <b title={r.title}>{r.title}</b>
                        <small>
                          {r.total_tasks
                            ? r.accepted_tasks +
                              " / " +
                              r.total_tasks +
                              " 已验收"
                            : "未拆解"}
                          {r.blocked_tasks > 0 &&
                            " · " + r.blocked_tasks + " 阻塞"}
                        </small>
                      </span>
                      <span className="xt2-progress">
                        <i style={{ width: pct + "%" }} />
                      </span>
                    </button>
                  );
                })}
              </>
            )}
          </PanelRows>
        </section>
      </div>
      {tasks.length > 0 ? (
        <TimelineView
          tasks={tasks}
          members={members}
          projects={projects}
          actor={me}
          onSelectTask={onOpenTask}
          overview={{
            title: personal
              ? "个人排期"
              : reviewOnly
                ? "待审核任务排期"
                : "团队排期",
            open: onOpenTimeline,
          }}
        />
      ) : (
        <button className="xt2-btn" onClick={onOpenTimeline}>
          打开时间轴 →
        </button>
      )}
    </div>
  );
}
