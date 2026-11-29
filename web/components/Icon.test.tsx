/** 아이콘 한 벌(§8.5) — stroke 기반 16px 인라인 SVG, 이모지 없음. 내비 다섯 + 상태 점. */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, within, cleanup } from "@testing-library/react";
import { Icon, ICON_NAMES } from "./Icon";
import { AppNav, NAV_ITEMS } from "./AppNav";

afterEach(cleanup);

describe("Icon", () => {
  it("한 벌은 내비 다섯 + 상태 점 + 더 보기(「…」)", () => {
    expect([...ICON_NAMES].sort()).toEqual(["agents", "computers", "dot", "inbox", "more", "sessions", "settings"]);
  });

  it.each(ICON_NAMES)("%s — 16px · stroke currentColor · 글자 옆이라 aria-hidden", (name) => {
    const { container } = render(<Icon name={name} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("height")).toBe("16");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.textContent).toBe(""); // 글리프 텍스트가 아니다
  });

  it("라벨을 주면 그때만 img 역할", () => {
    render(<Icon name="dot" label="온라인" />);
    expect(screen.getByRole("img", { name: "온라인" })).toBeTruthy();
  });
});

describe("AppNav 의 아이콘", () => {
  it("항목마다 아이콘이 있고 이모지가 없다", () => {
    render(<AppNav workspaceName="ws" current="/rooms" inboxCount={2} showSettings userName="u" />);
    for (const item of NAV_ITEMS) {
      const link = screen.getByTestId(`nav-${item.key}`);
      expect(link.querySelector(`svg[data-icon="${item.icon}"]`)).not.toBeNull();
      // 이모지 금지 — 확장 그림 문자 범위가 라벨에 없어야 한다.
      expect(link.textContent ?? "").not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("워크스페이스가 둘 이상이면 이름 자리가 선택 상자가 된다(상단 바에서 옮겨 옴)", () => {
    const ws = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    render(<AppNav workspaceName="A" current="/" inboxCount={0} showSettings={false} workspaces={ws} currentWorkspaceId="a" onSelectWorkspace={() => {}} />);
    expect((screen.getByLabelText("워크스페이스 선택") as HTMLSelectElement).value).toBe("a");
  });

  it("워크스페이스가 하나면 이름만", () => {
    render(<AppNav workspaceName="A" current="/" inboxCount={0} showSettings={false} workspaces={[{ id: "a", name: "A" }]} currentWorkspaceId="a" onSelectWorkspace={() => {}} />);
    expect(screen.queryByLabelText("워크스페이스 선택")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();
  });

  it("collapsed 면 아이콘 레일 — 라벨 텍스트는 지우지 않고 DOM 에 남긴다(hover·키보드 focus 로 보여줄 몫)", () => {
    render(<AppNav workspaceName="A" current="/rooms/r1" inboxCount={0} showSettings userName="u" collapsed />);
    expect(screen.getByTestId("app-nav").className).toContain("app-nav--rail");
    const link = screen.getByTestId("nav-rooms");
    expect(link.getAttribute("title")).toBeNull(); // 이제 title 이 아니라 CSS 툴팁(hover·:focus-visible)이 라벨을 보여준다
    expect(link.textContent).toContain("방"); // DOM 에는 남아 스크린리더가 읽는다
  });

  it("collapsed 아니면(기본) 레일 클래스가 없다", () => {
    render(<AppNav workspaceName="A" current="/rooms/r1" inboxCount={0} showSettings userName="u" />);
    expect(screen.getByTestId("app-nav").className).not.toContain("app-nav--rail");
  });

  it("collapsed + 워크스페이스 둘 이상이면 레일 계정 메뉴로 전환·로그아웃 접근을 되돌려준다", () => {
    const ws = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    render(
      <AppNav
        workspaceName="A"
        current="/rooms/r1"
        inboxCount={0}
        showSettings
        userName="사용자"
        onLogout={() => {}}
        workspaces={ws}
        currentWorkspaceId="a"
        onSelectWorkspace={() => {}}
        collapsed
      />
    );
    expect(screen.getByTestId("nav-rail-account")).toBeTruthy();
    expect((screen.getByTestId("workspace-select-rail") as HTMLSelectElement).value).toBe("a");
    expect(screen.getByText("사용자")).toBeTruthy();
    expect(screen.getByText("로그아웃")).toBeTruthy();
  });

  it("받은 요청 배지도 99+ 로 축약한다 — 고정폭 레일 배지가 두 자리 넘는 수에 가려지지 않게(#450)", () => {
    render(<AppNav workspaceName="A" current="/rooms/r1" inboxCount={100} showSettings userName="u" collapsed />);
    expect(screen.getByTestId("inbox-badge").textContent).toBe("99+");
  });

  it("받은 요청이 99 이하면 그대로 숫자를 보인다", () => {
    render(<AppNav workspaceName="A" current="/rooms/r1" inboxCount={99} showSettings userName="u" collapsed />);
    expect(screen.getByTestId("inbox-badge").textContent).toBe("99");
  });

  it("collapsed + 워크스페이스 하나면 레일 계정 메뉴는 이름만(선택 상자 없음)", () => {
    render(
      <AppNav
        workspaceName="혼자인방"
        current="/rooms/r1"
        inboxCount={0}
        showSettings
        userName="사용자"
        onLogout={() => {}}
        workspaces={[{ id: "a", name: "혼자인방" }]}
        currentWorkspaceId="a"
        onSelectWorkspace={() => {}}
        collapsed
      />
    );
    const railAccount = screen.getByTestId("nav-rail-account");
    expect(railAccount).toBeTruthy();
    expect(screen.queryByTestId("workspace-select-rail")).toBeNull();
    // workspaceName 은 상단(평소엔 CSS 로 숨는 자리)에도 같이 있어 전역 getByText 는 중복으로 걸린다 — 레일 계정 메뉴 안으로 한정한다.
    expect(within(railAccount).getByText("혼자인방")).toBeTruthy();
  });
});
