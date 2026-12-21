import type { DatabaseSync } from "node:sqlite";
import type { Requirement, Task } from "./store.ts";
import { check } from "./identity.ts";

// 调用方已开启工作流事务。需求签字与任务签字独立，任一步失败均回滚。
export function deliveryScope(
  db: DatabaseSync,
  requirement: number,
  mine: (t: Task) => boolean,
) {
  const rows = db
    .prepare(
      "SELECT * FROM tasks WHERE json_extract(spec,'$.requirement')=? ORDER BY id",
    )
    .all(requirement) as Task[];
  const items = rows.filter(mine).map((t) => {
    const spec = JSON.parse(t.spec);
    return {
      id: t.id,
      version: t.version,
      status: t.status,
      baseline: spec.requirementVersion,
      deliverable: spec.deliverable ?? spec.title,
    };
  });
  const ready = items.length > 0 && items.every((t) => t.status === 3);
  return {
    items,
    ready,
    scope: items.map((t) => t.id + ":" + t.version).join(","),
  };
}

export function signRequirement(
  db: DatabaseSync,
  row: Requirement,
  mine: (t: Task) => boolean,
  actor: string,
  version: number,
  scope: string,
  note: string,
  combined = false,
  acceptBaselines = false,
) {
  check(
    row.stage === "dispatched" && row.current === version,
    409,
    "需求阶段或版本已变化，请刷新",
  );
  const delivery = deliveryScope(db, row.id, mine);
  check(
    delivery.ready && (!combined || delivery.items.length === 1),
    409,
    "须全部任务通过终验，且仅单项需求可合并确认",
  );
  check(delivery.scope === scope, 409, "交付范围已变化，请重新核对");
  check(
    acceptBaselines ||
      delivery.items.every((item) => item.baseline === version),
    409,
    "执行版本不同，请核对差异并明确确认沿用",
  );
  for (const item of delivery.items) {
    const submitter = db
      .prepare(
        "SELECT actor FROM submissions WHERE task=? ORDER BY round DESC LIMIT 1",
      )
      .get(item.id);
    check(submitter?.actor !== actor, 403, "不能整体验收本人交付的需求");
  }
  db.prepare(
    "INSERT INTO requirement_acceptances(requirement,version,actor,scope,note) VALUES(?,?,?,?,?)",
  ).run(row.id, version, actor, JSON.stringify(delivery.items), note);
  db.prepare("UPDATE requirements SET stage='completed' WHERE id=?").run(
    row.id,
  );
  return { id: row.id, stage: "completed", actor, version, scope };
}

// 关联只保存在关系表，绝不将上游正文、任务号或提交证据写入下游快照和事件。
export function linkDependency(
  db: DatabaseSync,
  task: number,
  upstream: number,
  coordinator: string,
) {
  const cycle = db
    .prepare(
      `
    WITH RECURSIVE parents(id) AS (
      SELECT ? UNION SELECT d.upstream FROM task_dependencies d JOIN parents p ON d.task=p.id
    ) SELECT 1 FROM parents WHERE id=?
  `,
    )
    .get(upstream, task);
  check(!cycle, 409, "任务依赖不能形成环");
  return (
    db
      .prepare(
        "INSERT OR IGNORE INTO task_dependencies(task,upstream,coordinator) VALUES(?,?,?)",
      )
      .run(task, upstream, coordinator).changes > 0
  );
}
