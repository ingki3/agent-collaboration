-- 0053_artifact_public_share.sql — 공개 공유 롤아웃 4단계: is_main 허브 · 공개 뷰어 토큰
--
-- 세 칸 모두 "버전 계보의 최신판으로 떠다니는" 상태다(artifacts.Submit 이 직전
-- 버전에서 물려받는다) — latest_only 와 같은 정신: v1 에 붙인 공개 링크가 v2 가
-- 나와도 같은 URL 로 최신 내용을 보여주고, v1 을 대표로 세운 뒤 v2 가 나오면
-- 대표도 같이 넘어간다.
--
-- public_sharing_enabled 가 NULL 인 것은 "한 번도 공개 공유를 결정한 적 없음"
-- (소급 적용 금지 — 이 마이그레이션은 기존 행을 UPDATE 하지 않는다). false 는
-- "명시적으로 끔"과 다른 상태다: 누군가 과거 아티팩트를 나중에 opt-in 하면 그
-- 순간부터 결정된 상태가 되고, 그 뒤 신규 버전에도 물려간다.
ALTER TABLE artifact ADD COLUMN is_main boolean NOT NULL DEFAULT false;
ALTER TABLE artifact ADD COLUMN public_sharing_enabled boolean;
ALTER TABLE artifact ADD COLUMN public_share_token uuid;

-- 미션당 대표 하나(Director 확정: 충돌 시 이전 것을 자동으로 내림 — 그 강등은
-- Submit/SetMain 이 이 인덱스를 어기지 않는 순서로 UPDATE 한 뒤에만 커밋된다).
CREATE UNIQUE INDEX artifact_one_main_per_work ON artifact (work_id) WHERE is_main AND work_id IS NOT NULL;
CREATE UNIQUE INDEX artifact_public_share_token ON artifact (public_share_token) WHERE public_share_token IS NOT NULL;
