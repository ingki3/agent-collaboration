"use client";
/**
 * 아티팩트 공유 컨트롤(공개 공유 4단계, 서버 PR #459 뒤) — RoomPanel 아티팩트 줄의 대표 지정·공개 공유 토글·링크.
 * `BudgetCapLine` 과 같은 모양 — 로컬 state, 주입된 async prop. 정보(대표 배지·공개 상태·링크)는 늘 보이고,
 * 바꾸는 버튼만 `onSet*` 가 있을 때(RoomPanel 이 `configure` 능력자에게만 주입). 대표 지정은 work가 있을 때만
 * 그린다(없으면 서버가 422 — 화면이 누르게 해 두고 거부당하게 두지 않는다).
 */
import { useState } from "react";
import { errorMessage } from "@/lib/api/client";
import { ARTIFACT_SHARING } from "@/lib/wording";

export interface ArtifactSharingArtifact {
  work_id?: string | null;
  is_main?: boolean;
  public_sharing_enabled?: boolean | null;
  public_share_url?: string | null;
}

export interface ArtifactSharingControlsProps {
  artifact: ArtifactSharingArtifact;
  onSetSharing?: (enabled: boolean) => Promise<void>;
  onReissueShare?: () => Promise<void>;
  onSetMain?: () => Promise<void>;
  busy?: boolean;
  testId?: string;
}

export function ArtifactSharingControls(props: ArtifactSharingControlsProps) {
  const { artifact } = props;
  const testId = props.testId ?? "artifact-sharing";
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmReissue, setConfirmReissue] = useState(false);
  const enabled = artifact.public_sharing_enabled === true;
  const hasContent = artifact.is_main || enabled;
  const hasControls = !!(props.onSetSharing || props.onSetMain || props.onReissueShare);
  if (!hasContent && !hasControls) return null;

  async function run(fn: () => Promise<void>) {
    setSaving(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  function copy() {
    if (!artifact.public_share_url) return;
    navigator.clipboard
      ?.writeText(artifact.public_share_url)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  }

  const disabled = saving || props.busy;
  const canSetMain = !artifact.is_main && artifact.work_id != null && !!props.onSetMain;

  return (
    <span className="artifact-sharing" data-testid={testId}>
      {artifact.is_main && (
        <span className="aside__badge aside__badge--done" data-testid={`${testId}-main-badge`}>
          {ARTIFACT_SHARING.main_badge}
        </span>
      )}
      {canSetMain && (
        <button type="button" className="aside__link" disabled={disabled} onClick={() => void run(() => props.onSetMain!())} data-testid={`${testId}-set-main`}>
          {ARTIFACT_SHARING.set_main}
        </button>
      )}
      {props.onSetSharing && (
        <button
          type="button"
          className="aside__link"
          disabled={disabled}
          onClick={() => void run(() => props.onSetSharing!(!enabled))}
          data-testid={`${testId}-toggle`}
        >
          {enabled ? ARTIFACT_SHARING.toggle_off : ARTIFACT_SHARING.toggle_on}
        </button>
      )}
      {enabled && <span className="aside__quiet" data-testid={`${testId}-status`}>{ARTIFACT_SHARING.sharing_on}</span>}
      {enabled && artifact.public_share_url && (
        <>
          <button type="button" className="aside__link" onClick={copy} data-testid={`${testId}-copy`}>
            {copied ? ARTIFACT_SHARING.copied : ARTIFACT_SHARING.copy_link}
          </button>
          {props.onReissueShare && !confirmReissue && (
            <button type="button" className="aside__link" disabled={disabled} onClick={() => setConfirmReissue(true)} data-testid={`${testId}-reissue`}>
              {ARTIFACT_SHARING.reissue}
            </button>
          )}
          {props.onReissueShare && confirmReissue && (
            <span data-testid={`${testId}-reissue-confirm`}>
              <span className="aside__warn" role="alert">{ARTIFACT_SHARING.reissue_confirm_prompt}</span>
              <button
                type="button"
                className="aside__link"
                disabled={disabled}
                onClick={() => void run(() => props.onReissueShare!()).then(() => setConfirmReissue(false))}
                data-testid={`${testId}-reissue-confirm-yes`}
              >
                {ARTIFACT_SHARING.reissue_confirm}
              </button>
              <button type="button" className="aside__link" onClick={() => setConfirmReissue(false)} data-testid={`${testId}-reissue-confirm-no`}>
                {ARTIFACT_SHARING.reissue_cancel}
              </button>
            </span>
          )}
        </>
      )}
      {err && <span className="aside__warn" role="alert" data-testid={`${testId}-err`}>{err}</span>}
    </span>
  );
}

export default ArtifactSharingControls;
