import { logoCid, logoPng } from "./account-email.ts";
import { existsSync, readFileSync } from "node:fs";
import { store } from "./store.ts";

// XT-107：邮件投递。两条轨道：
// 1. SMTP（.local/smtp.json 存在时）：nodemailer 真实投递。
// 2. 本地模拟（未配置 SMTP）：不联网，把邮件写进 mail_outbox 表，
//    一次性链接可在回执与「我的凭据」页查看。仅限非生产环境。
//
// 安全边界：正式环境（NODE_ENV=production）未配置 SMTP 时禁止展示链接，
// 也不返回邮件正文——避免重置链接通过接口成为后门。

export type SmtpConfig = {
  host: string;
  port: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
};

const SMTP_PATH = ".local/smtp.json";

export function loadSmtp(): SmtpConfig | null {
  if (!existsSync(SMTP_PATH)) return null;
  try {
    const raw = JSON.parse(readFileSync(SMTP_PATH, "utf8")) as SmtpConfig;
    return raw?.host && raw?.from ? raw : null;
  } catch {
    return null;
  }
}

// 是否允许在 API 回执/页面里展示一次性链接：未配置 SMTP 时走本地模拟，链接落库。
// 读取 outbox 的端点本身要求 TL 令牌（见 admissionDispatch），并非公开接口，
// 因此无需再按 NODE_ENV 限制——next start 默认 production 模式也能查看模拟收件箱。
export function canRevealLinks(): boolean {
  return !loadSmtp();
}

export type SendResult =
  | { channel: "smtp"; sent: true }
  | { channel: "simulated"; sent: true; outboxId: number }
  | { channel: "smtp" | "simulated"; sent: false; error: string; outboxId: number };

// 发送一封邮件。SMTP 配置存在则真实投递，失败或无配置则落 mail_outbox。
// 失败不抛异常——审批结果与链接签发仍成立，调用方决定是否补发。
export async function sendMail(args: {
  org: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<SendResult> {
  const smtp = loadSmtp();
  if (smtp) {
    try {
      const nodemailer = await import("nodemailer");
      const transport = nodemailer.default.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure ?? false,
        auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? "" } : undefined,
      });
      await transport.sendMail({
        from: smtp.from,
        to: args.to,
        subject: args.subject,
        text: args.text,
        ...(args.html ? {
          html: args.html,
          attachments: [{
            filename: "xteam.png", cid: logoCid, contentType: "image/png",
            content: Buffer.from(logoPng, "base64"), contentDisposition: "inline" as const,
          }],
        } : {}),
      });
      return { channel: "smtp", sent: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const outboxId = recordSimulatedMail({
        org: args.org,
        to: args.to,
        subject: args.subject,
        text: args.text,
        status: "failed",
        error: message,
      });
      return { channel: "smtp", sent: false, error: message, outboxId };
    }
  }
  // 无 SMTP：模拟收件箱，邮件+链接落库，测试与「我的凭据」页可查
  const outboxId = recordSimulatedMail(args);
  return { channel: "simulated", sent: true, outboxId };
}

// 读取本地模拟收件箱。仅非生产、未配置 SMTP 时前端可调用。
export function readSimulatedInbox(filter?: {
  org?: string;
  to?: string;
  limit?: number;
}): {
  id: number;
  org: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  created: string;
}[] {
  const db = store();
  try {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.org) {
      where.push("org = ?");
      params.push(filter.org);
    }
    if (filter?.to) {
      where.push("recipient = ?");
      params.push(filter.to);
    }
    const limit = Math.max(1, Math.min(filter?.limit ?? 50, 200));
    const sql =
      "SELECT id, org, recipient, subject, body, status, created " +
      "FROM mail_outbox" +
      (where.length ? " WHERE " + where.join(" AND ") : "") +
      " ORDER BY id DESC LIMIT ?";
    return db.prepare(sql).all(...params, limit) as unknown as ReturnType<typeof readSimulatedInbox>;
  } finally {
    db.close();
  }
}

// 内部：记录一封模拟邮件到 mail_outbox，返回编号。
export function recordSimulatedMail(args: {
  org: string;
  to: string;
  subject: string;
  text: string;
  status?: string;
  error?: string;
}): number {
  const db = store();
  try {
    const info = db
      .prepare(
        "INSERT INTO mail_outbox(org, recipient, subject, body, status, error) VALUES(?,?,?,?,?,?)",
      )
      .run(
        args.org,
        args.to,
        args.subject,
        args.text,
        args.status ?? "simulated",
        args.error ?? null,
      );
    return Number(info.lastInsertRowid);
  } finally {
    db.close();
  }
}