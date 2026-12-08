"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { publicBasePath, publicJudgingDemo } from "./public-demo/config";

const pages = [
  { href: "/", label: "홈" },
  { href: "/g3", label: publicJudgingDemo ? "실행 증거 비교" : "에이전트 보안 점검" },
  { href: "/records", label: "점검 기록" },
];

export function SiteHeader() {
  const pathname = usePathname();

  return <header className="site-header">
    <div className="site-header-inner">
      <Link className="site-brand" href="/" aria-label="CheatSOL 홈">
        <Image className="brand-mark" src={`${publicBasePath}/icon.svg`} width={34} height={34} alt="" unoptimized />
        CheatSOL
      </Link>
      <nav className="site-nav" aria-label="주 메뉴">
        {pages.map(({ href, label }) => {
          const current = pathname === href ? "page" : pathname?.startsWith(`${href}/`) ? "location" : undefined;
          return <Link key={href} href={href} aria-current={current}>{label}</Link>;
        })}
      </nav>
    </div>
  </header>;
}
