// 外部通知渠道交互回调桥（ChannelActionBridge 实现）：
// 供 Telegram 等可交互子模块在收到用户指令/按钮点击后，反查 Xteam 成员身份并
// 严格按服务端权限与状态机执行操作（不绕过角色校验、归属校验与版本号）。
import { membership } from "../identity.ts";
import { store, type Task, type TransferRequest } from "../store.ts";
import { activeChannels } from "../notify.ts";
import type { ChannelActionBridge } from "./types.ts";

const stages = ["待办", "开发中", "验收中", "已完成"];

function enqueue(
  db: ReturnType<typeof store>,
  org: string,
  task: number,
  kind: string,
  recipient: string,
  payload: Record<string, unknown>,
) {
  if (!recipient) return;
  const body = JSON.stringify(payload);
  for (const ch of activeChannels()) {
    db.prepare(
      "INSERT INTO notifications(org,task,event_kind,recipient,channel,payload) VALUES(?,?,?,?,?,?)",
    ).run(org, task, kind, recipient, ch, body);
  }
}

export const channelActionBridge: ChannelActionBridge = {
  findMemberByAddress(channel, address) {
    const db = store();
    try {
      const row = db
        .prepare(
          "SELECT org, target_id FROM channel_bindings WHERE scope='member' AND channel=? AND address=? LIMIT 1",
        )
        .get(channel, address) as { org: string; target_id: string } | undefined;
      if (!row) return null;
      const ms = membership(db, row.target_id, row.org);
      if (!ms || ms.status !== "active") return null;
      return { org: row.org, member: row.target_id };
    } finally {
      db.close();
    }
  },

  listTasksForMember(org, member) {
    const db = store();
    try {
      const ms = membership(db, member, org);
      if (!ms || ms.status !== "active") return [];
      const isTl = ms.roles.includes("tl") || ms.roles.includes("admin");
      const rows = db
        .prepare("SELECT * FROM tasks WHERE status < 3 AND archived_at IS NULL ORDER BY id DESC")
        .all() as Task[];
      const out: { id: number; stage: string; title: string; due: string }[] = [];
      for (const t of rows) {
        const orgRow = db
          .prepare("SELECT org FROM task_orgs WHERE task=?")
          .get(t.id) as { org: string } | undefined;
        if (orgRow && orgRow.org !== org) continue;
        const spec = JSON.parse(t.spec) as {
          assignee?: string;
          title?: string;
          due?: string;
        };
        if (!isTl && spec.assignee !== member) continue;
        out.push({
          id: t.id,
          stage: stages[t.status] ?? String(t.status),
          title: spec.title ?? `任务 #${t.id}`,
          due: spec.due ?? "-",
        });
      }
      return out;
    } finally {
      db.close();
    }
  },

  claimTask(org, member, taskId) {
    const db = store();
    try {
      db.exec("BEGIN IMMEDIATE");
      const ms = membership(db, member, org);
      if (
        !ms ||
        ms.status !== "active" ||
        (!ms.roles.includes("dev") && !ms.roles.includes("tl"))
      ) {
        db.exec("ROLLBACK");
        return { ok: false, message: "成员状态无效或无开发权限" };
      }
      const row = db
        .prepare("SELECT * FROM tasks WHERE id=?")
        .get(taskId) as Task | undefined;
      const orgRow = row
        ? (db
            .prepare("SELECT org FROM task_orgs WHERE task=?")
            .get(taskId) as { org: string } | undefined)
        : undefined;
      if (!row || (orgRow && orgRow.org !== org) || row.archived_at) {
        db.exec("ROLLBACK");
        return { ok: false, message: `任务 #${taskId} 不存在或已归档` };
      }
      const spec = JSON.parse(row.spec) as {
        assignee?: string;
        title?: string;
        project?: string;
      };
      if (spec.assignee !== member) {
        db.exec("ROLLBACK");
        return { ok: false, message: "仅任务指派人本人可领取该任务" };
      }
      if (row.status !== 0) {
        db.exec("ROLLBACK");
        return { ok: false, message: `任务 #${taskId} 当前处于「${stages[row.status]}」，无法重复领取` };
      }
      db.prepare("UPDATE tasks SET status=1, version=version+1 WHERE id=?").run(
        taskId,
      );
      db.prepare("INSERT INTO events(task,actor,kind,detail) VALUES(?,?,?,?)").run(
        taskId,
        member,
        "claim",
        JSON.stringify({ version: row.version, note: "经外部渠道快捷领取" }),
      );
      const tls = db
        .prepare("SELECT member, roles FROM memberships WHERE org=? AND status='active'")
        .all(org) as { member: string; roles: string }[];
      for (const tl of tls) {
        if (tl.member === member) continue;
        if ((JSON.parse(tl.roles) as string[]).includes("tl")) {
          enqueue(db, org, taskId, "claim", tl.member, {
            task: taskId,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: member,
            note: "经外部渠道快捷领取",
          });
        }
      }
      db.exec("COMMIT");
      return { ok: true, message: `已领取任务 #${taskId}「${spec.title ?? ""}」` };
    } catch {
      if (db.isTransaction) db.exec("ROLLBACK");
      return { ok: false, message: "领取任务失败，请稍后重试" };
    } finally {
      db.close();
    }
  },

  decideTransfer(org, member, taskId, decision, requestId) {
    const db = store();
    try {
      db.exec("BEGIN IMMEDIATE");
      const ms = membership(db, member, org);
      if (
        !ms ||
        ms.status !== "active" ||
        (!ms.roles.includes("tl") && !ms.roles.includes("admin"))
      ) {
        db.exec("ROLLBACK");
        return { ok: false, message: "仅 TL 或管理员可审批转接申请" };
      }
      if (
        typeof requestId !== "number" ||
        !Number.isSafeInteger(requestId) ||
        requestId <= 0
      ) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          message: "此快捷审批按钮缺少申请编号或已过期，请在网页端或新版 Skill 中核对后审批",
        };
      }
      const row = db
        .prepare("SELECT * FROM tasks WHERE id=?")
        .get(taskId) as Task | undefined;
      const orgRow = row
        ? (db
            .prepare("SELECT org FROM task_orgs WHERE task=?")
            .get(taskId) as { org: string } | undefined)
        : undefined;
      if (!row || (orgRow && orgRow.org !== org) || row.status >= 3 || row.archived_at) {
        db.exec("ROLLBACK");
        return { ok: false, message: `任务 #${taskId} 不存在、已完成或已归档` };
      }
      const req = db
        .prepare(
          "SELECT * FROM transfer_requests WHERE task=? AND org=? AND id=?",
        )
        .get(taskId, org, requestId) as TransferRequest | undefined;
      if (!req) {
        db.exec("ROLLBACK");
        return { ok: false, message: `任务 #${taskId} 的转接申请 #${requestId} 不存在` };
      }
      if (req.status !== "pending") {
        const latestPending = db
          .prepare(
            "SELECT id, to_assignee FROM transfer_requests WHERE task=? AND org=? AND status='pending' ORDER BY id DESC LIMIT 1",
          )
          .get(taskId, org) as { id: number; to_assignee: string } | undefined;
        const hint =
          latestPending && latestPending.id !== req.id
            ? `；另有新转接申请 #${latestPending.id}（目标 ${latestPending.to_assignee}），请单独审阅`
            : "";
        db.exec("ROLLBACK");
        return {
          ok: false,
          message:
            req.status === "cancelled"
              ? `原转接申请 #${req.id} 已撤回，未变更执行人${hint}`
              : `该转接申请 #${req.id} 已处理（${req.status}），请勿重复操作${hint}`,
        };
      }
      const spec = JSON.parse(row.spec) as {
        assignee?: string;
        title?: string;
        project?: string;
      };
      if (decision === "reject") {
        db.prepare(
          "UPDATE transfer_requests SET status='rejected', note='经外部渠道快捷驳回', decided_by=?, decided_at=CURRENT_TIMESTAMP WHERE id=?",
        ).run(member, req.id);
        db.prepare("INSERT INTO events(task,actor,kind,detail) VALUES(?,?,?,?)").run(
          taskId,
          member,
          "transfer_reject",
          JSON.stringify({ request: req.id, note: "经外部渠道快捷驳回" }),
        );
        if (req.requester !== member) {
          enqueue(db, org, taskId, "transfer_reject", req.requester, {
            task: taskId,
            title: spec.title ?? null,
            project: spec.project ?? null,
            actor: member,
            to_assignee: req.to_assignee,
            note: "经外部渠道快捷驳回",
          });
        }
        db.exec("COMMIT");
        return { ok: true, message: `已驳回任务 #${taskId} 的转接申请` };
      }
      const targetMs = membership(db, req.to_assignee, org);
      if (
        !targetMs ||
        targetMs.status !== "active" ||
        (!targetMs.roles.includes("dev") && !targetMs.roles.includes("tl"))
      ) {
        db.exec("ROLLBACK");
        return { ok: false, message: "目标开发已无效，无法批准转接" };
      }
      db.prepare("UPDATE tasks SET spec=?, version=version+1 WHERE id=?").run(
        JSON.stringify({ ...spec, assignee: req.to_assignee }),
        taskId,
      );
      db.prepare(
        "UPDATE transfer_requests SET status='approved', note='经外部渠道快捷批准', decided_by=?, decided_at=CURRENT_TIMESTAMP WHERE id=?",
      ).run(member, req.id);
      db.prepare("INSERT INTO events(task,actor,kind,detail) VALUES(?,?,?,?)").run(
        taskId,
        member,
        "transfer",
        JSON.stringify({
          request: req.id,
          direct: false,
          from_assignee: req.from_assignee,
          to_assignee: req.to_assignee,
          reason: req.reason,
        }),
      );
      const payload = {
        task: taskId,
        title: spec.title ?? null,
        project: spec.project ?? null,
        actor: member,
        from_assignee: req.from_assignee,
        to_assignee: req.to_assignee,
        reason: req.reason,
      };
      if (req.from_assignee && req.from_assignee !== member)
        enqueue(db, org, taskId, "transfer", req.from_assignee, payload);
      if (req.to_assignee !== member)
        enqueue(db, org, taskId, "transfer", req.to_assignee, payload);
      db.exec("COMMIT");
      return {
        ok: true,
        message: `已批准任务 #${taskId} 转接给 ${req.to_assignee}`,
      };
    } catch {
      if (db.isTransaction) db.exec("ROLLBACK");
      return { ok: false, message: "审批转接失败，请稍后重试" };
    } finally {
      db.close();
    }
  },
};
