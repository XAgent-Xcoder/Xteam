// 可插拔外部通知渠道协议（平台无关）：
// Xteam 核心只依赖此接口与注册表，不认识任何具体第三方平台（Telegram/飞书/Slack/钉钉等）。
// 外部平台子模块放在 modules/notify-<name>/ 下实现此接口，并在 registry 中注册即可挂载。

export type ChannelDeliveryResult = { error: string | null };

export type ChannelSendContext = {
  org: string;
  recipient: string;
  event?: string;
  payload: unknown;
  // 按优先级解析出的目标地址：成员个人绑定 > 组织默认群组绑定 > 环境变量兜底
  address: string | null;
  // 本次命中的绑定层级，便于子模块决定是否附带交互按钮或私密信息
  addressScope: "member" | "org" | "env" | null;
};

// Webhook 交互回调上下文：子模块解析出外部用户标识与动作后，回调主系统执行，
// 所有权限与状态机校验仍在主系统服务端完成，子模块不绕过任何业务规则
export type ChannelActionBridge = {
  findMemberByAddress(channel: string, address: string): { org: string; member: string } | null;
  listTasksForMember(org: string, member: string): { id: number; stage: string; title: string; due: string }[];
  claimTask(org: string, member: string, taskId: number): { ok: boolean; message: string };
  decideTransfer(
    org: string,
    member: string,
    taskId: number,
    decision: "approve" | "reject",
    requestId?: number,
  ): { ok: boolean; message: string };
};

export type NotifyChannelPlugin = {
  // 渠道唯一标识（小写字母/数字/短横线），与 channel_bindings.channel 及 XTEAM_NOTIFY_CHANNEL 对应
  name: string;
  // 页面展示名称（如 "Telegram"、"飞书"）
  label: string;
  // 成员个人地址输入框提示
  memberPlaceholder: string;
  // 组织默认群组地址输入框提示
  orgPlaceholder: string;
  // 绑定指引文案（如 "私聊 Bot 发送 /start 获取 Chat ID"）
  helpText: string;
  // 判断运行环境是否已配置该渠道凭据
  enabled(): boolean;
  // 可选的环境变量级兜底目标地址
  fallbackAddress?(): string | null;
  // 异步非阻塞投递（用于事务提交后的自动推送）
  sendAsync(ctx: ChannelSendContext): Promise<ChannelDeliveryResult>;
  // 可选同步投递（用于 POST /api/notifications/send 同步重推）
  sendSync?(ctx: ChannelSendContext): ChannelDeliveryResult;
  // 可选交互式 Webhook 处理（由 /api/channels/{name}/webhook 转发）
  handleWebhook?(
    req: Request,
    bridge: ChannelActionBridge,
  ): Promise<Response>;
};
