import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "流动性扫描台",
  description: "Keyshotvv 个人研究工作台。扫描等高、等低、清扫和收盘信号 K。不是交易建议。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
