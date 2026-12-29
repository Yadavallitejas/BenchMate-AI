import { useEffect, useMemo, useRef, useState } from "react";
import {
  ALL_ROWS,
  BREADBOARD_COLS,
  BOT_ROWS,
  ESP32_PINS,
  TOP_ROWS,
  WIRE_COLORS,
  createHealthyStarterState,
  evaluateBreadboardCircuit,
  getHolesOnSameStrip,
  holeId,
  parseHoleId,
  type BreadboardRow,
  type BreadboardState,
  type ComponentId,
  type WireColor,
} from "../simulation/breadboardCircuit";

interface InteractiveBreadboardProps {
  mode: "physical" | "simulation";
  ledEnergized: boolean;
  measuredCurrentMa: number | null;
  state: BreadboardState;
  onChange: (next: BreadboardState) => void;
  onMeasureCircuit?: (scenario: "healthy_led_path" | "open_led_path", count: number, ledOn: boolean) => void;
  busy?: boolean;
}

const VIEW_W = 980;
const VIEW_H = 496;

// Breadboard geometry constants (clean non-overlapping vertical pitch)
const BB_X = 338;
const BB_Y = 44;
const BB_W = 608;
const BB_H = 404;
const COL_START_X = BB_X + 60;
const COL_STEP = 31;

const RAIL_TOP_PLUS_Y = BB_Y + 24;
const RAIL_TOP_MINUS_Y = BB_Y + 46;
const TOP_ROW_START_Y = BB_Y + 92;
const ROW_STEP = 22;
const BOT_ROW_START_Y = BB_Y + 232;
const RAIL_BOT_PLUS_Y = BB_Y + 358;
const RAIL_BOT_MINUS_Y = BB_Y + 380;

// ESP32 pin header coordinates (right edge of DevKit PCB, vertically centered)
const ESP_X = 32;
const ESP_Y = 84;
const ESP_W = 228;
const ESP_H = 324;
const ESP_PIN_X = ESP_X + ESP_W - 14;
const ESP_PIN_YS = [134, 178, 222, 266, 310, 354];

function getPinCoords(pinId: string): { x: number; y: number } | null {
  const espIdx = ESP32_PINS.findIndex((p) => p.id === pinId);
  if (espIdx >= 0) {
    return { x: ESP_PIN_X, y: ESP_PIN_YS[espIdx] };
  }
  const railMatch = /^rail:(top|bot):([+-]):(\d+)$/.exec(pinId);
  if (railMatch) {
    const col = Number(railMatch[3]);
    const y =
      railMatch[1] === "top"
        ? railMatch[2] === "+"
          ? RAIL_TOP_PLUS_Y
          : RAIL_TOP_MINUS_Y
        : railMatch[2] === "+"
          ? RAIL_BOT_PLUS_Y
          : RAIL_BOT_MINUS_Y;
    return { x: COL_START_X + (col - 1) * COL_STEP, y };
  }
  const parsed = parseHoleId(pinId);
  if (!parsed) return null;
  const x = COL_START_X + (parsed.col - 1) * COL_STEP;
  const topIdx = TOP_ROWS.indexOf(parsed.row);
  if (topIdx >= 0) return { x, y: TOP_ROW_START_Y + topIdx * ROW_STEP };
  const botIdx = BOT_ROWS.indexOf(parsed.row);
  return { x, y: BOT_ROW_START_Y + botIdx * ROW_STEP };
}

function findNearestHole(svgX: number, svgY: number, maxDist = 26): string | null {
  let best: string | null = null;
  let bestD2 = maxDist * maxDist;

  for (const row of ALL_ROWS) {
    for (let col = 1; col <= BREADBOARD_COLS; col += 1) {
      const id = holeId(row, col);
      const pt = getPinCoords(id);
      if (!pt) continue;
      const dx = pt.x - svgX;
      const dy = pt.y - svgY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = id;
      }
    }
  }
  return best;
}

function buildWirePath(a: { x: number; y: number }, b: { x: number; y: number }, indexSeed = 0): string {
  // Route ESP32-to-breadboard wires gracefully above the top edge so column numbers stay readable.
  const crossesGap = (a.x < BB_X && b.x >= BB_X) || (b.x < BB_X && a.x >= BB_X);
  if (crossesGap) {
    const channelY = Math.min(BB_Y - 12 - (indexSeed % 3) * 10, a.y - 16, b.y - 16);
    const c1x = a.x + (b.x - a.x) * 0.16;
    const c2x = b.x - (b.x - a.x) * 0.16;
    return `M ${a.x} ${a.y} C ${c1x} ${channelY}, ${c2x} ${channelY}, ${b.x} ${b.y}`;
  }
  const dx = Math.abs(b.x - a.x);
  const arcLift = Math.min(62, Math.max(24, dx * 0.22)) + (indexSeed % 3) * 6;
  const midY = Math.min(a.y, b.y) - arcLift * 0.55;
  const c1x = a.x + (b.x - a.x) * 0.22;
  const c2x = b.x - (b.x - a.x) * 0.22;
  return `M ${a.x} ${a.y} C ${c1x} ${midY}, ${c2x} ${midY}, ${b.x} ${b.y}`;
}

export function InteractiveBreadboard({
  mode,
  ledEnergized,
  measuredCurrentMa,
  state,
  onChange,
  onMeasureCircuit,
  busy = false,
}: InteractiveBreadboardProps) {
  const isReadOnlyGuide = mode === "physical";
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [wireColor, setWireColor] = useState<WireColor>("#f97316");
  const [wireStart, setWireStart] = useState<string | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [hoveredPin, setHoveredPin] = useState<string | null>(null);
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  const [selectedCompId, setSelectedCompId] = useState<ComponentId | null>(null);
  const [draggingComp, setDraggingComp] = useState<{
    id: ComponentId;
    grabOffsetX: number;
    grabOffsetY: number;
    colSpan: number;
    rowOffset: number;
    currentX: number;
    currentY: number;
  } | null>(null);

  const evaluation = useMemo(() => evaluateBreadboardCircuit(state), [state]);
  const stripHighlights = useMemo(
    () => new Set(hoveredPin ? getHolesOnSameStrip(hoveredPin) : []),
    [hoveredPin]
  );

  // LED glows realistically ONLY when output is energized AND path conducts forward (or real current > 0.2 mA).
  const ledIsGlowing =
    mode === "simulation"
      ? ledEnergized && evaluation.status === "healthy"
      : ledEnergized && typeof measuredCurrentMa === "number" && measuredCurrentMa > 0.2;

  const toSvgCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * VIEW_W,
      y: ((clientY - rect.top) / rect.height) * VIEW_H,
    };
  };

  // Keyboard shortcuts: Esc cancels wire, Delete removes wire, R flips LED.
  useEffect(() => {
    if (isReadOnlyGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape") {
        setWireStart(null);
        setSelectedWireId(null);
        setSelectedCompId(null);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedWireId) {
        e.preventDefault();
        onChange({ ...state, wires: state.wires.filter((w) => w.id !== selectedWireId) });
        setSelectedWireId(null);
      } else if (e.key.toLowerCase() === "r" && selectedCompId === "led") {
        const led = state.components.led;
        onChange({
          ...state,
          components: {
            ...state.components,
            led: { ...led, pinA: led.pinB, pinB: led.pinA, flipped: !led.flipped },
          },
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isReadOnlyGuide, onChange, selectedCompId, selectedWireId, state]);

  const handlePinClick = (pinId: string) => {
    if (isReadOnlyGuide || draggingComp) return;
    setSelectedWireId(null);
    setSelectedCompId(null);

    if (!wireStart) {
      setWireStart(pinId);
      return;
    }
    if (wireStart === pinId) {
      setWireStart(null);
      return;
    }
    // Avoid exact duplicate wire between same two pins.
    const exists = state.wires.some(
      (w) =>
        (w.from === wireStart && w.to === pinId) || (w.from === pinId && w.to === wireStart)
    );
    if (!exists) {
      const id = `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      onChange({
        ...state,
        wires: [...state.wires, { id, from: wireStart, to: pinId, color: wireColor }],
      });
    }
    setWireStart(null);
  };

  const handleCompPointerDown = (e: React.PointerEvent, id: ComponentId) => {
    if (isReadOnlyGuide) return;
    e.stopPropagation();
    const comp = state.components[id];
    const pA = getPinCoords(comp.pinA);
    const pB = getPinCoords(comp.pinB);
    const hA = parseHoleId(comp.pinA);
    const hB = parseHoleId(comp.pinB);
    if (!pA || !pB || !hA || !hB) return;

    const pt = toSvgCoords(e.clientX, e.clientY);
    const midX = (pA.x + pB.x) / 2;
    const midY = (pA.y + pB.y) / 2;
    setWireStart(null);
    setSelectedWireId(null);
    setSelectedCompId(id);
    setDraggingComp({
      id,
      grabOffsetX: pt.x - midX,
      grabOffsetY: pt.y - midY,
      colSpan: hB.col - hA.col,
      rowOffset: ALL_ROWS.indexOf(hB.row) - ALL_ROWS.indexOf(hA.row),
      currentX: midX,
      currentY: midY,
    });
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = toSvgCoords(e.clientX, e.clientY);
    setPointer(pt);
    if (draggingComp) {
      setDraggingComp((prev) =>
        prev
          ? {
              ...prev,
              currentX: pt.x - prev.grabOffsetX,
              currentY: pt.y - prev.grabOffsetY,
            }
          : null
      );
    }
  };

  const handleSvgPointerUp = () => {
    if (!draggingComp) return;
    const halfSpanPx = (draggingComp.colSpan * COL_STEP) / 2;
    const targetPinA = findNearestHole(draggingComp.currentX - halfSpanPx, draggingComp.currentY, 32);
    if (targetPinA) {
      const hA = parseHoleId(targetPinA);
      if (hA) {
        const targetColB = hA.col + draggingComp.colSpan;
        const targetRowIdxB = ALL_ROWS.indexOf(hA.row) + draggingComp.rowOffset;
        if (
          targetColB >= 1 &&
          targetColB <= BREADBOARD_COLS &&
          targetRowIdxB >= 0 &&
          targetRowIdxB < ALL_ROWS.length
        ) {
          const targetPinB = holeId(ALL_ROWS[targetRowIdxB] as BreadboardRow, targetColB);
          if (targetPinA !== targetPinB) {
            onChange({
              ...state,
              components: {
                ...state.components,
                [draggingComp.id]: {
                  ...state.components[draggingComp.id],
                  pinA: targetPinA,
                  pinB: targetPinB,
                },
              },
            });
          }
        }
      }
    }
    setDraggingComp(null);
  };

  const handleFlipLed = () => {
    const led = state.components.led;
    onChange({
      ...state,
      components: {
        ...state.components,
        led: { ...led, pinA: led.pinB, pinB: led.pinA, flipped: !led.flipped },
      },
    });
  };

  const handleRemoveSelectedWire = () => {
    if (!selectedWireId) return;
    onChange({ ...state, wires: state.wires.filter((w) => w.id !== selectedWireId) });
    setSelectedWireId(null);
  };

  const handleUnplugOneJumper = () => {
    const target = state.wires.find((w) => w.id === "w-gnd") ?? state.wires[state.wires.length - 1];
    if (!target) return;
    onChange({ ...state, wires: state.wires.filter((w) => w.id !== target.id) });
    setSelectedWireId(null);
  };

  const renderResistor = (id: "r470" | "r100") => {
    const comp = state.components[id];
    const pA = getPinCoords(comp.pinA);
    const pB = getPinCoords(comp.pinB);
    if (!pA || !pB) return null;

    const isDragging = draggingComp?.id === id;
    const midX = isDragging ? draggingComp.currentX : (pA.x + pB.x) / 2;
    const midY = isDragging ? draggingComp.currentY : (pA.y + pB.y) / 2;
    const halfW = Math.max(36, Math.abs(pB.x - pA.x) / 2);
    const is470 = id === "r470";
    // Authentic 4-band color codes: 470Ω (Yellow-Violet-Brown-Gold), 100Ω (Brown-Black-Brown-Gold)
    const bands = is470
      ? ["#facc15", "#7c3aed", "#92400e", "#d4af37"]
      : ["#92400e", "#111827", "#92400e", "#d4af37"];
    const selected = selectedCompId === id;

    return (
      <g
        key={id}
        className={`bb-component ${isReadOnlyGuide ? "" : "draggable"} ${isDragging ? "is-dragging" : ""}`}
        onPointerDown={(e) => handleCompPointerDown(e, id)}
        onClick={(e) => {
          e.stopPropagation();
          if (!isReadOnlyGuide) setSelectedCompId(id);
        }}
        role="group"
        aria-label={`${comp.label}, drag to reposition on breadboard`}
      >
        <title>{`${comp.label} — drag body to snap onto breadboard holes`}</title>
        {/* Axial bent metallic leads */}
        {!isDragging && (
          <>
            <line x1={pA.x} y1={pA.y} x2={midX - 28} y2={midY} stroke="#94a3b8" strokeWidth="3.5" strokeLinecap="round" />
            <line x1={midX + 28} y1={midY} x2={pB.x} y2={pB.y} stroke="#94a3b8" strokeWidth="3.5" strokeLinecap="round" />
            <circle cx={pA.x} cy={pA.y} r="4" fill="#cbd5e1" stroke="#475569" strokeWidth="1" />
            <circle cx={pB.x} cy={pB.y} r="4" fill="#cbd5e1" stroke="#475569" strokeWidth="1" />
          </>
        )}
        {/* Realistic 3D shadow */}
        <rect
          x={midX - 28}
          y={midY - 8 + (isDragging ? 10 : 5)}
          width={56}
          height={18}
          rx={9}
          fill="rgba(15, 23, 42, 0.24)"
        />
        {/* Ceramic resistor body */}
        <rect
          x={midX - 28}
          y={midY - 10}
          width={56}
          height={20}
          rx={8}
          fill="url(#resistor-body)"
          stroke={selected ? "#2563eb" : "#b89f78"}
          strokeWidth={selected ? 2.2 : 1.1}
        />
        {/* Color bands */}
        {bands.map((color, idx) => (
          <rect
            key={idx}
            x={midX - 18 + idx * 10}
            y={midY - 9.5}
            width={idx === 3 ? 4 : 5}
            height={19}
            fill={color}
          />
        ))}
        {/* Specular highlight */}
        <rect
          x={midX - 24}
          y={midY - 7.5}
          width={48}
          height={4}
          rx={2}
          fill="rgba(255,255,255,0.45)"
        />
        {/* Clean value label */}
        <g transform={`translate(${midX}, ${midY - 18})`}>
          <rect x={-26} y={-11} width={52} height={15} rx={4} fill="rgba(255,255,255,0.92)" stroke="#cbd5e1" strokeWidth="0.9" />
          <text textAnchor="middle" y={0} fontSize="9.5" fontWeight="700" fontFamily="ui-monospace, monospace" fill="#0f172a">
            {is470 ? "470 Ω" : "100 Ω"}
          </text>
        </g>
        {/* Invisible wider drag hit target */}
        <rect x={midX - halfW} y={midY - 16} width={halfW * 2} height={32} fill="transparent" />
      </g>
    );
  };

  const renderLed = () => {
    const comp = state.components.led;
    const pA = getPinCoords(comp.pinA); // Anode (+)
    const pB = getPinCoords(comp.pinB); // Cathode (-)
    if (!pA || !pB) return null;

    const isDragging = draggingComp?.id === "led";
    const midX = isDragging ? draggingComp.currentX : (pA.x + pB.x) / 2;
    const midY = isDragging ? draggingComp.currentY : (pA.y + pB.y) / 2;
    const selected = selectedCompId === "led";
    const anodeLeft = pA.x <= pB.x;

    return (
      <g
        key="led"
        className={`bb-component ${isReadOnlyGuide ? "" : "draggable"} ${isDragging ? "is-dragging" : ""}`}
        onPointerDown={(e) => handleCompPointerDown(e, "led")}
        onClick={(e) => {
          e.stopPropagation();
          if (!isReadOnlyGuide) setSelectedCompId("led");
        }}
        role="group"
        aria-label={`Red LED, ${anodeLeft ? "anode on left" : "anode on right (reversed)"}, drag to move or click Flip LED`}
      >
        <title>Red LED — drag to reposition, select & press R (or Flip LED) to reverse polarity</title>
        {/* Realistic glow halo ONLY when actually forward-conducting */}
        {ledIsGlowing && (
          <circle cx={midX} cy={midY - 14} r="36" fill="url(#led-glow)" pointerEvents="none" />
        )}
        {/* Bent metallic legs */}
        {!isDragging && (
          <>
            <path d={`M ${pA.x} ${pA.y} L ${pA.x} ${midY - 6} L ${midX + (anodeLeft ? -6 : 6)} ${midY - 6}`} fill="none" stroke="#94a3b8" strokeWidth="3" strokeLinecap="round" />
            <path d={`M ${pB.x} ${pB.y} L ${pB.x} ${midY - 6} L ${midX + (anodeLeft ? 6 : -6)} ${midY - 6}`} fill="none" stroke="#64748b" strokeWidth="3" strokeLinecap="round" />
            <circle cx={pA.x} cy={pA.y} r="4" fill="#cbd5e1" stroke="#475569" strokeWidth="1" />
            <circle cx={pB.x} cy={pB.y} r="4" fill="#cbd5e1" stroke="#475569" strokeWidth="1" />
          </>
        )}
        {/* Cast shadow */}
        <ellipse cx={midX} cy={midY + (isDragging ? 10 : 4)} rx="17" ry="6" fill="rgba(15,23,42,0.22)" />
        {/* 5mm translucent red LED dome */}
        <path
          d={`M ${midX - 15} ${midY - 6} L ${midX - 15} ${midY - 22} A 15 15 0 1 1 ${midX + 15} ${midY - 22} L ${midX + 15} ${midY - 6} Z`}
          fill={ledIsGlowing ? "url(#led-dome-on)" : "url(#led-dome-off)"}
          stroke={selected ? "#2563eb" : "#991b1b"}
          strokeWidth={selected ? 2.4 : 1.2}
        />
        {/* Rim flange */}
        <rect
          x={midX - 17}
          y={midY - 8}
          width={34}
          height={5}
          rx={2}
          fill={ledIsGlowing ? "#f87171" : "#b91c1c"}
        />
        {/* Glossy specular arc */}
        <path
          d={`M ${midX - 8} ${midY - 26} A 8 8 0 0 1 ${midX + 2} ${midY - 30}`}
          fill="none"
          stroke="rgba(255,255,255,0.78)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        {/* Polarity badge */}
        <g transform={`translate(${midX}, ${midY - 43})`}>
          <rect x={-30} y={-11} width={60} height={15} rx={4} fill="rgba(255,255,255,0.95)" stroke={comp.flipped ? "#d97706" : "#cbd5e1"} strokeWidth="1" />
          <text textAnchor="middle" y={0} fontSize="9.2" fontWeight="700" fontFamily="ui-monospace, monospace" fill={comp.flipped ? "#b45309" : "#0f172a"}>
            {anodeLeft ? "+ LED −" : "− LED +"}
          </text>
        </g>
      </g>
    );
  };

  return (
    <section className="panel workbench-panel" aria-label="Interactive 3D Breadboard Workbench">
      <div className="panel-header">
        <div>
          <div className="eyebrow">
            {isReadOnlyGuide
              ? "PHYSICAL MODE · VISUAL WIRING GUIDE"
              : "SIMULATION MODE · INTERACTIVE BREADBOARD"}
          </div>
          <h2>
            {isReadOnlyGuide
              ? "ESP32-WROOM-32 Wiring Guide"
              : "Interactive Circuit Workbench"}
          </h2>
        </div>

        <span className={`status-chip status-${evaluation.status}`}>
          {evaluation.status === "healthy"
            ? "Circuit Ready"
            : evaluation.status === "safety_blocked"
              ? "Safety Blocked"
              : "Open Path"}
        </span>
      </div>

      {/* Clear minimalist toolbar */}
      {!isReadOnlyGuide && (
        <div className="wb-toolbar">
          <div className="wb-color-group" role="group" aria-label="Jumper wire color">
            <span className="wb-tool-label">Wire:</span>
            {WIRE_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                title={`${c.name} jumper wire`}
                aria-label={`${c.name} wire color`}
                aria-pressed={wireColor === c.hex}
                className={`color-swatch ${wireColor === c.hex ? "active" : ""}`}
                style={{ backgroundColor: c.hex }}
                onClick={() => setWireColor(c.hex)}
              />
            ))}
          </div>

          <div className="button-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleFlipLed}
              title="Reverse the LED anode and cathode polarity"
            >
              Flip LED (+/−)
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!selectedWireId}
              onClick={handleRemoveSelectedWire}
            >
              Delete Wire
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={state.wires.length === 0}
              onClick={handleUnplugOneJumper}
            >
              Unplug 1 Wire
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                onChange(createHealthyStarterState());
                setWireStart(null);
                setSelectedWireId(null);
              }}
            >
              Reset Wiring
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                onChange({ ...state, wires: [] });
                setWireStart(null);
                setSelectedWireId(null);
              }}
            >
              Clear Wires
            </button>
          </div>
        </div>
      )}

      {/* Spacious 3D perspective SVG canvas */}
      <div className="bb-stage">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="bb-svg"
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerUp}
          onClick={() => {
            setWireStart(null);
            setSelectedWireId(null);
            setSelectedCompId(null);
          }}
        >
          <defs>
            <linearGradient id="pcb-body" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#26303d" />
              <stop offset="100%" stopColor="#141a22" />
            </linearGradient>
            <linearGradient id="rf-shield" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#e2e8f0" />
              <stop offset="50%" stopColor="#cbd5e1" />
              <stop offset="100%" stopColor="#94a3b8" />
            </linearGradient>
            <linearGradient id="bb-surface" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fcfcfa" />
              <stop offset="100%" stopColor="#efede6" />
            </linearGradient>
            <linearGradient id="resistor-body" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f3dfb8" />
              <stop offset="60%" stopColor="#d9b984" />
              <stop offset="100%" stopColor="#b08e59" />
            </linearGradient>
            <radialGradient id="led-dome-on" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#fecaca" />
              <stop offset="45%" stopColor="#ef4444" />
              <stop offset="100%" stopColor="#991b1b" />
            </radialGradient>
            <radialGradient id="led-dome-off" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#f87171" stopOpacity="0.88" />
              <stop offset="65%" stopColor="#b91c1c" stopOpacity="0.92" />
              <stop offset="100%" stopColor="#7f1d1d" stopOpacity="0.96" />
            </radialGradient>
            <radialGradient id="led-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ef4444" stopOpacity="0.65" />
              <stop offset="55%" stopColor="#f87171" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </radialGradient>
            <filter id="soft-shadow" x="-10%" y="-10%" width="130%" height="140%">
              <feDropShadow dx="0" dy="10" stdDeviation="10" floodColor="#0f172a" floodOpacity="0.18" />
            </filter>
          </defs>

          {/* Subtle studio desk surface */}
          <rect x="0" y="0" width={VIEW_W} height={VIEW_H} rx="14" fill="#e9edf3" />
          <g opacity="0.45">
            {Array.from({ length: 24 }, (_, idx) => (
              <line
                key={`gx-${idx}`}
                x1={idx * 42}
                y1="0"
                x2={idx * 42}
                y2={VIEW_H}
                stroke="#cbd5e1"
                strokeWidth="0.6"
              />
            ))}
            {Array.from({ length: 11 }, (_, idx) => (
              <line
                key={`gy-${idx}`}
                x1="0"
                y1={idx * 42}
                x2={VIEW_W}
                y2={idx * 42}
                stroke="#cbd5e1"
                strokeWidth="0.6"
              />
            ))}
          </g>

          {/* 3D ESP32-WROOM-32 DevKit V1 */}
          <g filter="url(#soft-shadow)">
            {/* Extruded PCB thickness */}
            <rect x={ESP_X} y={ESP_Y + 8} width={ESP_W} height={ESP_H} rx="12" fill="#0b0f14" />
            <rect x={ESP_X} y={ESP_Y} width={ESP_W} height={ESP_H} rx="12" fill="url(#pcb-body)" stroke="#334155" strokeWidth="1.5" />
            {/* PCB Antenna trace */}
            <rect x={ESP_X + 46} y={ESP_Y + 12} width="108" height="30" rx="4" fill="#1e293b" stroke="#475569" strokeWidth="0.8" />
            <path
              d={`M ${ESP_X + 58} ${ESP_Y + 34} V ${ESP_Y + 18} H ${ESP_X + 76} V ${ESP_Y + 34} H ${ESP_X + 94} V ${ESP_Y + 18} H ${ESP_X + 112} V ${ESP_Y + 34} H ${ESP_X + 130} V ${ESP_Y + 18} H ${ESP_X + 144}`}
              fill="none"
              stroke="#d4af37"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            {/* Brushed metal RF shield */}
            <rect x={ESP_X + 40} y={ESP_Y + 46} width="120" height="122" rx="5" fill="url(#rf-shield)" stroke="#64748b" strokeWidth="1.2" />
            <text x={ESP_X + 100} y={ESP_Y + 98} textAnchor="middle" fontSize="11.5" fontWeight="800" fill="#1e293b" fontFamily="ui-sans-serif, system-ui">
              ESP32
            </text>
            <text x={ESP_X + 100} y={ESP_Y + 114} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#334155" fontFamily="ui-monospace, monospace">
              WROOM-32
            </text>
            <text x={ESP_X + 100} y={ESP_Y + 130} textAnchor="middle" fontSize="7.8" fill="#475569" fontFamily="ui-monospace, monospace">
              3.3 V LOGIC ONLY
            </text>

            {/* Power indicator LED */}
            <circle cx={ESP_X + 58} cy={ESP_Y + 266} r="4" fill="#ef4444" opacity="0.9" />
            <text x={ESP_X + 68} y={ESP_Y + 269} fontSize="8" fill="#cbd5e1" fontFamily="ui-monospace, monospace">
              PWR
            </text>

            {/* Tactile EN / BOOT switches */}
            <rect x={ESP_X + 48} y={ESP_Y + 286} width="26" height="18" rx="3" fill="#475569" stroke="#94a3b8" strokeWidth="0.9" />
            <circle cx={ESP_X + 61} cy={ESP_Y + 295} r="5" fill="#1e293b" />
            <rect x={ESP_X + 126} y={ESP_Y + 286} width="26" height="18" rx="3" fill="#475569" stroke="#94a3b8" strokeWidth="0.9" />
            <circle cx={ESP_X + 139} cy={ESP_Y + 295} r="5" fill="#1e293b" />

            {/* Micro-USB port */}
            <rect x={ESP_X + 76} y={ESP_Y + ESP_H - 12} width="48" height="18" rx="3" fill="#cbd5e1" stroke="#475569" strokeWidth="1" />

            {/* Clickable golden header pins */}
            {ESP32_PINS.map((pin, idx) => {
              const py = ESP_PIN_YS[idx];
              const isStart = wireStart === pin.id;
              const isHot = hoveredPin === pin.id;
              return (
                <g
                  key={pin.id}
                  className={isReadOnlyGuide ? "" : "bb-hole"}
                  onMouseEnter={() => setHoveredPin(pin.id)}
                  onMouseLeave={() => setHoveredPin(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    handlePinClick(pin.id);
                  }}
                >
                  <text
                    x={ESP_PIN_X - 18}
                    y={py + 4}
                    textAnchor="end"
                    fontSize="10.5"
                    fontWeight="700"
                    fill={pin.id === "esp:GPIO18" ? "#fdba74" : pin.id === "esp:GPIO34" ? "#ddd6fe" : "#e2e8f0"}
                    fontFamily="ui-monospace, monospace"
                  >
                    {pin.label}
                  </text>
                  <rect
                    x={ESP_PIN_X - 9}
                    y={py - 9}
                    width="18"
                    height="18"
                    rx="3"
                    fill={isStart ? "#2563eb" : isHot ? "#f59e0b" : "#334155"}
                    stroke="#eab308"
                    strokeWidth="1.2"
                  />
                  <circle cx={ESP_PIN_X} cy={py} r="4.5" fill="#facc15" />
                  <circle cx={ESP_PIN_X} cy={py} r="13" fill="transparent" />
                </g>
              );
            })}
          </g>

          {/* 3D Molded Half-Size Solderless Breadboard */}
          <g filter="url(#soft-shadow)">
            {/* Extruded ABS side skirt */}
            <rect x={BB_X} y={BB_Y + 9} width={BB_W} height={BB_H} rx="12" fill="#cbd5e1" />
            <rect x={BB_X} y={BB_Y} width={BB_W} height={BB_H} rx="12" fill="url(#bb-surface)" stroke="#cbd5e1" strokeWidth="1.5" />

            {/* Power rail color lines */}
            <line x1={COL_START_X - 10} y1={RAIL_TOP_PLUS_Y - 12} x2={COL_START_X + (BREADBOARD_COLS - 1) * COL_STEP + 10} y2={RAIL_TOP_PLUS_Y - 12} stroke="#ef4444" strokeWidth="2.2" strokeLinecap="round" />
            <line x1={COL_START_X - 10} y1={RAIL_TOP_MINUS_Y + 12} x2={COL_START_X + (BREADBOARD_COLS - 1) * COL_STEP + 10} y2={RAIL_TOP_MINUS_Y + 12} stroke="#3b82f6" strokeWidth="2.2" strokeLinecap="round" />
            <line x1={COL_START_X - 10} y1={RAIL_BOT_PLUS_Y - 12} x2={COL_START_X + (BREADBOARD_COLS - 1) * COL_STEP + 10} y2={RAIL_BOT_PLUS_Y - 12} stroke="#ef4444" strokeWidth="2.2" strokeLinecap="round" />
            <line x1={COL_START_X - 10} y1={RAIL_BOT_MINUS_Y + 12} x2={COL_START_X + (BREADBOARD_COLS - 1) * COL_STEP + 10} y2={RAIL_BOT_MINUS_Y + 12} stroke="#3b82f6" strokeWidth="2.2" strokeLinecap="round" />
            <text x={BB_X + 26} y={RAIL_TOP_PLUS_Y + 4} textAnchor="middle" fontSize="13" fontWeight="700" fill="#dc2626">+</text>
            <text x={BB_X + 26} y={RAIL_TOP_MINUS_Y + 4} textAnchor="middle" fontSize="13" fontWeight="700" fill="#2563eb">−</text>
            <text x={BB_X + 26} y={RAIL_BOT_PLUS_Y + 4} textAnchor="middle" fontSize="13" fontWeight="700" fill="#dc2626">+</text>
            <text x={BB_X + 26} y={RAIL_BOT_MINUS_Y + 4} textAnchor="middle" fontSize="13" fontWeight="700" fill="#2563eb">−</text>

            {/* Recessed center DIP ravine */}
            <rect x={BB_X + 18} y={BB_Y + 198} width={BB_W - 36} height="16" rx="3" fill="#e2e0d8" stroke="#d5d3ca" strokeWidth="0.9" />

            {/* Column numbers (above top row a) */}
            {Array.from({ length: BREADBOARD_COLS }, (_, i) => {
              const col = i + 1;
              const cx = COL_START_X + i * COL_STEP;
              return (
                <text
                  key={`cn-${col}`}
                  x={cx}
                  y={BB_Y + 75}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="700"
                  fill="#475569"
                  fontFamily="ui-monospace, monospace"
                >
                  {col}
                </text>
              );
            })}

            {/* Row labels */}
            {TOP_ROWS.map((row, idx) => (
              <text key={`rl-${row}`} x={BB_X + 26} y={TOP_ROW_START_Y + idx * ROW_STEP + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#64748b" fontFamily="ui-monospace, monospace">
                {row}
              </text>
            ))}
            {BOT_ROWS.map((row, idx) => (
              <text key={`rl-${row}`} x={BB_X + 26} y={BOT_ROW_START_Y + idx * ROW_STEP + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#64748b" fontFamily="ui-monospace, monospace">
                {row}
              </text>
            ))}

            {/* Power rail holes */}
            {(["top", "bot"] as const).map((half) =>
              (["+", "-"] as const).map((pol) =>
                Array.from({ length: BREADBOARD_COLS }, (_, i) => {
                  const col = i + 1;
                  const id = `rail:${half}:${pol}:${col}`;
                  const pt = getPinCoords(id)!;
                  const inStrip = stripHighlights.has(id);
                  return (
                    <g
                      key={id}
                      className={isReadOnlyGuide ? "" : "bb-hole"}
                      onMouseEnter={() => setHoveredPin(id)}
                      onMouseLeave={() => setHoveredPin(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePinClick(id);
                      }}
                    >
                      {inStrip && <circle cx={pt.x} cy={pt.y} r="7.5" fill="rgba(245,158,11,0.28)" />}
                      <rect x={pt.x - 4.2} y={pt.y - 4.2} width="8.4" height="8.4" rx="1.5" fill={wireStart === id ? "#2563eb" : "#2d3748"} />
                      <circle cx={pt.x} cy={pt.y} r="10" fill="transparent" />
                    </g>
                  );
                })
              )
            )}

            {/* Main tie-point pinhole grid */}
            {ALL_ROWS.map((row) =>
              Array.from({ length: BREADBOARD_COLS }, (_, i) => {
                const col = i + 1;
                const id = holeId(row, col);
                const pt = getPinCoords(id)!;
                const inStrip = stripHighlights.has(id);
                const isStart = wireStart === id;
                return (
                  <g
                    key={id}
                    className={isReadOnlyGuide ? "" : "bb-hole"}
                    onMouseEnter={() => setHoveredPin(id)}
                    onMouseLeave={() => setHoveredPin(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePinClick(id);
                    }}
                  >
                    {inStrip && (
                      <rect
                        x={pt.x - 7}
                        y={pt.y - 7}
                        width="14"
                        height="14"
                        rx="3"
                        fill="rgba(16, 185, 129, 0.25)"
                        stroke="rgba(16, 185, 129, 0.7)"
                        strokeWidth="1"
                      />
                    )}
                    <rect
                      x={pt.x - 4.6}
                      y={pt.y - 4.6}
                      width="9.2"
                      height="9.2"
                      rx="1.6"
                      fill={isStart ? "#2563eb" : "#262f3b"}
                      stroke={isStart ? "#93c5fd" : "#94a3b8"}
                      strokeWidth="0.8"
                    />
                    <circle cx={pt.x} cy={pt.y} r="11" fill="transparent" />
                  </g>
                );
              })
            )}
          </g>

          {/* Draggable components */}
          {renderResistor("r470")}
          {renderResistor("r100")}
          {renderLed()}

          {/* User jumper wires (realistic insulated 3D curves) */}
          {state.wires.map((wire, idx) => {
            const p1 = getPinCoords(wire.from);
            const p2 = getPinCoords(wire.to);
            if (!p1 || !p2) return null;
            const pathD = buildWirePath(p1, p2, idx);
            const isSelected = selectedWireId === wire.id;
            return (
              <g
                key={wire.id}
                className={isReadOnlyGuide ? "" : "bb-wire"}
                role={isReadOnlyGuide ? undefined : "button"}
                tabIndex={isReadOnlyGuide ? undefined : 0}
                aria-label={
                  isReadOnlyGuide
                    ? undefined
                    : `Jumper wire from ${wire.from} to ${wire.to}. Press Enter to select, Delete to remove.`
                }
                aria-pressed={isReadOnlyGuide ? undefined : isSelected}
                onKeyDown={(e) => {
                  if (isReadOnlyGuide) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedWireId(wire.id);
                    setSelectedCompId(null);
                    setWireStart(null);
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isReadOnlyGuide) {
                    setSelectedWireId(wire.id);
                    setSelectedCompId(null);
                    setWireStart(null);
                  }
                }}
              >
                {/* Drop shadow */}
                <path d={pathD} fill="none" stroke="rgba(15,23,42,0.18)" strokeWidth="8.5" strokeLinecap="round" transform="translate(0, 5)" />
                {/* Selection glow */}
                {isSelected && (
                  <path d={pathD} fill="none" stroke="#3b82f6" strokeWidth="11" strokeLinecap="round" opacity="0.5" />
                )}
                {/* Silicone jacket */}
                <path d={pathD} fill="none" stroke={wire.color} strokeWidth="5.2" strokeLinecap="round" />
                {/* Glossy highlight */}
                <path d={pathD} fill="none" stroke="rgba(255,255,255,0.34)" strokeWidth="1.6" strokeLinecap="round" transform="translate(0, -1)" />
                {/* Ferrule end caps */}
                <circle cx={p1.x} cy={p1.y} r="5.5" fill="#1e293b" stroke={wire.color} strokeWidth="2" />
                <circle cx={p2.x} cy={p2.y} r="5.5" fill="#1e293b" stroke={wire.color} strokeWidth="2" />
                {/* Wider click hit zone */}
                <path d={pathD} fill="none" stroke="transparent" strokeWidth="16" strokeLinecap="round" />
              </g>
            );
          })}

          {/* Live in-progress wire preview */}
          {wireStart && pointer && (() => {
            const p1 = getPinCoords(wireStart);
            if (!p1) return null;
            const pathD = buildWirePath(p1, pointer, 1);
            return (
              <path
                d={pathD}
                fill="none"
                stroke={wireColor}
                strokeWidth="4"
                strokeDasharray="7 5"
                strokeLinecap="round"
                pointerEvents="none"
              />
            );
          })()}
        </svg>
      </div>

      {/* Live circuit explanation + primary Simulation action */}
      <div className={`wb-status-bar wb-status-${evaluation.status}`}>
        <div>
          <strong>{evaluation.summary}</strong>
          <p className="muted small">{evaluation.detail}</p>
          {wireStart && (
            <p className="small accent-text">
              Wiring from <code>{wireStart}</code> — click another hole or pin to finish (Esc to cancel).
            </p>
          )}
        </div>

        {!isReadOnlyGuide && onMeasureCircuit && (
          <div className="button-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || evaluation.status === "safety_blocked"}
              onClick={() => onMeasureCircuit(evaluation.recommendedScenario, 20, true)}
            >
              {evaluation.status === "open"
                ? "Test Fault Reading (20 Samples)"
                : "Measure Circuit (20 Samples)"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || evaluation.status === "safety_blocked"}
              onClick={() => onMeasureCircuit(evaluation.recommendedScenario, 5, true)}
            >
              Quick Read (5)
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() => onMeasureCircuit(evaluation.recommendedScenario, 3, false)}
            >
              Output OFF (3)
            </button>
          </div>
        )}
      </div>

      {!isReadOnlyGuide && (
        <p className="muted small mt-sm">
          <strong>Tips:</strong> Click any pin/hole then another pin/hole to add a jumper wire ·
          Click a wire + <strong>Delete Wire</strong> (or <code>Delete</code> key) to unplug it ·
          Drag the <strong>470 Ω</strong>, <strong>LED</strong>, or <strong>100 Ω</strong> body to
          move it · Hover any hole to highlight its connected copper strip.
        </p>
      )}
    </section>
  );
}
