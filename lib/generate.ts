import { Failure } from "./identity.ts";

// 需求标准化生成适配器（XT-301）：默认 mock 为规则式标签提取，绝不猜测；
// 人工与模型共用校验——此处只产出候选字段，字段合法性由 workflow 的 Zod 校验统一把关。
// 预留 XTEAM_GENERATE_ADAPTER 环境变量接入真实模型；未实现的适配器明确报错，
// 走"失败可手动继续"路径，不产生任何写入。
export type GenerateInput = { text: string };
export type GenerateResult = {
  draft: Record<string, unknown>;
  open_questions: string[];
};

export function generateDraft(input: GenerateInput): GenerateResult {
  const adapter = process.env.XTEAM_GENERATE_ADAPTER ?? "mock";
  if (adapter !== "mock")
    throw new Failure(
      501,
      `生成适配器 ${adapter} 未实现，请手动创建或编辑需求继续`,
    );
  const draft: Record<string, unknown> = {};
  const questions: string[] = [];
  const labels: [RegExp, string][] = [
    [/^(?:标题|title)\s*[:：]\s*(.+)$/i, "title"],
    [/^(?:目标|goal)\s*[:：]\s*(.+)$/i, "goal"],
    [/^(?:验收|acceptance)\s*[:：]\s*(.+)$/i, "acceptance"],
    [/^(?:项目|project)\s*[:：]\s*(.+)$/i, "project"],
    [/^(?:优先级|priority)\s*[:：]\s*(.+)$/i, "priority"],
    [/^(?:难度|difficulty)\s*[:：]\s*(.+)$/i, "difficulty"],
    [/^(?:工期|天数|days)\s*[:：]\s*(.+)$/i, "days"],
    [/^(?:截止|期限|due)\s*[:：]\s*(.+)$/i, "due"],
  ];
  for (const line of input.text.split(/\r?\n/)) {
    for (const [re, key] of labels) {
      const m = line.trim().match(re);
      if (m && draft[key] === undefined) draft[key] = m[1].trim();
    }
  }
  // 轻量归一化：明显可确定的数字与日期转标准格式，其余留给 Zod 校验
  if (typeof draft.days === "string" && /^\d+$/.test(draft.days))
    draft.days = Number(draft.days);
  if (typeof draft.priority === "string")
    draft.priority = draft.priority.toUpperCase();
  // 附件或原文中无法确定的信息一律显式提问，不猜测填充
  if (!draft.goal) questions.push("缺少目标，请补充「目标:」一行");
  if (!draft.acceptance) questions.push("缺少验收标准，请补充「验收:」一行");
  if (!draft.title) questions.push("请确认需求标题");
  if (!draft.project) questions.push("请确认所属项目");
  if (!draft.priority) questions.push("请确认优先级（P0–P3）");
  if (!draft.difficulty) questions.push("请确认难度（简单/中等/复杂/高复杂）");
  if (draft.days === undefined) questions.push("请确认工期（0–3 天）");
  if (!draft.due) questions.push("请确认截止日期（YYYY-MM-DD）");
  return { draft, open_questions: questions };
}
