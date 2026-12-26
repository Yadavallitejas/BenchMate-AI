import type { DiagnosticResult } from "../api/types";

interface DiagnosisCardProps {
  diagnosis: DiagnosticResult | null;
  isStale: boolean;
}

/**
 * Displays the authoritative backend deterministic diagnosis.
 * Never shows a green "healthy" live status when telemetry is stale.
 */
export function DiagnosisCard({ diagnosis, isStale }: DiagnosisCardProps) {
  const showStaleOverride = isStale && diagnosis !== null && diagnosis.state !== "stale";
  const effectiveSeverity = showStaleOverride ? "warning" : (diagnosis?.severity ?? "unknown");
  const effectiveRule = showStaleOverride ? "TELEMETRY_STALE" : diagnosis?.rule_code;

  return (
    <section className="panel" aria-label="Deterministic Diagnosis">
      <div className="panel-header">
        <h2>Deterministic Diagnosis</h2>
        {effectiveRule && (
          <span className={`diag-pill diag-${effectiveSeverity}`}>{effectiveRule}</span>
        )}
      </div>

      {!diagnosis ? (
        <div className="state-box">
          Waiting for validated ESP32 telemetry to evaluate deterministic rules.
        </div>
      ) : showStaleOverride ? (
        <div className="stack-sm">
          <div className="stale-warning" role="status">
            Last received rule (<code>{diagnosis.rule_code}</code>) is <strong>not live</strong>:
            more than 2 seconds elapsed without an advancing telemetry frame.
          </div>
          <p className="muted small">
            Reconnect USB or confirm the ESP32 is still streaming JSONL before treating the prior
            reading as current evidence.
          </p>
        </div>
      ) : (
        <div className="stack-sm">
          <p className="meta-inline">
            <span>
              <strong>State:</strong> <code>{diagnosis.state}</code>
            </span>
            <span>
              <strong>Certainty:</strong> <code>{diagnosis.certainty}</code>
            </span>
          </p>
          <p>{diagnosis.message}</p>
          <dl className="pin-list">
            <div>
              <dt>Window Median</dt>
              <dd className="tabular">
                {typeof diagnosis.evidence.median_current_ma === "number"
                  ? `${diagnosis.evidence.median_current_ma.toFixed(2)} mA`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Window Samples</dt>
              <dd className="tabular">{String(diagnosis.evidence.window_sample_count ?? "—")}</dd>
            </div>
            <div>
              <dt>Latest Shunt mV</dt>
              <dd className="tabular">
                {typeof diagnosis.evidence.latest_sense_mv === "number"
                  ? `${diagnosis.evidence.latest_sense_mv.toFixed(0)} mV / ${String(diagnosis.evidence.shunt_ohms ?? 100)} Ω`
                  : "—"}
              </dd>
            </div>
            {typeof diagnosis.evidence.expected_band_low_ma === "number" &&
              typeof diagnosis.evidence.expected_band_high_ma === "number" && (
                <div>
                  <dt>Expected Band</dt>
                  <dd className="tabular">
                    {diagnosis.evidence.expected_band_low_ma.toFixed(2)}–
                    {diagnosis.evidence.expected_band_high_ma.toFixed(2)} mA
                  </dd>
                </div>
              )}
            {typeof diagnosis.evidence.client_current_discrepancy_ma === "number" && (
              <div>
                <dt>Derived Discrepancy</dt>
                <dd className="tabular">
                  {diagnosis.evidence.client_current_discrepancy_ma.toFixed(2)} mA
                </dd>
              </div>
            )}
          </dl>
          <div className="uncertainty-box">
            <strong>Uncertainty &amp; Scope:</strong> {diagnosis.uncertainty_note}
          </div>
        </div>
      )}
    </section>
  );
}
