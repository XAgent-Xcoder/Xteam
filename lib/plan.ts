import { Failure } from "./identity.ts";

// 拆解与估时建议适配器（XT-302）：默认 mock 为规则式——按验收标准逐行拆分候选
// 子任务，每条非空「验收」行对应一个候选，工期默认 1 天、难度/优先级/截止缺省，
// 绝不猜测补全；缺信息一律列入显式提问，负载/依赖/风险数据不足同样只提问不编造。
// 预留 XTEAM_PLAN_ADAPTER 环境变量接入真实模型；未实现的适配器明确报错，
// 走"失败可人工拆分"路径。本模块只产出建议数据，不做任何写入——
// 「未获 TL 授权不派发」：TL 删改候选后经既有 publish/batches 端点才真正建单。
export type PlanSource = {
  goal?: string;
  acceptance?: string;
  assignee?: string;
  // 建议负责人的来源标注（如「项目默认负责人」「需求指定负责人」），null=无法确定
  assigneeSource: string | null;
  // 建议负责人在组织内未完成（未到已完成）的任务数；无建议负责人时为 null 不统计
  load: number | null;
};
export type PlanCandidate = {
  index: number;
  title: string;
  goal: string;
  acceptance: string;
  days: number;
  assignee: string | null;
  // 估时与选人依据：逐字段说明来源，TL 可据此判断并修改
  basis: {
    split: string;
    days: string;
    assignee: string | null;
    load: string | null;
  };
};
export type PlanResult = {
  candidates: PlanCandidate[];
  questions: string[];
};

export function planBreakdown(source: PlanSource): PlanResult {
  const adapter = process.env.XTEAM_PLAN_ADAPTER ?? "mock";
  if (adapter !== "mock")
    throw new Failure(
      501,
      `拆解适配器 ${adapter} 未实现，请人工拆分后经批量派发提交`,
    );
  // 验收标准按行拆分：每条非空行是一个独立验收成果，对应一个候选子任务
  const lines = (source.acceptance ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const questions: string[] = [];
  const candidates: PlanCandidate[] = lines.map((line, i) => ({
    index: i + 1,
    title: line.slice(0, 120),
    goal: line,
    acceptance: line,
    days: 1,
    assignee: source.assignee ?? null,
    basis: {
      split: `拆分自验收标准第 ${i + 1} 行`,
      days: "默认工期 1 天，请确认或调整（0–3 天）",
      assignee: source.assigneeSource,
      load:
        source.load === null
          ? null
          : `建议负责人当前有 ${source.load} 个未完成任务`,
    },
  }));
  // 无验收标准无从拆分：只回提问不产候选，绝不编造子任务
  if (!lines.length) {
    questions.push(
      "当前版本缺少验收标准（或验收为空），无法按验收成果拆分，请先编辑需求版本补充「验收」后再获取建议",
    );
    return { candidates, questions };
  }
  // 候选可删改 = 纯建议数据：派发必填字段（优先级/难度/截止等）缺省处一律显式提问
  questions.push("候选工期均为默认值 1 天，请逐项确认或调整（0–3 天）");
  questions.push("候选难度未定，请逐项指定（简单/中等/复杂/高复杂）");
  questions.push("候选优先级未定，请逐项指定（P0–P3）");
  questions.push("候选截止日期未定，请逐项指定（YYYY-MM-DD）");
  if (!source.assignee)
    questions.push(
      "无法确定建议负责人：需求未指定负责人且项目无默认负责人，请为候选任务指定负责人",
    );
  else if (source.load !== null && source.load > 0)
    questions.push(
      `建议负责人当前有 ${source.load} 个未完成任务，请结合负载评估派发节奏或改派`,
    );
  // 负载之外的依赖与风险没有可靠数据来源，只提问不推测
  questions.push("候选任务间依赖与执行顺序信息不足，请人工确认");
  questions.push("候选任务风险信息不足，请人工评估");
  return { candidates, questions };
}
