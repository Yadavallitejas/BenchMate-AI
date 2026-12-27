import type { SessionReportResponse, SessionResponse } from "../api/types";
import { ModeBadge } from "./ModeBadge";

interface ReportViewProps {
  session: SessionResponse | null;
  report: SessionReportResponse | null;
  busy: boolean;
  onRefresh: () => void;
  onGoHome: () => void;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatTimeOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString();
}

export function ReportView({
  session,
  report,
  busy,
  onRefresh,
  onGoHome,
}: ReportViewProps) {
  const handleExportJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `benchmate-report-${report.session.id.slice(0, 8)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (!session) {
    return (
      <section className="panel">
        <h2>Experiment Evidence Report</h2>
        <div className="state-box">
          <p>No active session loaded for reporting.</p>
          <button type="button" className="btn btn-primary" onClick={onGoHome}>
            Start or Resume a Session
          </button>
        </div>
      </section>
    );
  }

  // Extract earliest low-current event if one occurred, for honest before/after comparison.
  const lowCurrentEvent = report?.diagnostic_history.find((ev) => ev.rule_code === "LED_NO_CURRENT");
  const latestDiag = report?.latest_diagnosis;
  const recoveryVerified =
    report?.calibration !== null && latestDiag?.state === "healthy" && lowCurrentEvent !== undefined;

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <div className="eyebrow">EVIDENCE-BACKED LAB REPORT</div>
            <h2>LED Current-Path Investigation</h2>
          </div>
          <div className="button-row no-print">
            <ModeBadge mode={session.mode} />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={onRefresh}
            >
              {busy ? "Refreshing…" : "Refresh"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!report}
              onClick={handleExportJson}
            >
              Export JSON
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!report}
              onClick={() => window.print()}
            >
              Print Report
            </button>
          </div>
        </div>

        {!report ? (
          <div className="state-box">Loading persisted report from backend…</div>
        ) : (
          <>
            <dl className="report-meta-strip">
              <div>
                <dt>Data Source</dt>
                <dd>{report.data_source_label}</dd>
              </div>
              <div className="span-uuid">
                <dt>Session UUID</dt>
                <dd className="nowrap">{report.session.id}</dd>
              </div>
              <div>
                <dt>Persisted Samples</dt>
                <dd className="tabular">{report.sample_count}</dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd className="nowrap">{formatDateTime(report.session.started_at)}</dd>
              </div>
            </dl>

            <div className="report-kpi-grid mt-md">
              <div className="readout-cell">
                <span className="readout-label">Calibration Baseline</span>
                <span className="readout-value tabular">
                  {report.calibration
                    ? `${report.calibration.healthy_current_ma.toFixed(2)} mA`
                    : "Not calibrated"}
                </span>
                <p className="muted small">
                  {report.calibration
                    ? `Band ${report.calibration.band_low_ma.toFixed(2)}–${report.calibration.band_high_ma.toFixed(2)} mA (${report.calibration.sample_count} samples)`
                    : "Collect ≥ 20 stable ON samples."}
                </p>
              </div>

              <div className="readout-cell">
                <span className="readout-label">Fault Observation (Before Fix)</span>
                <span className="readout-value tabular">
                  {lowCurrentEvent && typeof lowCurrentEvent.evidence.median_current_ma === "number"
                    ? `${lowCurrentEvent.evidence.median_current_ma.toFixed(2)} mA`
                    : "—"}
                </span>
                <p className="muted small">
                  {lowCurrentEvent
                    ? `LED_NO_CURRENT at ${formatDateTime(lowCurrentEvent.created_at)}`
                    : "No open-path warning recorded yet."}
                </p>
              </div>

              <div className="readout-cell">
                <span className="readout-label">Latest Reading (After)</span>
                <span className="readout-value tabular">
                  {latestDiag && typeof latestDiag.evidence.median_current_ma === "number"
                    ? `${latestDiag.evidence.median_current_ma.toFixed(2)} mA`
                    : "—"}
                </span>
                <p className="muted small">
                  {latestDiag
                    ? `${latestDiag.rule_code} · ${formatDateTime(latestDiag.evaluated_at)}`
                    : "No diagnosis recorded yet."}
                </p>
              </div>

              <div className="readout-cell">
                <span className="readout-label">Verification Outcome</span>
                <span className="readout-value">
                  {recoveryVerified ? "VERIFIED RECOVERY" : latestDiag?.state.toUpperCase() ?? "PENDING"}
                </span>
                <p className="muted small">
                  {recoveryVerified
                    ? "Path moved from LED_NO_CURRENT back into the calibrated healthy band."
                    : "Complete baseline, fault observation, and healthy re-check to verify recovery."}
                </p>
              </div>
            </div>
          </>
        )}
      </section>

      {report && (
        <div className="grid-2">
          <section className="panel">
            <h3>Diagnostic Rule History ({report.diagnostic_history.length})</h3>
            {report.diagnostic_history.length === 0 ? (
              <div className="state-box">No diagnostic transitions recorded yet.</div>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>State</th>
                      <th className="nowrap">Median mA</th>
                      <th className="nowrap">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.diagnostic_history.map((ev, idx) => (
                      <tr key={`${ev.created_at}-${idx}`}>
                        <td><code>{ev.rule_code}</code></td>
                        <td>{ev.state}</td>
                        <td className="tabular nowrap">
                          {typeof ev.evidence.median_current_ma === "number"
                            ? ev.evidence.median_current_ma.toFixed(2)
                            : "—"}
                        </td>
                        <td className="small muted nowrap" title={formatDateTime(ev.created_at)}>
                          {formatTimeOnly(ev.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel">
            <h3>Learner-Confirmed Actions ({report.test_runs.length})</h3>
            {report.test_runs.length === 0 ? (
              <div className="state-box">No test proposals or confirmations recorded yet.</div>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Test Code</th>
                      <th>By</th>
                      <th>Status</th>
                      <th>Approved</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.test_runs.map((run) => (
                      <tr key={run.id}>
                        <td><code>{run.test_code}</code></td>
                        <td>{run.requested_by}</td>
                        <td>{run.status}</td>
                        <td className="small muted">{formatDateTime(run.approved_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      <section className="panel">
        <h3>Key Learning Takeaway</h3>
        <p className="muted">
          BenchMate computes current from measured shunt voltage (<code>I_mA = sense_mV / 100</code>)
          and compares rolling medians against this session&apos;s baseline. Near-zero current proves
          only that the monitored path is not conducting as expected — visual inspection and a
          fresh re-measurement confirm the fix.
        </p>
      </section>
    </div>
  );
}
