import type { SimulatorScenarioId, SimulatorScenarioInfo } from "../api/types";

interface SimulatorPanelProps {
  scenarios: SimulatorScenarioInfo[];
  activeScenario: SimulatorScenarioId;
  virtualLedOn: boolean;
  busy: boolean;
  onSelectScenario: (id: SimulatorScenarioId) => void;
  onRunScenario: (scenarioId: SimulatorScenarioId, count: number, ledOutput: boolean) => void;
  onEmit: (count: number, ledOutput: boolean) => void;
  onReset: (clearCalibration: boolean) => void;
}

/**
 * Minimal deterministic 3-scenario simulator controls with 1-click guided buttons.
 * Rendered ONLY inside simulation sessions; never claims a real ESP32 is connected.
 */
export function SimulatorPanel({
  scenarios,
  activeScenario,
  virtualLedOn,
  busy,
  onSelectScenario,
  onRunScenario,
  onEmit,
  onReset,
}: SimulatorPanelProps) {
  const selected = scenarios.find((s) => s.id === activeScenario);

  return (
    <section className="panel sim-panel" aria-label="Virtual Simulator Controls">
      <div className="panel-header">
        <div>
          <div className="eyebrow">TRY WITHOUT HARDWARE · 1-CLICK DEMO</div>
          <h2>Virtual Simulator (No ESP32 Connected)</h2>
        </div>
        <span className="badge badge-simulation">
          <span className="badge-dot" aria-hidden="true" />
          SIMULATION
        </span>
      </div>

      <p className="small muted">
        Click the 3 buttons in order to walk through a full troubleshooting loop:
      </p>

      <div className="stack-sm">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => onRunScenario("healthy_led_path", 20, true)}
        >
          1. Run Healthy LED (20 samples)
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => onRunScenario("open_led_path", 5, true)}
        >
          2. Simulate Broken Wire (Open Path)
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => onRunScenario("restored_led_path", 5, true)}
        >
          3. Fix Wire &amp; Check Recovery
        </button>
      </div>

      <div className="button-row mt-sm">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => onEmit(3, false)}
        >
          Turn Virtual LED OFF
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={() => onReset(true)}
        >
          Reset Demo
        </button>
      </div>

      <details className="mt-sm small muted">
        <summary>Advanced scenario selector</summary>
        <div className="locale-control mt-sm">
          <label htmlFor="sim-scenario-select">Scenario</label>
          <select
            id="sim-scenario-select"
            value={activeScenario}
            disabled={busy}
            onChange={(e) => onSelectScenario(e.target.value as SimulatorScenarioId)}
          >
            {scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        {selected && <p className="mt-sm">{selected.description}</p>}
        <p className="tabular">
          Virtual LED: <strong>{virtualLedOn ? "ON" : "OFF"}</strong> · ID:{" "}
          <code>sim-benchmate-virtual-01</code>
        </p>
      </details>
    </section>
  );
}
