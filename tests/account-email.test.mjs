import { test } from "node:test";
import assert from "node:assert/strict";
import { accountEmail, logoCid } from "../lib/account-email.ts";

test("设密与重置邮件保留原始链接和纯文本回退", () => {
  for (const kind of ["setup", "reset"]) {
    const link =
      "https://example.org/#/" + kind + "-password?token=example&demo=1";
    const { html, text } = accountEmail({ kind, name: "林清", link });
    assert.ok(text.includes(link));
    assert.ok(html.includes('href="' + link.replace("&", "&amp;") + '"'));
    assert.ok(html.includes("cid:" + logoCid));
    assert.match(html, /24 小时/);
  }
});

test("申请与审核备注仅作为文本展示，空备注不显示", () => {
  const name = "<b>林清</b>";
  const note = "<strong>备注</strong>\n" + "长".repeat(450);
  for (const event of [
    {
      kind: "request",
      name,
      email: "user@example.org",
      org: "Xteam",
      link: "https://example.org/#/admission/1?at=now",
    },
    { kind: "rejected", name, note },
  ]) {
    const { html, text } = accountEmail(event);
    assert.ok(text.includes(name));
    if (event.kind === "request") {
      assert.ok(text.includes(event.link));
      assert.ok(html.includes('href="' + event.link + '"'));
      assert.match(html, /前往审核/);
      assert.doesNotMatch(html, /24 小时/);
    } else assert.doesNotMatch(html, /href=/);
    assert.ok(html.includes("&lt;b&gt;"));
    assert.doesNotMatch(html, /<b>|<strong>/);
  }
  assert.ok(
    !accountEmail({ kind: "rejected", name }).html.includes("审核备注"),
  );
});
