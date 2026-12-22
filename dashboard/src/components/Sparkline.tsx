export interface SparklineProps {
  values: number[];
  label: string;
  tone?: "neutral" | "warning" | "critical";
}

export function Sparkline({ values, label, tone = "neutral" }: SparklineProps) {
  const finite = values.filter((value) => Number.isFinite(value));
  const width = 112;
  const height = 30;
  const pad = 3;
  const count = finite.length;
  const min = count > 0 ? Math.min(...finite) : 0;
  const max = count > 0 ? Math.max(...finite) : 1;
  const span = max - min || 1;
  const points = finite.map((value, index) => {
    const x = count <= 1 ? width - pad : pad + (index / (count - 1)) * (width - pad * 2);
    const y = height - pad - ((value - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const line = points.map(([x, y], index) => (index === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1)).join(" ");
  const area = points.length > 1 ? line + " L " + points[points.length - 1][0].toFixed(1) + " " + (height - pad) + " L " + points[0][0].toFixed(1) + " " + (height - pad) + " Z" : "";
  const last = points[points.length - 1];

  return (
    <svg
      className={"sparkline sparkline-" + tone}
      viewBox={"0 0 " + width + " " + height}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      focusable="false"
    >
      <line x1="0" y1={height - pad} x2={width} y2={height - pad} className="sparkline-baseline" />
      {area ? <path d={area} className="sparkline-area" /> : null}
      {line ? <path d={line} className="sparkline-line" vectorEffect="non-scaling-stroke" /> : null}
      {last ? <circle cx={last[0]} cy={last[1]} r="2" className="sparkline-dot" /> : null}
    </svg>
  );
}
