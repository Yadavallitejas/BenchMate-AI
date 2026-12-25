import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, ApiError, benchmateApi, getSessionEventsWsUrl } from "./api/client";
import type {
  AckV1,
  AllowedTestCode,
  CalibrationRecord,
  DiagnosticResult,
  ExperimentSummary,
  HealthResponse,
  SessionLocale,
  SessionReportResponse,
  SessionResponse,
  TelemetryIngestResponse,
  TelemetryV1,
  TestRunResponse,
} from "./api/types";
import { ModeBadge } from "./components/ModeBadge";
import { TutorPanel } from "./components/TutorPanel";
import { SequenceTracker, type ParsedSerialMessage } from "./serial/parser";
import {
  ESP32_BAUD_RATE,
  WebSerialClient,
  isWebSerialSupported,
  type SerialConnectionState,
} from "./serial/webSerial";

type LabView = "home" | "device" | "workspace" | "report";
type BackendState = "loading" | "online" | "offline" | "error";

const VIEW_LABELS: Array<{ id: LabView; label: string }> = [
  { id: "home", label: "Lab Home" },
  { id: "device", label: "Device Connection" },
  { id: "workspace", label: "Experiment Workspace" },
  { id: "report", label: "Report" },
];

const LAST_SESSION_KEY = "benchmate_last_session_id";
const STALE_THRESHOLD_MS = 2000;

function readViewFromHash(): LabView {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "device" || hash === "workspace" || hash === "report") {
    return hash;
  }
  return "home";
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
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

  // Phase 3 calibration, diagnostics, safety & pending tests
  const [calibration, setCalibration] = useState<CalibrationRecord | null>(null);
  const [diagnosis, setDiagnosis] = useState<DiagnosticResult | null>(null);
  const [testRuns, setTestRuns] = useState<TestRunResponse[]>([]);
  const [calBusy, setCalBusy] = useState(false);
  const [tolerancePct, setTolerancePct] = useState<number>(0.35);
  const [testBusy, setTestBusy] = useState(false);
  const [inspectOutputOff, setInspectOutputOff] = useState(false);
  const [inspectResistor, setInspectResistor] = useState(false);
  const [safetyBusy, setSafetyBusy] = useState(false);
  const [report, setReport] = useState<SessionReportResponse | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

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

  // Poll clock every 500ms to mark telemetry stale strictly after 2000ms without advancing frames.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const isTelemetryStale =
    lastValidAtMs === null || nowMs - lastValidAtMs > STALE_THRESHOLD_MS;

  const refreshSessionArtifacts = useCallback(async (sessionId: string) => {
    try {
      const [sessionData, diagData, runs] = await Promise.all([
        benchmateApi.getSession(sessionId),
        benchmateApi.getDiagnosis(sessionId),
        benchmateApi.listTestRuns(sessionId),
      ]);
      setActiveSession(sessionData);
      setCalibration(sessionData.calibration);
      setDiagnosis(diagData);
      setTestRuns(runs);
    } catch {
      // Keep existing UI state visible if background refresh fails.
    }
  }, []);

  const loadBackend = useCallback(async () => {
    setBackendState("loading");
    setBackendError(null);
    try {
      const [healthData, experimentList] = await Promise.all([
        benchmateApi.getHealth(),
        benchmateApi.listExperiments(),
      ]);
      setHealth(healthData);
      setExperiments(experimentList);
      setBackendState("online");

      const savedId = window.sessionStorage.getItem(LAST_SESSION_KEY);
      if (savedId) {
        try {
          const restored = await benchmateApi.getSession(savedId);
          setActiveSession(restored);
          setCalibration(restored.calibration);
          void refreshSessionArtifacts(restored.id);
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
        } else if (msg.event === "pending_test" || msg.event === "test_approved" || msg.event === "test_cancelled") {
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

    // Validated type=telemetry frame.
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

  const handleCreatePhysicalSession = useCallback(
    async (experimentId: string) => {
      setSessionBusy(true);
      setActionError(null);
      try {
        const created = await benchmateApi.createSession({
          experiment_id: experimentId,
          mode: "physical",
          locale,
        });
        seqTrackerRef.current.reset();
        setLatestFrame(null);
        setLatestIngest(null);
        setLastValidAtMs(null);
        setCalibration(null);
        setDiagnosis(null);
        setTestRuns([]);
        setActiveSession(created);
        window.sessionStorage.setItem(LAST_SESSION_KEY, created.id);
        navigate("workspace");
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Unable to create session.");
      } finally {
        setSessionBusy(false);
      }
    },
    [locale, navigate]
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
          if (serialState !== "connected") {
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
    [activeSession, serialState]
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
  }, [view, activeSession, backendState, loadReport]);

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
          <span className={`serial-pill serial-${effectiveSerialLabel}`}>
            USB: {effectiveSerialLabel.toUpperCase()}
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

      <nav className="nav-tabs" aria-label="Primary lab navigation">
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

      <main className="main-content">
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
                <h1>Physical ESP32 Electronics Laboratory</h1>
                <p>
                  Connect your ESP32-WROOM-32 over USB serial, calibrate a healthy LED current
                  baseline from 20+ stable samples, observe deterministic diagnostics, and approve
                  every test command explicitly.
                </p>
              </div>
              <div className="meta-box">
                <div>
                  <span className="meta-label">Phase</span>
                  <span className="meta-value">{health?.phase ?? "phase-2-3"}</span>
                </div>
                <div>
                  <span className="meta-label">Mode Policy</span>
                  <span className="meta-value">Physical-only (simulator hidden)</span>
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
                    <option value="en-IN">English (en-IN)</option>
                    <option value="te-IN">Telugu (te-IN)</option>
                  </select>
                </div>
              </div>

              {backendState === "loading" && (
                <div className="state-box">Loading experiments from {API_BASE_URL}…</div>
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
                          <dd>{experiment.definition.default_board_profile}</dd>
                        </div>
                        <div>
                          <dt>Limiter</dt>
                          <dd>{experiment.definition.series_limiter_ohms} Ω (mandatory)</dd>
                        </div>
                        <div>
                          <dt>Shunt</dt>
                          <dd>{experiment.definition.shunt_ohms} Ω</dd>
                        </div>
                        <div>
                          <dt>Baud</dt>
                          <dd>{experiment.definition.serial_baud}</dd>
                        </div>
                      </dl>
                    </div>
                    <div className="experiment-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={sessionBusy}
                        onClick={() => void handleCreatePhysicalSession(experiment.id)}
                      >
                        {sessionBusy ? "Creating…" : "Start Physical Lab"}
                      </button>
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
                  <li>Keep the 470 Ω series resistor installed at all times.</li>
                  <li>Turn LED output OFF before changing breadboard wiring.</li>
                  <li>SARVAM_API_KEY stays backend-only; raw voice recordings are not persisted.</li>
                </ul>
              </div>
            </section>
          </div>
        )}

        {view === "device" && (
          <div className="stack">
            <section className="panel">
              <div className="panel-header">
                <h2>ESP32 Web Serial Connection</h2>
                <div className="button-row">
                  {serialState !== "connected" && serialState !== "requesting" ? (
                    <button
                      type="button"
                      className="btn btn-primary"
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
                State: <code>{effectiveSerialLabel}</code>{" "}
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
                  <dd>
                    {ageMs === null
                      ? "— (no frames)"
                      : `${(ageMs / 1000).toFixed(1)} s ${isTelemetryStale ? "(STALE)" : ""}`}
                  </dd>
                </div>
              </dl>

              <div className="stats-row">
                <span>Valid frames: <strong>{serialStats.validFrames}</strong></span>
                <span>ACKs (non-sensor): <strong>{serialStats.acks}</strong></span>
                <span>Duplicates/OoO: <strong>{serialStats.duplicates}</strong></span>
                <span>Malformed: <strong>{serialStats.malformed}</strong></span>
                <span>Unknown type: <strong>{serialStats.unknown}</strong></span>
                <span>Backend rejected: <strong>{serialStats.backendRejected}</strong></span>
              </div>
            </section>

            <section className="panel">
              <h2>Firmware ACK Log (Separated from Telemetry)</h2>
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
                  <p>No active physical session selected yet.</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => navigate("home")}
                  >
                    Start Physical Lab
                  </button>
                </div>
              </section>
            ) : (
              <>
                <section className="panel safety-banner-subtle">
                  <strong>Wiring safety rule:</strong> Always turn LED output OFF before adding,
                  removing, or moving any jumper or LED on the breadboard. Keep the 470 Ω resistor
                  in series.
                </section>

                <div className="workspace-grid">
                  <section className="panel">
                    <div className="panel-header">
                      <h2>Live Instrument Panel</h2>
                      <div className="button-row">
                        {serialState !== "connected" ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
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

                    {isTelemetryStale && (
                      <div className="stale-warning">
                        Telemetry is stale (&gt; 2 s without a valid advancing frame). Do not rely
                        on cached readings as live evidence.
                      </div>
                    )}

                    <div className="readout-grid">
                      <div className="readout-cell">
                        <span className="readout-label">LED Output</span>
                        <span className="readout-value">
                          {latestFrame ? (latestFrame.gpio.led_output ? "ON" : "OFF") : "—"}
                        </span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Shunt Voltage</span>
                        <span className="readout-value">
                          {latestFrame ? `${latestFrame.analog.led_sense_mv.toFixed(0)} mV` : "— mV"}
                        </span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Current (Backend)</span>
                        <span className="readout-value">
                          {formatCurrent(latestIngest?.computed_current_ma)}
                        </span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Button / Pot ADC</span>
                        <span className="readout-value">
                          {latestFrame
                            ? `${latestFrame.gpio.button_pressed ? "PRESSED" : "RELEASED"} / ${latestFrame.analog.pot_raw}`
                            : "— / —"}
                        </span>
                      </div>
                    </div>

                    <p className="muted small">
                      Device: <code>{latestFrame?.device_id ?? "—"}</code> · FW:{" "}
                      <code>{latestFrame?.firmware_version ?? "—"}</code> · Seq:{" "}
                      <code>{latestFrame?.sequence ?? "—"}</code>
                    </p>
                  </section>

                  <section className="panel">
                    <div className="panel-header">
                      <h2>Deterministic Diagnosis</h2>
                      {diagnosis && (
                        <span className={`diag-pill diag-${diagnosis.severity}`}>
                          {diagnosis.rule_code}
                        </span>
                      )}
                    </div>
                    {!diagnosis ? (
                      <div className="state-box">
                        Waiting for validated ESP32 telemetry to evaluate deterministic rules.
                      </div>
                    ) : (
                      <div className="stack-sm">
                        <p>
                          <strong>State:</strong> <code>{diagnosis.state}</code> ·{" "}
                          <strong>Certainty:</strong> <code>{diagnosis.certainty}</code>
                        </p>
                        <p>{diagnosis.message}</p>
                        <dl className="pin-list">
                          <div>
                            <dt>Window Median</dt>
                            <dd>
                              {typeof diagnosis.evidence.median_current_ma === "number"
                                ? `${diagnosis.evidence.median_current_ma.toFixed(2)} mA`
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt>Window Samples</dt>
                            <dd>{String(diagnosis.evidence.window_sample_count ?? "—")}</dd>
                          </div>
                          <div>
                            <dt>Latest Shunt mV</dt>
                            <dd>
                              {typeof diagnosis.evidence.latest_sense_mv === "number"
                                ? `${diagnosis.evidence.latest_sense_mv.toFixed(0)} mV / ${String(diagnosis.evidence.shunt_ohms ?? 100)} Ω`
                                : "—"}
                            </dd>
                          </div>
                          {typeof diagnosis.evidence.expected_band_low_ma === "number" &&
                            typeof diagnosis.evidence.expected_band_high_ma === "number" && (
                              <div>
                                <dt>Expected Band</dt>
                                <dd>
                                  {diagnosis.evidence.expected_band_low_ma.toFixed(2)}–
                                  {diagnosis.evidence.expected_band_high_ma.toFixed(2)} mA
                                </dd>
                              </div>
                            )}
                          {typeof diagnosis.evidence.client_current_discrepancy_ma === "number" && (
                            <div>
                              <dt>Derived Discrepancy</dt>
                              <dd>{diagnosis.evidence.client_current_discrepancy_ma.toFixed(2)} mA</dd>
                            </div>
                          )}
                        </dl>
                        <div className="uncertainty-box">
                          <strong>Uncertainty &amp; Scope:</strong> {diagnosis.uncertainty_note}
                        </div>
                      </div>
                    )}
                  </section>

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
                    <p className="small">
                      ON samples recorded: <strong>{onSampleCount}</strong> / {calRequired}
                    </p>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={calBusy || onSampleCount < calRequired}
                      onClick={() => void handleCalibrate()}
                    >
                      {calBusy ? "Calibrating…" : "Calibrate Healthy Baseline"}
                    </button>
                    {calibration && (
                      <dl className="pin-list">
                        <div>
                          <dt>Median Healthy</dt>
                          <dd>{calibration.healthy_current_ma.toFixed(2)} mA</dd>
                        </div>
                        <div>
                          <dt>Expected Band</dt>
                          <dd>
                            {calibration.band_low_ma.toFixed(2)}–{calibration.band_high_ma.toFixed(2)} mA
                          </dd>
                        </div>
                        <div>
                          <dt>Samples Used</dt>
                          <dd>{calibration.sample_count}</dd>
                        </div>
                      </dl>
                    )}
                  </section>
                </div>

                <section className="panel">
                  <div className="panel-header">
                    <h2>Propose &amp; Confirm Hardware Actions</h2>
                    <span className="pill-neutral">No command sends without Confirm click</span>
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn-primary"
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
                      className="btn btn-secondary"
                      disabled={testBusy}
                      onClick={() =>
                        void handleProposeTest(
                          "SET_LED_OFF",
                          "Turn LED test output OFF safely before wiring inspection."
                        )
                      }
                    >
                      Turn LED OFF (Propose OFF)
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={testBusy}
                      onClick={() =>
                        void handleProposeTest(
                          "CHECK_LED_POLARITY",
                          "With LED output OFF, verify long leg (anode) faces the 470 Ω resistor."
                        )
                      }
                    >
                      Propose Polarity Check
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={testBusy}
                      onClick={() =>
                        void handleProposeTest(
                          "CHECK_JUMPER",
                          "With LED output OFF, check jumper continuity between GPIO18, 470 Ω, LED, 100 Ω shunt, and GND."
                        )
                      }
                    >
                      Propose Jumper Check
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
                                'Allow-listed serial command: {"type":"command","action":"set_led","value":true}'}
                              {run.test_code === "SET_LED_OFF" &&
                                'Allow-listed serial command: {"type":"command","action":"set_led","value":false}'}
                              {run.test_code === "REPEAT_CURRENT_SAMPLE" &&
                                'Allow-listed serial command: {"type":"command","action":"ping"}'}
                              {(run.test_code === "CHECK_LED_POLARITY" ||
                                run.test_code === "CHECK_JUMPER") &&
                                "Manual learner inspection only — no GPIO command will be sent."}
                            </p>
                          </div>
                          <div className="button-row">
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={testBusy}
                              onClick={() => void handleApproveAndSendTest(run)}
                            >
                              Confirm{run.test_code.startsWith("SET_LED") || run.test_code === "REPEAT_CURRENT_SAMPLE" ? " & Send to ESP32" : " Inspection"}
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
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

                <section className="panel">
                  <h2>Wiring Reference ({activeExperiment?.definition.default_board_profile ?? "esp32-wroom32-devkit-v1"})</h2>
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
                </section>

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
              </>
            )}
          </div>
        )}

        {view === "report" && (
          <div className="stack">
            <section className="panel">
              <div className="panel-header">
                <h2>Experiment Evidence Report</h2>
                <div className="button-row">
                  <ModeBadge mode={activeSession?.mode ?? null} />
                  {activeSession && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={reportBusy}
                      onClick={() => void loadReport()}
                    >
                      {reportBusy ? "Refreshing…" : "Refresh Report"}
                    </button>
                  )}
                </div>
              </div>

              {!activeSession ? (
                <div className="state-box">No active session loaded for reporting.</div>
              ) : !report ? (
                <div className="state-box">Loading report…</div>
              ) : (
                <div className="stack">
                  <dl className="spec-strip wide">
                    <div>
                      <dt>Data Source</dt>
                      <dd>{report.data_source_label}</dd>
                    </div>
                    <div>
                      <dt>Session UUID</dt>
                      <dd>{report.session.id}</dd>
                    </div>
                    <div>
                      <dt>Persisted Samples</dt>
                      <dd>{report.sample_count}</dd>
                    </div>
                    <div>
                      <dt>Started</dt>
                      <dd>{formatTimestamp(report.session.started_at)}</dd>
                    </div>
                  </dl>
                  {report.calibration && (
                    <div className="state-box">
                      <strong>Baseline Calibration:</strong>{" "}
                      {report.calibration.healthy_current_ma.toFixed(2)} mA (band{" "}
                      {report.calibration.band_low_ma.toFixed(2)}–
                      {report.calibration.band_high_ma.toFixed(2)} mA,{" "}
                      {report.calibration.sample_count} samples)
                    </div>
                  )}
                  {report.latest_diagnosis && (
                    <div className="state-box">
                      <strong>Latest Rule:</strong> <code>{report.latest_diagnosis.rule_code}</code>{" "}
                      — {report.latest_diagnosis.message}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
