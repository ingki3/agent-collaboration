/**
 * 공개 아티팩트 뷰어(`/public/artifacts/{token}`, 공개 공유 4단계) — 로그인 없이 토큰만으로 연다.
 *
 * 못 박는 것:
 *   1. html·판정 전(content_type 없음)은 **샌드박스 iframe**(`sandbox=""`, 스크립트·동일 출처 전부 끔) —
 *      이 저장소 첫 샌드박스 iframe 이라 속성값을 정확히 못박는다.
 *   2. 마크다운은 본문을 받아 `<Markdown>` 으로.
 *   3. 404 는 「열 수 없습니다」 화면(로그인 유도 없음 — 공개 페이지에 로그인 개념이 없다).
 *   4. related 목록을 렌더링한다.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { PublicArtifact } from "@/lib/api/types";

vi.mock("next/navigation", () => ({ useParams: () => ({ token: "tok-1" }) }));

const get = vi.fn();
vi.mock("@/lib/api/client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/client")>("@/lib/api/client");
  return { ...actual, api: { ...actual.api, get: (...a: unknown[]) => get(...a) } };
});

import { ApiError } from "@/lib/api/client";
import PublicArtifactPage from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const artifact = (over: Partial<PublicArtifact> = {}): PublicArtifact => ({
  name: "landing.html",
  type: "file",
  content_type: "text/html",
  size_bytes: 1024,
  created_at: "2026-12-09T10:00:00Z",
  is_main: false,
  content_url: "/api/v1/public/artifacts/tok-1/content",
  related: [],
  ...over,
});

describe("html·판정 전 아티팩트 — 샌드박스 iframe", () => {
  it("content_type=text/html 이면 sandbox=\"\" srcDoc iframe 으로 그린다", async () => {
    get.mockResolvedValue(artifact());
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("<h1>hi</h1>") });
    vi.stubGlobal("fetch", fetchMock);
    render(<PublicArtifactPage />);
    expect(await screen.findByTestId("public-artifact-name")).toHaveTextContent("landing.html");
    await waitFor(() => expect(screen.getByTestId("public-artifact-frame")).toBeInTheDocument());
    const frame = screen.getByTestId("public-artifact-frame");
    expect(frame).toHaveAttribute("sandbox", "");
    expect(frame).toHaveAttribute("srcdoc", "<h1>hi</h1>");
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/public/artifacts/tok-1/content");
  });

  it("content_type 이 없어도(판정 전) html 기본값으로 샌드박스 iframe — Director 확정", async () => {
    get.mockResolvedValue(artifact({ content_type: null }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("<p>default</p>") }));
    render(<PublicArtifactPage />);
    await screen.findByTestId("public-artifact-name");
    await waitFor(() => expect(screen.getByTestId("public-artifact-frame")).toHaveAttribute("sandbox", ""));
  });
});

describe("마크다운 아티팩트 — Markdown 으로", () => {
  it("본문을 받아 <Markdown> 으로 그린다", async () => {
    get.mockResolvedValue(artifact({ name: "readme.md", content_type: "text/markdown" }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("# 제목") }));
    render(<PublicArtifactPage />);
    await screen.findByTestId("public-artifact-name");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "제목" })).toBeInTheDocument());
  });
});

describe("대표 배지·related", () => {
  it("대표면 배지를 보이고, 같은 미션의 다른 공개 아티팩트를 related 로 보여준다", async () => {
    get.mockResolvedValue(
      artifact({
        is_main: true,
        content_type: "application/pdf",
        related: [{ name: "sibling.png", type: "file", is_main: false, public_url: "/public/artifacts/tok-2" }],
      }),
    );
    render(<PublicArtifactPage />);
    await screen.findByTestId("public-artifact-name");
    expect(screen.getByTestId("public-artifact-main-badge")).toBeInTheDocument();
    expect(screen.getByTestId("public-artifact-no-preview")).toBeInTheDocument();
    const rel = screen.getByTestId("public-artifact-related-link");
    expect(rel).toHaveAttribute("href", "/public/artifacts/tok-2");
    expect(rel).toHaveTextContent("sibling.png");
  });
});

describe("오류", () => {
  it("404 는 「열 수 없습니다」 화면 — 로그인 유도 없음", async () => {
    get.mockRejectedValue(new ApiError({ type: "about:blank", title: "not found", status: 404, code: "not_found", detail: "찾을 수 없습니다" }));
    render(<PublicArtifactPage />);
    expect(await screen.findByTestId("public-artifact-not-found")).toBeInTheDocument();
    expect(screen.queryByText(/로그인/)).not.toBeInTheDocument();
  });

  it("404 외의 오류는 평문 problem 줄 — 「열 수 없습니다」 전용 화면과 다르다", async () => {
    get.mockRejectedValue(new ApiError({ type: "about:blank", title: "server error", status: 500, detail: "서버 오류" }));
    render(<PublicArtifactPage />);
    expect(await screen.findByText("서버 오류")).toBeInTheDocument();
    expect(screen.queryByTestId("public-artifact-not-found")).not.toBeInTheDocument();
  });
});
