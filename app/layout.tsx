import "./style.css";
export const metadata = { title: "Xteam · 交付看板" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
