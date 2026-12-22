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

export function createDefaultSource(): DashboardSource {
  const preview = readMockPreview();
  if (preview) return createMockSource({ preview });

  const apiUrl = import.meta.env.VITE_API_URL?.trim() ?? "";
  const dataSource = import.meta.env.VITE_DATA_SOURCE?.trim().toLowerCase() ?? "";
  const useApi = dataSource === "api" || (dataSource !== "mock" && Boolean(apiUrl));
  if (useApi && apiUrl) return createApiSource({ url: apiUrl });
  return createMockSource();
}
