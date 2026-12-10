"use client";
/**
 * 공개 아티팩트 뷰어(`/public/artifacts/{token}`, 공개 공유 4단계) — 로그인 없이 누구나 연다.
 * `/invite/[token]` 과 같은 모양(토큰으로 미리보기 → 404 는 「열 수 없습니다」). 검색엔진 noindex 는
 * `app/public/layout.tsx`(Director 확정). latest_only 토글과 무관하게 서버가 늘 최신판만 준다(Director 확정) —
 * 이 화면은 서버가 준 것을 그대로 보여줄 뿐 버전을 고르지 않는다.
 *
 * content_type 으로 렌더링을 고른다(서버 판정만 본다 — 파일 이름으로 추측하지 않는다, `lib/media.ts` 와 같은 원칙):
 *   · markdown → 본문을 받아 `<Markdown>`(메시지 본문과 같은 렌더러, XSS 0).
 *   · 이미지·영상·소리(FR-4.3.1 미리보기 목록) → 그대로 인라인.
 *   · 그 밖의 text/* · json → <pre> 평문.
 *   · **html, 또는 판정 전(content_type 없음)** → 샌드박스 iframe(Director 확정: "아티팩트 기본 kind=html"은
 *     공개 뷰어의 렌더링 기본값만 뜻한다). `sandbox=""` 로 스크립트·동일 출처 권한을 전부 끈다 — 이 저장소
 *     첫 샌드박스 iframe 이라 그 속성값을 테스트로 못박는다.
 *   · 그 밖(예: PDF) → 미리보기 없이 다운로드 링크만.
 */
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import "./public-artifact.css";
import { Markdown } from "@/lib/markdown";
import { api, isApiError, errorMessage } from "@/lib/api/client";
import { formatBytes, isMarkdown, mediaKind } from "@/lib/media";
import { PUBLIC_ARTIFACT_PAGE as T, ARTIFACT_SHARING } from "@/lib/wording";
import type { PublicArtifact } from "@/lib/api/types";

type Kind = "html" | "markdown" | "text" | "image" | "video" | "audio" | "download";

function kindOf(contentType: string | null | undefined): Kind {
  const base = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (base === "" || base === "text/html") return "html";
  if (isMarkdown(contentType)) return "markdown";
  const m = mediaKind(contentType);
  if (m !== "file") return m;
  if (base.startsWith("text/") || base === "application/json") return "text";
  return "download";
}

export default function PublicArtifactPage() {
  const { token } = useParams<{ token: string }>();
  const [artifact, setArtifact] = useState<PublicArtifact | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setArtifact(null);
    setText(null);
    setTextError(null);
    setNotFound(false);
    setError(null);
    void api
      .get("/public/artifacts/{token}", { path: { token } })
      .then((a) => {
        if (cancelled) return;
        setArtifact(a);
        const k = kindOf(a.content_type);
        if (k !== "html" && k !== "markdown" && k !== "text") return;
        fetch(a.content_url)
          .then((res) => {
            if (!res.ok) throw new Error(`불러오지 못했습니다 (${res.status})`);
            return res.text();
          })
          .then((t) => {
            if (!cancelled) setText(t);
          })
          .catch((e) => {
            if (!cancelled) setTextError(errorMessage(e));
          });
      })
      .catch((e) => {
        if (cancelled) return;
        if (isApiError(e) && e.status === 404) setNotFound(true);
        else setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (error) {
    return (
      <main className="public-artifact-page">
        <p className="problem" role="alert">{error}</p>
      </main>
    );
  }
  if (notFound) {
    return (
      <main className="public-artifact-page" data-testid="public-artifact-not-found">
        <div className="public-artifact-page__card">
          <div className="public-artifact-page__brand">{T.brand}</div>
          <h1 className="public-artifact-page__title">{T.not_found_title}</h1>
          <p className="muted">{T.not_found_body}</p>
        </div>
      </main>
    );
  }
  if (!artifact) {
    return (
      <main className="public-artifact-page" data-testid="public-artifact-loading">
        <p className="muted">{T.loading}</p>
      </main>
    );
  }

  const k = kindOf(artifact.content_type);

  return (
    <main className="public-artifact-page" data-testid="public-artifact-page">
      <header className="public-artifact-page__head">
        <div className="public-artifact-page__brand">{T.brand}</div>
        <h1 data-testid="public-artifact-name">{artifact.name}</h1>
        <p className="public-artifact-page__meta">
          {artifact.content_type ?? artifact.type} · {formatBytes(artifact.size_bytes)}
          {artifact.is_main && (
            <span className="aside__badge aside__badge--done" data-testid="public-artifact-main-badge">
              {" "}{ARTIFACT_SHARING.main_badge}
            </span>
          )}
        </p>
        <a className="public-artifact-page__link" href={artifact.content_url} data-testid="public-artifact-download">
          {T.download}
        </a>
      </header>

      {k === "html" && text != null && (
        <iframe sandbox="" srcDoc={text} className="public-artifact-page__frame" data-testid="public-artifact-frame" title={artifact.name} />
      )}
      {k === "markdown" && text != null && <Markdown content={text} />}
      {(k === "html" || k === "markdown") && textError && (
        <p className="muted" data-testid="public-artifact-text-error">{textError} — 위 링크로 내려받으세요.</p>
      )}
      {k === "text" && text != null && <pre className="public-artifact-page__pre" data-testid="public-artifact-pre">{text}</pre>}
      {k === "text" && textError && <p className="muted" data-testid="public-artifact-text-error">{textError} — 위 링크로 내려받으세요.</p>}
      {(k === "html" || k === "markdown" || k === "text") && text == null && !textError && (
        <p className="muted" data-testid="public-artifact-text-loading">읽는 중…</p>
      )}
      {k === "image" && (
        <img className="public-artifact-page__media" src={artifact.content_url} alt={artifact.name} data-testid="public-artifact-media" />
      )}
      {k === "video" && <video className="public-artifact-page__media" src={artifact.content_url} controls data-testid="public-artifact-media" />}
      {k === "audio" && <audio src={artifact.content_url} controls data-testid="public-artifact-media" />}
      {k === "download" && <p className="muted" data-testid="public-artifact-no-preview">{T.no_preview}</p>}

      {artifact.related.length > 0 && (
        <section className="public-artifact-page__related" data-testid="public-artifact-related">
          <h2>{T.related_title}</h2>
          <ul>
            {artifact.related.map((r) => (
              <li key={r.public_url}>
                <a href={r.public_url} data-testid="public-artifact-related-link">{r.name}</a>
                {r.is_main && <span className="aside__badge aside__badge--done"> {ARTIFACT_SHARING.main_badge}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
