"use client";

import React, { useEffect, useRef, useState } from "react";

const paths = {
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6l4 2",
  task: "M20 12v8H4V4h12M9 11l4 4 9-10",
  check: "M4 12l5 5L20 6",
  alert: "M12 3 2 21h20ZM12 9v5M12 17v.1",
  spark: "M10 3Q10 12 1 12Q10 12 10 21Q10 12 19 12Q10 12 10 3M19 2v6M16 5h6",
  down: "m6 9 6 6 6-6",
  go: "m9 6 6 6-6 6",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  cal: "M3 5h18v16H3zM3 10h18M8 3v4M16 3v4",

  workbench: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  inbox: "M3 13l3-9h12l3 9v7H3zM3 13h5l2 3h4l2-3h5",
  board: "M3 4h18v16H3z M9 4v16M15 4v16",
  timeline: "M3 4v16h18M7 6h8M10 11h11M7 16h5",
  requirements: "M12 2 2 8l10 6 10-6z M2 12l10 6 10-6M2 16l10 6 10-6",
  reviews: "M20 11v1a9 9 0 1 1-5-8M8 11l4 4 9-10",
  projects: "M3 7V4h7l2 3h9v13H3zM3 10h18",
  legacy: "M4 5h16v16H4zM8 3v4M16 3v4M4 10h16M8 14h2M14 14h2M8 17h2",
  search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6",
  panel: "M3 4h18v16H3zM9 4v16",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "M6 6l12 12M18 6 6 18",
  more: "M5 12h.1M12 12h.1M19 12h.1",
};
export function Glyph({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export type V2NavKey =
  | "workbench"
  | "inbox"
  | "board"
  | "timeline"
  | "requirements"
  | "reviews"
  | "projects"
  | "legacy";
export interface V2NavItem {
  key: V2NavKey;
  label: string;
  section: "personal" | "workspace" | "management";
  badge?: number;
}
export interface ResponsiveShellProps {
  demo?: boolean;
  orgName?: string;
  activeNav: V2NavKey;
  navItems: V2NavItem[];
  userDisplayName: string;
  userRoleLabel: string;
  onNavigate: (key: V2NavKey) => void;
  onOpenSearch: () => void;
  onMore: () => void;
  onSkill: () => void;
  subtitle: string;
  shortcuts: {
    label: string;
    color: string;
    active: boolean;
    onClick: () => void;
  }[];
  claim?: { count: number; active: boolean; onClick: () => void };
  primaryAction: React.ReactNode;
  children: React.ReactNode;
}
const storageKey = "xteam.sidebar.collapsed";
const groups = {
  personal: "个人",
  workspace: "研发空间",
  management: "管理",
} as const;

export function ResponsiveShell({
  demo = false,
  orgName = "产品研发组",
  activeNav,
  navItems,
  userDisplayName,
  userRoleLabel,
  onNavigate,
  onOpenSearch,
  onMore,
  onSkill,
  subtitle,
  shortcuts,
  claim,
  primaryAction,
  children,
}: ResponsiveShellProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  const [preference, setPreference] = useState<boolean | null>(null);
  const [compact, setCompact] = useState(false);
  const [phone, setPhone] = useState(false);
  const collapsed = !phone && (preference ?? compact);
  const title = navItems.find((item) => item.key === activeNav)?.label;
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved !== null) setPreference(saved === "1");
    } catch {
      /* 无存储权限时仅保留当前页面状态 */
    }
    const medium = matchMedia("(max-width: 1199px)");
    const small = matchMedia("(max-width: 767px)");
    function resize() {
      setCompact(medium.matches);
      setPhone(small.matches);
      if (!small.matches) drawer.current?.close();
    }
    resize();
    medium.addEventListener("change", resize);
    small.addEventListener("change", resize);
    return () => {
      medium.removeEventListener("change", resize);
      small.removeEventListener("change", resize);
    };
  }, []);
  function toggle() {
    setPreference(!collapsed);
    try {
      localStorage.setItem(storageKey, collapsed ? "0" : "1");
    } catch {
      /* 保留当前会话内的选择 */
    }
  }
  function run(action: () => void) {
    drawer.current?.close();
    action();
  }
  useEffect(() => {
    function search(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (document.querySelector("dialog[open]:not(.xt2-mobile-menu)"))
          return;
        drawer.current?.close();
        onOpenSearch();
      }
    }
    window.addEventListener("keydown", search);
    return () => window.removeEventListener("keydown", search);
  }, [onOpenSearch]);
  const filtered = claim?.active || shortcuts.some((option) => option.active);
  const toggleLabel = collapsed ? "展开侧栏" : "折叠侧栏";
  const toggleButton = (
    <button
      className="xt2-toggle"
      title={toggleLabel}
      aria-label={toggleLabel}
      aria-expanded={!collapsed}
      onClick={toggle}
    >
      <Glyph name="panel" />
    </button>
  );
  const skillButton = (
    <button
      className="xt2-nav-btn xt2-skill"
      title="Agent 接入"
      aria-label="Agent 接入"
      onClick={() => run(onSkill)}
    >
      <Glyph name="spark" />
      {!collapsed && "Skill 接入"}
    </button>
  );
  const avatar = (
    <span className="xt2-avatar">{userDisplayName.slice(-1)}</span>
  );
  const sidebar = (
    <aside className="xt2-sidebar" aria-label="工作区侧栏">
      <div className="xt2-brand">
        <svg className="xt2-mark" aria-label="Xteam" viewBox="0 0 32 32">
          <rect width="32" height="32" rx="9" fill="#6156d8" />
          <path
            fill="white"
            d="M5 7h7l15 18h-7zM20 7h7l-7 8-3.5-4zM5 25l7-8 3.5 4-3.5 4z"
          />
        </svg>
        {!collapsed && (
          <>
            <strong>Xteam</strong>
            <small>2.0</small>
          </>
        )}
        {phone ? (
          <button aria-label="关闭导航" onClick={() => drawer.current?.close()}>
            <Glyph name="close" />
          </button>
        ) : (
          !collapsed && toggleButton
        )}
      </div>
      <button
        className="xt2-nav-btn xt2-search"
        title="搜索任务与需求"
        aria-label="搜索任务与需求"
        onClick={() => run(onOpenSearch)}
      >
        <Glyph name="search" />
        {!collapsed && (
          <>
            <span>搜索</span>
            <kbd>⌘ K</kbd>
          </>
        )}
      </button>
      <nav aria-label="主导航">
        {Object.entries(groups).map(([group, label]) => (
          <React.Fragment key={group}>
            {group === "management" && (
              <div className="xt2-nav-group">
                <div className="xt2-nav-group-label">
                  {!collapsed && "快捷视图"}
                </div>
                {shortcuts.map((item) => (
                  <button
                    key={item.label}
                    title={item.label}
                    aria-label={item.label}
                    aria-pressed={item.active}
                    className={
                      "xt2-nav-btn xt2-quick" +
                      (item.active ? " is-active" : "")
                    }
                    onClick={() => run(item.onClick)}
                  >
                    <i style={{ background: item.color }} />
                    {!collapsed && item.label}
                  </button>
                ))}
              </div>
            )}
            <div className="xt2-nav-group">
              {group !== "personal" && (
                <div className="xt2-nav-group-label">{!collapsed && label}</div>
              )}
              {navItems
                .filter((item) => item.section === group)
                .map(({ key, label, badge }) => {
                  const hint = badge ? label + " · " + badge : label;
                  return (
                    <button
                      key={key}
                      className={
                        "xt2-nav-btn" +
                        (activeNav === key && !filtered ? " is-active" : "")
                      }
                      aria-current={
                        activeNav === key && !filtered ? "page" : undefined
                      }
                      title={collapsed ? hint : undefined}
                      aria-label={hint}
                      onClick={() => run(() => onNavigate(key))}
                    >
                      <Glyph name={key} />
                      {!collapsed && <span>{label}</span>}
                      {!!badge && (
                        <span className="xt2-nav-badge" aria-hidden="true">
                          {!collapsed && badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              {group === "personal" && claim && (
                <button
                  className={"xt2-nav-btn" + (claim.active ? " is-active" : "")}
                  aria-pressed={claim.active}
                  title="待领取"
                  aria-label={"待领取 · " + claim.count}
                  onClick={() => run(claim.onClick)}
                >
                  <Glyph name="task" />
                  {!collapsed && "待领取"}
                  {!!claim.count && (
                    <span className="xt2-nav-badge">
                      {!collapsed && claim.count}
                    </span>
                  )}
                </button>
              )}
            </div>
          </React.Fragment>
        ))}
      </nav>
      {skillButton}
      {collapsed && toggleButton}
      <button
        className="xt2-account"
        title={userDisplayName + " · " + userRoleLabel}
        aria-label="账户与更多操作"
        onClick={() => run(onMore)}
      >
        {avatar}
        {!collapsed && (
          <>
            <span>
              <strong>{userDisplayName}</strong>
              <small>{userRoleLabel}</small>
            </span>
            <Glyph name="down" />
          </>
        )}
      </button>
    </aside>
  );
  return (
    <div className={"xt2-root xt2-shell" + (collapsed ? " is-collapsed" : "")}>
      {phone ? (
        <dialog
          className="xt2-mobile-menu"
          ref={drawer}
          aria-label="导航菜单"
          onClick={(e) => {
            if (e.target === drawer.current) drawer.current.close();
          }}
        >
          {sidebar}
        </dialog>
      ) : (
        sidebar
      )}
      <div className="xt2-main-wrap">
        <header className="xt2-topbar">
          {phone && (
            <button
              aria-label="打开导航菜单"
              onClick={() => drawer.current?.showModal()}
            >
              <Glyph name="menu" />
            </button>
          )}
          <span>{demo ? "研发空间" : orgName}</span>
          <Glyph name="go" />
          <strong>{title}</strong>
          <div className="xt2-top-end">
            {demo && <span>本地演示</span>}
            {!phone && (
              <button className="xt2-skill-link" onClick={onSkill}>
                <Glyph name="spark" />
                Skill 接入
              </button>
            )}
          </div>
          {phone && (
            <button aria-label="搜索任务与需求" onClick={onOpenSearch}>
              <Glyph name="search" />
            </button>
          )}
          <button
            className="xt2-more"
            aria-label="更多操作"
            title="更多操作"
            onClick={onMore}
          >
            {avatar}
          </button>
        </header>
        <div className="xt2-content" data-view={activeNav}>
          <div className="xt2-page-header">
            <div>
              <h1 className="xt2-page-title">{title}</h1>
              <small className="xt2-page-subtitle">{subtitle}</small>
            </div>
            <div className="xt2-actions">{primaryAction}</div>
          </div>
          {children}
        </div>
      </div>
      {phone && (
        <nav className="xt2-bottom-nav" aria-label="底部快捷导航">
          {(["workbench", "inbox", "board", "menu"] as const).map((key, i) => (
            <button
              key={key}
              className={
                "xt2-bottom-nav-btn" +
                (key === activeNav ||
                (key === "board" && activeNav === "timeline")
                  ? " is-active"
                  : "")
              }
              onClick={() =>
                key === "menu" ? drawer.current?.showModal() : onNavigate(key)
              }
            >
              <Glyph name={key} />
              {["我的", "收件箱", "任务", "更多"][i]}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
