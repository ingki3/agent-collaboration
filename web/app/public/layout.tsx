import type { Metadata } from "next";

/** `/public/*` 전체 noindex(공개 공유 4단계, Director 확정) — 로그인 없이 열리는 공개 링크를 검색엔진이 긁지 않게. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
