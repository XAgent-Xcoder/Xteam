type AccountEvent =
  | { kind: "request"; name: string; email: string; org: string; link: string }
  | { kind: "setup"; name: string; link: string }
  | { kind: "invite"; email: string; inviterName: string; link: string }
  | { kind: "rejected"; name: string; note?: string }
  | { kind: "reset"; link: string };

type Message = {
  subject: string;
  title: string;
  preview: string;
  intro: string;
  details?: [string, string][];
  action?: { label: string; link: string };
  hint: string;
};

function message(event: AccountEvent): Message {
  switch (event.kind) {
    case "request":
      return {
        subject: "Xteam · 新成员申请",
        title: "有新的入组申请",
        preview: "请在工作台的「待审申请」中处理。",
        intro: "请核对以下信息，前往工作台审核这条入组申请。",
        action: { label: "前往审核", link: event.link },
        details: [
          ["姓名", event.name],
          ["邮箱", event.email],
          ["组织", event.org],
        ],
        hint: "批准后，申请人将收到设置密码的邮件，默认角色为开发者。",
      };
    case "setup":
      return {
        subject: "设置你的 Xteam 登录密码",
        title: "欢迎加入 Xteam",
        preview: "入组申请已通过。请在 24 小时内设置登录密码。",
        intro: `${event.name}，你好！你的入组申请已通过。设置密码后，就可以用这个邮箱登录团队工作台了。`,
        action: { label: "设置登录密码", link: event.link },
        hint: "请勿转发此邮件。若链接已过期，请联系团队负责人补发。",
      };
    case "invite":
      return {
        subject: "Xteam · 邀请你加入团队",
        title: `${event.inviterName} 邀请你加入 Xteam`,
        preview: "点击设置密码，完成加入。账号即你的邮箱。",
        intro:
          "你收到了加入 Xteam 团队的邀请。点击下方按钮设置登录密码，" +
          "账号就是你的邮箱（" + event.email + "），之后用邮箱加密码登录。",
        action: { label: "设置密码并加入", link: event.link },
        hint: "链接 24 小时内有效、仅可一次。请勿转发，若误收可忽略。",
      };
    case "rejected":
      return {
        subject: "Xteam 申请未通过",
        title: "入组申请未通过",
        preview: "如有疑问，请联系团队负责人。",
        intro: `${event.name}，你好。你的入组申请本次未获批准。如需了解详情，请联系团队负责人。`,
        details: event.note?.trim() ? [["审核备注", event.note.trim()]] : [],
        hint: "核对申请信息后，你可以重新提交申请。",
      };
    case "reset":
      return {
        subject: "重置你的 Xteam 密码",
        title: "重置登录密码",
        preview: "重置链接在 24 小时内有效。如非本人操作，请忽略此邮件。",
        intro:
          "我们收到了重置你 Xteam 账号密码的请求。请使用下方按钮设置新密码。",
        action: { label: "重置密码", link: event.link },
        hint: "若你没有申请重置，请忽略这封邮件。你的密码不会改变。",
      };
  }
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// 取自工作台 .mark 的 3 倍分辨率 PNG。内嵌 CID，收件人无需加载远程图片。
export const logoCid = "mark@xteam.local";
export const logoPng =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAG1BMVEVMaXEWHCQXHSUXHSMXFy4WGyUWGyQYGyQXHCXsYUgOAAAACHRSTlMA9GArC9WfVSioHlAAAAAJcEhZcwAACxMAAAsTAQCanBgAAAGBSURBVGiB7djLrsMgDEXRYMDN/3/xVaUOm3D2cSrdAR7Hjs1C5HEcO3bs2PE/Is/LiHV2XGfn55IxLy9pfVW/t8vkOdBF30NsThizuLwuQ6idmQxdX1uLYZC2HIZEC8sZgvWEGTpdVZgw+L5gI6exs0lOoG741N07XeS04Z6P6uBpn/BaZoh9fAlp9u4f71pyb/4DShs/Co9YjSEXHZQZxvQAagxNACgxhFrfZEi9vsUwRQCXockAJkOw+pghaX3IMBEAZ2gQADOEUx8wpFdfZpgGAGFoFgBgiOMnNzgrdYUlOs2tqSK/w7cVtulZ2Z0KwBMMtwAPMCwA6gwrgCrDGqDGIACUGCSACoMG4DOoAC6DDGAyAACPgQA4DAyAM0AAzHD3oH9Vvv2kV5WoMyxK5N3tn3hPGZU/rFJ+rzEIKxAVBik5101chTb+sBnUzO4yyLOHxwDSUm3lMAcfBgPL6ZwBTh2UAScka4iPPNCSOmid9GRtu/jdd8OOHTt2HE/HHy5IaYO1DSYxAAAAAElFTkSuQmCC";

export function accountEmail(event: AccountEvent) {
  const {
    subject,
    title,
    preview,
    intro,
    details = [],
    action,
    hint,
  } = message(event);
  const text = [
    title,
    intro,
    ...details.map(([key, value]) => `${key}：${value}`),
    action &&
      `${action.label}${event.kind === "request" ? "" : "（24 小时内有效，仅可使用一次）"}\n${action.link}`,
    hint,
  ]
    .filter(Boolean)
    .join("\n\n");
  const values = details
    .map(
      ([key, value]) => `<tr>
    <td valign="top" width="78" style="padding:6px 0;color:#677181;font-size:13px">${key}</td>
    <td style="padding:6px 0;font-weight:500;word-break:break-word;overflow-wrap:anywhere">${escape(value).replace(/\r?\n/g, "<br>")}</td>
  </tr>`,
    )
    .join("");
  // 微型日程条呼应工作台的周视图。即使邮件客户端移除样式，也不影响操作。
  const bars = [
    ["0", "#b7a1f1"],
    ["32", "#86b1fb"],
    ["16", "#73c8b3"],
  ]
    .map(
      ([offset, color]) =>
        `<tr><td style="padding:2px 0 2px ${offset}px"><div style="width:42px;height:6px;line-height:6px;font-size:1px;background:${color};border-radius:3px">&nbsp;</div></td></tr>`,
    )
    .join("");
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(subject)}</title>
<style>@media only screen and (max-width:480px){.shell{padding:16px 8px!important}.sheet{padding:24px 20px!important}h1{font-size:23px!important}.cta{width:100%!important}}</style></head>
<body style="margin:0;background:#f5f6f8;color:#1b2028">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escape(preview)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f6f8;font:15px/1.7 -apple-system,BlinkMacSystemFont,'Helvetica Neue','PingFang SC','Microsoft YaHei',Arial,sans-serif;color:#1b2028">
<tr><td align="center" class="shell" style="padding:44px 16px">
<!--[if mso]><table role="presentation" width="560"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;table-layout:fixed;background:#fff;border:1px solid #e4e7ec;border-radius:16px">
<tr><td class="sheet" style="padding:34px 40px 30px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
<td width="35"><img src="cid:${logoCid}" width="27" height="27" alt="" style="display:block;border:0"></td>
<td style="font:bold 23px/28px 'Helvetica Neue',Arial,sans-serif;letter-spacing:-1px;color:#171c25">Xteam</td>
<td align="right"><table aria-hidden="true" role="presentation" width="74" cellspacing="0" cellpadding="0">${bars}</table></td>
</tr></table>
<h1 style="font-size:26px;letter-spacing:-.6px;line-height:1.4;margin:36px 0 12px">${escape(title)}</h1>
<p style="margin:0;color:#475160;overflow-wrap:anywhere;word-break:break-word">${escape(intro)}</p>
${values ? `<div style="margin-top:24px;padding:12px 18px;background:#f6f8fb;border-radius:10px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed;font-size:14px;line-height:22px">${values}</table></div>` : ""}
${
  action
    ? `<table role="presentation" class="cta" cellspacing="0" cellpadding="0" style="margin-top:26px"><tr><td align="center" bgcolor="#1b1f26" style="border-radius:8px;mso-padding-alt:12px 24px"><a href="${escape(action.link)}" style="display:block;padding:12px 24px;font-size:15px;line-height:22px;font-weight:600;text-decoration:none;color:#fff">${action.label}</a></td></tr></table>
<p style="font-size:13px;color:#687282;margin:14px 0 0">${event.kind === "request" ? "仅团队负责人可审核" : "24 小时内有效 · 仅可使用一次"}</p>`
    : ""
}
<div style="border-top:1px solid #e9ebef;margin-top:30px;padding-top:20px;color:#687282;font-size:13px;line-height:21px">
${escape(hint)}
${action ? `<p style="margin:7px 0 0">按钮无法打开？请复制<a style="color:#295be7;text-decoration:none" href="${escape(action.link)}">此链接</a>到浏览器。</p>` : ""}
</div></td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject, text, html };
}
