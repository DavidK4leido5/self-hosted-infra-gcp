import { useEffect, useRef } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { CHART_GROUP, echarts } from "./echarts";

export interface EChartProps {
  option: EChartsCoreOption;
  height: number;
  ariaLabel: string;
  className?: string;
}

type ChartInstance = ReturnType<typeof echarts.init>;

// Charts refresh every second. Pausing option updates while a pointer is over any
// chart keeps the shared crosshair and tooltips stable long enough to read them.
const hoveredCharts = new Set<ChartInstance>();
const pendingOptions = new Map<ChartInstance, EChartsCoreOption>();
let resumeTimer: number | null = null;

function schedulePendingFlush(): void {
  if (resumeTimer !== null) window.clearTimeout(resumeTimer);
  resumeTimer = window.setTimeout(() => {
    resumeTimer = null;
    if (hoveredCharts.size > 0) return;
    const entries = [...pendingOptions.entries()];
    pendingOptions.clear();
    for (const [chart, option] of entries) {
      if (!chart.isDisposed()) {
        chart.setOption(option, { notMerge: true, lazyUpdate: true });
      }
    }
  }, 140);
}

export function EChart({ option, height, ariaLabel, className }: EChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ChartInstance | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const chart = echarts.init(element, undefined, { renderer: "canvas" });
    chart.group = CHART_GROUP;
    echarts.connect(CHART_GROUP);
    chartRef.current = chart;

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(element);

    const handleEnter = () => {
      if (resumeTimer !== null) {
        window.clearTimeout(resumeTimer);
        resumeTimer = null;
      }
      hoveredCharts.add(chart);
    };
    const handleLeave = () => {
      hoveredCharts.delete(chart);
      schedulePendingFlush();
    };
    element.addEventListener("mouseenter", handleEnter);
    element.addEventListener("mouseleave", handleLeave);

    return () => {
      element.removeEventListener("mouseenter", handleEnter);
      element.removeEventListener("mouseleave", handleLeave);
      observer.disconnect();
      hoveredCharts.delete(chart);
      pendingOptions.delete(chart);
      chart.dispose();
      chartRef.current = null;
      schedulePendingFlush();
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (hoveredCharts.size > 0) {
      pendingOptions.set(chart, option);
      return;
    }
    pendingOptions.delete(chart);
    chart.setOption(option, { notMerge: true, lazyUpdate: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      className={"echart " + (className ?? "")}
      style={{ height: height + "px" }}
      role="img"
      aria-label={ariaLabel}
    />
  );
}
