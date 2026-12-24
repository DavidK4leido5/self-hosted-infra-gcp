import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createDefaultSource, useDashboardData, type DashboardSource, type LogEntry } from "./data";
import { eventsInWindow, summarizeSystem } from "./data/selectors";
import { SERVICE_ORDER } from "./data/services";
import { useVmPresence } from "./hooks/useVmPresence";
import { THEMES, THEME_STORAGE_KEY, readStoredTheme, themeCssVars, type Theme } from "./theme";
import type { ChartContext } from "./charts/chartSupport";
import { TopBar } from "./components/TopBar";
import { StatusBand } from "./components/StatusBand";
import { ServicePools } from "./components/ServicePools";
import { ArchitecturePanel } from "./components/ArchitecturePanel";
import { ScalingPanel } from "./components/ScalingPanel";
import { MetricsPanel } from "./components/MetricsPanel";
import { ServiceHttpPanel } from "./components/ServiceHttpPanel";
import { LiveLogs } from "./components/LiveLogs";
import { VmDrawer } from "./components/VmDrawer";
import { ConnectionBanner, ConnectionFallback, LoadingDashboard } from "./components/States";

export default function App() {
  const [source] = useState<DashboardSource>(() => createDefaultSource());
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const [presentation, setPresentation] = useState(false);
  const [rangeSeconds, setRangeSeconds] = useState(180);
  const [selectedVmId, setSelectedVmId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [drawerVmId, setDrawerVmId] = useState<string | null>(null);
  const [logsPaused, setLogsPaused] = useState(false);
  const [displayLogs, setDisplayLogs] = useState<LogEntry[]>([]);

  const data = useDashboardData(source);
  const snapshot = data.snapshot;
  const tokens = THEMES[theme];
  const presence = useVmPresence(snapshot ? snapshot.vms : null);

  const windowData = useMemo(() => {
    if (!snapshot) return { points: [], events: [], start: 0, end: 0 };
    const now = snapshot.timestamp;
    const history = snapshot.history;
    const earliest = history[0]?.timestamp ?? now;
    const filterStart = Math.max(now - rangeSeconds * 1000, earliest);
    const points = history.filter((point) => point.timestamp >= filterStart);
    const start = points.length > 0 ? Math.min(points[0].timestamp, now - Math.min(rangeSeconds * 1000, 10000)) : now - rangeSeconds * 1000;
    return { points, events: eventsInWindow(snapshot.events, start, now), start, end: now };
  }, [snapshot, rangeSeconds]);

  const selectedEvent = useMemo(
    () => (selectedEventId ? windowData.events.find((event) => event.id === selectedEventId) ?? null : null),
    [selectedEventId, windowData.events],
  );
  const summary = useMemo(() => (snapshot ? summarizeSystem(snapshot) : null), [snapshot]);
  const chartCtx: ChartContext = {
    tokens,
    presentation,
    rangeSeconds,
    start: windowData.start,
    end: windowData.end,
    focusEvent: selectedEvent,
  };

  const closeDrawer = useCallback(() => setDrawerVmId(null), []);
  const clearVmFilter = useCallback(() => {
    setSelectedVmId(null);
    setDrawerVmId(null);
  }, []);
  const handleSelectVm = useCallback((id: string) => {
    setSelectedVmId(id);
    setDrawerVmId(id);
  }, []);
  const handleVmFilterChange = useCallback((id: string | null) => {
    setSelectedVmId(id);
    setDrawerVmId(null);
  }, []);
  const handleToggleLogsPaused = useCallback(() => {
    setLogsPaused((paused) => !paused);
  }, []);
  const handleRangeChange = useCallback((seconds: number) => {
    setRangeSeconds(seconds);
    setSelectedEventId(null);
  }, []);
  const handleReplay = useCallback(() => window.location.reload(), []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.background = tokens.bg;
    root.style.colorScheme = theme;
    document.body.style.background = tokens.bg;
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", tokens.bg);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // localStorage can be unavailable in privacy modes.
    }
  }, [theme, tokens]);

  useEffect(() => {
    if (snapshot && !logsPaused) setDisplayLogs(snapshot.logs);
  }, [snapshot, logsPaused]);

  useEffect(() => {
    if (!snapshot || !selectedVmId) return;
    if (!snapshot.vms.some((vm) => vm.id === selectedVmId)) {
      setSelectedVmId(null);
      setDrawerVmId(null);
    }
  }, [snapshot, selectedVmId]);

  useEffect(() => {
    if (presentation) setDrawerVmId(null);
  }, [presentation]);

  useEffect(() => {
    if (selectedEventId && !windowData.events.some((event) => event.id === selectedEventId)) {
      setSelectedEventId(null);
    }
  }, [selectedEventId, windowData.events]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;
      if ((event.key === "f" || event.key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (drawerVmId !== null) return;
        event.preventDefault();
        setPresentation((value) => !value);
      } else if (event.key === "Escape" && presentation) {
        setPresentation(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [presentation, drawerVmId]);

  const bannerStatus =
    data.status === "stale" || data.status === "paused" || data.status === "reconnecting" || data.status === "disconnected"
      ? data.status
      : null;
  const drawerVm = snapshot && drawerVmId ? snapshot.vms.find((vm) => vm.id === drawerVmId) ?? null : null;

  let content: ReactNode;
  if (!snapshot) {
    if (data.status === "disconnected" || data.status === "reconnecting") {
      content = <ConnectionFallback status={data.status} presentation={presentation} onReload={handleReplay} />;
    } else {
      content = <LoadingDashboard services={source.kind === "mock" ? SERVICE_ORDER : undefined} />;
    }
  } else if (summary) {
    content = (
      <div className="page-shell">
        {bannerStatus ? (
          <ConnectionBanner status={bannerStatus} ageMs={data.ageMs} onResume={() => data.setPaused(false)} />
        ) : null}
        <div className={"data-shell " + (data.status === "live" ? "" : "is-not-live")}>
          <StatusBand snapshot={snapshot} summary={summary} />
          <ServicePools
            pools={summary.pools}
            vms={presence.displayVms}
            enteringIds={presence.enteringIds}
            leavingIds={presence.leavingIds}
            selectedVmId={selectedVmId}
            onSelectVm={handleSelectVm}
            onClearSelection={clearVmFilter}
            snapshotTimestamp={snapshot.timestamp}
          />
          <div className="main-grid row-one">
            <ArchitecturePanel
              summaries={summary.pools}
              rps={snapshot.metrics.requestsPerSec}
            />
            <ScalingPanel
              ctx={chartCtx}
              snapshot={snapshot}
              points={windowData.points}
              events={windowData.events}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              selectedVmId={selectedVmId}
            />
          </div>
          <div className="row-http">
            <ServiceHttpPanel ctx={chartCtx} points={windowData.points} services={summary.pools.map((pool) => pool.service)} />
          </div>
          <div className="main-grid row-two">
            <MetricsPanel
              ctx={chartCtx}
              snapshot={snapshot}
              points={windowData.points}
              selectedVmId={selectedVmId}
              onClearVmFilter={clearVmFilter}
            />
            <LiveLogs
              logs={displayLogs}
              vms={snapshot.vms}
              selectedVmId={selectedVmId}
              onVmFilterChange={handleVmFilterChange}
              logsPaused={logsPaused}
              onToggleLogsPaused={handleToggleLogsPaused}
            />
          </div>
        </div>
        <footer className="page-footer hide-present">
          <span>
            {source.kind === "mock" ? "Mock data: scripted 3-minute anycast pool story" : "Snapshot API source"} · All times local
          </span>
          <span>F presentation · Esc closes detail · Click a worker to inspect</span>
        </footer>
      </div>
    );
  }

  const style = themeCssVars(tokens) as CSSProperties;

  return (
    <div className="app" style={style} data-theme={theme} data-presentation={presentation ? "true" : "false"}>
      <a className="skip-link" href="#main">Skip to main content</a>
      <TopBar
        source={source}
        data={data}
        theme={theme}
        presentation={presentation}
        rangeSeconds={rangeSeconds}
        onRangeChange={handleRangeChange}
        onToggleTheme={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}
        onTogglePause={() => data.setPaused(!data.paused)}
        onReplay={handleReplay}
        onTogglePresentation={() => setPresentation((value) => !value)}
      />
      <main id="main">{content}</main>
      {drawerVm ? (
        <VmDrawer
          vm={drawerVm}
          snapshot={snapshot!}
          points={windowData.points}
          ctx={chartCtx}
          logs={displayLogs}
          onClose={closeDrawer}
          presentation={presentation}
        />
      ) : null}
    </div>
  );
}
