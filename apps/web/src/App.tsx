import { useCallback, useEffect, useState } from "react";
import { API_BASE_URL, ApiError, benchmateApi } from "./api/client";
import type {
  ExperimentSummary,
  HealthResponse,
  SessionLocale,
  SessionMode,
  SessionResponse,
} from "./api/types";
import { ModeBadge } from "./components/ModeBadge";

type LabView = "home" | "device" | "workspace" | "report";
type BackendState = "loading" | "online" | "offline" | "error";

const VIEW_LABELS: Array<{ id: LabView; label: string }> = [
  { id: "home", label: "Lab Home" },
  { id: "device", label: "Device Connection" },
  { id: "workspace", label: "Experiment Workspace" },
  { id: "report", label: "Report" },
];

const LAST_SESSION_KEY = "benchmate_last_session_id";

function readViewFromHash(): LabView {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "device" || hash === "workspace" || hash === "report") {
    return hash;
  }
  return "home";
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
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
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [lookupId, setLookupId] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);

  const navigate = useCallback((nextView: LabView) => {
    setView(nextView);
    window.location.hash = nextView === "home" ? "#/" : `#/${nextView}`;
  }, []);

  useEffect(() => {
    const onHashChange = () => setView(readViewFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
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
  }, []);

  useEffect(() => {
    void loadBackend();
  }, [loadBackend]);

  const handleCreateSession = useCallback(
    async (experimentId: string, mode: SessionMode) => {
      setSessionBusy(true);
      setSessionError(null);
      try {
        const created = await benchmateApi.createSession({
          experiment_id: experimentId,
          mode,
          locale,
        });
        setActiveSession(created);
        window.sessionStorage.setItem(LAST_SESSION_KEY, created.id);
        navigate("workspace");
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : "Unable to create session.");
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
        setSessionError("Enter a session UUID to look up.");
        return;
      }
      setLookupBusy(true);
      setSessionError(null);
      try {
        const found = await benchmateApi.getSession(trimmed);
        setActiveSession(found);
        window.sessionStorage.setItem(LAST_SESSION_KEY, found.id);
        navigate("workspace");
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : "Session lookup failed.");
      } finally {
        setLookupBusy(false);
      }
    },
    [lookupId, navigate]
  );

  const activeExperiment =
    experiments.find((exp) => exp.id === activeSession?.experiment_id) ?? experiments[0] ?? null;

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
          <span
            className={`backend-pill backend-${backendState}`}
            title={`API base: ${API_BASE_URL}`}
          >
            {backendState === "loading" && "API: Checking…"}
            {backendState === "online" && `API: Online · DB ${health?.database ?? "unknown"}`}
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
              <p className="muted">
                Expected FastAPI URL: <code>{API_BASE_URL}</code>
              </p>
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

        {sessionError && (
          <section className="alert-panel alert-warning" role="alert">
            <p>{sessionError}</p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSessionError(null)}
            >
              Dismiss
            </button>
          </section>
        )}

        {view === "home" && (
          <div className="stack">
            <section className="panel intro-panel">
              <div>
                <h1>Electronics Troubleshooting Laboratory</h1>
                <p>
                  Connect an ESP32-WROOM-32 over USB serial, observe measured shunt current, follow
                  safe learner-approved inspections, and verify recovery with fresh telemetry.
                </p>
              </div>
              <div className="meta-box">
                <div>
                  <span className="meta-label">Phase</span>
                  <span className="meta-value">{health?.phase ?? "phase-1-skeleton"}</span>
                </div>
                <div>
                  <span className="meta-label">Track</span>
                  <span className="meta-value">Learn a New Skill</span>
                </div>
                <div>
                  <span className="meta-label">Sarvam Key (Backend)</span>
                  <span className="meta-value">
                    {backendState === "online"
                      ? health?.sarvam_key_configured
                        ? "Configured"
                        : "Placeholder / Unset"
                      : "Unknown"}
                  </span>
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

              {backendState === "online" && experiments.length === 0 && (
                <div className="state-box">
                  No experiments are registered in the backend database yet.
                </div>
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
                          <dt>Default Profile</dt>
                          <dd>{experiment.definition.default_board_profile}</dd>
                        </div>
                        <div>
                          <dt>Series Limiter</dt>
                          <dd>{experiment.definition.series_limiter_ohms} Ω (mandatory)</dd>
                        </div>
                        <div>
                          <dt>Low-Side Shunt</dt>
                          <dd>{experiment.definition.shunt_ohms} Ω</dd>
                        </div>
                        <div>
                          <dt>Serial Baud</dt>
                          <dd>{experiment.definition.serial_baud}</dd>
                        </div>
                      </dl>
                    </div>
                    <div className="experiment-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={sessionBusy}
                        onClick={() => void handleCreateSession(experiment.id, "physical")}
                      >
                        {sessionBusy ? "Creating…" : "Start Physical Lab"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={sessionBusy}
                        onClick={() => void handleCreateSession(experiment.id, "simulation")}
                      >
                        Open Simulator Session
                      </button>
                    </div>
                  </article>
                ))}

              {(backendState === "offline" || backendState === "error") && (
                <div className="state-box">
                  Experiments cannot be loaded until the FastAPI backend is reachable.
                </div>
              )}
            </section>

            <section className="grid-2">
              <div className="panel">
                <h2>Resume Existing Session</h2>
                <p className="muted">
                  Look up a persisted SQLite session by its UUID. Sessions retain their original{" "}
                  <code>physical</code> or <code>simulation</code> mode.
                </p>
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
                {activeSession && (
                  <p className="active-session-note">
                    Active session: <code>{activeSession.id}</code> ({activeSession.mode})
                  </p>
                )}
              </div>

              <div className="panel">
                <h2>Hardware Safety Baseline</h2>
                <ul className="safety-list">
                  <li>3.3 V logic only — never apply 5 V to any ESP32 GPIO or ADC pin.</li>
                  <li>Mandatory 470 Ω series current-limiting resistor in the LED path.</li>
                  <li>Confirm exact pin labels on your ESP32-WROOM-32 board before wiring.</li>
                  <li>No simulated readings are ever mixed into a physical session.</li>
                </ul>
              </div>
            </section>
          </div>
        )}

        {view === "device" && (
          <div className="stack">
            <section className="panel">
              <div className="panel-header">
                <h2>Device Connection</h2>
                <span className="pill-neutral">Disconnected</span>
              </div>
              <div className="state-box">
                <h3>Web Serial transport is not implemented in Phase 1</h3>
                <p>
                  This skeleton verifies backend health, SQLite session persistence, and UI shell
                  states only. Browser Web Serial (115200 baud JSONL with separate{" "}
                  <code>type=ack</code> and <code>type=telemetry</code> parsing) will be implemented
                  in the next phase.
                </p>
              </div>
              <dl className="spec-strip wide">
                <div>
                  <dt>Target Board</dt>
                  <dd>ESP32-WROOM-32 (verify DevKit pinout before wiring)</dd>
                </div>
                <div>
                  <dt>Expected Baud</dt>
                  <dd>115200</dd>
                </div>
                <div>
                  <dt>Device ID</dt>
                  <dd>— (not connected)</dd>
                </div>
                <div>
                  <dt>Firmware Version</dt>
                  <dd>— (not connected)</dd>
                </div>
              </dl>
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
                  <p className="muted">
                    Start a Physical Lab or Simulator session from Lab Home to create a persisted
                    UUID session in SQLite.
                  </p>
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
                <section className="panel session-strip">
                  <div>
                    <span className="meta-label">Session UUID</span>
                    <code className="session-uuid">{activeSession.id}</code>
                  </div>
                  <div>
                    <span className="meta-label">Experiment</span>
                    <span className="meta-value">{activeSession.experiment_id}</span>
                  </div>
                  <div>
                    <span className="meta-label">Locale</span>
                    <span className="meta-value">{activeSession.locale}</span>
                  </div>
                  <div>
                    <span className="meta-label">Started</span>
                    <span className="meta-value">{formatTimestamp(activeSession.started_at)}</span>
                  </div>
                </section>

                <div className="workspace-grid">
                  <section className="panel">
                    <h2>Wiring Reference</h2>
                    {activeExperiment ? (
                      <>
                        <p className="muted">
                          Profile: <code>{activeExperiment.definition.default_board_profile}</code>{" "}
                          (verify silkscreen before wiring)
                        </p>
                        <dl className="pin-list">
                          {Object.entries(activeExperiment.definition.pins).map(([role, pin]) => (
                            <div key={role}>
                              <dt>{role.replaceAll("_", " ")}</dt>
                              <dd>{pin}</dd>
                            </div>
                          ))}
                        </dl>
                      </>
                    ) : (
                      <div className="state-box">Experiment metadata unavailable.</div>
                    )}
                  </section>

                  <section className="panel">
                    <div className="panel-header">
                      <h2>Instrument Readout</h2>
                      <span className="pill-neutral">No Telemetry</span>
                    </div>
                    <div className="readout-grid">
                      <div className="readout-cell">
                        <span className="readout-label">LED Output</span>
                        <span className="readout-value">—</span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Shunt Voltage</span>
                        <span className="readout-value">— mV</span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Estimated Current</span>
                        <span className="readout-value">— mA</span>
                      </div>
                      <div className="readout-cell">
                        <span className="readout-label">Button / Potentiometer</span>
                        <span className="readout-value">— / —</span>
                      </div>
                    </div>
                    <p className="muted small">
                      No mock values are rendered. Live readings appear only after serial telemetry
                      or an explicit simulator session is wired in a later phase.
                    </p>
                  </section>

                  <section className="panel">
                    <h2>BenchMate Tutor</h2>
                    <div className="state-box">
                      <p>No tutor conversation active.</p>
                      <p className="muted">
                        Saaras v4 voice transcription, Sarvam 105B reasoning, and Bulbul v4 Flash
                        TTS are deferred until after real ESP32 telemetry and deterministic
                        diagnostics are verified.
                      </p>
                    </div>
                  </section>
                </div>
              </>
            )}
          </div>
        )}

        {view === "report" && (
          <div className="stack">
            <section className="panel">
              <div className="panel-header">
                <h2>Experiment Report</h2>
                <ModeBadge mode={activeSession?.mode ?? null} />
              </div>
              {!activeSession ? (
                <div className="state-box">
                  <p>No session loaded for reporting.</p>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => navigate("home")}
                  >
                    Select or Start a Session
                  </button>
                </div>
              ) : (
                <div className="state-box">
                  <h3>Report generation is not populated yet</h3>
                  <p>
                    Session <code>{activeSession.id}</code> is persisted in{" "}
                    <strong>{activeSession.mode}</strong> mode (status:{" "}
                    <code>{activeSession.status}</code>). No telemetry samples, calibration
                    baseline, or diagnostic rules have been recorded in Phase 1.
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
