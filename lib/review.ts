import { Failure } from "./identity.ts";

// 独立 Agent 审核建议适配器（XT-303）：默认 mock 为规则式——按任务快照 spec 的
// 验收标准逐条比对提交的 tests/evidence 文本，产出逐验收项的
// covered/unverifiable 结论 + 依据引用 + 缺口问题。规则式只做文字匹配：
// 匹配不到、证据缺失、证据或验收项本身为链接（本地不可读）一律 unverifiable
// 列入缺口，绝不猜测「大概通过」。命中也不等于通过：命中行及相邻行含否定/失败
// 表述、或整份 tests 出现全局失败结论时，同样不可判覆盖——失败要如实呈现，交人工核验。预留 XTEAM_REVIEW_ADAPTER 环境变量接入真实
// 模型；未实现的适配器明确报错，走"失败可人工审核"路径。
// 本模块只产出建议数据，不做任何写入——建议不等于决定：pass/fail 仍由独立
// 审核人经既有端点人工确认，建议本身零事件零通知（通知归 XT-304）。
export type ReviewSource = {
  // 任务快照的验收标准原文，按行拆分为独立验收项
  acceptance?: string;
  revision: string;
  tests: string;
  evidence: string | null;
};
export type ReviewItem = {
  index: number;
  // 验收项原文
  item: string;
  verdict: "covered" | "unverifiable";
  // covered 时的依据引用（命中来源与原文），unverifiable 时为 null
  basis: string | null;
  // unverifiable 时的缺口说明（为何无法核验），covered 时为 null
  gap: string | null;
};
export type ReviewResult = {
  items: ReviewItem[];
  // 缺口问题汇总，供独立审核人逐条追问或要求补充证据
  questions: string[];
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
// 仅由链接组成的证据本地不可读：单机原型不抓取外部资源，一律待验证
const isUrlOnly = (text: string) => {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => /^https?:\/\/\S+$/i.test(t));
};
// 否定/失败表述（大小写不敏感，中英都算）：文字命中≠事实通过，命中所在行及
// 相邻行出现这些词即视为失败语境，不可据此判覆盖
const negationRe =
  /(未通过|不通过|失败|未满足|未达到|未实现|不满足|不生效|blocked|fail|❌)/;
// 全局失败结论：整份 tests 出现这类句子即逐项降级，不逐项判 covered
// （norm 已去空白并转小写，故模式不含空格、只写小写英文）
const globalFailRe =
  /(全部未通过|全部不通过|全部失败|测试失败|测试未通过|测试不通过|整体失败|测试结果[:：]未通过|all(failed|tests?failed))/;
// 来源文本按行拆解：规范化串用于子串命中与否定词检查，原始行用于 gap 引用原文
type SourceText = { lines: string[]; normLines: string[]; normText: string };
const splitSource = (text: string): SourceText => {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const normLines = lines.map(norm);
  // norm 去除包括换行在内的全部空白，逐行 norm 后拼接即整段 norm
  return { lines, normLines, normText: normLines.join("") };
};
// 定位验收项在来源文本中的命中：返回命中起始行号（1 起）；命中行及相邻行含
// 否定/失败表述时，一并返回该行的行号与原文供 gap 引用
const locateHit = (src: SourceText, itemNorm: string) => {
  const start = src.normText.indexOf(itemNorm);
  if (start < 0) return null;
  // 命中可能跨行：按规范化累计长度定位起止行
  const end = start + itemNorm.length;
  let offset = 0;
  let first = -1;
  let last = -1;
  src.normLines.forEach((l, i) => {
    const next = offset + l.length;
    if (next > start && offset < end) {
      if (first < 0) first = i;
      last = i;
    }
    offset = next;
  });
  const from = Math.max(0, first - 1);
  const to = Math.min(src.normLines.length - 1, last + 1);
  for (let i = from; i <= to; i++) {
    if (negationRe.test(src.normLines[i]))
      return { lineNo: i + 1, negRaw: (src.lines[i] ?? "") as string };
  }
  return { lineNo: first + 1, negRaw: null };
};

export function reviewSuggestion(source: ReviewSource): ReviewResult {
  const adapter = process.env.XTEAM_REVIEW_ADAPTER ?? "mock";
  if (adapter !== "mock")
    throw new Failure(
      501,
      `审核适配器 ${adapter} 未实现，请人工经既有 pass/fail 端点继续审核`,
    );
  const lines = (source.acceptance ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const questions: string[] = [];
  const items: ReviewItem[] = [];
  const evidenceRaw = (source.evidence ?? "").trim();
  const evidenceEmpty = !evidenceRaw;
  const evidenceUrl = !evidenceEmpty && isUrlOnly(evidenceRaw);
  const testsSrc = splitSource(source.tests);
  const evidenceSrc = splitSource(evidenceRaw);
  // 全局失败结论：tests 已整体宣布失败时逐项降级并在 questions 提示
  const globalFailLine = testsSrc.normLines.findIndex((l) =>
    globalFailRe.test(l),
  );
  const globalFailRaw =
    globalFailLine >= 0 ? (testsSrc.lines[globalFailLine] ?? "") : null;
  if (globalFailRaw !== null)
    questions.push(
      `tests 第 ${globalFailLine + 1} 行出现全局失败结论「${globalFailRaw}」，所有验收项均不可据此判覆盖，请人工核验失败原因`,
    );
  if (evidenceEmpty)
    questions.push(
      "证据不足：本次提交未提供 evidence，所有验收项均无法核验，请要求补充证据",
    );
  if (evidenceUrl)
    questions.push(
      "链接不可读：evidence 仅为外部链接，本地无法核验内容，请人工打开确认后要求补充文字结论",
    );
  if (!lines.length)
    questions.push(
      "任务快照缺少验收标准，无法逐项比对，请先补充需求验收标准",
    );
  lines.forEach((line, i) => {
    const item: ReviewItem = {
      index: i + 1,
      item: line,
      verdict: "unverifiable",
      basis: null,
      gap: null,
    };
    // 验收项本身是链接：本地读不到目标内容，绝不据此判通过
    if (/^https?:\/\//i.test(line)) {
      item.gap = `验收项本身为链接，本地无法读取其内容，需人工打开核验`;
    } else if (evidenceEmpty) {
      item.gap = `证据不足：未提供 evidence，无法核验`;
    } else if (evidenceUrl) {
      item.gap = `链接不可读：evidence 仅为外部链接，无法本地核验`;
    } else {
      const testsHit = locateHit(testsSrc, norm(line));
      const evidenceHit = locateHit(evidenceSrc, norm(line));
      // 命中但上下文含否定/失败表述：不可据此判覆盖，失败要如实呈现
      if (testsHit?.negRaw) {
        item.gap = `tests 第 ${testsHit.lineNo} 行含失败表述「${testsHit.negRaw}」，不可据此判覆盖，请人工核验失败原因`;
      } else if (evidenceHit?.negRaw) {
        item.gap = `evidence 第 ${evidenceHit.lineNo} 行含失败表述「${evidenceHit.negRaw}」，不可据此判覆盖，请人工核验失败原因`;
      } else if (globalFailRaw !== null) {
        // tests 已整体宣布失败：即便个别行文字看似通过也不判覆盖
        item.gap = `tests 第 ${globalFailLine + 1} 行含全局失败结论「${globalFailRaw}」，不可据此判覆盖，请人工核验失败原因`;
      } else if (testsHit) {
        item.verdict = "covered";
        item.basis = `tests 含验收项第 ${i + 1} 条原文「${line}」`;
      } else if (evidenceHit) {
        item.verdict = "covered";
        item.basis = `evidence 含验收项第 ${i + 1} 条原文「${line}」`;
      } else {
        item.gap = `tests/evidence 中未找到与验收项「${line}」对应的文字依据，需人工核验`;
      }
    }
    if (item.gap) questions.push(`验收项 ${i + 1}：${item.gap}`);
    items.push(item);
  });
  questions.push(
    "建议仅供参考，不等于审核决定：通过/打回仍需独立审核人经既有 pass/fail 端点人工确认",
  );
  return { items, questions };
}
