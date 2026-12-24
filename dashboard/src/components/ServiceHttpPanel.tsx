import type { CSSProperties } from "react";
import type { EChartsCoreOption } from "echarts/core";
import type { HistoryPoint, HttpEdgeName, HttpEdgeSample, ServiceName } from "../data/types";
import { labelList } from "../data/selectors";
import { HTTP_EDGE_META, HTTP_EDGE_ORDER } from "../data/services";
import {
  makeGrid,
  makeMarkLine,
  makeTooltip,
  makeXAxis,
  makeYAxis,
  poolColor,
  type ChartContext,
} from "../charts/chartSupport";
import { EChart } from "../charts/EChart";
import { formatDecimal, formatInteger } from "../lib/utils";

const CHART_HEIGHT = 156;

type HttpMetricKey = "requestsPerSec" | "p95LatencyMs";

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function edgeSample(point: HistoryPoint, edge: HttpEdgeName): HttpEdgeSample | null {
  const found = point.httpEdges?.find((item) => item.edge === edge);
  if (!found) return null;
  const requestsPerSec = finiteNumber(found.requestsPerSec);
  const p95LatencyMs = finiteNumber(found.p95LatencyMs);
  const errorRatePercent = finiteNumber(found.errorRatePercent);
  if (requestsPerSec === null || p95LatencyMs === null || errorRatePercent === null) return null;
  return { edge, requestsPerSec, p95LatencyMs, errorRatePercent };
}

function latestEdgeSample(points: HistoryPoint[], edge: HttpEdgeName): HttpEdgeSample | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const sample = edgeSample(points[index], edge);
    if (sample) return sample;
  }
  return null;
}

function buildHttpOption(
  ctx: ChartContext,
  points: HistoryPoint[],
  metric: HttpMetricKey,
  edges: readonly HttpEdgeName[],
): EChartsCoreOption | null {
  const { tokens } = ctx;
  const series: Record<string, unknown>[] = [];
  for (const edge of edges) {
    const meta = HTTP_EDGE_META[edge];
    const data = points.map((point) => {
      const sample = edgeSample(point, edge);
      return [point.timestamp, sample ? sample[metric] : null] as [number, number | null];
    });
    if (!data.some(([, value]) => value !== null)) continue;
    const color = poolColor(tokens, meta.colorService);
    series.push({
      name: meta.label,
      type: "line",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 1.9, color },
      itemStyle: { color },
      emphasis: { scale: false },
      data,
    });
  }
  if (series.length === 0) return null;
  const markLine = makeMarkLine(ctx, []);
  if (markLine) series[0].markLine = markLine;
  const isRps = metric === "requestsPerSec";
  return {
    animation: false,
    backgroundColor: "transparent",
    grid: makeGrid({ left: 48, right: 16, top: 22, bottom: 26 }),
    tooltip: makeTooltip(ctx, isRps ? (value) => formatDecimal(value, 1) + " req/s" : (value) => formatInteger(Math.round(value)) + " ms"),
    xAxis: makeXAxis(ctx),
    yAxis: makeYAxis(ctx, { unit: isRps ? "req/s" : "ms", min: 0 }),
    series,
  } as EChartsCoreOption;
}

function edgeColor(ctx: ChartContext, edge: HttpEdgeName): string {
  return poolColor(ctx.tokens, HTTP_EDGE_META[edge].colorService);
}

export interface ServiceHttpPanelProps {
  ctx: ChartContext;
  points: HistoryPoint[];
  services: readonly ServiceName[];
}

export function ServiceHttpPanel({ ctx, points, services }: ServiceHttpPanelProps) {
  const rangeLabel = ctx.rangeSeconds === 60 ? "last minute" : ctx.rangeSeconds === 180 ? "last 3 minutes" : "last 5 minutes";
  const presentServices = new Set(services);
  const edges = HTTP_EDGE_ORDER.filter((edge) => presentServices.has(HTTP_EDGE_META[edge].colorService));
  const edgeNames = labelList(edges.map((edge) => HTTP_EDGE_META[edge].label.replace(" → ", " to ")));
  const currentByEdge = new Map<HttpEdgeName, HttpEdgeSample | null>();
  for (const edge of edges) currentByEdge.set(edge, latestEdgeSample(points, edge));
  const hasAnyData = edges.some((edge) => currentByEdge.get(edge) !== null);
  const rpsOption = buildHttpOption(ctx, points, "requestsPerSec", edges);
  const p95Option = buildHttpOption(ctx, points, "p95LatencyMs", edges);

  return (
    <section className="panel http-panel" aria-labelledby="http-heading">
      <div className="panel-head http-head">
        <div>
          <p className="eyebrow">Service HTTP</p>
          <h2 id="http-heading">Inter-service HTTP</h2>
        </div>
        <p className="panel-note">Current values and error rate from the latest sample · shared crosshair · event markers follow selection</p>
      </div>

      {hasAnyData ? (
        <>
          <div className="http-edge-grid" role="list" aria-label="Current inter-service HTTP metrics by edge">
            {edges.map((edge) => {
              const meta = HTTP_EDGE_META[edge];
              const color = edgeColor(ctx, edge);
              const current = currentByEdge.get(edge) ?? null;
              const errorTone = current
                ? current.errorRatePercent >= 1
                  ? " is-critical"
                  : current.errorRatePercent >= 0.5
                    ? " is-warning"
                    : ""
                : "";
              return (
                <article
                  className="http-edge-card"
                  key={edge}
                  role="listitem"
                  style={{ "--edge-color": color } as CSSProperties}
                  aria-label={meta.label + " current edge HTTP metrics"}
                >
                  <div className="http-edge-head">
                    <span className="http-edge-name">
                      <span className="http-edge-dot" aria-hidden="true" />
                      {meta.label}
                    </span>
                    <span className="http-edge-path">{meta.path}</span>
                  </div>
                  <dl className="http-edge-stats">
                    <div>
                      <dt>Requests/sec</dt>
                      <dd>{current ? formatDecimal(current.requestsPerSec, 1) : "--"}{current ? <span className="http-edge-unit">req/s</span> : null}</dd>
                    </div>
                    <div>
                      <dt>p95 latency</dt>
                      <dd>{current ? formatInteger(Math.round(current.p95LatencyMs)) : "--"}{current ? <span className="http-edge-unit">ms</span> : null}</dd>
                    </div>
                    <div>
                      <dt>Error rate</dt>
                      <dd className={errorTone}>{current ? formatDecimal(current.errorRatePercent, 2) : "--"}{current ? <span className="http-edge-unit">%</span> : null}</dd>
                    </div>
                  </dl>
                </article>
              );
            })}
          </div>

          <div className="http-charts">
            <div className="http-chart">
              <div className="chart-head">
                <h3 className="chart-title">Requests/sec by edge</h3>
              </div>
              {rpsOption ? (
                <EChart
                  option={rpsOption}
                  height={CHART_HEIGHT}
                  ariaLabel={"Inter-service HTTP requests per second by edge over the " + rangeLabel + ": " + edgeNames + "."}
                />
              ) : (
                <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>No request-rate edge samples in this window yet.</div>
              )}
            </div>
            <div className="http-chart">
              <div className="chart-head">
                <h3 className="chart-title">p95 latency by edge (ms)</h3>
              </div>
              {p95Option ? (
                <EChart
                  option={p95Option}
                  height={CHART_HEIGHT}
                  ariaLabel={"Inter-service HTTP p95 latency in milliseconds by edge over the " + rangeLabel + ": " + edgeNames + "."}
                />
              ) : (
                <div className="chart-empty" style={{ height: CHART_HEIGHT + "px" }}>No p95 latency edge samples in this window yet.</div>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="chart-empty http-empty" style={{ height: CHART_HEIGHT + "px" }}>
          No inter-service HTTP edge samples in this window yet.
        </div>
      )}
    </section>
  );
}
