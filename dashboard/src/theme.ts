export type Theme = "dark" | "light";

export interface ThemeTokens {
  bg: string;
  surface: string;
  surfaceRaised: string;
  line: string;
  lineStrong: string;
  text: string;
  textSoft: string;
  muted: string;
  healthy: string;
  scaling: string;
  warning: string;
  critical: string;
  focus: string;
  average: string;
  flow: string;
  series: string[];
}

export const THEMES: Record<Theme, ThemeTokens> = {
  dark: {
    bg: "#141A21",
    surface: "#1C242E",
    surfaceRaised: "#232D39",
    line: "#2E3A47",
    lineStrong: "#3D4C5D",
    text: "#E6EDF3",
    textSoft: "#C3CFDA",
    muted: "#93A1B0",
    healthy: "#2FA37C",
    scaling: "#4C8DF6",
    warning: "#D99A20",
    critical: "#F0756F",
    focus: "#E6EDF3",
    average: "#F0F4F8",
    flow: "#7F93A8",
    series: ["#B3A2FF", "#67C3E8", "#E3B55E", "#F096B6", "#A8C7A0", "#D3B7A0"],
  },
  light: {
    bg: "#F4F6F8",
    surface: "#FFFFFF",
    surfaceRaised: "#EEF2F5",
    line: "#D5DCE3",
    lineStrong: "#B9C5D0",
    text: "#17202A",
    textSoft: "#3C4956",
    muted: "#556473",
    healthy: "#1C7B60",
    scaling: "#2563C9",
    warning: "#8E5D0B",
    critical: "#B93C36",
    focus: "#17202A",
    average: "#17202A",
    flow: "#7B8A9A",
    series: ["#6F5BD3", "#117E9E", "#906111", "#B3446C", "#4F7B45", "#7B5F49"],
  },
};

export const THEME_STORAGE_KEY = "shortener-fleet-theme";

export function readStoredTheme(): Theme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function themeCssVars(tokens: ThemeTokens): React.CSSProperties {
  const vars: Record<string, string> = {
    "--bg": tokens.bg,
    "--surface": tokens.surface,
    "--surface-raised": tokens.surfaceRaised,
    "--line": tokens.line,
    "--line-strong": tokens.lineStrong,
    "--text": tokens.text,
    "--text-soft": tokens.textSoft,
    "--muted": tokens.muted,
    "--healthy": tokens.healthy,
    "--scaling": tokens.scaling,
    "--warning": tokens.warning,
    "--critical": tokens.critical,
    "--focus": tokens.focus,
    "--average": tokens.average,
    "--flow": tokens.flow,
  };
  tokens.series.forEach((color, index) => {
    vars["--series-" + (index + 1)] = color;
  });
  return vars as React.CSSProperties;
}
