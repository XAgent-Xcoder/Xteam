import "./style.css";
import "./v2/v2-tokens.css";
import "./v2/workbench.css";
export const metadata = { title: "Xteam · 交付看板" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
