import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, Pause, Play, Search, X } from "lucide-react";
import type { LogEntry, LogLevel, Vm } from "../data/types";
import { LogRow } from "./LogRow";

type LevelFilter = "all" | LogLevel;

const LEVEL_OPTIONS: Array<{ value: LevelFilter; label: string }> = [
  { value: "all", label: "All levels" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warn" },
  { value: "error", label: "Error" },
  { value: "debug", label: "Debug" },
];

function matchesLog(log: LogEntry, vmId: string | null, level: LevelFilter, query: string): boolean {
  if (vmId && log.vmId !== vmId) return false;
  if (level !== "all" && log.level !== level) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    log.message.toLowerCase().includes(needle) ||
    log.vmName.toLowerCase().includes(needle) ||
    log.level.includes(needle) ||
    JSON.stringify(log.fields).toLowerCase().includes(needle)
  );
}

export interface LiveLogsProps {
  logs: LogEntry[];
  vms: Vm[];
  selectedVmId: string | null;
  onVmFilterChange: (id: string | null) => void;
  logsPaused: boolean;
  onToggleLogsPaused: () => void;
}

export function LiveLogs({
  logs,
  vms,
  selectedVmId,
  onVmFilterChange,
  logsPaused,
  onToggleLogsPaused,
}: LiveLogsProps) {
  const [level, setLevel] = useState<LevelFilter>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [newCount, setNewCount] = useState(0);

  const scrollRef = useRef<HTMLDivElement>(null);
  const prevLogsRef = useRef<LogEntry[]>(logs);

  const visibleLogs = useMemo(
    () => logs.filter((log) => matchesLog(log, selectedVmId, level, query)),
    [logs, selectedVmId, level, query],
  );

  const virtualizer = useVirtualizer({
    count: visibleLogs.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (visibleLogs[index]?.id === expandedId ? 188 : 32),
    overscan: 8,
    getItemKey: (index) => visibleLogs[index]?.id ?? index,
  });

  useEffect(() => {
    const previous = prevLogsRef.current;
    prevLogsRef.current = logs;
    if (follow) {
      setNewCount(0);
      return;
    }
    const previousIds = new Set(previous.map((log) => log.id));
    const added = logs.filter((log) => !previousIds.has(log.id) && matchesLog(log, selectedVmId, level, query)).length;
    if (added > 0) setNewCount((count) => count + added);
  }, [logs, follow, selectedVmId, level, query]);

  useEffect(() => {
    setNewCount(0);
  }, [selectedVmId, level, query]);

  useEffect(() => {
    if (!follow || logsPaused || visibleLogs.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [visibleLogs.length, follow, logsPaused, virtualizer, visibleLogs]);

  useEffect(() => {
    virtualizer.measure();
  }, [expandedId, selectedVmId, level, query, virtualizer]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const atBottom = distance <= 24;
    if (atBottom) {
      if (!follow) {
        setFollow(true);
        setNewCount(0);
      }
    } else if (follow) {
      setFollow(false);
      setNewCount(0);
    }
  };

  const jumpToLatest = () => {
    setFollow(true);
    setNewCount(0);
    if (visibleLogs.length > 0) {
      virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
      window.requestAnimationFrame(() => {
        virtualizer.scrollToIndex(visibleLogs.length - 1, { align: "end" });
      });
    }
  };

  const clearFilters = () => {
    setLevel("all");
    setQuery("");
    onVmFilterChange(null);
  };

  const filtersActive = selectedVmId !== null || level !== "all" || query.trim().length > 0;
  const hasLogs = visibleLogs.length > 0;
  const totalText = visibleLogs.length === logs.length ? logs.length + " entries" : visibleLogs.length + " of " + logs.length + " entries";

  return (
    <section className="panel logs-panel" aria-labelledby="logs-heading">
      <div className="panel-head logs-head">
        <div>
          <p className="eyebrow">Stream</p>
          <h2 id="logs-heading">Live logs</h2>
        </div>
        <div className="logs-head-meta">
          {logsPaused ? <span className="logs-paused-chip tone-warning">Log capture paused</span> : null}
          <span className="logs-count">{totalText}</span>
        </div>
      </div>

      <div className="logs-controls">
        <label className="select-wrap">
          <span className="sr-only">Filter logs by worker</span>
          <select
            className="log-select"
            value={selectedVmId ?? ""}
            onChange={(event) => onVmFilterChange(event.target.value === "" ? null : event.target.value)}
          >
            <option value="">All workers</option>
            {vms.map((vm) => (
              <option key={vm.id} value={vm.id}>{vm.name}</option>
            ))}
          </select>
          <ChevronDown size={13} aria-hidden="true" className="select-chevron" />
        </label>

        <label className="select-wrap">
          <span className="sr-only">Filter logs by level</span>
          <select
            className="log-select"
            value={level}
            onChange={(event) => setLevel(event.target.value as LevelFilter)}
          >
            {LEVEL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <ChevronDown size={13} aria-hidden="true" className="select-chevron" />
        </label>

        <label className="log-search">
          <Search size={14} aria-hidden="true" />
          <span className="sr-only">Search logs</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search logs or sources"
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <button
          type="button"
          className={"control-button log-pause-button " + (logsPaused ? "is-paused" : "")}
          onClick={onToggleLogsPaused}
          aria-pressed={logsPaused}
          aria-label={logsPaused ? "Resume log capture" : "Pause log capture"}
          title={logsPaused ? "Resume log capture" : "Pause log capture"}
        >
          {logsPaused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
          <span>{logsPaused ? "Resume logs" : "Pause logs"}</span>
        </button>
      </div>

      <div className="log-header" aria-hidden="true">
        <span className="log-col-time">Time</span>
        <span className="log-col-vm">Source</span>
        <span className="log-col-level">Level</span>
        <span className="log-col-message">Message</span>
        <span className="log-col-chevron" />
      </div>

      <div className="log-viewport-wrap relative">
        {hasLogs ? (
          <div
            ref={scrollRef}
            className="log-viewport"
            onScroll={handleScroll}
            tabIndex={0}
            role="region"
            aria-label="Scrollable log entries. Scroll up to stop following new logs."
          >
            <div className="log-virtual" style={{ height: virtualizer.getTotalSize() + "px" }}>
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const log = visibleLogs[virtualRow.index];
                if (!log) return null;
                return (
                  <div
                    key={virtualRow.key}
                    ref={virtualizer.measureElement}
                    data-index={virtualRow.index}
                    className="log-vrow"
                    style={{ transform: "translateY(" + virtualRow.start + "px)" }}
                  >
                    <LogRow
                      log={log}
                      expanded={expandedId === log.id}
                      onToggle={(id) => setExpandedId((current) => (current === id ? null : id))}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="logs-empty">
            <p>{filtersActive ? "No logs match these filters." : "No logs yet. New requests will appear here."}</p>
            {filtersActive ? (
              <button type="button" className="text-button" onClick={clearFilters}>
                <X size={13} aria-hidden="true" />
                Clear filters
              </button>
            ) : null}
          </div>
        )}

        {!follow && hasLogs ? (
          <button
            type="button"
            className="jump-latest"
            onClick={jumpToLatest}
            aria-label={newCount > 0 ? "Jump to latest, " + newCount + " new log entries" : "Jump to latest log entry"}
          >
            <ChevronDown size={14} aria-hidden="true" />
            {newCount > 0 ? "Jump to latest (" + newCount + " new)" : "Jump to latest"}
          </button>
        ) : null}
      </div>
    </section>
  );
}
