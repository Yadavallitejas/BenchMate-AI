import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, ApiError, benchmateApi, getSessionEventsWsUrl } from "./api/client";
import {
  SUPPORTED_LANGUAGES,
  type AckV1,
  type AllowedTestCode,
  type CalibrationRecord,
  type DiagnosticResult,
  type ExperimentSummary,
  type HealthResponse,
  type SessionLocale,
  type SessionMode,
  type SessionReportResponse,
  type SessionResponse,
  type SimulatorScenarioId,
  type SimulatorScenarioInfo,
  type TelemetryIngestResponse,
  type TelemetryV1,
  type TestRunResponse,
} from "./api/types";
import { ChallengeView } from "./components/ChallengeView";
import { CircuitSchematic } from "./components/CircuitSchematic";
import { CurrentChart, type CurrentSamplePoint } from "./components/CurrentChart";
import { DiagnosisCard } from "./components/DiagnosisCard";
import { GuidedStepper } from "./components/GuidedStepper";
import { InteractiveBreadboard } from "./components/InteractiveBreadboard";
import { ModeBadge } from "./components/ModeBadge";
import { ReportView } from "./components/ReportView";
import { SimulatorPanel } from "./components/SimulatorPanel";
import { TutorPanel } from "./components/TutorPanel";
import { SequenceTracker, type ParsedSerialMessage } from "./serial/parser";
import {
  ESP32_BAUD_RATE,
  WebSerialClient,
  isWebSerialSupported,
  type SerialConnectionState,
} from "./serial/webSerial";
import {
  createHealthyStarterState,
  type BreadboardState,
} from "./simulation/breadboardCircuit";

type LabView = "home" | "device" | "workspace" | "challenge" | "report";
type BackendState = "loading" | "online" | "offline" | "error";

const VIEW_LABELS: Array<{ id: LabView; label: string }> = [
  { id: "home", label: "Home" },
  { id: "device", label: "Connect Device" },
  { id: "workspace", label: "Lab Workbench" },
  { id: "challenge", label: "Challenge" },
  { id: "report", label: "Report" },
];

const MAX_CHART_POINTS = 48;

const LAST_SESSION_KEY = "benchmate_last_session_id";
const STALE_THRESHOLD_MS = 2000;

function readViewFromHash(): LabView {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "device" || hash === "workspace" || hash === "challenge" || hash === "report") {
    return hash;
  }
  return "home";
}

function formatCurrent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)} mA` : "— mA";
}

export function App() {
  const [view, setView] = useState<LabView>(readViewFromHash);
  const [backendState, setBackendState] = useState<BackendState>("loading");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [experiments, setExperiments] = useState<ExperimentSummary[]>([]);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [locale, setLocale] = useState<SessionLocale>("en-IN");
  const [activeSession, setActiveSession] = useState<SessionResponse | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lookupId, setLookupId] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);

  // Serial & live telemetry state
  const [serialState, setSerialState] = useState<SerialConnectionState>(() =>
    isWebSerialSupported() ? "disconnected" : "unsupported"
  );
  const [serialDetail, setSerialDetail] = useState<string>("");
  const [wsState, setWsState] = useState<"closed" | "connected" | "error">("closed");
  const [latestFrame, setLatestFrame] = useState<TelemetryV1 | null>(null);
  const [latestIngest, setLatestIngest] = useState<TelemetryIngestResponse | null>(null);
  const [lastValidAtMs, setLastValidAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [ackLog, setAckLog] = useState<Array<AckV1 & { at: string }>>([]);
  const [serialStats, setSerialStats] = useState({
    validFrames: 0,
    acks: 0,
    malformed: 0,
    unknown: 0,
    duplicates: 0,
    backendRejected: 0,
  });

  // Calibration, diagnostics, safety, pending tests & report
  const [calibration, setCalibration] = useState<CalibrationRecord | null>(null);
  const [diagnosis, setDiagnosis] = useState<DiagnosticResult | null>(null);
  const [testRuns, setTestRuns] = useState<TestRunResponse[]>([]);
  const [calBusy, setCalBusy] = useState(false);
  const [tolerancePct, setTolerancePct] = useState<number>(0.35);
  const [testBusy, setTestBusy] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [inspectOutputOff, setInspectOutputOff] = useState(false);
  const [inspectResistor, setInspectResistor] = useState(false);
  const [safetyBusy, setSafetyBusy] = useState(false);
  const [report, setReport] = useState<SessionReportResponse | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  // Phase 6 virtual simulator state (strictly isolated from physical sessions)
  const [simScenarios, setSimScenarios] = useState<SimulatorScenarioInfo[]>([]);
  const [simScenarioId, setSimScenarioId] = useState<SimulatorScenarioId>("healthy_led_path");
  const [simLedOn, setSimLedOn] = useState(false);
  const [simBusy, setSimBusy] = useState(false);

  // Interactive 3D breadboard state & real plotted current samples
  const [breadboardState, setBreadboardState] = useState<BreadboardState>(() =>
    createHealthyStarterState()
  );
  const [chartSamples, setChartSamples] = useState<CurrentSamplePoint[]>([]);

  const serialClientRef = useRef<WebSerialClient | null>(null);
  const seqTrackerRef = useRef<SequenceTracker>(new SequenceTracker());
  const activeSessionRef = useRef<SessionResponse | null>(null);
  const safetySentForSeqRef = useRef<number | null>(null);

  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  const navigate = useCallback((nextView: LabView) => {
    setView(nextView);
    window.location.hash = nextView === "home" ? "#/" : `#/${nextView}`;
  }, []);

  useEffect(() => {
    const onHashChange = () => setView(readViewFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Poll clock every 500ms so stale state triggers strictly after 2000ms without advancing telemetry.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  // Physical sessions enforce strict 2 s live-stream staleness.
  // Simulation sessions emit discrete bursts, so keep the latest burst readable without fake USB-disconnect warnings.
  const isTelemetryStale =
    activeSession?.mode === "physical" &&
    (lastValidAtMs === null || nowMs - lastValidAtMs > STALE_THRESHOLD_MS);

  const refreshSessionArtifacts = useCallback(async (sessionId: string) => {
    try {
      const [sessionData, diagData, runs, rep] = await Promise.all([
        benchmateApi.getSession(sessionId),
        benchmateApi.getDiagnosis(sessionId),
        benchmateApi.listTestRuns(sessionId),
        benchmateApi.getReport(sessionId),
      ]);
      setActiveSession(sessionData);
      setCalibration(sessionData.calibration);
      setDiagnosis(diagData);
      setTestRuns(runs);
      setReport(rep);
    } catch {
      // Preserve last rendered state if background refresh fails.
    }
  }, []);

  const loadBackend = useCallback(async () => {
    setBackendState("loading");
    setBackendError(null);
    try {
      const [healthData, experimentList, scenarioList] = await Promise.all([
        benchmateApi.getHealth(),
        benchmateApi.listExperiments(),
        benchmateApi.listSimulatorScenarios(),
      ]);
      setHealth(healthData);
      setExperiments(experimentList);
      setSimScenarios(scenarioList);
      setBackendState("online");

      const savedId = window.sessionStorage.getItem(LAST_SESSION_KEY);
      if (savedId) {
        try {
          const restored = await benchmateApi.getSession(savedId);
          if (restored.status === "completed") {
            window.sessionStorage.removeItem(LAST_SESSION_KEY);
          } else {
            setActiveSession(restored);
            setCalibration(restored.calibration);
            void refreshSessionArtifacts(restored.id);
          }
        } catch {
          window.sessionStorage.removeItem(LAST_SESSION_KEY);
        }
      }
    } catch (err) {
      setHealth(null);
      setExperiments([]);
      if (err instanceof ApiError && (err.kind === "offline" || err.kind === "timeout")) {
        setBackendState("offline");
        setBackendError(err.message);
      } else {
        setBackendState("error");
        setBackendError(err instanceof Error ? err.message : "Failed to load backend state.");
      }
    }
  }, [refreshSessionArtifacts]);

  useEffect(() => {
    void loadBackend();
  }, [loadBackend]);

  // WebSocket event stream for active session.
  useEffect(() => {
    if (!activeSession || backendState !== "online") {
      setWsState("closed");
      return;
    }
    const ws = new WebSocket(getSessionEventsWsUrl(activeSession.id));
    ws.onopen = () => setWsState("connected");
    ws.onerror = () => setWsState("error");
    ws.onclose = () => setWsState("closed");
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { event?: string; data?: unknown };
        if (msg.event === "calibration" && msg.data) {
          setCalibration(msg.data as CalibrationRecord);
        } else if (
          msg.event === "pending_test" ||
          msg.event === "test_approved" ||
          msg.event === "test_cancelled"
        ) {
          void benchmateApi.listTestRuns(activeSession.id).then(setTestRuns).catch(() => undefined);
        } else if (msg.event === "safety_acknowledged" && msg.data) {
          setActiveSession(msg.data as SessionResponse);
        }
      } catch {
        // Ignore malformed WS messages safely.
      }
    };
    return () => {
      ws.close();
    };
  }, [activeSession?.id, backendState]);

  const handleSerialMessage = useCallback((parsed: ParsedSerialMessage) => {
    if (parsed.kind === "ack") {
      // ACKs are NEVER forwarded as telemetry and NEVER reset the stale timer.
      setSerialStats((s) => ({ ...s, acks: s.acks + 1 }));
      setAckLog((prev) => [
        { ...parsed.ack, at: new Date().toLocaleTimeString() },
        ...prev.slice(0, 14),
      ]);
      return;
    }

    if (parsed.kind === "malformed") {
      setSerialStats((s) => ({ ...s, malformed: s.malformed + 1 }));
      return;
    }

    if (parsed.kind === "unknown") {
      setSerialStats((s) => ({ ...s, unknown: s.unknown + 1 }));
      return;
    }

    const frame = parsed.telemetry;
    const seqResult = seqTrackerRef.current.checkAndAdvance(frame.sequence);
    if (!seqResult.advancing) {
      setSerialStats((s) => ({ ...s, duplicates: s.duplicates + 1 }));
      return;
    }

    setLatestFrame(frame);
    setLastValidAtMs(Date.now());
    setSerialStats((s) => ({ ...s, validFrames: s.validFrames + 1 }));

    const session = activeSessionRef.current;
    if (!session) return;

    void benchmateApi
      .ingestTelemetry(session.id, frame)
      .then((res) => {
        if (!res.accepted) {
          setSerialStats((s) => ({ ...s, duplicates: s.duplicates + 1 }));
          return;
        }
        setLatestIngest(res);
        setDiagnosis(res.diagnosis);
        setChartSamples((prev) => [
          ...prev.slice(-(MAX_CHART_POINTS - 1)),
          {
            sequence: frame.sequence,
            currentMa: res.computed_current_ma,
            senseMv: frame.analog.led_sense_mv,
            ledOutput: frame.gpio.led_output,
            timeLabel: new Date().toLocaleTimeString(),
          },
        ]);

        if (res.safety_action === "SET_LED_OFF" && safetySentForSeqRef.current !== frame.sequence) {
          safetySentForSeqRef.current = frame.sequence;
          void serialClientRef.current
            ?.sendAllowlistedCommand({
              type: "command",
              id: `safety-off-${frame.sequence}`,
              action: "set_led",
              value: false,
            })
            .catch(() => undefined);
          void benchmateApi
            .getSession(session.id)
            .then(setActiveSession)
            .catch(() => undefined);
        }
      })
      .catch((err) => {
        setSerialStats((s) => ({ ...s, backendRejected: s.backendRejected + 1 }));
        setActionError(err instanceof Error ? err.message : "Backend rejected telemetry frame.");
      });
  }, []);

  const handleConnectSerial = useCallback(async () => {
    setActionError(null);
    seqTrackerRef.current.reset();
    safetySentForSeqRef.current = null;
    if (!serialClientRef.current) {
      serialClientRef.current = new WebSerialClient({
        onMessage: handleSerialMessage,
        onStateChange: (state, detail) => {
          setSerialState(state);
          if (detail) setSerialDetail(detail);
        },
      });
    }
    await serialClientRef.current.connect();
  }, [handleSerialMessage]);

  const handleDisconnectSerial = useCallback(async () => {
    await serialClientRef.current?.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      void serialClientRef.current?.disconnect();
    };
  }, []);

  const handleCreateSession = useCallback(
    async (experimentId: string, mode: SessionMode) => {
      if (activeSession && activeSession.status !== "completed" && activeSession.mode !== mode) {
        setActionError(
          `Cannot switch from '${activeSession.mode}' to '${mode}' while a session is active. End the current session first.`
        );
        return;
      }
      setSessionBusy(true);
      setActionError(null);
      try {
        if (mode === "simulation") {
          await serialClientRef.current?.disconnect();
        }
        const created = await benchmateApi.createSession({
          experiment_id: experimentId,
          mode,
          locale,
        });
        seqTrackerRef.current.reset();
        setLatestFrame(null);
        setLatestIngest(null);
        setLastValidAtMs(null);
        setCalibration(null);
        setDiagnosis(null);
        setTestRuns([]);
        setReport(null);
        setChartSamples([]);
        setAckLog([]);
        setSerialStats({
          validFrames: 0,
          acks: 0,
          malformed: 0,
          unknown: 0,
          duplicates: 0,
          backendRejected: 0,
        });
        setInspectOutputOff(false);
        setInspectResistor(false);
        setBreadboardState(createHealthyStarterState());
        setSimScenarioId("healthy_led_path");
        setSimLedOn(false);
        setActiveSession(created);
        window.sessionStorage.setItem(LAST_SESSION_KEY, created.id);
        navigate("workspace");
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Unable to create session.");
      } finally {
        setSessionBusy(false);
      }
    },
    [activeSession, locale, navigate]
  );

  const handleEndSession = useCallback(async () => {
    if (!activeSession) return;
    setSessionBusy(true);
    setActionError(null);
    try {
      await serialClientRef.current?.disconnect();
      await benchmateApi.endSession(activeSession.id);
      window.sessionStorage.removeItem(LAST_SESSION_KEY);
      setActiveSession(null);
      setLatestFrame(null);
      setLatestIngest(null);
      setLastValidAtMs(null);
      setCalibration(null);
      setDiagnosis(null);
      setTestRuns([]);
      setReport(null);
      setChartSamples([]);
      setAckLog([]);
      setSerialStats({
        validFrames: 0,
        acks: 0,
        malformed: 0,
        unknown: 0,
        duplicates: 0,
        backendRejected: 0,
      });
      setInspectOutputOff(false);
      setInspectResistor(false);
      setSimLedOn(false);
      navigate("home");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to end session.");
    } finally {
      setSessionBusy(false);
    }
  }, [activeSession, navigate]);

  const handleRunSimulatorScenario = useCallback(
    async (scenarioId: SimulatorScenarioId, count: number, ledOutput: boolean) => {
      if (!activeSession || activeSession.mode !== "simulation") return;
      setSimScenarioId(scenarioId);
      setSimBusy(true);
      setActionError(null);
      try {
        const res = await benchmateApi.stepSimulator(activeSession.id, {
          scenario_id: scenarioId,
          led_output: ledOutput,
          count,
        });
        setSimLedOn(ledOutput);
        setLatestFrame(res.last_frame);
        setLatestIngest(res.last_ingest);
        setDiagnosis(res.last_ingest.diagnosis);
        setLastValidAtMs(Date.now());
        setSerialStats((s) => ({ ...s, validFrames: s.validFrames + res.emitted_count }));
        const timeLabel = new Date().toLocaleTimeString();
        const startSeq = res.last_frame.sequence - res.emitted_count + 1;
        const points: CurrentSamplePoint[] = Array.from({ length: res.emitted_count }, (_, idx) => ({
          sequence: startSeq + idx,
          currentMa: res.last_ingest.computed_current_ma,
          senseMv: res.last_frame.analog.led_sense_mv,
          ledOutput: res.last_frame.gpio.led_output,
          timeLabel,
        }));
        setChartSamples((prev) => [...prev, ...points].slice(-MAX_CHART_POINTS));
        await refreshSessionArtifacts(activeSession.id);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Simulator step failed.");
      } finally {
        setSimBusy(false);
      }
    },
    [activeSession, refreshSessionArtifacts]
  );

  const handleEmitSimulated = useCallback(
    async (count: number, ledOutput: boolean) => {
      await handleRunSimulatorScenario(simScenarioId, count, ledOutput);
    },
    [handleRunSimulatorScenario, simScenarioId]
  );

  const handleResetSimulator = useCallback(
    async (clearCalibration: boolean) => {
      if (!activeSession || activeSession.mode !== "simulation") return;
      setSimBusy(true);
      setActionError(null);
      try {
        const updated = await benchmateApi.resetSimulator(activeSession.id, {
          scenario_id: simScenarioId,
          clear_calibration: clearCalibration,
        });
        setActiveSession(updated);
        setCalibration(updated.calibration);
        setSimLedOn(false);
        if (clearCalibration) {
          setChartSamples([]);
          setBreadboardState(createHealthyStarterState());
        }
        await refreshSessionArtifacts(activeSession.id);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Simulator reset failed.");
      } finally {
        setSimBusy(false);
      }
    },
    [activeSession, refreshSessionArtifacts, simScenarioId]
  );

  const handleLookupSession = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = lookupId.trim();
      if (!trimmed) {
        setActionError("Enter a session UUID to look up.");
        return;
      }
      setLookupBusy(true);
      setActionError(null);
      try {
        const found = await benchmateApi.getSession(trimmed);
        setActiveSession(found);
        setCalibration(found.calibration);
        window.sessionStorage.setItem(LAST_SESSION_KEY, found.id);
        await refreshSessionArtifacts(found.id);
        navigate("workspace");
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Session lookup failed.");
      } finally {
        setLookupBusy(false);
      }
    },
    [lookupId, navigate, refreshSessionArtifacts]
  );

  const handleCalibrate = useCallback(async () => {
    if (!activeSession) return;
    setCalBusy(true);
    setActionError(null);
    try {
      const record = await benchmateApi.calibrateSession(activeSession.id, tolerancePct, 20);
      setCalibration(record);
      await refreshSessionArtifacts(activeSession.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Calibration failed.");
    } finally {
      setCalBusy(false);
    }
  }, [activeSession, tolerancePct, refreshSessionArtifacts]);

  const handleProposeTest = useCallback(
    async (testCode: AllowedTestCode, reason: string) => {
      if (!activeSession) return;
      setTestBusy(true);
      setActionError(null);
      try {
        await benchmateApi.proposeTest(activeSession.id, {
          test_code: testCode,
          reason,
          requested_by: "learner",
        });
        const runs = await benchmateApi.listTestRuns(activeSession.id);
        setTestRuns(runs);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Unable to propose test.");
      } finally {
        setTestBusy(false);
      }
    },
    [activeSession]
  );

  const handleApproveAndSendTest = useCallback(
    async (testRun: TestRunResponse) => {
      if (!activeSession) return;
      setTestBusy(true);
      setActionError(null);
      try {
        const approved = await benchmateApi.approveTest(activeSession.id, testRun.id);
        if (approved.command) {
          if (activeSession.mode === "simulation") {
            if (approved.command.action === "set_led") {
              await handleEmitSimulated(3, Boolean(approved.command.value));
            } else {
              await handleEmitSimulated(1, simLedOn);
            }
          } else if (serialState !== "connected") {
            setActionError(
              "Test approved in log, but ESP32 serial is not connected so no command was transmitted."
            );
          } else {
            await serialClientRef.current?.sendAllowlistedCommand(approved.command);
          }
        }
        const runs = await benchmateApi.listTestRuns(activeSession.id);
        setTestRuns(runs);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Approval failed.");
      } finally {
        setTestBusy(false);
      }
    },
    [activeSession, handleEmitSimulated, serialState, simLedOn]
  );

  const handleCancelTest = useCallback(
    async (testId: string) => {
      if (!activeSession) return;
      setTestBusy(true);
      setActionError(null);
      try {
        await benchmateApi.cancelTest(activeSession.id, testId);
        const runs = await benchmateApi.listTestRuns(activeSession.id);
        setTestRuns(runs);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Cancel failed.");
      } finally {
        setTestBusy(false);
      }
    },
    [activeSession]
  );

  const handleAcknowledgeSafety = useCallback(async () => {
    if (!activeSession) return;
    setSafetyBusy(true);
    setActionError(null);
    try {
      const updated = await benchmateApi.acknowledgeSafety(activeSession.id, {
        inspected_output_off: inspectOutputOff,
        confirmed_470_ohm_present: inspectResistor,
      });
      setActiveSession(updated);
      setInspectOutputOff(false);
      setInspectResistor(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Safety acknowledgement failed.");
    } finally {
      setSafetyBusy(false);
    }
  }, [activeSession, inspectOutputOff, inspectResistor]);

  const handleVerifyChallenge = useCallback(async () => {
    if (!activeSession) return;
    setVerifyBusy(true);
    setActionError(null);
    try {
      await refreshSessionArtifacts(activeSession.id);
    } finally {
      setVerifyBusy(false);
    }
  }, [activeSession, refreshSessionArtifacts]);

  const loadReport = useCallback(async () => {
    if (!activeSession) return;
    setReportBusy(true);
    setActionError(null);
    try {
      setReport(await benchmateApi.getReport(activeSession.id));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to load report.");
    } finally {
      setReportBusy(false);
    }
  }, [activeSession]);

  useEffect(() => {
    if (view === "report" && activeSession && backendState === "online") {
      void loadReport();
    }
  }, [view, activeSession?.id, backendState, loadReport]);

  const activeExperiment =
    experiments.find((exp) => exp.id === activeSession?.experiment_id) ?? experiments[0] ?? null;

  const effectiveSerialLabel =
    serialState === "connected" && isTelemetryStale ? "stale" : serialState;
  const ageMs = lastValidAtMs === null ? null : Math.max(0, nowMs - lastValidAtMs);
  const onSampleCount = latestIngest?.on_sample_count ?? activeSession?.on_sample_count ?? 0;
  const calRequired =
    latestIngest?.calibration_required_samples ??
    activeSession?.calibration_required_samples ??
    20;
  const pendingTests = testRuns.filter((run) => run.status === "pending");
  const overLimitActive = Boolean(activeSession?.safety_latch?.over_limit_active);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to lab content
      </a>

      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark" aria-hidden="true">
            BM
          </span>
          <div>
            <div className="brand-title">BenchMate AI</div>
            <div className="brand-subtitle">Build it. Break it. Understand it.</div>
          </div>
        </div>

        <div className="status-cluster">
          <ModeBadge mode={activeSession?.mode ?? null} />
          {activeSession && (
            <button
              type="button"
              className="btn btn-primary btn-sm no-print"
              onClick={() => {
                navigate("workspace");
                window.setTimeout(() => {
                  const el = document.getElementById("ai-tutor-panel");
                  el?.scrollIntoView({ behavior: "smooth", block: "start" });
                  document.getElementById("tutor-input")?.focus();
                }, 60);
              }}
            >
              Ask AI Tutor
            </button>
          )}
          {activeSession && (
            <button
              type="button"
              className="btn btn-secondary btn-sm no-print"
              disabled={sessionBusy}
              onClick={() => void handleEndSession()}
            >
              End Session
            </button>
          )}
          <span className={`serial-pill serial-${effectiveSerialLabel}`}>
            {activeSession?.mode === "simulation"
              ? "SIM: VIRTUAL"
              : `USB: ${effectiveSerialLabel.toUpperCase()}`}
          </span>
          <span
            className={`backend-pill backend-${backendState}`}
            title={`API base: ${API_BASE_URL}`}
          >
            {backendState === "loading" && "API: Checking…"}
            {backendState === "online" && `API: Online · WS ${wsState}`}
            {backendState === "offline" && "API: Offline"}
            {backendState === "error" && "API: Error"}
          </span>
        </div>
      </header>

      {activeSession?.mode === "simulation" && (
        <div className="sim-global-banner" role="status">
          <strong>SIMULATION MODE:</strong> Virtual deterministic readings only (
          <code>sim-benchmate-virtual-01</code>). No physical ESP32 is connected. End this session
          to switch to a real board.
        </div>
      )}

      <nav className="nav-tabs no-print" aria-label="Primary lab navigation">
        {VIEW_LABELS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-tab ${view === item.id ? "active" : ""}`}
            aria-current={view === item.id ? "page" : undefined}
            onClick={() => navigate(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main id="main-content" className="main-content">
        {backendState === "offline" && (
          <section className="alert-panel alert-error" role="alert">
            <div>
              <h2>Backend Offline</h2>
              <p>{backendError}</p>
            </div>
            <button type="button" className="btn btn-secondary" onClick={() => void loadBackend()}>
              Retry Connection
            </button>
          </section>
        )}

        {backendState === "error" && (
          <section className="alert-panel alert-error" role="alert">
            <div>
              <h2>Backend Error</h2>
              <p>{backendError}</p>
            </div>
            <button type="button" className="btn btn-secondary" onClick={() => void loadBackend()}>
              Retry
            </button>
          </section>
        )}

        {actionError && (
          <section className="alert-panel alert-warning" role="alert">
            <p>{actionError}</p>
            <button type="button" className="btn btn-secondary" onClick={() => setActionError(null)}>
              Dismiss
            </button>
          </section>
        )}

        {overLimitActive && (
          <section className="alert-panel alert-error" role="alert">
            <div className="safety-lock-body">
              <h2>CRITICAL SAFETY LOCKOUT — Over-Limit Current Detected</h2>
              <p>{activeSession?.safety_latch?.reason}</p>
              <p className="muted small">
                Keep LED output OFF before inspecting the breadboard. Do not bypass the 470 Ω
                current-limiting resistor.
              </p>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={inspectOutputOff}
                  onChange={(e) => setInspectOutputOff(e.target.checked)}
                />
                I confirmed LED output is OFF and inspected the wiring for shorts.
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={inspectResistor}
                  onChange={(e) => setInspectResistor(e.target.checked)}
                />
                I confirmed the mandatory 470 Ω current-limiting resistor is installed in series.
              </label>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!inspectOutputOff || !inspectResistor || safetyBusy}
                onClick={() => void handleAcknowledgeSafety()}
              >
                {safetyBusy ? "Saving…" : "Acknowledge Inspection & Unlock Retest"}
              </button>
            </div>
          </section>
        )}

        {view === "home" && (
          <div className="stack">
            <section className="panel intro-panel">
              <div>
                <div className="eyebrow">TRACK: LEARN A NEW SKILL</div>
                <h1>Physical ESP32 Electronics Laboratory</h1>
                <p>
                  Connect your ESP32-WROOM-32 (or start the 1-click Virtual Simulator to try it
                  without hardware), follow the 5 guided steps, ask questions in Telugu or English,
                  and verify your repair.
                </p>
                <ol className="safety-list small muted">
                  <li>Pick <strong>Open Virtual Simulator</strong> (no hardware needed) or <strong>Start Physical Lab</strong> (with ESP32).</li>
                  <li>Follow the 5-step guide at the top of <strong>Lab Workbench</strong> — it highlights what to click next.</li>
                  <li>Ask the Tutor in any of 11 Indian languages (or English) and open the <strong>Report</strong> tab for your proof.</li>
                </ol>
              </div>
              <div className="meta-box">
                <div>
                  <span className="meta-label">Backend Database</span>
                  <span className="meta-value">{health?.database ? health.database.toUpperCase() : "Unknown"}</span>
                </div>
                <div>
                  <span className="meta-label">Sarvam API (Backend)</span>
                  <span className="meta-value">
                    {health ? (health.sarvam_key_configured ? "Configured" : "Not configured") : "—"}
                  </span>
                </div>
                <div>
                  <span className="meta-label">Simulator Adapter</span>
                  <span className="meta-value">3 deterministic scenarios</span>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <h2>Available Experiments</h2>
                <div className="locale-control">
                  <label htmlFor="locale-select">Session Language</label>
                  <select
                    id="locale-select"
                    value={locale}
                    onChange={(event) => setLocale(event.target.value as SessionLocale)}
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.englishName} — {lang.nativeName} ({lang.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {backendState === "loading" && (
                <div className="state-box">
                  Loading experiments from {API_BASE_URL}… (First visit after idle can take 30–50 s
                  while the free server wakes up.)
                </div>
              )}

              {backendState === "online" && experiments.length === 0 && (
                <div className="state-box">No experiments found in the backend database.</div>
              )}

              {backendState === "online" &&
                experiments.map((experiment) => (
                  <article key={experiment.id} className="experiment-card">
                    <div className="experiment-card-main">
                      <div className="eyebrow">
                        {experiment.code} · v{experiment.version}
                      </div>
                      <h3>{experiment.definition.title}</h3>
                      <p>{experiment.definition.summary}</p>
                      <dl className="spec-strip">
                        <div>
                          <dt>Board Profile</dt>
                          <dd className="nowrap">{experiment.definition.default_board_profile}</dd>
                        </div>
                        <div>
                          <dt>Series Limiter</dt>
                          <dd className="tabular">{experiment.definition.series_limiter_ohms} Ω</dd>
                        </div>
                        <div>
                          <dt>Low-Side Shunt</dt>
                          <dd className="tabular">{experiment.definition.shunt_ohms} Ω</dd>
                        </div>
                        <div>
                          <dt>Serial Baud</dt>
                          <dd className="tabular">{experiment.definition.serial_baud}</dd>
                        </div>
                      </dl>
                    </div>
                    <div className="experiment-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          sessionBusy ||
                          (activeSession !== null && activeSession.mode === "simulation")
                        }
                        onClick={() => void handleCreateSession(experiment.id, "physical")}
                      >
                        {sessionBusy ? "Creating…" : "Start Physical Lab"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={
                          sessionBusy ||
                          (activeSession !== null && activeSession.mode === "physical")
                        }
                        onClick={() => void handleCreateSession(experiment.id, "simulation")}
                      >
                        Open Virtual Simulator
                      </button>
                      {activeSession && (
                        <span className="muted small">
                          Active <code>{activeSession.mode}</code> session locked. End it above
                          before switching modes.
                        </span>
                      )}
                    </div>
                  </article>
                ))}
            </section>

            <section className="grid-2">
              <div className="panel">
                <h2>Resume Existing Session</h2>
                <form className="lookup-form" onSubmit={(event) => void handleLookupSession(event)}>
                  <label htmlFor="session-lookup-input" className="sr-only">
                    Session UUID
                  </label>
                  <input
                    id="session-lookup-input"
                    type="text"
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    value={lookupId}
                    onChange={(event) => setLookupId(event.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-secondary"
                    disabled={lookupBusy || backendState !== "online"}
                  >
                    {lookupBusy ? "Loading…" : "Load Session"}
                  </button>
                </form>
              </div>

              <div className="panel">
                <h2>Hardware Safety Baseline</h2>
                <ul className="safety-list">
                  <li>3.3 V logic only — never connect 5 V to any ESP32 GPIO or ADC pin.</li>
                  <li>Keep the mandatory 470 Ω current-limiting resistor installed in series.</li>
                  <li>Turn LED output OFF before changing breadboard wiring.</li>
                  <li>SARVAM_API_KEY stays backend-only; raw voice recordings are not persisted.</li>
                </ul>
              </div>
            </section>
          </div>
        )}

        {view === "device" && (
          <div className="stack">
            {activeSession?.mode === "simulation" && (
              <section className="alert-panel alert-warning" role="status">
                <div>
                  <h2>Virtual Simulator Active — No Physical ESP32 Connected</h2>
                  <p>
                    Physical USB serial connection is locked while a <code>simulation</code> session
                    is open. End the current session to connect a real ESP32-WROOM-32.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleEndSession()}
                >
                  End Simulation Session
                </button>
              </section>
            )}

            {serialState === "unsupported" && (
              <section className="alert-panel alert-warning" role="alert">
                <p>
                  Web Serial API is unavailable in this browser. Open BenchMate in desktop{" "}
                  <strong>Google Chrome</strong> or <strong>Microsoft Edge</strong> to connect an
                  ESP32 over USB.
                </p>
              </section>
            )}

            <section className="panel">
              <div className="panel-header">
                <h2>ESP32 Web Serial Connection</h2>
                <div className="button-row">
                  {serialState !== "connected" && serialState !== "requesting" ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={
                        serialState === "unsupported" || activeSession?.mode === "simulation"
                      }
                      onClick={() => void handleConnectSerial()}
                    >
                      Connect ESP32 ({ESP32_BAUD_RATE})
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void handleDisconnectSerial()}
                      >
                        Disconnect
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleConnectSerial()}
                      >
                        Reconnect
                      </button>
                    </>
                  )}
                </div>
              </div>

              <p className="muted">
                Port state: <code>{effectiveSerialLabel}</code>{" "}
                {serialDetail && <span>— {serialDetail}</span>}
              </p>

              <dl className="spec-strip wide">
                <div>
                  <dt>Device ID</dt>
                  <dd>{latestFrame?.device_id ?? activeSession?.device_id ?? "—"}</dd>
                </div>
                <div>
                  <dt>Firmware</dt>
                  <dd>{latestFrame?.firmware_version ?? "—"}</dd>
                </div>
                <div>
                  <dt>Board Profile</dt>
                  <dd>{latestFrame?.board_profile ?? "—"}</dd>
                </div>
                <div>
                  <dt>Last Telemetry Age</dt>
                  <dd className="tabular">
                    {ageMs === null
                      ? "— (no frames)"
                      : `${(ageMs / 1000).toFixed(1)} s ${isTelemetryStale ? "(STALE)" : ""}`}
                  </dd>
                </div>
              </dl>

              <div className="stats-row tabular">
                <span>Valid frames: <strong>{serialStats.validFrames}</strong></span>
                <span>ACKs (non-sensor): <strong>{serialStats.acks}</strong></span>
                <span>Duplicates/OoO: <strong>{serialStats.duplicates}</strong></span>
                <span>Malformed: <strong>{serialStats.malformed}</strong></span>
                <span>Unknown type: <strong>{serialStats.unknown}</strong></span>
                <span>Backend rejected: <strong>{serialStats.backendRejected}</strong></span>
              </div>
            </section>

            <section className="panel">
              <h2>Firmware Status Messages (ACKs)</h2>
              <p className="muted small">
                Short replies from the ESP32 confirming boot or a command (never counted as sensor
                readings).
              </p>
              {ackLog.length === 0 ? (
                <div className="state-box">No ACK messages received yet.</div>
              ) : (
                <ul className="ack-list">
                  {ackLog.map((item, idx) => (
                    <li key={`${item.id}-${item.at}-${idx}`}>
                      <code>{item.at}</code> · <strong>{item.id}</strong> ·{" "}
                      {item.ok ? "OK" : "ERR"}: {item.message}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {view === "workspace" && (
          <div className="stack">
            {!activeSession ? (
              <section className="panel">
                <h2>Experiment Workspace</h2>
                <div className="state-box">
                  <p>No active session selected yet.</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => navigate("home")}
                  >
                    Go to Lab Home
                  </button>
                </div>
              </section>
            ) : (
              <>
                <GuidedStepper
                  mode={activeSession.mode}
                  hasLiveData={latestFrame !== null || (report?.sample_count ?? 0) > 0}
                  onSampleCount={onSampleCount}
                  calRequired={calRequired}
                  calibration={calibration}
                  diagnosis={diagnosis}
                  sawLowCurrent={Boolean(
                    report?.diagnostic_history.some((ev) => ev.rule_code === "LED_NO_CURRENT")
                  )}
                  onOpenReport={() => navigate("report")}
                />

                <section className="panel safety-banner-subtle">
                  <strong>Wiring safety rule:</strong> Always turn LED output OFF before adding,
                  removing, or moving any jumper or LED on the breadboard. Keep the mandatory 470 Ω
                  resistor in series.
                </section>

                {/* Full-width 3D Interactive Tinkercad-style Breadboard */}
                <InteractiveBreadboard
                  mode={activeSession.mode}
                  ledEnergized={
                    activeSession.mode === "simulation"
                      ? simLedOn
                      : !isTelemetryStale && Boolean(latestFrame?.gpio.led_output)
                  }
                  measuredCurrentMa={
                    isTelemetryStale ? null : (latestIngest?.computed_current_ma ?? null)
                  }
                  state={breadboardState}
                  onChange={setBreadboardState}
                  busy={simBusy}
                  onMeasureCircuit={
                    activeSession.mode === "simulation"
                      ? (scenario, count, ledOn) => {
                          const sawFault = report?.diagnostic_history.some(
                            (ev) => ev.rule_code === "LED_NO_CURRENT"
                          );
                          const mapped: SimulatorScenarioId =
                            scenario === "healthy_led_path" && sawFault
                              ? "restored_led_path"
                              : scenario;
                          void handleRunSimulatorScenario(mapped, count, ledOn);
                        }
                      : undefined
                  }
                />

                {/* Full-width Clear Measured Current Chart */}
                <CurrentChart
                  samples={chartSamples}
                  calibration={calibration}
                  mode={activeSession.mode}
                  isStale={isTelemetryStale}
                />

                {/* Balanced 2-column Instrument & Tutor Deck */}
                <div className="workbench-deck">
                  <div className="stack">
                    <section className="panel">
                      <div className="panel-header">
                        <h2>Live Measurements</h2>
                        <div className="button-row">
                          {activeSession.mode === "simulation" ? (
                            <span className="badge badge-simulation">
                              <span className="badge-dot" aria-hidden="true" />
                              SIMULATION
                            </span>
                          ) : serialState !== "connected" ? (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={serialState === "unsupported"}
                              onClick={() => void handleConnectSerial()}
                            >
                              Connect ESP32
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => void handleDisconnectSerial()}
                            >
                              Disconnect
                            </button>
                          )}
                        </div>
                      </div>

                      {activeSession.mode === "physical" && isTelemetryStale && latestFrame !== null && (
                        <div className="stale-warning" role="status">
                          Telemetry is stale (&gt; 2 s without a valid advancing frame). Cached
                          values are hidden from live status.
                        </div>
                      )}

                      <div className="readout-grid">
                        <div className="readout-cell">
                          <span className="readout-label">LED Output</span>
                          <span className="readout-value tabular">
                            {!isTelemetryStale && latestFrame
                              ? latestFrame.gpio.led_output
                                ? "ON"
                                : "OFF"
                              : "—"}
                          </span>
                        </div>
                        <div className="readout-cell">
                          <span className="readout-label">Shunt Voltage</span>
                          <span className="readout-value tabular">
                            {!isTelemetryStale && latestFrame
                              ? `${latestFrame.analog.led_sense_mv.toFixed(0)} mV`
                              : "— mV"}
                          </span>
                        </div>
                        <div className="readout-cell">
                          <span className="readout-label">Current (Backend)</span>
                          <span className="readout-value tabular">
                            {!isTelemetryStale
                              ? formatCurrent(latestIngest?.computed_current_ma)
                              : "— mA"}
                          </span>
                        </div>
                        <div className="readout-cell">
                          <span className="readout-label">Button / Pot ADC</span>
                          <span className="readout-value tabular">
                            {!isTelemetryStale && latestFrame
                              ? `${latestFrame.gpio.button_pressed ? "PRESSED" : "RELEASED"} / ${latestFrame.analog.pot_raw}`
                              : "— / —"}
                          </span>
                        </div>
                      </div>

                      <p className="muted small tabular">
                        Device: <code>{latestFrame?.device_id ?? "—"}</code> · FW:{" "}
                        <code>{latestFrame?.firmware_version ?? "—"}</code> · Seq:{" "}
                        <code>{latestFrame?.sequence ?? "—"}</code>
                      </p>
                    </section>

                    <DiagnosisCard diagnosis={diagnosis} isStale={isTelemetryStale} />

                    <section className="panel">
                      <h2>Calibration Baseline</h2>
                      <p className="muted small">
                        Collect at least {calRequired} stable healthy LED-ON samples, then save the
                        median baseline.
                      </p>
                      <div className="progress-track" aria-label="Calibration sample progress">
                        <div
                          className="progress-fill"
                          style={{
                            width: `${Math.min(100, (onSampleCount / calRequired) * 100)}%`,
                          }}
                        />
                      </div>
                      <div className="locale-control">
                        <label htmlFor="tolerance-select">Band Tolerance</label>
                        <select
                          id="tolerance-select"
                          value={String(tolerancePct)}
                          onChange={(event) => setTolerancePct(Number(event.target.value))}
                        >
                          <option value="0.25">±25%</option>
                          <option value="0.35">±35% (default)</option>
                          <option value="0.5">±50%</option>
                        </select>
                      </div>
                      <p className="small tabular mt-sm">
                        {onSampleCount >= calRequired ? (
                          <>ON samples recorded: <strong>{onSampleCount}</strong> (min {calRequired} met)</>
                        ) : (
                          <>ON samples recorded: <strong>{onSampleCount}</strong> / {calRequired}</>
                        )}
                      </p>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={calBusy || onSampleCount < calRequired}
                        onClick={() => void handleCalibrate()}
                      >
                        {calBusy ? "Calibrating…" : "Calibrate Healthy Baseline"}
                      </button>
                      {calibration && (
                        <dl className="pin-list">
                          <div>
                            <dt>Median Healthy</dt>
                            <dd className="tabular">{calibration.healthy_current_ma.toFixed(2)} mA</dd>
                          </div>
                          <div>
                            <dt>Expected Band</dt>
                            <dd className="tabular">
                              {calibration.band_low_ma.toFixed(2)}–{calibration.band_high_ma.toFixed(2)} mA
                            </dd>
                          </div>
                          <div>
                            <dt>Samples Used</dt>
                            <dd className="tabular">{calibration.sample_count}</dd>
                          </div>
                        </dl>
                      )}
                    </section>

                    {activeSession.mode === "simulation" && (
                      <SimulatorPanel
                        scenarios={simScenarios}
                        activeScenario={simScenarioId}
                        virtualLedOn={simLedOn}
                        busy={simBusy}
                        onSelectScenario={setSimScenarioId}
                        onRunScenario={(id, count, ledOn) =>
                          void handleRunSimulatorScenario(id, count, ledOn)
                        }
                        onEmit={(count, ledOn) => void handleEmitSimulated(count, ledOn)}
                        onReset={(clearCal) => void handleResetSimulator(clearCal)}
                      />
                    )}

                    <section className="panel">
                      <div className="panel-header">
                        <h2>Propose &amp; Confirm Actions</h2>
                        <span className="pill-neutral">Learner click required</span>
                      </div>
                      <div className="button-row">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={testBusy || overLimitActive}
                          onClick={() =>
                            void handleProposeTest(
                              "SET_LED_ON",
                              "Enable LED test output (10 s firmware auto-off) to measure shunt current."
                            )
                          }
                        >
                          Run LED Test (Propose ON)
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={testBusy}
                          onClick={() =>
                            void handleProposeTest(
                              "SET_LED_OFF",
                              "Turn LED test output OFF safely before wiring inspection."
                            )
                          }
                        >
                          Turn LED OFF
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={testBusy}
                          onClick={() =>
                            void handleProposeTest(
                              "CHECK_LED_POLARITY",
                              "With LED output OFF, verify long leg (anode) faces the 470 Ω resistor."
                            )
                          }
                        >
                          Check Polarity
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={testBusy}
                          onClick={() =>
                            void handleProposeTest(
                              "CHECK_JUMPER",
                              "With LED output OFF, check jumper continuity between GPIO18, 470 Ω, LED, 100 Ω shunt, and GND."
                            )
                          }
                        >
                          Check Jumper
                        </button>
                      </div>

                      {pendingTests.length === 0 ? (
                        <div className="state-box mt-sm">No pending learner-confirmation actions.</div>
                      ) : (
                        <div className="stack-sm mt-sm">
                          {pendingTests.map((run) => (
                            <article key={run.id} className="pending-card">
                              <div>
                                <div className="eyebrow">PENDING CONFIRMATION · {run.test_code}</div>
                                <p>{run.reason}</p>
                                <p className="muted small">
                                  {run.test_code === "SET_LED_ON" &&
                                    'Allow-listed command: {"type":"command","action":"set_led","value":true}'}
                                  {run.test_code === "SET_LED_OFF" &&
                                    'Allow-listed command: {"type":"command","action":"set_led","value":false}'}
                                  {run.test_code === "REPEAT_CURRENT_SAMPLE" &&
                                    'Allow-listed command: {"type":"command","action":"ping"}'}
                                  {(run.test_code === "CHECK_LED_POLARITY" ||
                                    run.test_code === "CHECK_JUMPER") &&
                                    "Manual learner inspection only — no GPIO command will be sent."}
                                </p>
                              </div>
                              <div className="button-row">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  disabled={testBusy}
                                  onClick={() => void handleApproveAndSendTest(run)}
                                >
                                  Confirm
                                  {run.test_code.startsWith("SET_LED") ||
                                  run.test_code === "REPEAT_CURRENT_SAMPLE"
                                    ? " & Send"
                                    : " Inspection"}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={testBusy}
                                  onClick={() => void handleCancelTest(run.id)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Right column: Sarvam Tutor */}
                  <TutorPanel
                    sessionId={activeSession.id}
                    defaultLocale={activeSession.locale}
                    onPendingTestCreated={() => {
                      void benchmateApi
                        .listTestRuns(activeSession.id)
                        .then(setTestRuns)
                        .catch(() => undefined);
                    }}
                  />
                </div>

                {/* Collapsible 2D classic schematic reference */}
                <details className="panel schematic-details">
                  <summary>Classic 2D Circuit Schematic &amp; Pin Table (Click to expand)</summary>
                  <CircuitSchematic
                    ledOutput={isTelemetryStale ? null : (latestFrame?.gpio.led_output ?? null)}
                    shuntOhms={activeExperiment?.definition.shunt_ohms ?? 100}
                    limiterOhms={activeExperiment?.definition.series_limiter_ohms ?? 470}
                    ledPin={activeExperiment?.definition.pins.led_output ?? "GPIO18"}
                    sensePin={activeExperiment?.definition.pins.current_sense_adc ?? "GPIO34"}
                  />
                  {activeExperiment && (
                    <dl className="pin-list">
                      {Object.entries(activeExperiment.definition.pins).map(([role, pin]) => (
                        <div key={role}>
                          <dt>{role.replaceAll("_", " ")}</dt>
                          <dd>{pin}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </details>

                {/* Bottom strip: Diagnostic event timeline */}
                <section className="panel">
                  <div className="panel-header">
                    <h2>Diagnostic Event Timeline</h2>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void loadReport()}
                    >
                      Refresh Timeline
                    </button>
                  </div>
                  {!report || report.diagnostic_history.length === 0 ? (
                    <div className="state-box">No diagnostic rule transitions recorded yet.</div>
                  ) : (
                    <div className="timeline-strip">
                      {report.diagnostic_history.slice(0, 8).map((ev, idx) => (
                        <div key={`${ev.created_at}-${idx}`} className="timeline-item">
                          <span className={`diag-pill diag-${ev.severity}`}>{ev.rule_code}</span>
                          <span className="tabular small">
                            {typeof ev.evidence.median_current_ma === "number"
                              ? `${ev.evidence.median_current_ma.toFixed(2)} mA`
                              : "—"}
                          </span>
                          <span className="muted small">
                            {new Date(ev.created_at).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {view === "challenge" && (
          <ChallengeView
            session={activeSession}
            calibration={calibration}
            diagnosis={diagnosis}
            isStale={isTelemetryStale}
            verifyBusy={verifyBusy}
            onVerify={() => void handleVerifyChallenge()}
            onGoHome={() => navigate("home")}
            onGoWorkspace={() => navigate("workspace")}
          />
        )}

        {view === "report" && (
          <ReportView
            session={activeSession}
            report={report}
            busy={reportBusy}
            onRefresh={() => void loadReport()}
            onGoHome={() => navigate("home")}
          />
        )}
      </main>
    </div>
  );
}
