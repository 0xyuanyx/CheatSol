import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "./site-header";
import "./globals.css";

export const metadata: Metadata = {
  title: "CheatSOL · Solana 에이전트 출시 전 보안 점검",
  description: "외부 입력이 Solana 에이전트의 도구 선택과 자금 이동에 어떤 영향을 주는지 출시 전에 확인하고, 방어를 적용해 같은 조건으로 다시 점검하세요.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="ko">
    <body>
      <SiteHeader />
      {children}
    </body>
  </html>;
}
