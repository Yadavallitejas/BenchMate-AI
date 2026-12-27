import type { CalibrationRecord, DiagnosticResult, SessionMode } from "../api/types";

interface GuidedStepperProps {
  mode: SessionMode;
  hasLiveData: boolean;
  onSampleCount: number;
  calRequired: number;
  calibration: CalibrationRecord | null;
  diagnosis: DiagnosticResult | null;
  sawLowCurrent: boolean;
  onOpenReport: () => void;
}

/**
 * Plain-English progress bar derived strictly from real session state.
 * Tells a first-time user exactly what step they are on and what to click next.
 */
export function GuidedStepper({
  mode,
  hasLiveData,
  onSampleCount,
  calRequired,
  calibration,
  diagnosis,
  sawLowCurrent,
  onOpenReport,
}: GuidedStepperProps) {
  const isSim = mode === "simulation";
  const step1Done = hasLiveData;
  const step2Done = onSampleCount >= calRequired;
  const step3Done = calibration !== null;
  const step4Done = sawLowCurrent || diagnosis?.state === "low_current";
  const step5Done = step3Done && step4Done && diagnosis?.state === "healthy";

  const steps = [
    { num: 1, title: isSim ? "Run Healthy Demo" : "Connect ESP32", done: step1Done },
    { num: 2, title: `Collect ${calRequired} Samples`, done: step2Done },
    { num: 3, title: "Save Baseline", done: step3Done },
    { num: 4, title: "Test Open Path", done: step4Done },
    { num: 5, title: "Fix & Verify", done: step5Done },
  ];

  let nextTitle = "";
  let nextAction = "";
  if (!step1Done) {
    nextTitle = isSim ? "Start with Step 1" : "Start with Step 1: Connect your ESP32";
    nextAction = isSim
      ? "Click 'Measure Circuit (20 Samples)' directly below the 3D breadboard."
      : "Click 'Connect ESP32' on the Live Measurements card (or open Connect Device) and pick your USB port.";
  } else if (!step2Done) {
    nextTitle = `Step 2: Collect LED-ON readings (${onSampleCount} / ${calRequired})`;
    nextAction = isSim
      ? "Click 'Measure Circuit (20 Samples)' to gather enough samples for a baseline."
      : "Click 'Run LED Test (Propose ON)', then click 'Confirm & Send' on the blue card that appears.";
  } else if (!step3Done) {
    nextTitle = "Step 3: Save your healthy baseline";
    nextAction = "Click 'Calibrate Healthy Baseline' below to lock in your normal current range.";
  } else if (!step4Done) {
    nextTitle = "Step 4: Test a broken connection (open path)";
    nextAction = isSim
      ? "Click 'Unplug 1 Wire' (or 'Flip LED') on the breadboard, then click 'Test Fault Reading (20 Samples)'."
      : "Click 'Turn LED OFF' → Confirm. With output OFF, unplug one jumper (keep the 470 Ω resistor!), then run LED Test (ON) again.";
  } else if (!step5Done) {
    nextTitle = "Step 5: Restore the circuit and verify recovery";
    nextAction = isSim
      ? "Reconnect the wire (or click 'Reset Wiring'), then click 'Measure Circuit (20 Samples)' to watch current return to normal."
      : "Turn LED output OFF, reconnect the jumper, turn LED Test (ON) back on, and check that the rule turns green (LED_PATH_OK).";
  } else {
    nextTitle = "Experiment Complete!";
    nextAction = "You observed a fault, followed safe steps, and verified recovery. Open the Report tab to print or export your proof.";
  }

  return (
    <section className="panel guided-card" aria-label="Guided Experiment Progress">
      <div className="guided-steps">
        {steps.map((s) => (
          <div key={s.num} className={`guided-step ${s.done ? "done" : ""}`}>
            <span className="step-circle" aria-hidden="true">
              {s.done ? "✓" : s.num}
            </span>
            <span className="step-label">{s.title}</span>
          </div>
        ))}
      </div>
      <div className="guided-next">
        <div>
          <strong>{nextTitle}</strong>
          <p className="muted small">{nextAction}</p>
        </div>
        {step5Done && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenReport}>
            View Final Report
          </button>
        )}
      </div>
    </section>
  );
}
