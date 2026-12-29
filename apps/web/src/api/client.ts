import type {
  AllowedTestCode,
  CalibrationRecord,
  ChatTurnRecord,
  DiagnosticResult,
  ExperimentSummary,
  HealthResponse,
  SessionCreateRequest,
  SessionLocale,
  SessionReportResponse,
  SessionResponse,
  SimulatorScenarioId,
  SimulatorScenarioInfo,
  SimulatorStepResponse,
  SpeechResponse,
  TelemetryIngestResponse,
  TelemetryV1,
  TestRunResponse,
  TranscribeResponse,
  TutorTurnResponse,
} from "./types";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

export const API_BASE_URL = (
  import.meta.env?.VITE_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export function getSessionEventsWsUrl(sessionId: string): string {
  const wsBase = API_BASE_URL.replace(/^http/i, (m) => (m.toLowerCase() === "https" ? "wss" : "ws"));
  return `${wsBase}/api/v1/sessions/${encodeURIComponent(sessionId)}/events`;
}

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
  timeoutMs = 15000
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
  // Generous timeout on initial health check so free-tier Render cold starts (30-50 s) succeed cleanly.
  getHealth: () => requestJson<HealthResponse>("/api/v1/health", {}, 45000),
  listExperiments: () => requestJson<ExperimentSummary[]>("/api/v1/experiments", {}, 25000),
  createSession: (payload: SessionCreateRequest) =>
    requestJson<SessionResponse>("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getSession: (sessionId: string) =>
    requestJson<SessionResponse>(`/api/v1/sessions/${encodeURIComponent(sessionId)}`),
  endSession: (sessionId: string) =>
    requestJson<SessionResponse>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/end`, {
      method: "POST",
    }),
  listSimulatorScenarios: () =>
    requestJson<SimulatorScenarioInfo[]>("/api/v1/simulator/scenarios"),
  stepSimulator: (
    sessionId: string,
    payload: { scenario_id: SimulatorScenarioId; led_output: boolean; count: number }
  ) =>
    requestJson<SimulatorStepResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/simulator/step`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  resetSimulator: (
    sessionId: string,
    payload: { scenario_id: SimulatorScenarioId; clear_calibration?: boolean }
  ) =>
    requestJson<SessionResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/simulator/reset`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  ingestTelemetry: (sessionId: string, frame: TelemetryV1) =>
    requestJson<TelemetryIngestResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/telemetry`,
      {
        method: "POST",
        body: JSON.stringify(frame),
      }
    ),
  getDiagnosis: (sessionId: string) =>
    requestJson<DiagnosticResult>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/diagnosis`),
  calibrateSession: (sessionId: string, tolerancePct = 0.35, minSamples = 20) =>
    requestJson<CalibrationRecord>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/calibrate`,
      {
        method: "POST",
        body: JSON.stringify({ tolerance_pct: tolerancePct, min_samples: minSamples }),
      }
    ),
  proposeTest: (
    sessionId: string,
    payload: { test_code: AllowedTestCode; reason: string; requested_by?: "learner" }
  ) =>
    requestJson<TestRunResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/tests/propose`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  listTestRuns: (sessionId: string) =>
    requestJson<TestRunResponse[]>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/tests`),
  approveTest: (sessionId: string, testId: string) =>
    requestJson<TestRunResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/tests/${encodeURIComponent(testId)}/approve`,
      { method: "POST" }
    ),
  cancelTest: (sessionId: string, testId: string) =>
    requestJson<TestRunResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/tests/${encodeURIComponent(testId)}/cancel`,
      { method: "POST" }
    ),
  acknowledgeSafety: (
    sessionId: string,
    payload: { inspected_output_off: boolean; confirmed_470_ohm_present: boolean }
  ) =>
    requestJson<SessionResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/safety/acknowledge`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  getReport: (sessionId: string) =>
    requestJson<SessionReportResponse>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/report`),
  listTurns: (sessionId: string) =>
    requestJson<ChatTurnRecord[]>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/turns`),
  submitTurn: (sessionId: string, payload: { message: string; language_code: SessionLocale }) =>
    requestJson<TutorTurnResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/turn`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      30000
    ),
  synthesizeSpeech: (sessionId: string, payload: { text: string; language_code: SessionLocale }) =>
    requestJson<SpeechResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/speech`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      30000
    ),
  transcribeVoice: async (
    sessionId: string,
    audioBlob: Blob,
    options: { mode?: "codemix" | "transcribe"; languageCode?: string; durationSeconds?: number } = {}
  ): Promise<TranscribeResponse> => {
    const formData = new FormData();
    formData.append("file", audioBlob, "recording.webm");
    formData.append("mode", options.mode ?? "codemix");
    if (options.languageCode) {
      formData.append("language_code", options.languageCode);
    }
    if (typeof options.durationSeconds === "number") {
      formData.append("duration_seconds", options.durationSeconds.toFixed(2));
    }
    const controller = new AbortController();
    const timeoutMs = 30000;
    const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(
        `${API_BASE_URL}/api/v1/sessions/${encodeURIComponent(sessionId)}/voice/transcribe`,
        {
          method: "POST",
          body: formData,
          signal: controller.signal,
        }
      );
      if (!response.ok) {
        let detail = `Transcription returned HTTP ${response.status}.`;
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === "string" && body.detail.trim()) {
            detail = body.detail;
          }
        } catch {
          // Keep status fallback.
        }
        throw new ApiError("http", detail, response.status);
      }
      return (await response.json()) as TranscribeResponse;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ApiError(
          "timeout",
          `Voice transcription timed out after ${timeoutMs} ms. Please try a shorter clip or type your question.`
        );
      }
      throw new ApiError("offline", `Failed to reach transcription endpoint at ${API_BASE_URL}.`);
    } finally {
      window.clearTimeout(timeoutId);
    }
  },
};
