// 通知发送适配器（XT-304）：单机演示不接真实网络，「发送」即置状态。
// 内置模拟渠道 inbox 恒成功，作为联调模拟收件箱；其余渠道为真实
// IM/邮件预留接入点，未接入前统一返回模拟失败，便于验证失败重试与
// 失败不回滚已派任务。调用方只传摘要，不传令牌等敏感信息
export function deliver(row: {
  recipient: string;
  channel: string;
  payload: unknown;
}): { error: string | null } {
  if (row.channel === "inbox") return { error: null };
  return { error: `渠道 ${row.channel} 未接入，模拟发送失败` };
}
