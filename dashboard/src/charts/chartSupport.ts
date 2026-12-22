import type { HistoryPoint, ScalingEvent, Vm } from "../data/types";
import { eventActionLabel } from "../data/selectors";
import type { ThemeTokens } from "../theme";
import { formatClock } from "../lib/utils";

export const FONT_SANS = "IBM Plex Sans, sans-serif";

export interface ChartContext {
  tokens: ThemeTokens;
  presentation: boolean;
  rangeSeconds: number;
  start: number;
  end: number;
  focusEvent: ScalingEvent | null;
}

export interface VmMeta {
  vmId: string;
  name: string;
  slot: number;
  color: string;
}

export function chartFont(presentation: boolean): number {
  return presentation ? 14 : 12;
}

export function slotColor(tokens: ThemeTokens, slot: number): string {
  return tokens.series[slot % tokens.series.length];
}

export function collectVmMeta(points: HistoryPoint[], activeVms: Vm[], tokens: ThemeTokens): VmMeta[] {
  const meta = new Map<string, VmMeta>();
  for (const point of points) {
    for (const sample of point.vms) {
      if (!meta.has(sample.vmId)) {
        meta.set(sample.vmId, {
          vmId: sample.vmId,
          name: sample.name,
          slot: sample.slot,
          color: slotColor(tokens, sample.slot),
        });
      }
    }
  }
  for (const vm of activeVms) {
    if (!meta.has(vm.id)) {
      meta.set(vm.id, { vmId: vm.id, name: vm.name, slot: vm.slot, color: slotColor(tokens, vm.slot) });
    }
  }
  return [...meta.values()].sort((a, b) => a.slot - b.slot);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface TooltipParam {
  axisValue?: string | number;
  value?: unknown;
  seriesName?: string;
  color?: string;
}

export function makeTooltip(ctx: ChartContext, format: (value: number) => string): Record<string, unknown> {
  return {
    trigger: "axis",
    confine: true,
    transitionDuration: 0,
    backgroundColor: ctx.tokens.surfaceRaised,
    borderColor: ctx.tokens.lineStrong,
    borderWidth: 1,
    padding: [8, 10],
    textStyle: {
      color: ctx.tokens.text,
      fontSize: chartFont(ctx.presentation),
      fontFamily: FONT_SANS,
    },
    extraCssText: "box-shadow:none;border-radius:4px;",
    axisPointer: {
      type: "line",
      lineStyle: { color: ctx.tokens.lineStrong, width: 1, type: "solid" },
    },
    formatter: (params: unknown) => {
      const items = (Array.isArray(params) ? params : [params]) as TooltipParam[];
      if (items.length === 0) return "";
      const axisValue = items[0].axisValue;
      const numericTime = Number(axisValue);
      const timeLabel = Number.isFinite(numericTime) ? formatClock(numericTime) : String(axisValue ?? "");
      const rows: string[] = [];
      for (const item of items) {
        const raw = Array.isArray(item.value) ? item.value[1] : item.value;
        if (raw === null || raw === undefined) continue;
        const numeric = Number(raw);
        if (!Number.isFinite(numeric)) continue;
        const color = typeof item.color === "string" ? item.color : ctx.tokens.text;
        rows.push(
          '<div style="display:flex;align-items:center;gap:8px;margin-top:4px;white-space:nowrap;">' +
            '<span style="width:10px;height:2px;background:' + color + ';display:inline-block;"></span>' +
            '<span style="color:' + ctx.tokens.textSoft + ';">' + escapeHtml(item.seriesName ?? "") + "</span>" +
            '<span style="margin-left:auto;font-variant-numeric:tabular-nums;color:' + ctx.tokens.text + ';">' + escapeHtml(format(numeric)) + "</span>" +
            "</div>",
        );
      }
      return (
        '<div style="font-family:' + FONT_SANS + ';">' +
        '<div style="color:' + ctx.tokens.muted + ';">' + escapeHtml(timeLabel) + "</div>" +
        rows.join("") +
        "</div>"
      );
    },
  };
}

export function makeGrid(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { left: 50, right: 16, top: 18, bottom: 26, containLabel: false, ...extra };
}

export function makeXAxis(ctx: ChartContext): Record<string, unknown> {
  return {
    type: "time",
    min: ctx.start,
    max: ctx.end,
    boundaryGap: false,
    axisLine: { lineStyle: { color: ctx.tokens.line } },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: {
      color: ctx.tokens.muted,
      fontSize: chartFont(ctx.presentation),
      fontFamily: FONT_SANS,
      hideOverlap: true,
      margin: 10,
      formatter: (value: number) => formatClock(Number(value)),
    },
    axisPointer: { label: { show: false } },
  };
}

export interface YAxisOptions {
  unit: string;
  min?: number;
  max?: number;
  interval?: number;
  formatter?: (value: number) => string;
}

export function makeYAxis(ctx: ChartContext, options: YAxisOptions): Record<string, unknown> {
  return {
    type: "value",
    min: options.min,
    max: options.max,
    interval: options.interval,
    name: options.unit,
    nameLocation: "end",
    nameGap: 10,
    nameTextStyle: {
      color: ctx.tokens.muted,
      fontSize: chartFont(ctx.presentation),
      fontFamily: FONT_SANS,
      align: "left",
    },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: {
      lineStyle: { color: ctx.tokens.line, type: [2, 4], opacity: 0.8 },
    },
    axisLabel: {
      color: ctx.tokens.muted,
      fontSize: chartFont(ctx.presentation),
      fontFamily: FONT_SANS,
      margin: 10,
      formatter: (value: number) => (options.formatter ? options.formatter(value) : String(Math.round(value))),
    },
  };
}

export function makeThresholdItem(
  ctx: ChartContext,
  value: number,
  label: string,
  color: string,
  position: string = "insideStartTop",
): Record<string, unknown> {
  return {
    yAxis: value,
    silent: true,
    lineStyle: { color, type: "dashed", width: 1 },
    label: {
      show: true,
      position,
      formatter: label,
      color,
      fontSize: chartFont(ctx.presentation),
      fontFamily: FONT_SANS,
      backgroundColor: ctx.tokens.surface,
      padding: [1, 3],
      borderRadius: 2,
    },
  };
}

export function makeMarkLine(ctx: ChartContext, items: Record<string, unknown>[]): Record<string, unknown> | undefined {
  const data = [...items];
  if (ctx.focusEvent) {
    data.push({
      xAxis: ctx.focusEvent.timestamp,
      silent: true,
      lineStyle: { color: ctx.tokens.focus, width: 1, type: "solid", opacity: 0.7 },
      label: {
        show: true,
        position: "insideEndTop",
        formatter: eventActionLabel(ctx.focusEvent.action),
        color: ctx.tokens.text,
        fontSize: chartFont(ctx.presentation),
        fontFamily: FONT_SANS,
        backgroundColor: ctx.tokens.surface,
        padding: [2, 4],
        borderRadius: 2,
      },
    });
  }
  if (data.length === 0) return undefined;
  return {
    silent: true,
    symbol: ["none", "none"],
    animation: false,
    data,
  };
}
