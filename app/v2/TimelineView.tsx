"use client";

import { CalendarCells, dayMarker } from "../CalendarCells";
import { makeupDates, type CalendarFeed } from "../../lib/calendar";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  buildMonthGrid,
  buildProjectColorMap,
  buildTimelineDays,
  buildTimelineGroups,
  buildWeekWindow,
  computeReschedulePreview,
  computeTodayScrollLeft,
  countWeekendTasksInRange,
  formatIsoDay,
  formatMonthHeading,
  PackedTimelineBar,
  parseIsoDay,
  partitionScheduledTasks,
  preserveAnchorScrollLeft,
  ProjectColorAssignment,
  RescheduleDragMode,
  ReschedulePreview,
  resolveBarDensity,
  ResolvedTaskSpan,
  resolveTaskProjectColor,
  resolveTaskStatusVisual,
  TaskStatusVisual,
  TIMELINE_ZOOM_CONFIG,
  TimelineActor,
  TimelineGroupBy,
  TimelineMember,
  TimelineProject,
  TimelineRequirementRef,
  TimelineTaskInput,
  TimelineZoom,
  weekStartDay,
} from "./timeline-model";

export interface TimelineViewProps {
  tasks: TimelineTaskInput[];
  members: TimelineMember[];
  projects?: TimelineProject[];
  requirements?: TimelineRequirementRef[];
  actor: TimelineActor;
  /** 组织时区下的今日 YYYY-MM-DD（演示或测试可注入固定日，如 2026-12-18） */
  todayIso?: string;
  calendarFeed?: CalendarFeed;
  initialZoom?: TimelineZoom;
  /** 工作台只读预览与完整排期共用日期、泳道和横向滚动逻辑。 */
  overview?: { title: string; open: () => void };
  initialGroupBy?: TimelineGroupBy;
  onSelectTask?: (taskId: number) => void;
  /** 右键任务条时打开转接、移动项目等快捷操作菜单（工作台只读预览不传） */
  onTaskMenu?: (taskId: number) => void;
  /**
   * 确认改期或提交改期申请回调（与 XT-402 统一审批契约对接）。
   * 用户点击“取消”或关闭弹窗时绝不触发此回调，原排期完全不变（T04）。
   */
  onConfirmReschedule?: (
    preview: ReschedulePreview,
    reason: string,
  ) => void | Promise<void>;
}

const GROUP_LABELS: Record<TimelineGroupBy, string> = {
  member: "按成员",
  project: "按项目",
  requirement: "按需求",
};

export function TimelineView({
  tasks,
  members,
  projects = [],
  requirements = [],
  actor,
  todayIso,
  calendarFeed,
  overview,
  initialZoom = "week",
  initialGroupBy = "member",
  onSelectTask,
  onTaskMenu,
  onConfirmReschedule,
}: TimelineViewProps) {
  const todayDay = parseIsoDay(todayIso) ?? Math.floor((Date.now() + 8 * 3600_000) / 86_400_000);

  const [zoom, setZoom] = useState<TimelineZoom>(initialZoom);
  const [groupBy, setGroupBy] = useState<TimelineGroupBy>(initialGroupBy);
  const [showWeekends, setShowWeekends] = useState(true);
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [showUnscheduled, setShowUnscheduled] = useState(false);
  const [compactMobileList, setCompactMobileList] = useState(false);

  const memberColWidth = overview ? 146 : 168;
  const initialCfg = TIMELINE_ZOOM_CONFIG[initialZoom];
  const initialWindow =
    initialZoom === "week"
      ? buildWeekWindow(todayDay, true)
      : {
          startDay: todayDay - initialCfg.defaultBefore,
          totalDays: initialCfg.defaultBefore + initialCfg.defaultAfter + 1,
        };
  const [windowRange, setWindowRange] = useState(initialWindow);
  const [focusDay, setFocusDay] = useState(todayDay);
  // 周视图按看板宽度均分列宽，使整个视窗刚好铺满；滚动扩展日期时不改变列宽
  const [trackWidth, setTrackWidth] = useState(0);
  const [fitCols, setFitCols] = useState(
    buildTimelineDays(initialWindow.startDay, initialWindow.totalDays, todayDay).length,
  );
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [pickerMonth, setPickerMonth] = useState(() => ({
    year: new Date(todayDay * 86_400_000).getUTCFullYear(),
    month: new Date(todayDay * 86_400_000).getUTCMonth() + 1,
  }));
  const datePickerRef = useRef<HTMLDivElement | null>(null);
  const skipScrollEventRef = useRef(false);

  const baseZoomCfg = overview
    ? { ...TIMELINE_ZOOM_CONFIG.week, colWidth: 82 }
    : TIMELINE_ZOOM_CONFIG[zoom];
  const zoomCfg =
    zoom === "week" && trackWidth > 0
      ? {
          ...baseZoomCfg,
          colWidth: Math.min(168, Math.max(72, Math.floor(trackWidth / fitCols))),
        }
      : baseZoomCfg;

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startScroll: number;
  }>({
    active: false,
    startX: 0,
    startScroll: 0,
  });
  const [isPanning, setIsPanning] = useState(false);

  // 拖动任务条预览状态（T04：松手弹出确认预览，取消恢复原位）
  const dragBarRef = useRef<{
    span: ResolvedTaskSpan;
    mode: RescheduleDragMode;
    startX: number;
    moved: boolean;
  } | null>(null);
  const [liveDragDelta, setLiveDragDelta] = useState<{
    taskId: number;
    deltaDays: number;
    mode: RescheduleDragMode;
  } | null>(null);
  const [previewModal, setPreviewModal] = useState<ReschedulePreview | null>(
    null,
  );
  const [scheduleError, setScheduleError] = useState("");
  const [rescheduleReason, setRescheduleReason] = useState("");
  const [submittingPreview, setSubmittingPreview] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{
    bar: PackedTimelineBar;
    projColor: ProjectColorAssignment;
    statusVis: TaskStatusVisual;
    x: number;
    y: number;
  } | null>(null);

  const filteredTasks = useMemo(() => {
    if (!onlyRisk) return tasks;
    return tasks.filter((t) => {
      if (t.status >= 3) return false;
      const due = parseIsoDay(t.due);
      const isOverdue = due !== null && due < todayDay;
      return Boolean(t.blockedReason || t.pendingSchedule || isOverdue);
    });
  }, [tasks, onlyRisk, todayDay]);

  const { scheduled, unscheduled } = useMemo(
    () => partitionScheduledTasks(filteredTasks),
    [filteredTasks],
  );

  const calendar = calendarFeed ?? tasks[0]?.calendar;
  const workWeekends = useMemo(
    () => new Set(makeupDates(calendar).map(date => parseIsoDay(date)!)),
    [calendar],
  );
  const visibleDays = useMemo(
    () =>
      buildTimelineDays(
        windowRange.startDay,
        windowRange.totalDays,
        todayDay,
        showWeekends,
        workWeekends,
      ),
    [windowRange.startDay, windowRange.totalDays, todayDay, showWeekends, workWeekends],
  );

  const hiddenWeekendTaskCount = useMemo(
    () =>
      showWeekends
        ? 0
        : countWeekendTasksInRange(
            scheduled,
            windowRange.startDay,
            windowRange.startDay + windowRange.totalDays - 1,
            workWeekends,
          ),
    [showWeekends, workWeekends, scheduled, windowRange.startDay, windowRange.totalDays],
  );

  const projectColors = useMemo(
    () => buildProjectColorMap(projects, tasks),
    [projects, tasks],
  );

  const groups = useMemo(
    () =>
      buildTimelineGroups({
        groupBy,
        spans: scheduled,
        visibleDays,
        members,
        projects,
        requirements,
      }),
    [groupBy, scheduled, visibleDays, members, projects, requirements],
  );

  // 测量看板可用宽度，供周视图均分列宽
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () =>
      setTrackWidth(Math.max(0, el.clientWidth - memberColWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [memberColWidth]);

  // 日历弹窗：点击外部或按 Esc 关闭
  useEffect(() => {
    if (!showDatePicker) return;
    const onPointerDown = (e: PointerEvent) => {
      if (datePickerRef.current?.contains(e.target as Node)) return;
      setShowDatePicker(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowDatePicker(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showDatePicker]);

  // 首次进入：周视图整周铺满视口，其余缩放将“今天”滚动至视口约 1/3 处
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (initialZoom === "week") {
      el.scrollLeft = 0;
      return;
    }
    const trackWidth = Math.max(240, el.clientWidth - memberColWidth);
    el.scrollLeft = computeTodayScrollLeft(
      visibleDays,
      todayDay,
      zoomCfg.colWidth,
      trackWidth,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 跳到某一天所在周：本周占看板 70%，前后各约 15% */
  function jumpToWeek(day: number, withWeekends = showWeekends) {
    const next = buildWeekWindow(day, withWeekends);
    setWindowRange(next);
    setFitCols(
      buildTimelineDays(next.startDay, next.totalDays, todayDay, withWeekends, workWeekends)
        .length,
    );
    setFocusDay(day);
    // 定位滚动会被滚动监听误判为"贴近左边缘"而向前扩展、并把焦点改到缓冲日，需跳过这一次事件
    skipScrollEventRef.current = true;
    requestAnimationFrame(() => {
      if (scrollerRef.current) scrollerRef.current.scrollLeft = 0;
      requestAnimationFrame(() => {
        skipScrollEventRef.current = false;
      });
    });
  }

  function jumpToToday() {
    if (zoom === "week") {
      jumpToWeek(todayDay);
      return;
    }
    const cfg = TIMELINE_ZOOM_CONFIG[zoom];
    const nextStart = todayDay - cfg.defaultBefore;
    const nextTotal = cfg.defaultBefore + cfg.defaultAfter + 1;
    setWindowRange({ startDay: nextStart, totalDays: nextTotal });
    setFocusDay(todayDay);
    requestAnimationFrame(() => {
      const el = scrollerRef.current;
      if (!el) return;
      const nextDays = buildTimelineDays(
        nextStart,
        nextTotal,
        todayDay,
        showWeekends,
        workWeekends,
      );
      el.scrollLeft = computeTodayScrollLeft(
        nextDays,
        todayDay,
        cfg.colWidth,
        Math.max(240, el.clientWidth - memberColWidth),
      );
    });
  }

  function shiftRange(deltaDays: number) {
    const nextFocus = focusDay + deltaDays;
    setFocusDay(nextFocus);
    setWindowRange((prev) => ({
      startDay: prev.startDay + deltaDays,
      totalDays: prev.totalDays,
    }));
  }

  function handleChangeZoom(nextZoom: TimelineZoom) {
    if (nextZoom === zoom) return;
    if (nextZoom === "week") {
      setZoom(nextZoom);
      // 今天仍在当前可见范围内时回到本周，否则跟随焦点日
      const todayVisible =
        todayDay >= windowRange.startDay &&
        todayDay <= windowRange.startDay + windowRange.totalDays - 1;
      jumpToWeek(todayVisible ? todayDay : focusDay);
      return;
    }
    const el = scrollerRef.current;
    const nextCfg = TIMELINE_ZOOM_CONFIG[nextZoom];
    let anchorDay = focusDay;
    let offsetInTrack = 200;
    if (el && visibleDays.length > 0) {
      const centerPx =
        el.scrollLeft + Math.max(160, (el.clientWidth - memberColWidth) / 2);
      const colIdx = Math.min(
        visibleDays.length - 1,
        Math.max(0, Math.floor(centerPx / zoomCfg.colWidth)),
      );
      anchorDay = visibleDays[colIdx].dayIndex;
      offsetInTrack = Math.max(120, (el.clientWidth - memberColWidth) / 2);
    }
    const nextStart = Math.min(
      windowRange.startDay,
      anchorDay - nextCfg.defaultBefore,
    );
    const nextEnd = Math.max(
      windowRange.startDay + windowRange.totalDays - 1,
      anchorDay + nextCfg.defaultAfter,
    );
    const nextTotal = nextEnd - nextStart + 1;
    setZoom(nextZoom);
    setWindowRange({ startDay: nextStart, totalDays: nextTotal });
    requestAnimationFrame(() => {
      if (!scrollerRef.current) return;
      const nextDays = buildTimelineDays(
        nextStart,
        nextTotal,
        todayDay,
        showWeekends,
        workWeekends,
      );
      scrollerRef.current.scrollLeft = preserveAnchorScrollLeft(
        nextDays,
        anchorDay,
        nextCfg.colWidth,
        offsetInTrack,
      );
    });
  }

  // 接近左右边缘时连续扩展相邻日期并保持当前屏幕日期位置不跳动（§05.C）
  function handleTrackScroll(e: React.UIEvent<HTMLDivElement>) {
    const el = e.currentTarget;
    if (skipScrollEventRef.current) {
      skipScrollEventRef.current = false;
      return;
    }
    if (!visibleDays.length) return;
    // 周视图整周刚好铺满视口时，视窗只由 今天/前后一周/日历 控制，不因滚动改焦点或扩展
    if (zoom === "week" && el.scrollWidth <= el.clientWidth + 1) return;
    const colIdx = Math.min(
      visibleDays.length - 1,
      Math.max(0, Math.floor((el.scrollLeft + 120) / zoomCfg.colWidth)),
    );
    setFocusDay(visibleDays[colIdx].dayIndex);

    if (el.scrollLeft < zoomCfg.colWidth * 2) {
      const addDays = 14;
      const addedCols = buildTimelineDays(windowRange.startDay - addDays, addDays, todayDay, showWeekends, workWeekends).length;
      setWindowRange((prev) => ({
        startDay: prev.startDay - addDays,
        totalDays: prev.totalDays + addDays,
      }));
      requestAnimationFrame(() => {
        if (scrollerRef.current) {
          scrollerRef.current.scrollLeft += addedCols * zoomCfg.colWidth;
        }
      });
    } else if (
      el.scrollWidth - (el.scrollLeft + el.clientWidth) <
      zoomCfg.colWidth * 2
    ) {
      setWindowRange((prev) => ({
        startDay: prev.startDay,
        totalDays: prev.totalDays + 14,
      }));
    }
  }

  // 空白区域拖动平移浏览
  function handleScrollerPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("[data-task-bar='1']")) return;
    const el = scrollerRef.current;
    if (!el) return;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startScroll: el.scrollLeft,
    };
    setIsPanning(true);
  }

  function handleScrollerPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (dragBarRef.current) {
      const dx = e.clientX - dragBarRef.current.startX;
      if (Math.abs(dx) > 5) dragBarRef.current.moved = true;
      const deltaDays = Math.round(dx / zoomCfg.colWidth);
      setLiveDragDelta({
        taskId: dragBarRef.current.span.task.id,
        deltaDays,
        mode: dragBarRef.current.mode,
      });
      return;
    }
    if (!panStateRef.current.active || !scrollerRef.current) return;
    const dx = e.clientX - panStateRef.current.startX;
    scrollerRef.current.scrollLeft = panStateRef.current.startScroll - dx;
  }

  function columnDeltaToDays(origin: number, columns: number) {
    if (showWeekends || !columns) return columns;
    const direction = Math.sign(columns);
    let target = origin;
    for (let remaining = Math.abs(columns); remaining > 0;) {
      target += direction;
      if (dayMarker(target, calendar) !== "周末") remaining--;
    }
    return target - origin;
  }

  function finishPointerInteraction() {
    if (dragBarRef.current) {
      const current = dragBarRef.current;
      const delta = columnDeltaToDays(current.mode === "resize-start" ? current.span.startDay : current.span.endDay,
        liveDragDelta?.deltaDays ?? 0);
      dragBarRef.current = null;
      setLiveDragDelta(null);
      if (current.moved && delta !== 0) {
        const preview = computeReschedulePreview(
          current.span,
          delta,
          current.mode,
          actor,
        );
        setScheduleError("");
        setRescheduleReason("");
        setPreviewModal(preview);
        return;
      }
      if (!current.moved) {
        onSelectTask?.(current.span.task.id);
      }
    }
    if (panStateRef.current.active) {
      panStateRef.current.active = false;
      setIsPanning(false);
    }
  }

  function startBarDrag(
    e: React.PointerEvent,
    span: ResolvedTaskSpan,
    mode: RescheduleDragMode,
  ) {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragBarRef.current = {
      span,
      mode,
      startX: e.clientX,
      moved: false,
    };
  }

  async function confirmRescheduleModal() {
    if (!previewModal || !previewModal.valid) return;
    if (previewModal.permission === "request_dev" && !rescheduleReason.trim()) {
      return;
    }
    if (!onConfirmReschedule) {
      setPreviewModal(null);
      return;
    }
    setSubmittingPreview(true);
    try {
      await onConfirmReschedule(previewModal, rescheduleReason.trim());
      setPreviewModal(null);
    } catch (err) {
      setScheduleError(
        err instanceof Error ? err.message : "调期失败，请刷新后核对",
      );
    } finally {
      setSubmittingPreview(false);
    }
  }

  const colTemplate = `var(--xt2-member-col-w) repeat(${visibleDays.length}, ${zoomCfg.colWidth}px)`;
  const focusWeekStart = weekStartDay(focusDay);
  const isFocusWeek = (day: number) =>
    day >= focusWeekStart && day < focusWeekStart + 7;

  return (
    <section
      className={overview ? "xt2-root xt2-overview" : "xt2-root"}
      aria-label={overview?.title ?? "连续时间轴视图"}
    >
      <div className="xt2-timeline-card">
        {/* 顶部工具栏：今天、跨年月份导航、分组、日/周/月缩放、周末与风险开关 */}
        {overview ? (
          <div className="xt2-panel-head">
            <h2>
              {overview.title} <small>{formatMonthHeading(focusDay)}</small>
            </h2>
            <button onClick={overview.open}>打开时间轴 →</button>
          </div>
        ) : (
          <div className="xt2-timeline-toolbar">
            <div className="xt2-timeline-toolbar-group">
              <button type="button" className="xt2-btn" onClick={jumpToToday}>
                今天
              </button>
              <button
                type="button"
                className="xt2-btn"
                aria-label="前移七天"
                onClick={() => shiftRange(-zoomCfg.stepDays)}
              >
                ‹
              </button>
              <div className="xt2-timeline-datepicker" ref={datePickerRef}>
                <button
                  type="button"
                  className="xt2-timeline-month-label xt2-timeline-month-btn"
                  aria-haspopup="dialog"
                  aria-expanded={showDatePicker}
                  title="打开日历选择日期"
                  onClick={() => {
                    setPickerMonth({
                      year: new Date(focusDay * 86_400_000).getUTCFullYear(),
                      month: new Date(focusDay * 86_400_000).getUTCMonth() + 1,
                    });
                    setShowDatePicker((v) => !v);
                  }}
                >
                  {formatMonthHeading(focusDay)}
                  <span className="xt2-caret" aria-hidden="true">
                    ▾
                  </span>
                </button>
                {showDatePicker && (
                  <div
                    className="xt2-datepicker-pop"
                    role="dialog"
                    aria-label="选择日期"
                  >
                    <div className="xt2-datepicker-head">
                      <button
                        type="button"
                        className="xt2-btn"
                        aria-label="上个月"
                        onClick={() =>
                          setPickerMonth((m) =>
                            m.month === 1
                              ? { year: m.year - 1, month: 12 }
                              : { ...m, month: m.month - 1 },
                          )
                        }
                      >
                        ‹
                      </button>
                      <strong className="xt2-num">
                        {pickerMonth.year} 年 {pickerMonth.month} 月
                      </strong>
                      <button
                        type="button"
                        className="xt2-btn"
                        aria-label="下个月"
                        onClick={() =>
                          setPickerMonth((m) =>
                            m.month === 12
                              ? { year: m.year + 1, month: 1 }
                              : { ...m, month: m.month + 1 },
                          )
                        }
                      >
                        ›
                      </button>
                    </div>
                    <div className="xt2-datepicker-grid xt2-num">
                      {["一", "二", "三", "四", "五", "六", "日"].map((w) => (
                        <span key={w} className="xt2-datepicker-wd">
                          {w}
                        </span>
                      ))}
                      {buildMonthGrid(pickerMonth.year, pickerMonth.month).map(
                        (cell, i) => (
                          <button
                            key={cell.dayIndex}
                            type="button"
                            className={`xt2-datepicker-day${cell.inMonth ? "" : " is-out"}${i % 7 >= 5 ? " is-weekend" : ""}${cell.dayIndex === todayDay ? " is-today" : ""}${cell.dayIndex === focusDay ? " is-selected" : ""}`}
                            aria-label={formatIsoDay(cell.dayIndex)}
                            onClick={() => {
                              jumpToWeek(cell.dayIndex);
                              setShowDatePicker(false);
                            }}
                          >
                            {cell.dayOfMonth}
                          </button>
                        ),
                      )}
                    </div>
                    <div className="xt2-datepicker-foot">
                      <button
                        type="button"
                        className="xt2-btn"
                        onClick={() => {
                          jumpToWeek(todayDay);
                          setShowDatePicker(false);
                        }}
                      >
                        回到今天
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="xt2-btn"
                aria-label="后移七天"
                onClick={() => shiftRange(zoomCfg.stepDays)}
              >
                ›
              </button>
            </div>

            <div className="xt2-timeline-toolbar-group">
              <button
                type="button"
                className="xt2-btn"
                onClick={() =>
                  setGroupBy((g) =>
                    g === "member"
                      ? "project"
                      : g === "project"
                        ? "requirement"
                        : "member",
                  )
                }
                title="切换行分组维度"
              >
                {GROUP_LABELS[groupBy]}
              </button>

              <button
                type="button"
                className="xt2-btn"
                title="折叠周末时保留补班日。斜纹表示休息日，班表示补班。"
                aria-pressed={showWeekends}
                onClick={() => {
                  const next = !showWeekends;
                  setShowWeekends(next);
                  if (zoom === "week") jumpToWeek(focusDay, next);
                }}
              >
                {showWeekends
                  ? "周末 ✓"
                  : `展开周末${hiddenWeekendTaskCount ? ` (${hiddenWeekendTaskCount})` : ""}`}
              </button>

              <button
                type="button"
                className="xt2-btn"
                aria-pressed={onlyRisk}
                onClick={() => setOnlyRisk((v) => !v)}
              >
                {onlyRisk ? "仅风险 ✓" : "仅风险"}
              </button>

              <button
                type="button"
                className="xt2-btn"
                aria-pressed={compactMobileList}
                onClick={() => setCompactMobileList((v) => !v)}
              >
                {compactMobileList ? "返回时间轴" : "日期列表"}
              </button>

              <div
                className="xt2-segmented"
                role="group"
                aria-label="时间轴缩放"
              >
                {(
                  [
                    ["day", "日"],
                    ["week", "周"],
                    ["month", "月"],
                  ] as Array<[TimelineZoom, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`xt2-segmented-item${zoom === key ? " is-active" : ""}`}
                    onClick={() => handleChangeZoom(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 移动端/键盘等价的日期列表切换视图（§06 小屏可切日期列表） */}
        {compactMobileList ? (
          <div style={{ padding: 16 }}>
            {scheduled.length === 0 ? (
              <p style={{ color: "var(--xt2-muted)" }}>
                当前筛选范围内暂无已排期任务。
              </p>
            ) : (
              <ul
                style={{
                  listStyle: "none",
                  padding: 0,
                  margin: 0,
                  display: "grid",
                  gap: 8,
                }}
              >
                {scheduled.map((s) => {
                  const statusVis = resolveTaskStatusVisual(s.task, todayDay);
                  const projColor = resolveTaskProjectColor(
                    s.task,
                    projectColors.byKey,
                  );
                  return (
                    <li
                      key={s.task.id}
                      style={{
                        border: "1px solid var(--xt2-border)",
                        borderLeft: `4px solid ${projColor.token.accent}`,
                        borderRadius: 8,
                        padding: "10px 12px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                      }}
                    >
                      <div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <span
                            className="xt2-project-dot"
                            style={{ background: projColor.token.accent }}
                            aria-hidden="true"
                          />
                          <strong>
                            T-{s.task.id} {s.task.title}
                          </strong>
                        </div>
                        <div
                          className="xt2-num"
                          style={{ fontSize: 12, color: "var(--xt2-muted)" }}
                        >
                          {projColor.name} · {s.startIso} — {s.endIso}
                          {s.task.days != null && ` · T+${s.task.days}`}
                        </div>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <span
                          className={`xt2-task-pill ${statusVis.pillClass}`}
                        >
                          {statusVis.icon} {statusVis.label}
                        </span>
                        {statusVis.isOverdue && (
                          <span className="xt2-task-pill is-pill-overdue">
                            逾期
                          </span>
                        )}
                        <button
                          type="button"
                          className="xt2-btn"
                          onClick={() => onSelectTask?.(s.task.id)}
                        >
                          详情/改期
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : (
          /* 连续横向滚动时间轴主区：左列固定 sticky，支持触控板、Shift+滚轮与空白拖拽 */
          <div
            ref={scrollerRef}
            className={`xt2-timeline-scroller${isPanning ? " is-panning" : ""}`}
            onScroll={handleTrackScroll}
            onPointerDown={handleScrollerPointerDown}
            onPointerMove={handleScrollerPointerMove}
            onPointerUp={finishPointerInteraction}
            onPointerCancel={() => {
              dragBarRef.current = null;
              panStateRef.current.active = false;
              setIsPanning(false);
            }}
            onWheel={(e) => {
              if (e.shiftKey && scrollerRef.current && e.deltaY !== 0) {
                scrollerRef.current.scrollLeft += e.deltaY;
              }
            }}
          >
            <div
              className="xt2-timeline-table"
              style={{ gridTemplateColumns: colTemplate }}
            >
              {/* 表头左上角固定格 */}
              <div className="xt2-timeline-corner">
                {groupBy === "member"
                  ? "成员"
                  : groupBy === "project"
                    ? "项目"
                    : "需求"}
              </div>

              {/* 连续日期列头（焦点所在周带浅色标记，与前后各 15% 的缓冲日区分） */}
              {visibleDays.map((day) => (
                <div
                  key={day.dayIndex}
                  className={`xt2-timeline-day-head${isFocusWeek(day.dayIndex) ? " is-week" : ""}${day.isWeekend && !workWeekends.has(day.dayIndex) ? " is-weekend" : ""}${day.isToday ? " is-today" : ""}`}
                >
                  <span>{day.isToday ? "今天" : day.weekdayLabel}</span>
                  <strong className="xt2-timeline-day-num xt2-num">
                    {day.dayOfMonth === 1
                      ? `${day.month}/${day.dayOfMonth}`
                      : day.dayOfMonth}
                  </strong>
                </div>
              ))}

              {/* 分组行渲染 */}
              {groups.map((group) => {
                const groupProjectColor =
                  groupBy === "project"
                    ? (projectColors.byKey.get(
                        group.key.replace(/^project:/, ""),
                      ) ?? projectColors.byKey.get(group.label))
                    : undefined;
                return (
                <React.Fragment key={group.key}>
                  <div className="xt2-timeline-row-header">
                    <span
                      className="xt2-avatar"
                      aria-hidden="true"
                      style={
                        groupProjectColor
                          ? {
                              background: groupProjectColor.token.bg,
                              color: groupProjectColor.token.accent,
                              border: `1px solid ${groupProjectColor.token.border}`,
                            }
                          : undefined
                      }
                    >
                      {group.avatarText}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {group.label}
                      </div>
                      {group.subtitle && (
                        <div
                          style={{ fontSize: 12, color: "var(--xt2-muted)" }}
                        >
                          {group.subtitle}
                        </div>
                      )}
                    </div>
                  </div>

                  <div
                    className="xt2-timeline-row-track"
                    style={{
                      gridColumn: `2 / span ${visibleDays.length}`,
                      gridTemplateColumns: `repeat(${visibleDays.length}, ${zoomCfg.colWidth}px)`,
                      gridTemplateRows: `repeat(${group.laneCount}, minmax(42px, auto))`,
                    }}
                  >
                    {/* 背景列网格线（含周末底色与今天高亮列） */}
                    {visibleDays.map((day, colIdx) => (
                      <div
                        key={day.dayIndex}
                        data-day={dayMarker(day.dayIndex, calendar)}
                        title={dayMarker(day.dayIndex, calendar)}
                        className={`xt2-timeline-bg-cell${isFocusWeek(day.dayIndex) ? " is-week" : ""}${day.isToday ? " is-today" : ""}`}
                        style={{ gridColumn: colIdx + 1 }}
                      />
                    ))}

                    {/* 任务条与待批改期虚线叠加（T05） */}
                    {group.bars.map((bar) => {
                      const statusVis = resolveTaskStatusVisual(
                        bar.task,
                        todayDay,
                      );
                      const projColor = resolveTaskProjectColor(
                        bar.task,
                        projectColors.byKey,
                      );
                      const isDragging = liveDragDelta?.taskId === bar.task.id;
                      const shiftCols = isDragging
                        ? liveDragDelta.deltaDays
                        : 0;
                      const startCol = Math.max(
                        1,
                        bar.visibleStartCol +
                          1 +
                          (liveDragDelta?.mode === "resize-end"
                            ? 0
                            : shiftCols),
                      );
                      const endCol = Math.min(
                        visibleDays.length,
                        bar.visibleStartCol +
                          bar.visibleSpanCols +
                          (liveDragDelta?.mode === "resize-start"
                            ? 0
                            : shiftCols),
                      );
                      const spanCols = Math.max(1, endCol - startCol + 1);

                      // 计算待批改期虚线框（若有 pendingSchedule）
                      let ghostStartCol = -1;
                      let ghostSpanCols = 0;
                      if (
                        bar.pendingStartDay !== undefined &&
                        bar.pendingEndDay !== undefined &&
                        visibleDays.length > 0
                      ) {
                        const gs = visibleDays.findIndex(
                          (d) => d.dayIndex >= bar.pendingStartDay!,
                        );
                        let ge = -1;
                        for (let i = visibleDays.length - 1; i >= 0; i--) {
                          if (visibleDays[i].dayIndex <= bar.pendingEndDay!) {
                            ge = i;
                            break;
                          }
                        }
                        if (gs >= 0 && ge >= gs) {
                          ghostStartCol = gs + 1;
                          ghostSpanCols = ge - gs + 1;
                        }
                      }

                      const barWidthPx = spanCols * zoomCfg.colWidth;
                      const density = resolveBarDensity(barWidthPx);

                      const barStyle = {
                        gridColumn: `${startCol} / span ${spanCols}`,
                        gridRow: bar.lane,
                        "--xt2-proj-accent": projColor.token.accent,
                        "--xt2-proj-bg": projColor.token.bg,
                        "--xt2-proj-bg-soft": projColor.token.bgSoft,
                        "--xt2-proj-border": projColor.token.border,
                        "--xt2-proj-fg": projColor.token.fg,
                      } as React.CSSProperties;

                      const showHover = (el: HTMLElement) => {
                        const rect = el.getBoundingClientRect();
                        const x = Math.min(
                          Math.max(12, rect.left),
                          Math.max(12, window.innerWidth - 316),
                        );
                        const y =
                          rect.bottom + 132 > window.innerHeight
                            ? Math.max(12, rect.top - 116)
                            : rect.bottom + 8;
                        setHoverInfo({ bar, projColor, statusVis, x, y });
                      };

                      return (
                        <React.Fragment key={bar.task.id}>
                          {ghostStartCol > 0 && (
                            <div
                              className="xt2-task-pending-ghost xt2-num"
                              style={{
                                gridColumn: `${ghostStartCol} / span ${ghostSpanCols}`,
                                gridRow: bar.lane,
                              }}
                              aria-label={`待审批目标排期至 ${formatIsoDay(bar.pendingEndDay!)}`}
                            >
                              待批 → {formatIsoDay(bar.pendingEndDay!).slice(5)}
                            </div>
                          )}

                          <button
                            type="button"
                            data-task-bar="1"
                            data-project-color={projColor.token.id}
                            data-task-status={statusVis.kind}
                            data-density={density}
                            className={`xt2-task-bar ${statusVis.surfaceClass} is-density-${density}`}
                            style={barStyle}
                            aria-label={`T-${bar.task.id} ${bar.task.title}，项目 ${projColor.name}，状态 ${statusVis.label}，计划 ${bar.startIso} 至 ${bar.endIso}${bar.task.days != null ? "，T+" + bar.task.days : ""}`}
                            onMouseEnter={(e) => showHover(e.currentTarget)}
                            onMouseLeave={() => setHoverInfo(null)}
                            onFocus={(e) => showHover(e.currentTarget)}
                            onBlur={() => setHoverInfo(null)}
                            onContextMenu={
                              overview || !onTaskMenu
                                ? undefined
                                : (e) => {
                                    e.preventDefault();
                                    setHoverInfo(null);
                                    onTaskMenu(bar.task.id);
                                  }
                            }
                            onClick={
                              overview
                                ? () => onSelectTask?.(bar.task.id)
                                : undefined
                            }
                            onPointerDown={
                              overview
                                ? undefined
                                : (e) => {
                                    setHoverInfo(null);
                                    startBarDrag(e, bar, "move");
                                  }
                            }
                            onKeyDown={(e) => {
                              if (overview) return;
                              if (
                                e.key === "ArrowRight" ||
                                e.key === "ArrowLeft"
                              ) {
                                e.preventDefault();
                                const delta = columnDeltaToDays(bar.endDay, e.key === "ArrowRight" ? 1 : -1);
                                setScheduleError("");
                                setRescheduleReason("");
                                setPreviewModal(
                                  computeReschedulePreview(
                                    bar,
                                    delta,
                                    "move",
                                    actor,
                                  ),
                                );
                              } else if (e.key === "Enter") {
                                onSelectTask?.(bar.task.id);
                              }
                            }}
                          >
                            <CalendarCells days={visibleDays.slice(startCol-1, endCol).map(d=>d.dayIndex)} calendar={bar.task.calendar} />
                            <span
                              className="xt2-resize-handle is-start"
                              onPointerDown={(e) =>
                                startBarDrag(e, bar, "resize-start")
                              }
                            />
                            {density === "wide" && bar.clippedStart && (
                              <span className="xt2-num" aria-hidden="true">
                                ←{bar.startIso.slice(5)}
                              </span>
                            )}
                            <span
                              className="xt2-task-status-icon"
                              aria-hidden="true"
                            >
                              {statusVis.icon}
                            </span>
                            {density !== "compact" && (
                              <span className="xt2-task-bar-title">
                                {bar.task.title}
                              </span>
                            )}
                            {density === "wide" && bar.task.days != null && (
                              <small className="xt2-num" style={{ whiteSpace: "nowrap" }}>T+{bar.task.days}</small>
                            )}
                            {density === "wide" && (
                              <span
                                className={`xt2-task-pill ${statusVis.pillClass}`}
                              >
                                {statusVis.label}
                              </span>
                            )}
                            {density === "wide" && statusVis.isOverdue && (
                              <span
                                className="xt2-task-pill is-pill-overdue"
                                style={{ marginLeft: 4 }}
                                title="已逾期"
                              >
                                逾期
                              </span>
                            )}
                            {density !== "wide" && statusVis.riskDot && (
                              <span
                                className={`xt2-task-risk-dot is-${statusVis.riskDot}`}
                                aria-hidden="true"
                              />
                            )}
                            {density === "wide" && bar.clippedEnd && (
                              <span
                                className="xt2-num"
                                style={{ marginLeft: 4 }}
                                aria-hidden="true"
                              >
                                {bar.endIso.slice(5)}→
                              </span>
                            )}
                            <span
                              className="xt2-resize-handle is-end"
                              onPointerDown={(e) =>
                                startBarDrag(e, bar, "resize-end")
                              }
                            />
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </React.Fragment>
              );})}
            </div>
          </div>
        )}

        {/* 底部图例（项目色 + 状态形态）与未排期折叠抽屉（A10） */}
        {overview ? (
          projectColors.legend.length > 0 && (
            <div className="xt2-timeline-footer">
              <div className="xt2-legend-group">
                <span style={{ fontWeight: 600 }}>项目：</span>
                {projectColors.legend.map((p) => (
                  <span key={p.key} className="xt2-legend-project">
                    <i
                      className="xt2-project-dot"
                      style={{
                        background: p.token.bg,
                        borderColor: p.token.border,
                        borderLeftColor: p.token.accent,
                      }}
                    />
                    {p.name}
                  </span>
                ))}
              </div>
              <div className="xt2-legend-group">
                <span style={{ fontWeight: 600 }}>状态：</span>
                <span className="xt2-legend-tag is-todo">○ 待办</span>
                <span className="xt2-legend-tag is-progress">● 开发中</span>
                <span className="xt2-legend-tag is-review">◐ 验收中</span>
                <span className="xt2-legend-tag is-done">✓ 已完成</span>
                <span className="xt2-legend-tag is-blocked">⚠ 阻塞</span>
              </div>
            </div>
          )
        ) : (
          <div className="xt2-timeline-footer">
            <div className="xt2-legend-group">
              <span style={{ fontWeight: 600 }}>项目：</span>
              {projectColors.legend.map((p) => (
                <span key={p.key} className="xt2-legend-project">
                  <i
                    className="xt2-project-dot"
                    style={{
                      background: p.token.bg,
                      borderColor: p.token.border,
                      borderLeftColor: p.token.accent,
                    }}
                  />
                  {p.name}
                </span>
              ))}
              {projectColors.legend.length > 0 && (
                <span className="xt2-legend-sep" aria-hidden="true">
                  |
                </span>
              )}
              <span style={{ fontWeight: 600 }}>状态：</span>
              <span className="xt2-legend-tag is-todo">○ 待办</span>
              <span className="xt2-legend-tag is-progress">● 开发中</span>
              <span className="xt2-legend-tag is-review">◐ 验收中</span>
              <span className="xt2-legend-tag is-done">✓ 已完成</span>
              <span className="xt2-legend-tag is-blocked">⚠ 阻塞</span>
              <span className="xt2-legend-tag is-pending">◷ 待改期</span>
              <span className="xt2-legend-tag is-overdue">! 逾期标记（叠加在当前状态上）</span>
              <span>拖动任务（或聚焦后按 ←/→）预览改期</span>
            </div>

            <button
              type="button"
              className="xt2-btn"
              aria-expanded={showUnscheduled}
              onClick={() => setShowUnscheduled((v) => !v)}
            >
              未排期 {unscheduled.length} {showUnscheduled ? "▴" : "▾"}
            </button>
          </div>
        )}

        {!overview && showUnscheduled && (
          <div
            style={{
              padding: "12px 16px",
              borderTop: "1px solid var(--xt2-border)",
              background: "var(--xt2-surface)",
            }}
          >
            {unscheduled.length === 0 ? (
              <span style={{ fontSize: 13, color: "var(--xt2-muted)" }}>
                所有任务均已设置有效日期。
              </span>
            ) : (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {unscheduled.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    className="xt2-btn"
                    onClick={() => onSelectTask?.(u.id)}
                  >
                    <strong className="xt2-num">T-{u.id}</strong>
                    <span>{u.title}</span>
                    <span style={{ color: "var(--xt2-muted)" }}>
                      （缺少有效日期）
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 悬停/聚焦轻量摘要浮卡（确保 T+0 等窄条完整可读） */}
      {hoverInfo && !previewModal && (
        <div
          className="xt2-hover-card"
          role="tooltip"
          style={{ left: hoverInfo.x, top: hoverInfo.y }}
        >
          <div className="xt2-hover-card-head">
            <span
              className="xt2-project-dot"
              style={{ background: hoverInfo.projColor.token.accent }}
              aria-hidden="true"
            />
            <span style={{ fontWeight: 500 }}>
              {hoverInfo.projColor.name}
            </span>
            <span
              className={`xt2-task-pill ${hoverInfo.statusVis.pillClass}`}
              style={{ marginLeft: "auto" }}
            >
              {hoverInfo.statusVis.icon} {hoverInfo.statusVis.label}
            </span>
          </div>
          <div className="xt2-hover-card-title">
            T-{hoverInfo.bar.task.id} {hoverInfo.bar.task.title}
          </div>
          <div className="xt2-hover-card-meta xt2-num">
            <span>
              {hoverInfo.bar.startIso === hoverInfo.bar.endIso
                ? hoverInfo.bar.endIso
                : `${hoverInfo.bar.startIso} — ${hoverInfo.bar.endIso}`}
            </span>
            {typeof hoverInfo.bar.task.days === "number" && (
              <span>· T+{hoverInfo.bar.task.days}</span>
            )}
          </div>
          {onTaskMenu && !overview && (
            <div className="xt2-hover-card-note">
              右键任务条：转接、移动项目等操作
            </div>
          )}
          {hoverInfo.bar.task.blockedReason && (
            <div className="xt2-hover-card-note">
              阻塞原因：{hoverInfo.bar.task.blockedReason}
            </div>
          )}
          {!hoverInfo.bar.task.blockedReason &&
            hoverInfo.bar.task.pendingSchedule?.reason && (
              <div
                className="xt2-hover-card-note"
                style={{ color: "#92400e" }}
              >
                改期原因：{hoverInfo.bar.task.pendingSchedule.reason}
              </div>
            )}
        </div>
      )}

      {/* T04 / T05 / G03：改期预览确认弹窗（取消零提交恢复原位） */}
      {previewModal && (
        <div
          className="xt2-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="xt2-reschedule-title"
          onKeyDown={(e) => {
            if (e.key === "Escape") setPreviewModal(null);
          }}
        >
          <div className="xt2-modal-card">
            <h3
              id="xt2-reschedule-title"
              style={{ fontSize: 16, marginBottom: 8 }}
            >
              排期调整预览 · T-{previewModal.taskId}
            </h3>
            <p style={{ fontWeight: 600, marginBottom: 12 }}>
              {previewModal.title}
            </p>

            <div
              className="xt2-num"
              style={{
                background: "var(--xt2-bg)",
                borderRadius: 8,
                padding: 12,
                marginBottom: 12,
                fontSize: 13,
              }}
            >
              <div>
                原计划：{previewModal.originalStart} —{" "}
                {previewModal.originalDue}
              </div>
              <div
                style={{
                  fontWeight: 600,
                  color: "var(--xt2-primary)",
                  marginTop: 4,
                }}
              >
                拟调整：{previewModal.proposedStart} —{" "}
                {previewModal.proposedDue}（T+{previewModal.proposedDays}）
              </div>
            </div>

            {scheduleError && <p role="alert">{scheduleError}</p>}
            {previewModal.conflictError ? (
              <p
                style={{
                  color: "var(--xt2-danger)",
                  fontSize: 13,
                  marginBottom: 12,
                }}
              >
                {previewModal.conflictError}
              </p>
            ) : (
              <p
                style={{
                  color: "var(--xt2-muted)",
                  fontSize: 13,
                  marginBottom: 12,
                }}
              >
                {previewModal.permissionHint}
              </p>
            )}

            {previewModal.permission === "request_dev" &&
              !previewModal.conflictError && (
                <label style={{ display: "block", marginBottom: 12 }}>
                  <span
                    style={{ display: "block", fontSize: 12, marginBottom: 4 }}
                  >
                    申请改期原因（必填，提交后批准前原承诺日期不变）
                  </span>
                  <input
                    type="text"
                    value={rescheduleReason}
                    onChange={(e) => setRescheduleReason(e.target.value)}
                    placeholder="例如：等待测试环境开通，联调顺延"
                    style={{
                      width: "100%",
                      padding: "8px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--xt2-border)",
                    }}
                  />
                </label>
              )}

            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
            >
              <button
                type="button"
                className="xt2-btn"
                onClick={() => setPreviewModal(null)}
              >
                取消
              </button>
              {previewModal.valid && (
                <button
                  type="button"
                  className="xt2-btn xt2-btn-primary"
                  disabled={
                    submittingPreview ||
                    (previewModal.permission === "request_dev" &&
                      !rescheduleReason.trim())
                  }
                  onClick={confirmRescheduleModal}
                >
                  {previewModal.permission === "direct_tl"
                    ? "确认调整排期"
                    : "提交改期申请"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
