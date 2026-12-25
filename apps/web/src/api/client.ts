import type {
  ExperimentSummary,
  HealthResponse,
  SessionCreateRequest,
  SessionResponse,
} from "./types";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export type ApiErrorKind = "offline" | "http" | "timeout";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 6000
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

    if (!response.ok) {
      let detail = `Backend returned HTTP ${response.status}.`;
      try {
        const body = (await response.json()) as { detail?: unknown };
        if (typeof body.detail === "string" && body.detail.trim()) {
          detail = body.detail;
        }
      } catch {
        // Keep HTTP status fallback message when body is not JSON.
      }
      throw new ApiError("http", detail, response.status);
    }

    return (await response.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new ApiError(
        "timeout",
        `Request to ${API_BASE_URL}${path} timed out after ${timeoutMs} ms.`
      );
    }
    throw new ApiError(
      "offline",
      `Cannot reach backend at ${API_BASE_URL}. Confirm FastAPI is running on that origin.`
    );
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export const benchmateApi = {
  getHealth: () => requestJson<HealthResponse>("/api/v1/health"),
  listExperiments: () => requestJson<ExperimentSummary[]>("/api/v1/experiments"),
  createSession: (payload: SessionCreateRequest) =>
    requestJson<SessionResponse>("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getSession: (sessionId: string) =>
    requestJson<SessionResponse>(`/api/v1/sessions/${encodeURIComponent(sessionId)}`),
};
