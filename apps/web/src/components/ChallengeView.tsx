import { useState } from "react";
import type { CalibrationRecord, DiagnosticResult, SessionResponse } from "../api/types";
import { ModeBadge } from "./ModeBadge";

interface ChallengeViewProps {
  session: SessionResponse | null;
  calibration: CalibrationRecord | null;
  diagnosis: DiagnosticResult | null;
  isStale: boolean;
  verifyBusy: boolean;
  onVerify: () => void;
  onGoHome: () => void;
  onGoWorkspace: () => void;
}

const PROGRESSIVE_HINTS = [
  "Hint 1: A near-zero shunt voltage with LED output ON proves only that the monitored current path is not conducting as expected — not a single unique fault.",
  "Hint 2: Turn LED output OFF first. Check that the jumper path runs continuously: GPIO18 → 470 Ω resistor → LED anode (long leg) → LED cathode (short leg) → sense node → 100 Ω shunt → GND.",
  "Hint 3: Keep the 470 Ω resistor installed. Re-seat loose breadboard legs and confirm the sense node jumper connects to GPIO34 before running a short verification test.",
];

const INSPECTION_OPTIONS = [
  { id: "led_polarity", label: "LED orientation (long leg anode toward 470 Ω)" },
  { id: "jumper_path", label: "Jumper continuity across LED and shunt path" },
  { id: "breadboard_contact", label: "Loose breadboard pin/row contact" },
  { id: "resistor_470", label: "Mandatory 470 Ω current-limiting resistor present" },
];

export function ChallengeView({
  session,
  calibration,
  diagnosis,
  isStale,
  verifyBusy,
  onVerify,
  onGoHome,
  onGoWorkspace,
}: ChallengeViewProps) {
  const [hintsShown, setHintsShown] = useState(0);
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const [verifyAttempted, setVerifyAttempted] = useState(false);

  if (!session) {
    return (
      <section className="panel">
        <h2>Reverse Engineering Challenge</h2>
        <div className="state-box">
          <p>No active session selected. Start a physical lab session first.</p>
          <button type="button" className="btn btn-primary" onClick={onGoHome}>
            Go to Lab Home
          </button>
        </div>
      </section>
    );
  }

  const toggleItem = (id: string) => {
    setCheckedItems((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleVerifyClick = () => {
    setVerifyAttempted(true);
    onVerify();
  };

  const isHealthyVerified =
    !isStale && diagnosis?.state === "healthy" && calibration !== null;
  const isLowCurrent = !isStale && diagnosis?.state === "low_current";

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <div className="eyebrow">GUIDED TROUBLESHOOTING CHALLENGE</div>
            <h2>Open-Path Investigation &amp; Repair Verification</h2>
          </div>
          <ModeBadge mode={session.mode} />
        </div>
        <p className="muted">
          Practice diagnosing a real non-conducting LED path using measured evidence — never guesses.
          This challenge does not inject fake faults or fake readings.
        </p>
      </section>

      <div className="grid-2">
        <section className="panel stack-sm">
          <h3>Step 1 — Baseline &amp; Safe Fault Setup</h3>
          {!calibration ? (
            <div className="stale-warning">
              No calibrated baseline saved yet. Capture at least 20 healthy LED-ON samples in{" "}
              <strong>Lab Workbench</strong> before starting the fault challenge.
              <div className="mt-sm">
                <button type="button" className="btn btn-secondary btn-sm" onClick={onGoWorkspace}>
                  Open Lab Workbench to Calibrate
                </button>
              </div>
            </div>
          ) : (
            <div className="state-box">
              <strong>Baseline ready:</strong>{" "}
              <span className="tabular">{calibration.healthy_current_ma.toFixed(2)} mA</span> (band{" "}
              <span className="tabular">
                {calibration.band_low_ma.toFixed(2)}–{calibration.band_high_ma.toFixed(2)} mA
              </span>
              )
            </div>
          )}

          <ol className="safety-list">
            <li>Turn LED output <strong>OFF</strong> in <strong>Lab Workbench</strong>.</li>
            <li>Remove one jumper in the LED path to create a safe open circuit (keep the 470 Ω resistor installed).</li>
            <li>Propose &amp; confirm a short <strong>LED Test (ON)</strong> and observe the evidence below.</li>
            <li>With output <strong>OFF</strong>, inspect and restore the path, turn output <strong>ON</strong>, then verify recovery.</li>
          </ol>
        </section>

        <section className="panel stack-sm">
          <h3>Step 2 — Learner Inspection Checklist</h3>
          <p className="muted small">
            Low current alone cannot distinguish these causes. Record what you physically inspect:
          </p>
          {INSPECTION_OPTIONS.map((item) => (
            <label key={item.id} className="checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(checkedItems[item.id])}
                onChange={() => toggleItem(item.id)}
              />
              <span>{item.label}</span>
            </label>
          ))}

          <div className="button-row mt-sm">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={hintsShown >= PROGRESSIVE_HINTS.length}
              onClick={() => setHintsShown((h) => Math.min(PROGRESSIVE_HINTS.length, h + 1))}
            >
              {hintsShown === 0
                ? "Reveal Hint 1"
                : hintsShown < PROGRESSIVE_HINTS.length
                  ? `Reveal Hint ${hintsShown + 1}`
                  : "All Hints Shown"}
            </button>
          </div>
          {hintsShown > 0 && (
            <ul className="hint-list">
              {PROGRESSIVE_HINTS.slice(0, hintsShown).map((hint) => (
                <li key={hint}>{hint}</li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h3>Step 3 — Evidence &amp; Repair Verification</h3>
          <button
            type="button"
            className="btn btn-primary"
            disabled={verifyBusy}
            onClick={handleVerifyClick}
          >
            {verifyBusy ? "Checking fresh telemetry…" : "Verify Repair"}
          </button>
        </div>

        {isStale ? (
          <div className="stale-warning" role="status">
            Verification unavailable: telemetry is stale or disconnected (&gt; 2 s without an
            advancing sample). Reconnect the ESP32 and run a learner-confirmed LED test first.
          </div>
        ) : isHealthyVerified ? (
          <div className="pass-box" role="status">
            <strong>PASS — Current Recovery Verified:</strong> Fresh window median matches the
            calibrated healthy band ({calibration.band_low_ma.toFixed(2)}–
            {calibration.band_high_ma.toFixed(2)} mA). Rule: <code>{diagnosis.rule_code}</code>.
          </div>
        ) : isLowCurrent ? (
          <div className="stale-warning" role="status">
            <strong>OPEN PATH STILL DETECTED ({diagnosis.rule_code}):</strong> Monitored path is
            not conducting as expected. {diagnosis.uncertainty_note}
          </div>
        ) : (
          <div className="state-box">
            {verifyAttempted && diagnosis
              ? `Current deterministic state: ${diagnosis.state} (${diagnosis.rule_code}). ${diagnosis.message}`
              : "Click Verify Repair after restoring the circuit and turning LED output ON."}
          </div>
        )}
      </section>
    </div>
  );
}
