// 由演示启动器在空目录内首次执行，所有写入走业务接口。
import { dispatch } from "../lib/workflow.ts";
import { runtimeMode, dataDir, validateStorage } from "../lib/runtime.ts";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { chinaTodayIso, shiftBusinessDays } from "../lib/workday.ts";
if (runtimeMode() !== "demo" || existsSync(join(dataDir(), "workflow.db")))
  throw new Error("只允许初始化空演示库");
validateStorage();
const keys = JSON.parse(readFileSync(join(dataDir(), "keys.json"), "utf8"));
const call = (path, body, u = "tl") =>
  dispatch(path.split("/"), body ? "POST" : "GET", keys[u], body);
const today = chinaTodayIso();
const date = (d) => shiftBusinessDays(today, d);
call("projects/create", {
  name: "增长与运营",
  owner: "lin",
  info: "本期关注新用户激活率和支付转化。统计口径按北京时间自然日，重试事件去重。",
});
const rows = [
  [
    "移动端",
    "Google 登录与回跳",
    "用户从商品页登录后继续操作，取消授权可重试",
    "授权成功恢复商品和规格；取消不丢选择；过期链接返回首页",
    "P0",
    [
      ["授权回调与会话续期", "chen", -2, "done"],
      [
        "登录后恢复商品详情",
        "lin",
        0,
        "blocked",
        "等待 iOS 测试包签名，真机回跳尚未验证",
      ],
      ["连接账号冲突提示", "lin", 3, "plan"],
    ],
  ],
  [
    "服务端",
    "重复扣款保护",
    "网络超时重试时每笔订单只扣款一次",
    "重复请求只生成一笔流水；回调乱序不覆盖支付成功状态",
    "P0",
    [
      ["支付请求幂等处理", "chen", -1, "accept"],
      ["重复点击与支付中提示", "lin", 1, "review"],
      [
        "补偿对账与告警",
        "chen",
        4,
        "schedule",
        "支付沙箱延迟恢复，需要补一轮跨日对账",
      ],
    ],
  ],
  [
    "增长与运营",
    "首购优惠券自动发放",
    "首次注册后可领取首单券，避免重复发放",
    "仅新用户可领；同一用户仅到账一次；过期券不可核销",
    "P1",
    [
      [
        "新人资格及领取接口",
        "chen",
        0,
        "blocked",
        "等待运营确认老账号注销后重注册的资格口径",
      ],
      [
        "首购券弹窗与到账反馈",
        "lin",
        2,
        "doing",
        "已完成领取成功和重复领取状态",
      ],
      ["首单券转化漏斗埋点", "lin", 5, "plan"],
    ],
  ],
  [
    "移动端",
    "离线购物车合并",
    "登录时保留未登录期间选购的商品",
    "同规格数量累加不超过库存；失效商品不勾选",
    "P1",
    [
      ["离线缓存迁移", "lin", -4, "done"],
      [
        "库存不足的合并策略",
        "chen",
        -1,
        "return",
        "缺少多设备同时合并时库存归零的回归证据",
      ],
      ["失效商品分区展示", "lin", 4, "plan"],
    ],
  ],
  [
    "服务端",
    "订单履约状态追踪",
    "订单列表与物流详情显示一致的交付状态",
    "重复推送不产生重复节点；签收状态不可回退",
    "P1",
    [
      ["物流推送去重", "chen", -5, "done"],
      ["签收状态时间线", "lin", -3, "done"],
    ],
  ],
  [
    "增长与运营",
    "渠道投放看板",
    "运营人员按渠道比较首购效果",
    "按自然日去重；筛选范围与导出一致；空渠道单独分组",
    "P2",
    [
      ["渠道归因聚合查询", "chen", 6, "design"],
      ["渠道筛选与趋势图", "lin", 8, "plan"],
      ["明细导出与时区校验", "chen", 12, "plan"],
    ],
  ],
  [
    "移动端",
    "地址编辑自动保存",
    "切换应用时保留未提交的收货地址",
    "恢复草稿前提示；提交成功清除草稿",
    "P2",
    [["收货地址草稿恢复", "lin", 1, "accept"]],
  ],
  [
    "服务端",
    "退款进度订阅",
    "退款到账后通知用户",
    "失败重试有上限；重复消息只展示一次",
    "P2",
    [],
  ],
];
let count = 0;
for (const [project, title, goal, acceptance, priority, tasks] of rows) {
  const req = call("requirements", {
    project,
    title,
    goal,
    acceptance,
    priority,
    difficulty: "中等",
    days: 2,
    due: date(10),
  });
  const url = "requirements/" + req.id;
  let first;
  for (const [name, user, offset, state, comment] of tasks) {
    const input = {
      batch_key: "demo-" + count,
      items: [
        {
          requirement: req.id,
          project,
          title: name,
          deliverable: name,
          assignee: user,
          due: date(offset),
          days: state === "plan" ? 1 : offset === 0 ? 0 : 2,
        },
      ],
    };
    const { preview } = call("batches/preview", input);
    let t = call("tasks/" + call("batches", { ...input, preview }).tasks[0].id);
    const path = "tasks/" + t.id;
    count++;
    function act(a, obj, role = user) {
      t = call(path + "/" + a, { version: t.version, ...obj }, role);
    }
    if (
      first &&
      ["首购券弹窗与到账反馈", "渠道筛选与趋势图", "连接账号冲突提示"].includes(
        name,
      )
    )
      act("dependencies", { upstream: first }, "tl");
    first ??= t.id;
    if (state === "plan") continue;
    act("claim", { note: "已核对 " + name + " 的验收范围" });
    if (state === "blocked") {
      act("progress", {
        done: "已完成" + name + "的主流程",
        blocked: comment,
        next: "解除阻塞后联调并补充异常场景",
      });
      continue;
    }
    if (state === "schedule") {
      act("schedule", { reason: comment, due: date(offset + 3) });
      continue;
    }
    if (state === "design") {
      act("design", {
        content:
          "按渠道、日期增量聚合，以注册用户去重。每日重算近三天数据修正延迟归因。",
      });
      continue;
    }
    if (state === "doing") {
      act("progress", {
        done: comment,
        next: "联调资格校验接口并核验重复弹窗",
        eta: date(offset),
      });
      continue;
    }
    act("submit", {
      note: name + " 已完成，请核对验收项",
      revision: "demo/feature-" + t.id,
      tests: "模拟回归通过 · 正常路径、异常恢复、重复操作",
      evidence: "演示记录 QA-" + t.id + " · " + acceptance,
    });
    const submission = t.submissions.at(-1).id;
    if (state === "review") continue;
    act(
      state === "return" ? "fail" : "pass",
      { submission, note: comment || "已复核本轮回归记录，符合交付项要求" },
      "review",
    );
    if (state === "done")
      act("accept", { submission, note: "业务路径已核验" }, "tl");
  }
  if (title === "离线购物车合并")
    call(url + "/versions", {
      acceptance: acceptance + "；增加跨设备合并提示",
    });
  if (title === "订单履约状态追踪") {
    const r = call(url);
    call(url + "/complete", {
      version: r.current,
      scope: r.delivery.scope,
      note: "已核对乱序、重复推送、签收后的端到端结果",
    });
  }
}
call("drafts", {
  project: "增长与运营",
  goal: "春节积分兑换活动，待确认预算与库存上限",
});
console.log("演示任务", count, call("workbench").metrics);
