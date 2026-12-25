export type SessionMode = "physical" | "simulation";
export type SessionLocale = "en-IN" | "te-IN";
export type SessionStatus = "created" | "active" | "completed";

export interface HealthResponse {
  status: "ok";
  service: string;
  version: string;
  database: "ok" | "error";
  sarvam_key_configured: boolean;
  phase: string;
}

export interface ExperimentDefinition {
  title: string;
  summary: string;
  default_board_profile: string;
  serial_baud: number;
  shunt_ohms: number;
  series_limiter_ohms: number;
  logic_voltage: number;
  pins: Record<string, string>;
  safety_notes: string[];
}

export interface ExperimentSummary {
  id: string;
  code: string;
  version: string;
  definition: ExperimentDefinition;
}

export interface SessionCreateRequest {
  experiment_id: string;
  mode: SessionMode;
  locale: SessionLocale;
  device_id?: string | null;
}

export interface SessionResponse {
  id: string;
  experiment_id: string;
  device_id: string | null;
  mode: SessionMode;
  locale: SessionLocale;
  status: SessionStatus;
  calibration: Record<string, unknown> | null;
  started_at: string;
  ended_at: string | null;
}
