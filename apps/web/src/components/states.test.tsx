import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CalibrationRecord, DiagnosticResult, SessionReportResponse, SessionResponse } from "../api/types";
import { ChallengeView } from "./ChallengeView";
import { CircuitSchematic } from "./CircuitSchematic";
import { CurrentChart } from "./CurrentChart";
import { DiagnosisCard } from "./DiagnosisCard";
import { GuidedStepper } from "./GuidedStepper";
import { InteractiveBreadboard } from "./InteractiveBreadboard";
import { ModeBadge } from "./ModeBadge";
import { ReportView } from "./ReportView";
import { SimulatorPanel } from "./SimulatorPanel";
import { TutorPanel } from "./TutorPanel";
import { createHealthyStarterState } from "../simulation/breadboardCircuit";

const SAMPLE_SESSION: SessionResponse = {
  id: "11111111-2222-3333-4444-555555555555",
  experiment_id: "led-current-path",
  device_id: "benchmate-esp32-01",
  mode: "physical",
  locale: "en-IN",
  status: "active",
  calibration: null,
  safety_latch: null,
  on_sample_count: 20,
  calibration_required_samples: 20,
  started_at: "2026-12-26T10:00:00Z",
  ended_at: null,
};

const SAMPLE_CAL: CalibrationRecord = {
  healthy_current_ma: 2.3,
  band_low_ma: 1.5,
  band_high_ma: 3.1,
  no_current_threshold_ma: 0.2,
  over_limit_ma: 12.0,
  tolerance_pct: 0.35,
  shunt_ohms: 100.0,
  sample_count: 20,
  calibrated_at: "2026-12-26T10:02:00Z",
};

const HEALTHY_DIAG: DiagnosticResult = {
  state: "healthy",
  rule_code: "LED_PATH_OK",
  severity: "pass",
  certainty: "confirmed",
  message: "Median current is 2.30 mA, within the calibrated healthy band.",
  uncertainty_note: "Measurement matches the session baseline.",
  evidence: {
    window_sample_count: 6,
    median_current_ma: 2.3,
    latest_sense_mv: 230,
    shunt_ohms: 100,
    expected_band_low_ma: 1.5,
    expected_band_high_ma: 3.1,
  },
  recommended_safety_action: null,
  requires_inspection: false,
  evaluated_at: "2026-12-26T10:05:00Z",
};

const LOW_CURRENT_DIAG: DiagnosticResult = {
  state: "low_current",
  rule_code: "LED_NO_CURRENT",
  severity: "warning",
  certainty: "likely",
  message: "The monitored current path is not conducting as expected.",
  uncertainty_note:
    "Low current alone cannot prove whether the LED is reversed, disconnected, or a jumper is open.",
  evidence: {
    window_sample_count: 5,
    median_current_ma: 0.02,
    latest_sense_mv: 2,
    shunt_ohms: 100,
  },
  recommended_safety_action: null,
  requires_inspection: false,
  evaluated_at: "2026-12-26T10:03:00Z",
};

test("ModeBadge distinguishes physical, simulation, and none", () => {
  assert.match(renderToStaticMarkup(<ModeBadge mode="physical" />), /PHYSICAL DEVICE/);
  assert.match(renderToStaticMarkup(<ModeBadge mode="simulation" />), /SIMULATION/);
  assert.match(renderToStaticMarkup(<ModeBadge mode={null} />), /NO ACTIVE SESSION/);
});

test("CircuitSchematic exposes accessible title, mandatory 470 ohm, and ADC sense pin", () => {
  const html = renderToStaticMarkup(
    <CircuitSchematic ledOutput={true} limiterOhms={470} shuntOhms={100} ledPin="GPIO18" sensePin="GPIO34" />
  );
  assert.match(html, /role="img"/);
  assert.match(html, /470 Ω/);
  assert.match(html, /GPIO34/);
  assert.match(html, /Never connect 5 V/);
});

test("DiagnosisCard renders empty, healthy, low-current uncertainty, and overrides stale", () => {
  const empty = renderToStaticMarkup(<DiagnosisCard diagnosis={null} isStale={false} />);
  assert.match(empty, /Waiting for validated ESP32 telemetry/);

  const healthy = renderToStaticMarkup(<DiagnosisCard diagnosis={HEALTHY_DIAG} isStale={false} />);
  assert.match(healthy, /LED_PATH_OK/);
  assert.match(healthy, /2\.30 mA/);
  assert.match(healthy, /1\.50–3\.10 mA/);

  // Crucial safety invariant: never show green healthy status when telemetry is stale.
  const staleHealthy = renderToStaticMarkup(<DiagnosisCard diagnosis={HEALTHY_DIAG} isStale={true} />);
  assert.match(staleHealthy, /TELEMETRY_STALE/);
  assert.match(staleHealthy, /not live/);
  assert.doesNotMatch(staleHealthy, /diag-pass/);

  const low = renderToStaticMarkup(<DiagnosisCard diagnosis={LOW_CURRENT_DIAG} isStale={false} />);
  assert.match(low, /LED_NO_CURRENT/);
  assert.match(low, /cannot prove/);
  assert.match(low, /reversed/);
});

test("ChallengeView handles no-session, uncalibrated, stale, open-path, and verified recovery", () => {
  const noop = () => undefined;
  assert.match(
    renderToStaticMarkup(
      <ChallengeView
        session={null}
        calibration={null}
        diagnosis={null}
        isStale={true}
        verifyBusy={false}
        onVerify={noop}
        onGoHome={noop}
        onGoWorkspace={noop}
      />
    ),
    /No active session/
  );

  const stale = renderToStaticMarkup(
    <ChallengeView
      session={SAMPLE_SESSION}
      calibration={SAMPLE_CAL}
      diagnosis={HEALTHY_DIAG}
      isStale={true}
      verifyBusy={false}
      onVerify={noop}
      onGoHome={noop}
      onGoWorkspace={noop}
    />
  );
  assert.match(stale, /Verification unavailable: telemetry is stale/);

  const verified = renderToStaticMarkup(
    <ChallengeView
      session={SAMPLE_SESSION}
      calibration={SAMPLE_CAL}
      diagnosis={HEALTHY_DIAG}
      isStale={false}
      verifyBusy={false}
      onVerify={noop}
      onGoHome={noop}
      onGoWorkspace={noop}
    />
  );
  assert.match(verified, /PASS — Current Recovery Verified/);
});

test("ReportView renders before/after evidence and physical data source label", () => {
  const noop = () => undefined;
  assert.match(
    renderToStaticMarkup(
      <ReportView session={null} report={null} busy={false} onRefresh={noop} onGoHome={noop} />
    ),
    /No active session/
  );

  const reportData: SessionReportResponse = {
    session: SAMPLE_SESSION,
    sample_count: 35,
    latest_telemetry: null,
    latest_diagnosis: HEALTHY_DIAG,
    calibration: SAMPLE_CAL,
    diagnostic_history: [
      {
        state: "low_current",
        rule_code: "LED_NO_CURRENT",
        severity: "warning",
        certainty: "likely",
        message: "Low current",
        evidence: { median_current_ma: 0.02 },
        created_at: "2026-12-26T10:03:00Z",
      },
    ],
    test_runs: [
      {
        id: "run-1",
        session_id: SAMPLE_SESSION.id,
        test_code: "SET_LED_ON",
        reason: "Verify recovery",
        requested_by: "learner",
        status: "approved",
        command: { type: "command", id: "cmd-1", action: "set_led", value: true },
        created_at: "2026-12-26T10:04:00Z",
        approved_at: "2026-12-26T10:04:05Z",
      },
    ],
    data_source_label: "PHYSICAL DEVICE",
  };

  const html = renderToStaticMarkup(
    <ReportView session={SAMPLE_SESSION} report={reportData} busy={false} onRefresh={noop} onGoHome={noop} />
  );
  assert.match(html, /PHYSICAL DEVICE/);
  assert.match(html, /VERIFIED RECOVERY/);
  assert.match(html, /0\.02 mA/);
  assert.match(html, /2\.30 mA/);
  assert.match(html, /SET_LED_ON/);
});

test("SimulatorPanel and simulation ReportView visibly label SIMULATION only", () => {
  const noop = () => undefined;
  const simHtml = renderToStaticMarkup(
    <SimulatorPanel
      scenarios={[
        { id: "healthy_led_path", label: "Healthy LED Path", description: "Normal conduction." },
        { id: "open_led_path", label: "Open LED Path", description: "Open circuit." },
        { id: "restored_led_path", label: "Restored LED Path", description: "Restored." },
      ]}
      activeScenario="healthy_led_path"
      virtualLedOn={true}
      busy={false}
      onSelectScenario={noop}
      onRunScenario={noop}
      onEmit={noop}
      onReset={noop}
    />
  );
  assert.match(simHtml, /SIMULATION/);
  assert.match(simHtml, /No ESP32 Connected/i);
  assert.match(simHtml, /sim-benchmate-virtual-01/);
  assert.match(simHtml, /Healthy LED Path/);
  assert.match(simHtml, /Open LED Path/);
  assert.match(simHtml, /Restored LED Path/);

  const simSession: SessionResponse = { ...SAMPLE_SESSION, mode: "simulation", device_id: "sim-benchmate-virtual-01" };
  const simReport: SessionReportResponse = {
    session: simSession,
    sample_count: 20,
    latest_telemetry: null,
    latest_diagnosis: HEALTHY_DIAG,
    calibration: SAMPLE_CAL,
    diagnostic_history: [],
    test_runs: [],
    data_source_label: "SIMULATION",
  };
  const reportHtml = renderToStaticMarkup(
    <ReportView session={simSession} report={simReport} busy={false} onRefresh={noop} onGoHome={noop} />
  );
  assert.match(reportHtml, /SIMULATION/);
  assert.doesNotMatch(reportHtml, /PHYSICAL DEVICE/);
});

test("GuidedStepper gives plain-English next-click prompts and marks completion", () => {
  const noop = () => undefined;
  const start = renderToStaticMarkup(
    <GuidedStepper
      mode="simulation"
      hasLiveData={false}
      onSampleCount={0}
      calRequired={20}
      calibration={null}
      diagnosis={null}
      sawLowCurrent={false}
      onOpenReport={noop}
    />
  );
  assert.match(start, /Measure Circuit \(20 Samples\)/);

  const done = renderToStaticMarkup(
    <GuidedStepper
      mode="simulation"
      hasLiveData={true}
      onSampleCount={20}
      calRequired={20}
      calibration={SAMPLE_CAL}
      diagnosis={HEALTHY_DIAG}
      sawLowCurrent={true}
      onOpenReport={noop}
    />
  );
  assert.match(done, /Experiment Complete!/);
  assert.match(done, /View Final Report/);
});

test("CurrentChart shows empty state, real plotted points, healthy band, and stale label", () => {
  const empty = renderToStaticMarkup(
    <CurrentChart samples={[]} calibration={null} mode="simulation" isStale={false} />
  );
  assert.match(empty, /No measurements plotted yet/);

  const populated = renderToStaticMarkup(
    <CurrentChart
      samples={[
        { sequence: 1, currentMa: 2.3, senseMv: 230, ledOutput: true, timeLabel: "10:00:00" },
        { sequence: 2, currentMa: 0.02, senseMv: 2, ledOutput: true, timeLabel: "10:00:01" },
      ]}
      calibration={SAMPLE_CAL}
      mode="physical"
      isStale={true}
    />
  );
  assert.match(populated, /Calibrated Healthy Band/);
  assert.match(populated, /Sample Sequence \(#1 → #2\)/);
  assert.match(populated, /older than 2 s/);
  assert.match(populated, /PHYSICAL/);
});

test("InteractiveBreadboard renders ESP32, 470 ohm, LED, 100 ohm, and interactive controls in simulation", () => {
  const noop = () => undefined;
  const simHtml = renderToStaticMarkup(
    <InteractiveBreadboard
      mode="simulation"
      ledEnergized={true}
      measuredCurrentMa={2.3}
      state={createHealthyStarterState()}
      onChange={noop}
      onMeasureCircuit={noop}
    />
  );
  assert.match(simHtml, /WROOM-32/);
  assert.match(simHtml, /470 Ω/);
  assert.match(simHtml, /100 Ω/);
  assert.match(simHtml, /Flip LED/);
  assert.match(simHtml, /Circuit Ready/);
  assert.match(simHtml, /Measure Circuit \(20 Samples\)/);

  const physHtml = renderToStaticMarkup(
    <InteractiveBreadboard
      mode="physical"
      ledEnergized={false}
      measuredCurrentMa={null}
      state={createHealthyStarterState()}
      onChange={noop}
    />
  );
  assert.match(physHtml, /ESP32-WROOM-32 Wiring Guide/);
  assert.doesNotMatch(physHtml, /Clear Wires/);
});

test("TutorPanel renders prominent AI chat branding, starter prompts, and controls", () => {
  const noop = () => undefined;
  const html = renderToStaticMarkup(
    <TutorPanel sessionId={SAMPLE_SESSION.id} defaultLocale="en-IN" onPendingTestCreated={noop} />
  );
  assert.match(html, /BenchMate AI Tutor/);
  assert.match(html, /AI ASSISTANT/);
  assert.match(html, /Sarvam 105B Reasoning/);
  assert.match(html, /Why isn&#x27;t my LED glowing\?|Why isn't my LED glowing\?/);
  assert.match(html, /Ask AI Tutor/);
  assert.match(html, /Speak \(≤25 s\)/);
  for (const code of [
    "en-IN",
    "hi-IN",
    "bn-IN",
    "gu-IN",
    "kn-IN",
    "ml-IN",
    "mr-IN",
    "od-IN",
    "pa-IN",
    "ta-IN",
    "te-IN",
  ]) {
    assert.ok(html.includes(`value="${code}"`), `Missing language option ${code}`);
  }
});
