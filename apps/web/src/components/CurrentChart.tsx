import { useState } from "react";
import type { CalibrationRecord, SessionMode } from "../api/types";

export interface CurrentSamplePoint {
  sequence: number;
  currentMa: number;
  senseMv: number;
  ledOutput: boolean;
  timeLabel: string;
}

interface CurrentChartProps {
  samples: CurrentSamplePoint[];
  calibration: CalibrationRecord | null;
  mode: SessionMode;
  isStale: boolean;
}

const CHART_W = 820;
const CHART_H = 260;
const PAD_L = 58;
const PAD_R = 26;
const PAD_T = 24;
const PAD_B = 42;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

/**
 * Large, high-contrast measured current chart displaying ONLY real received samples.
 * Never animates fake waves or invents readings.
 */
export function CurrentChart({ samples, calibration, mode, isStale }: CurrentChartProps) {
  const [hoveredSeq, setHoveredSeq] = useState<number | null>(null);

  const maxSample = samples.reduce((acc, s) => Math.max(acc, s.currentMa), 0);
  const bandTop = calibration?.band_high_ma ?? 0;
  const overLimit = calibration?.over_limit_ma ?? 12.0;

  // Dynamic clean Y-axis scale rounded to an even step so tick labels are exact.
  const rawMax = Math.max(4.0, Math.ceil(Math.max(maxSample, bandTop) * 1.25));
  const yMax = rawMax <= 4 ? 4 : rawMax % 2 === 0 ? rawMax : rawMax + 1;
  const showSafetyLine = overLimit <= yMax * 1.05;

  const yToPx = (ma: number) => PAD_T + PLOT_H - (Math.max(0, Math.min(yMax, ma)) / yMax) * PLOT_H;
  const xToPx = (idx: number) =>
    samples.length <= 1
      ? PAD_L + PLOT_W / 2
      : PAD_L + (idx / (samples.length - 1)) * PLOT_W;

  const tickCount = 4;
  const yTicks = Array.from({ length: tickCount + 1 }, (_, i) => (yMax / tickCount) * i);

  const linePath =
    samples.length >= 2
      ? samples
          .map((s, i) => `${i === 0 ? "M" : "L"} ${xToPx(i).toFixed(1)} ${yToPx(s.currentMa).toFixed(1)}`)
          .join(" ")
      : "";

  const hovered = hoveredSeq !== null ? samples.find((s) => s.sequence === hoveredSeq) ?? null : null;

  return (
    <section className="panel chart-panel" aria-label="Measured LED Current Chart">
      <div className="panel-header">
        <div>
          <div className="eyebrow">
            {mode === "simulation" ? "SIMULATED CURRENT STREAM" : "PHYSICAL SHUNT CURRENT STREAM"}
          </div>
          <h2>Measured Current Over Time (mA)</h2>
        </div>
        <div className="button-row">
          {calibration && (
            <span className="pill-neutral tabular">
              Healthy band: {calibration.band_low_ma.toFixed(2)}–{calibration.band_high_ma.toFixed(2)} mA
            </span>
          )}
          <span className={`badge ${mode === "simulation" ? "badge-simulation" : "badge-physical"}`}>
            <span className="badge-dot" aria-hidden="true" />
            {mode === "simulation" ? "SIMULATION" : "PHYSICAL"}
          </span>
        </div>
      </div>

      {samples.length === 0 ? (
        <div className="chart-empty">
          <strong>No measurements plotted yet</strong>
          <p className="muted small">
            {mode === "simulation"
              ? "Click 'Measure Circuit (20 Samples)' on the breadboard above to plot real backend readings."
              : "Connect your ESP32-WROOM-32 and confirm an LED test to plot real measured current."}
          </p>
        </div>
      ) : (
        <div className="chart-wrap">
          {mode === "physical" && isStale && (
            <div className="stale-warning chart-stale" role="status">
              Last plotted sample is older than 2 s (not live).
            </div>
          )}
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="chart-svg"
            role="img"
            aria-label={`Line chart showing ${samples.length} measured current samples in milliamps`}
            onMouseLeave={() => setHoveredSeq(null)}
          >
            {/* Horizontal grid & Y-axis labels */}
            {yTicks.map((t) => {
              const py = yToPx(t);
              return (
                <g key={`yt-${t}`}>
                  <line
                    x1={PAD_L}
                    y1={py}
                    x2={CHART_W - PAD_R}
                    y2={py}
                    stroke="#e2e8f0"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_L - 10}
                    y={py + 4}
                    textAnchor="end"
                    fontSize="11.5"
                    fill="#64748b"
                    fontFamily="ui-monospace, monospace"
                  >
                    {Number.isInteger(t) ? t.toFixed(0) : t.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {/* Shaded calibrated healthy band */}
            {calibration && (
              <g>
                <rect
                  x={PAD_L}
                  y={yToPx(calibration.band_high_ma)}
                  width={PLOT_W}
                  height={Math.max(2, yToPx(calibration.band_low_ma) - yToPx(calibration.band_high_ma))}
                  fill="rgba(16, 185, 129, 0.14)"
                  stroke="rgba(16, 185, 129, 0.45)"
                  strokeWidth="1"
                  strokeDasharray="4 3"
                />
                <text
                  x={CHART_W - PAD_R - 6}
                  y={yToPx(calibration.band_high_ma) + 14}
                  textAnchor="end"
                  fontSize="10.5"
                  fontWeight="700"
                  fill="#047857"
                >
                  Calibrated Healthy Band
                </text>
              </g>
            )}

            {/* Safety limit dashed line (when in visible scale) */}
            {showSafetyLine && (
              <g>
                <line
                  x1={PAD_L}
                  y1={yToPx(overLimit)}
                  x2={CHART_W - PAD_R}
                  y2={yToPx(overLimit)}
                  stroke="#dc2626"
                  strokeWidth="1.4"
                  strokeDasharray="6 4"
                />
                <text
                  x={PAD_L + 8}
                  y={yToPx(overLimit) - 5}
                  fontSize="10"
                  fontWeight="700"
                  fill="#b91c1c"
                >
                  Safety Limit ({overLimit.toFixed(1)} mA)
                </text>
              </g>
            )}

            {/* Axes */}
            <line x1={PAD_L} y1={PAD_T} x2={PAD_L} y2={PAD_T + PLOT_H} stroke="#94a3b8" strokeWidth="1.4" />
            <line x1={PAD_L} y1={PAD_T + PLOT_H} x2={CHART_W - PAD_R} y2={PAD_T + PLOT_H} stroke="#94a3b8" strokeWidth="1.4" />

            {/* Y-axis title */}
            <text
              x={16}
              y={PAD_T + PLOT_H / 2}
              transform={`rotate(-90 16 ${PAD_T + PLOT_H / 2})`}
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="700"
              fill="#475569"
            >
              Current (mA)
            </text>

            {/* X-axis label */}
            <text
              x={PAD_L + PLOT_W / 2}
              y={CHART_H - 10}
              textAnchor="middle"
              fontSize="11.5"
              fontWeight="600"
              fill="#475569"
            >
              Sample Sequence (#{samples[0].sequence} → #{samples[samples.length - 1].sequence})
            </text>

            {/* Plotted real data curve */}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke={mode === "simulation" ? "#d97706" : "#0284c7"}
                strokeWidth="2.6"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Data point markers */}
            {samples.map((s, i) => {
              const cx = xToPx(i);
              const cy = yToPx(s.currentMa);
              const isHot = hoveredSeq === s.sequence;
              const color =
                s.currentMa >= overLimit
                  ? "#dc2626"
                  : calibration && s.ledOutput && s.currentMa >= calibration.band_low_ma && s.currentMa <= calibration.band_high_ma
                    ? "#059669"
                    : calibration && s.ledOutput && s.currentMa < calibration.band_low_ma
                      ? "#d97706"
                      : mode === "simulation"
                        ? "#d97706"
                        : "#0284c7";
              return (
                <g
                  key={`pt-${s.sequence}-${i}`}
                  onMouseEnter={() => setHoveredSeq(s.sequence)}
                  onMouseLeave={() => setHoveredSeq((cur) => (cur === s.sequence ? null : cur))}
                >
                  <circle cx={cx} cy={cy} r={isHot ? 7 : 4.2} fill={color} stroke="#ffffff" strokeWidth="1.6" />
                  <circle cx={cx} cy={cy} r="12" fill="transparent" />
                </g>
              );
            })}
          </svg>

          <div className="chart-footer small muted tabular">
            {hovered ? (
              <span>
                <strong>Sample #{hovered.sequence}:</strong> {hovered.currentMa.toFixed(2)} mA ·{" "}
                {hovered.senseMv.toFixed(0)} mV · LED {hovered.ledOutput ? "ON" : "OFF"} ·{" "}
                {hovered.timeLabel}
              </span>
            ) : (
              <span>
                Showing {samples.length} real backend sample(s). Hover any point for exact voltage &amp; current.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
