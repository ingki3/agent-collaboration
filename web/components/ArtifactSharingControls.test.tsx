/**
 * ArtifactSharingControls(공개 공유 4단계) — 정보(대표 배지·공개 상태·링크)는 늘 보이고, 바꾸는 버튼만
 * `onSet*` 가 있을 때. 대표 지정은 `work_id` 가 있을 때만(없으면 서버 422 — 화면이 버튼을 안 그린다).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ArtifactSharingControls } from "./ArtifactSharingControls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("권한 없음(onSet* 전부 없음) — 읽기 전용", () => {
  it("공개도 대표도 아니면 아무것도 그리지 않는다", () => {
    render(<ArtifactSharingControls artifact={{}} />);
    expect(screen.queryByTestId("artifact-sharing")).not.toBeInTheDocument();
  });

  it("대표면 배지만 — 버튼은 없다", () => {
    render(<ArtifactSharingControls artifact={{ is_main: true }} />);
    expect(screen.getByTestId("artifact-sharing-main-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sharing-set-main")).not.toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sharing-toggle")).not.toBeInTheDocument();
  });

  it("공개 중이면 상태·링크 복사는 보이지만 토글·재발급 버튼은 없다", () => {
    render(<ArtifactSharingControls artifact={{ public_sharing_enabled: true, public_share_url: "https://colab.dev/public/artifacts/tok" }} />);
    expect(screen.getByTestId("artifact-sharing-status")).toHaveTextContent("공개 공유 중");
    expect(screen.getByTestId("artifact-sharing-copy")).toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sharing-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sharing-reissue")).not.toBeInTheDocument();
  });
});

describe("대표로 지정 — work_id 있을 때만", () => {
  it("onSetMain 이 있어도 work_id 가 없으면 버튼을 안 그린다(서버 422 회피)", () => {
    render(<ArtifactSharingControls artifact={{ work_id: null }} onSetMain={vi.fn().mockResolvedValue(undefined)} onSetSharing={vi.fn()} />);
    expect(screen.queryByTestId("artifact-sharing-set-main")).not.toBeInTheDocument();
  });

  it("work_id 가 있으면 버튼을 그리고, 누르면 onSetMain 을 부른다", async () => {
    const onSetMain = vi.fn().mockResolvedValue(undefined);
    render(<ArtifactSharingControls artifact={{ work_id: "w1" }} onSetMain={onSetMain} />);
    fireEvent.click(screen.getByTestId("artifact-sharing-set-main"));
    await Promise.resolve();
    expect(onSetMain).toHaveBeenCalledOnce();
  });

  it("이미 대표면 버튼 대신 배지만", () => {
    render(<ArtifactSharingControls artifact={{ work_id: "w1", is_main: true }} onSetMain={vi.fn()} />);
    expect(screen.getByTestId("artifact-sharing-main-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("artifact-sharing-set-main")).not.toBeInTheDocument();
  });
});

describe("공개 공유 토글", () => {
  it("꺼져 있으면 「공개로 전환」, 누르면 onSetSharing(true)", async () => {
    const onSetSharing = vi.fn().mockResolvedValue(undefined);
    render(<ArtifactSharingControls artifact={{}} onSetSharing={onSetSharing} />);
    const btn = screen.getByTestId("artifact-sharing-toggle");
    expect(btn).toHaveTextContent("공개로 전환");
    fireEvent.click(btn);
    await Promise.resolve();
    expect(onSetSharing).toHaveBeenCalledWith(true);
  });

  it("켜져 있으면 「비공개로 전환」, 누르면 onSetSharing(false)", async () => {
    const onSetSharing = vi.fn().mockResolvedValue(undefined);
    render(<ArtifactSharingControls artifact={{ public_sharing_enabled: true, public_share_url: "https://colab.dev/x" }} onSetSharing={onSetSharing} />);
    const btn = screen.getByTestId("artifact-sharing-toggle");
    expect(btn).toHaveTextContent("비공개로 전환");
    fireEvent.click(btn);
    await Promise.resolve();
    expect(onSetSharing).toHaveBeenCalledWith(false);
  });

  it("실패하면 오류 줄을 보인다", async () => {
    const onSetSharing = vi.fn().mockRejectedValue(new Error("서버 오류"));
    render(<ArtifactSharingControls artifact={{}} onSetSharing={onSetSharing} />);
    fireEvent.click(screen.getByTestId("artifact-sharing-toggle"));
    expect(await screen.findByTestId("artifact-sharing-err")).toHaveTextContent("서버 오류");
  });
});

describe("링크 복사·재발급", () => {
  it("복사 버튼이 클립보드에 쓰고 「복사됨」으로 바뀐다", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ArtifactSharingControls artifact={{ public_sharing_enabled: true, public_share_url: "https://colab.dev/public/artifacts/tok" }} />);
    fireEvent.click(screen.getByTestId("artifact-sharing-copy"));
    expect(writeText).toHaveBeenCalledWith("https://colab.dev/public/artifacts/tok");
    expect(await screen.findByTestId("artifact-sharing-copy")).toHaveTextContent("복사됨");
  });

  it("재발급은 확인 단계를 거친다 — 누르자마자 바로 부르지 않는다", async () => {
    const onReissueShare = vi.fn().mockResolvedValue(undefined);
    render(
      <ArtifactSharingControls
        artifact={{ public_sharing_enabled: true, public_share_url: "https://colab.dev/x" }}
        onReissueShare={onReissueShare}
      />,
    );
    fireEvent.click(screen.getByTestId("artifact-sharing-reissue"));
    expect(onReissueShare).not.toHaveBeenCalled();
    expect(screen.getByTestId("artifact-sharing-reissue-confirm")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("artifact-sharing-reissue-confirm-yes"));
    await Promise.resolve();
    await Promise.resolve();
    expect(onReissueShare).toHaveBeenCalledOnce();
  });

  it("재발급 확인에서 취소를 누르면 onReissueShare 를 부르지 않는다", () => {
    const onReissueShare = vi.fn();
    render(
      <ArtifactSharingControls
        artifact={{ public_sharing_enabled: true, public_share_url: "https://colab.dev/x" }}
        onReissueShare={onReissueShare}
      />,
    );
    fireEvent.click(screen.getByTestId("artifact-sharing-reissue"));
    fireEvent.click(screen.getByTestId("artifact-sharing-reissue-confirm-no"));
    expect(screen.queryByTestId("artifact-sharing-reissue-confirm")).not.toBeInTheDocument();
    expect(onReissueShare).not.toHaveBeenCalled();
  });
});
