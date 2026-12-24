import { createApiSource } from "./api";
import { createMockSource, MOCK_PREVIEWS, type MockPreview } from "./mock";
import type { DashboardSource } from "./types";

export * from "./types";
export { MOCK_PREVIEWS, createMockSource, createApiSource };
export { useDashboardData } from "./useDashboard";

export function readMockPreview(): MockPreview | null {
  try {
    const value = new URLSearchParams(window.location.search).get("state");
    return value && (MOCK_PREVIEWS as readonly string[]).includes(value) ? (value as MockPreview) : null;
  } catch {
    return null;
  }
}

export function readApiOverride(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get("api")?.trim();
    if (!raw) return null;
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function createDefaultSource(): DashboardSource {
  const preview = readMockPreview();
  if (preview) return createMockSource({ preview });

  const apiOverride = readApiOverride();
  if (apiOverride) return createApiSource({ url: apiOverride });

  const apiUrl = import.meta.env.VITE_API_URL?.trim() ?? "";
  const dataSource = import.meta.env.VITE_DATA_SOURCE?.trim().toLowerCase() ?? "";
  const useApi = dataSource === "api" || (dataSource !== "mock" && Boolean(apiUrl));
  if (useApi && apiUrl) return createApiSource({ url: apiUrl });
  return createMockSource();
}
