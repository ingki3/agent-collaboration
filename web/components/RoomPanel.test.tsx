/**
 * RoomPanel(우열 「방 전체」 칸) — 아티팩트 줄만 잰다(그 밖은 page.test.tsx 의 비용 테스트가 덮는다).
 *
 * 실사용 요청(2026-10-14): 아티팩트 이름이 그냥 글자였다 — 눌러서 열 길이 없었다. 이름을
 * `/artifacts/:id`(새 탭)로 링크해 브라우저에서 바로 열 수 있게 한다.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RoomPanel } from "./RoomPanel";
import type { Artifact, Room } from "@/lib/api/types";

afterEach(cleanup);

const room: Room = {
  id: "r1", workspace_id: "ws1", name: "사업 계획서 작성방", description: "", status: "active", visibility: "workspace",
  owner_user_id: "u1", deputy_owner_user_id: null, runtime_id: null, isolation: { kind: "none", remote_url: null },
  limits: { budget_usd: null, time_limit: null, max_concurrent_works: 3, max_parallel_lanes: 5 }, autonomy: "guided", default_director_user_id: null,
  blocked_reason: null, blocked_detail: null, counts: { works_active: 0, lanes_active: 0, tasks_active: 0 }, cost_usd: 0, cost_estimated: false,
  unread_count: 0, my_room_role: "owner", my_capabilities: ["post"],
  created_by: "u1", created_at: "", updated_at: "", last_activity_at: null,
};

const artifact = (over: Partial<Artifact> = {}): Artifact => ({
  id: "art1", session_id: "r1", name: "business-plan.md", version: 2, type: "report",
  storage_ref: "", size_bytes: 28753, content_type: "text/markdown; charset=utf-8",
  submitted_by_task_id: "t1", submitted_by: { agent_id: "a1", agent_name: "Lead" },
  description: null, latest: true, created_at: "2026-10-14T12:05:28Z", work_id: null,
  ...over,
});

describe("아티팩트 줄 — url 로 브라우저에서 연다(실사용 요청)", () => {
  it("이름이 /artifacts/:id 로 가는 링크다(새 탭) — 전엔 글자일 뿐이었다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={[artifact()]} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    const link = screen.getByTestId("artifact-open");
    expect(link).toHaveTextContent("business-plan.md");
    expect(link).toHaveAttribute("href", "/artifacts/art1");
    expect(link).toHaveAttribute("target", "_blank");
  });
});

describe("아티팩트 목록 — 기본은 최신 버전만, 토글로 이전 버전도 본다", () => {
  const items = [
    artifact({ id: "art-old", version: 1, latest: false }),
    artifact({ id: "art-new", version: 2, latest: true }),
  ];

  it("기본값: latest !== false 인 것만 보인다(옛 버전은 숨김), 머리줄 수는 전체 그대로", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    expect(screen.getAllByTestId("artifact-row")).toHaveLength(1);
    expect(screen.getByTestId("artifact-row")).toHaveAttribute("data-artifact-id", "art-new");
    expect(screen.getByTestId("room-panel-toggle")).toHaveTextContent("아티팩트 2");
  });

  it("토글을 누르면 전체(이전 버전 포함)가 보이고, 다시 누르면 최신만으로 돌아간다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    const toggle = screen.getByTestId("room-artifacts-version-toggle");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("artifact-row")).toHaveLength(2);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("artifact-row")).toHaveLength(1);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });
});

describe("아티팩트 목록 — 이름 검색·종류 필터·채택 배지", () => {
  const items = [
    artifact({ id: "art-plan", name: "business-plan.md", type: "report" }),
    artifact({
      id: "art-diff",
      name: "patch.diff",
      type: "diff",
      endorsement: {
        artifact_id: "art-diff",
        endorsed_by_agent_id: "a2",
        endorsed_at: "2026-10-15T00:00:00Z",
      },
    }),
  ];

  it("이름으로 찾으면 해당 아티팩트만 남는다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    fireEvent.change(screen.getByTestId("room-artifacts-search"), { target: { value: "patch" } });
    expect(screen.getAllByTestId("artifact-row")).toHaveLength(1);
    expect(screen.getByTestId("artifact-row")).toHaveAttribute("data-artifact-id", "art-diff");
  });

  it("조건에 맞는 것이 없으면 빈 안내가 보인다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    fireEvent.change(screen.getByTestId("room-artifacts-search"), { target: { value: "없는이름" } });
    expect(screen.queryByTestId("artifact-row")).not.toBeInTheDocument();
    expect(screen.getByTestId("room-artifacts-search-empty")).toBeInTheDocument();
  });

  it("종류로 거르면 해당 종류만 남는다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    fireEvent.change(screen.getByTestId("room-artifacts-type-filter"), { target: { value: "diff" } });
    expect(screen.getAllByTestId("artifact-row")).toHaveLength(1);
    expect(screen.getByTestId("artifact-row")).toHaveAttribute("data-artifact-id", "art-diff");
  });

  it("채택된 아티팩트에만 채택 배지가 보인다", () => {
    render(
      <RoomPanel
        room={room} works={[]} artifacts={items} decisions={[]}
        selectedWorkId={null} open onToggle={() => undefined}
      />,
    );
    const rows = screen.getAllByTestId("artifact-row");
    const diffRow = rows.find((r) => r.getAttribute("data-artifact-id") === "art-diff")!;
    const planRow = rows.find((r) => r.getAttribute("data-artifact-id") === "art-plan")!;
    expect(within(diffRow).getByTestId("artifact-endorsed-badge")).toHaveTextContent("채택됨");
    expect(within(planRow).queryByTestId("artifact-endorsed-badge")).not.toBeInTheDocument();
  });
});
