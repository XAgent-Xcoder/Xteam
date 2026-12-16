import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".local", { recursive: true, mode: 0o700 });
const keys = Object.fromEntries(
  ["tl", "lin", "chen", "review"].map((id) => [
    id,
    randomBytes(32).toString("hex"),
  ]),
);
writeFileSync(".local/keys.json", JSON.stringify(keys, null, 2), {
  flag: "wx",
  mode: 0o600,
});
console.log("本地演示凭据已生成，查看 .local/keys.json。请勿提交或分享。");
