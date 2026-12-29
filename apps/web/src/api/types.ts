export type SessionMode = "physical" | "simulation";
export type SessionLocale =
  | "en-IN"
  | "hi-IN"
  | "bn-IN"
  | "gu-IN"
  | "kn-IN"
  | "ml-IN"
  | "mr-IN"
  | "od-IN"
  | "pa-IN"
  | "ta-IN"
  | "te-IN";

export interface SupportedLanguageInfo {
  code: SessionLocale;
  englishName: string;
  nativeName: string;
  explainPrompt: string;
}

export const SUPPORTED_LANGUAGES: readonly SupportedLanguageInfo[] = [
  {
    code: "en-IN",
    englishName: "English",
    nativeName: "English",
    explainPrompt: "Explain my current circuit reading clearly in simple English.",
  },
  {
    code: "hi-IN",
    englishName: "Hindi",
    nativeName: "हिन्दी",
    explainPrompt: "मेरी सर्किट रीडिंग को सरल हिन्दी में समझाइए।",
  },
  {
    code: "bn-IN",
    englishName: "Bengali",
    nativeName: "বাংলা",
    explainPrompt: "আমার সার্কিটের রিডিং সহজ বাংলায় বুঝিয়ে বলুন।",
  },
  {
    code: "gu-IN",
    englishName: "Gujarati",
    nativeName: "ગુજરાતી",
    explainPrompt: "મારા સર્કિટના રીડિંગને સરળ ગુજરાતીમાં સમજાવો.",
  },
  {
    code: "kn-IN",
    englishName: "Kannada",
    nativeName: "ಕನ್ನಡ",
    explainPrompt: "ನನ್ನ ಸರ್ಕ್ಯೂಟ್ ರೀಡಿಂಗ್ ಅನ್ನು ಸರಳ ಕನ್ನಡದಲ್ಲಿ ವಿವರಿಸಿ.",
  },
  {
    code: "ml-IN",
    englishName: "Malayalam",
    nativeName: "മലയാളം",
    explainPrompt: "എന്റെ സർക്യൂട്ട് റീഡിംഗ് ലളിതമായ മലയാളത്തിൽ വിശദീകരിക്കൂ.",
  },
  {
    code: "mr-IN",
    englishName: "Marathi",
    nativeName: "मराठी",
    explainPrompt: "माझ्या सर्किटचे रीडिंग सोप्या मराठीत समजावून सांगा.",
  },
  {
    code: "od-IN",
    englishName: "Odia",
    nativeName: "ଓଡ଼ିଆ",
    explainPrompt: "ମୋ ସର୍କିଟ ରିଡିଂକୁ ସରଳ ଓଡ଼ିଆରେ ବୁଝାନ୍ତୁ।",
  },
  {
    code: "pa-IN",
    englishName: "Punjabi",
    nativeName: "ਪੰਜਾਬੀ",
    explainPrompt: "ਮੇਰੀ ਸਰਕਟ ਰੀਡਿੰਗ ਨੂੰ ਸੌਖੀ ਪੰਜਾਬੀ ਵਿੱਚ ਸਮਝਾਓ।",
  },
  {
    code: "ta-IN",
    englishName: "Tamil",
    nativeName: "தமிழ்",
    explainPrompt: "எனது சர்க்யூட் ரீடிங்கை எளிய தமிழில் விளக்குங்கள்.",
  },
  {
    code: "te-IN",
    englishName: "Telugu",
    nativeName: "తెలుగు",
    explainPrompt: "నా సర్క్యూట్ రీడింగ్‌ను తెలుగులో సులభంగా వివరించండి.",
  },
];

export type SessionStatus = "created" | "active" | "completed";

export type DiagnosticState =
  | "output_off"
  | "calibrating"
  | "healthy"
  | "low_current"
  | "over_limit"
  | "stale"
  | "unknown";

export type DiagnosticSeverity = "inactive" | "info" | "pass" | "warning" | "critical" | "unknown";
export type CertaintyLevel = "confirmed" | "likely" | "unknown";

export type AllowedTestCode =
  | "SET_LED_ON"
  | "SET_LED_OFF"
  | "CHECK_LED_POLARITY"
  | "CHECK_JUMPER"
  | "REPEAT_CURRENT_SAMPLE";

export type TestRunStatus = "pending" | "approved" | "cancelled" | "blocked";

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

export interface CalibrationRecord {
  healthy_current_ma: number;
  band_low_ma: number;
  band_high_ma: number;
  no_current_threshold_ma: number;
  over_limit_ma: number;
  tolerance_pct: number;
  shunt_ohms: number;
  sample_count: number;
  calibrated_at: string;
}

export interface SafetyLatch {
  over_limit_active: boolean;
  reason: string;
  triggered_at: string;
  acknowledged_at: string | null;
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
  calibration: CalibrationRecord | null;
  safety_latch: SafetyLatch | null;
  on_sample_count?: number;
  calibration_required_samples?: number;
  started_at: string;
  ended_at: string | null;
}

export interface TelemetryV1 {
  schema_version: "1.0";
  type: "telemetry";
  source: SessionMode;
  device_id: string;
  firmware_version: string;
  board_profile: string;
  sequence: number;
  timestamp_ms: number;
  gpio: {
    led_output: boolean;
    button_pressed: boolean;
  };
  analog: {
    led_sense_raw: number;
    led_sense_mv: number;
    pot_raw: number;
  };
  derived: {
    led_current_ma: number;
  };
}

export interface AckV1 {
  type: "ack";
  id: string;
  ok: boolean;
  message: string;
}

export interface DiagnosticResult {
  state: DiagnosticState;
  rule_code: string;
  severity: DiagnosticSeverity;
  certainty: CertaintyLevel;
  message: string;
  uncertainty_note: string;
  evidence: Record<string, unknown>;
  recommended_safety_action: "SET_LED_OFF" | null;
  requires_inspection: boolean;
  evaluated_at: string;
}

export interface TelemetryIngestResponse {
  accepted: boolean;
  duplicate_or_out_of_order: boolean;
  reason: string | null;
  sequence: number;
  source: SessionMode;
  device_id: string;
  observed_at: string;
  computed_current_ma: number;
  client_current_ma: number;
  current_discrepancy_ma: number;
  on_sample_count: number;
  calibration_required_samples: number;
  diagnosis: DiagnosticResult;
  safety_action: "SET_LED_OFF" | null;
}

export interface HardwareCommand {
  type: "command";
  id: string;
  action: "ping" | "set_led";
  value?: boolean;
}

export interface TestRunResponse {
  id: string;
  session_id: string;
  test_code: AllowedTestCode;
  reason: string;
  requested_by: string;
  status: TestRunStatus;
  command: HardwareCommand | null;
  created_at: string;
  approved_at: string | null;
}

export interface SessionReportResponse {
  session: SessionResponse;
  sample_count: number;
  latest_telemetry: TelemetryV1 | null;
  latest_diagnosis: DiagnosticResult | null;
  calibration: CalibrationRecord | null;
  diagnostic_history: Array<{
    state: string;
    rule_code: string;
    severity: string;
    evidence: Record<string, unknown>;
    certainty: string;
    message: string;
    created_at: string;
  }>;
  test_runs: TestRunResponse[];
  data_source_label: "PHYSICAL DEVICE" | "SIMULATION";
}

export type TutorProposalCode =
  | "CHECK_LED_POLARITY"
  | "CHECK_JUMPER"
  | "REPEAT_CURRENT_SAMPLE";

export interface TranscribeResponse {
  request_id: string | null;
  transcript: string;
  language_code: string | null;
  language_probability: number | null;
  mode: "codemix" | "transcribe";
  model: string;
  latency_ms: number;
}

export interface TutorTurnResponse {
  response_text: string;
  evidence_summary: Record<string, unknown>;
  certainty: CertaintyLevel;
  next_step: string;
  test_code: TutorProposalCode | null;
  pending_test: TestRunResponse | null;
  learning_point: string;
  request_id: string | null;
  model: string;
  latency_ms: number;
  tool_calls_executed: string[];
  fallback_used: boolean;
  fallback_reason: string | null;
}

export interface SpeechResponse {
  request_id: string | null;
  audio_base64: string;
  mime_type: "audio/wav";
  model: string;
  speaker: string;
  language_code: SessionLocale;
  latency_ms: number;
}

export interface ChatTurnRecord {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  text: string;
  language_code: string;
  sarvam_request_id: string | null;
  created_at: string;
}

export type SimulatorScenarioId =
  | "healthy_led_path"
  | "open_led_path"
  | "restored_led_path";

export interface SimulatorScenarioInfo {
  id: SimulatorScenarioId;
  label: string;
  description: string;
}

export interface SimulatorStepResponse {
  scenario_id: SimulatorScenarioId;
  emitted_count: number;
  last_frame: TelemetryV1;
  last_ingest: TelemetryIngestResponse;
}
