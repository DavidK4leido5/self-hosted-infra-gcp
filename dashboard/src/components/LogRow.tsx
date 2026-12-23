import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy } from "lucide-react";
import type { LogEntry } from "../data/types";
import { formatClock } from "../lib/utils";

export function logToJson(log: LogEntry): string {
  return JSON.stringify(
    {
      id: log.id,
      timestamp: new Date(log.timestamp).toISOString(),
      source: log.vmName,
      ...(log.vmId ? { worker: log.vmId } : {}),
      level: log.level,
      message: log.message,
      ...log.fields,
    },
    null,
    2,
  );
}

export interface LogRowProps {
  log: LogEntry;
  expanded: boolean;
  onToggle: (id: string) => void;
}

export function LogRow({ log, expanded, onToggle }: LogRowProps) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const json = logToJson(log);
  const detailId = "log-detail-" + log.id;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 1600);
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <div className={"log-row " + (expanded ? "is-expanded" : "")}>
      <button
        type="button"
        className="log-summary"
        aria-expanded={expanded}
        aria-controls={detailId}
        onClick={() => onToggle(log.id)}
      >
        <span className="log-time">{formatClock(log.timestamp)}</span>
        <span className="log-vm">{log.vmName}</span>
        <span className={"log-level level-" + log.level}>{log.level.toUpperCase()}</span>
        <span className="log-message" title={log.message}>{log.message}</span>
        <span className="log-chevron" aria-hidden="true">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
      </button>
      {expanded ? (
        <div className="log-detail" id={detailId}>
          <div className="log-detail-toolbar">
            <span>JSON</span>
            <button type="button" className="copy-button" onClick={copy}>
              {copyState === "copied" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy JSON"}
            </button>
          </div>
          <pre className="log-json">{json}</pre>
        </div>
      ) : null}
    </div>
  );
}
