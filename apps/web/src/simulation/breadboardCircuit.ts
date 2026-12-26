export type BreadboardRow = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j";

export type ComponentId = "r470" | "led" | "r100";

export type WireColor =
  | "#ef4444"
  | "#f97316"
  | "#10b981"
  | "#3b82f6"
  | "#8b5cf6"
  | "#1f2937";

export const WIRE_COLORS: ReadonlyArray<{ hex: WireColor; name: string }> = [
  { hex: "#f97316", name: "Orange" },
  { hex: "#8b5cf6", name: "Purple" },
  { hex: "#1f2937", name: "Black" },
  { hex: "#ef4444", name: "Red" },
  { hex: "#10b981", name: "Green" },
  { hex: "#3b82f6", name: "Blue" },
];

export const BREADBOARD_COLS = 16;
export const TOP_ROWS: readonly BreadboardRow[] = ["a", "b", "c", "d", "e"];
export const BOT_ROWS: readonly BreadboardRow[] = ["f", "g", "h", "i", "j"];
export const ALL_ROWS: readonly BreadboardRow[] = [...TOP_ROWS, ...BOT_ROWS];

export const ESP32_PINS = [
  { id: "esp:GPIO18", label: "GPIO18", role: "LED Out (3.3 V)" },
  { id: "esp:GPIO34", label: "GPIO34", role: "ADC1 Sense" },
  { id: "esp:GPIO27", label: "GPIO27", role: "Button (opt.)" },
  { id: "esp:GPIO35", label: "GPIO35", role: "Pot ADC (opt.)" },
  { id: "esp:3V3", label: "3V3", role: "3.3 V Rail" },
  { id: "esp:GND", label: "GND", role: "Ground" },
] as const;

export interface Wire {
  id: string;
  from: string;
  to: string;
  color: WireColor;
}

export interface PlacedComponent {
  id: ComponentId;
  label: string;
  /** Terminal A: for r470/r100 either leg; for led the ANODE (+) leg. */
  pinA: string;
  /** Terminal B: for r470/r100 either leg; for led the CATHODE (-) leg. */
  pinB: string;
  /** True when LED polarity has been flipped relative to default left-to-right orientation. */
  flipped?: boolean;
}

export interface BreadboardState {
  wires: Wire[];
  components: Record<ComponentId, PlacedComponent>;
}

export type CircuitIssue =
  | "none"
  | "safety_bypassed_limiter"
  | "safety_short_circuit"
  | "led_reversed"
  | "sense_disconnected"
  | "missing_shunt"
  | "open_path";

export interface CircuitEvaluation {
  status: "healthy" | "open" | "safety_blocked";
  issue: CircuitIssue;
  recommendedScenario: "healthy_led_path" | "open_led_path";
  summary: string;
  detail: string;
  hasPathWithLimiter: boolean;
  hasSenseTap: boolean;
  ledForwardConducting: boolean;
  ledReversedDetected: boolean;
  /** Approximate simulated current in mA when energized (preview only; backend remains authoritative). */
  previewCurrentMa: number;
  previewSenseMv: number;
}

export function holeId(row: BreadboardRow, col: number): string {
  return `bb:${row}:${col}`;
}

export function parseHoleId(id: string): { row: BreadboardRow; col: number } | null {
  const m = /^bb:([a-j]):(\d+)$/.exec(id);
  if (!m) return null;
  const col = Number(m[2]);
  if (!Number.isInteger(col) || col < 1 || col > BREADBOARD_COLS) return null;
  return { row: m[1] as BreadboardRow, col };
}

/**
 * Returns the internal copper electrical net ID for a breadboard hole or ESP32 pin.
 * Top rows a-e share a vertical strip per column; bottom rows f-j share a separate strip.
 * Center ravine isolates e from f. Power rails run horizontally.
 */
export function getCopperStripId(pinId: string): string {
  if (pinId.startsWith("esp:")) return pinId;
  if (pinId.startsWith("rail:top:+:")) return "rail:top:+";
  if (pinId.startsWith("rail:top:-:")) return "rail:top:-";
  if (pinId.startsWith("rail:bot:+:")) return "rail:bot:+";
  if (pinId.startsWith("rail:bot:-:")) return "rail:bot:-";
  const parsed = parseHoleId(pinId);
  if (!parsed) return pinId;
  const half = TOP_ROWS.includes(parsed.row) ? "top" : "bot";
  return `strip:${half}:${parsed.col}`;
}

/** All hole IDs sharing the same internal copper strip (for Tinkercad-style hover highlight). */
export function getHolesOnSameStrip(pinId: string): string[] {
  const parsed = parseHoleId(pinId);
  if (parsed) {
    const rows = TOP_ROWS.includes(parsed.row) ? TOP_ROWS : BOT_ROWS;
    return rows.map((r) => holeId(r, parsed.col));
  }
  const railMatch = /^rail:(top|bot):([+-]):(\d+)$/.exec(pinId);
  if (railMatch) {
    const ids: string[] = [];
    for (let c = 1; c <= BREADBOARD_COLS; c += 1) {
      ids.push(`rail:${railMatch[1]}:${railMatch[2]}:${c}`);
    }
    return ids;
  }
  return [pinId];
}

export function createHealthyStarterState(): BreadboardState {
  return {
    wires: [
      { id: "w-gpio18", from: "esp:GPIO18", to: holeId("b", 2), color: "#f97316" },
      { id: "w-gpio34", from: "esp:GPIO34", to: holeId("a", 9), color: "#8b5cf6" },
      { id: "w-gnd", from: "esp:GND", to: holeId("b", 13), color: "#1f2937" },
    ],
    components: {
      r470: {
        id: "r470",
        label: "470 Ω Resistor",
        pinA: holeId("c", 2),
        pinB: holeId("c", 6),
      },
      led: {
        id: "led",
        label: "Red LED",
        pinA: holeId("d", 6), // Anode (+)
        pinB: holeId("d", 9), // Cathode (-)
        flipped: false,
      },
      r100: {
        id: "r100",
        label: "100 Ω Shunt",
        pinA: holeId("c", 9),
        pinB: holeId("c", 13),
      },
    },
  };
}

class UnionFind {
  private parent = new Map<string, string>();

  find(x: string): string {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      return x;
    }
    let root = x;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root)!;
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent.get(curr)!;
      this.parent.set(curr, root);
      curr = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent.set(ra, rb);
    }
  }
}

interface CompEdge {
  compId: ComponentId;
  from: string;
  to: string;
}

function findPaths(
  adj: Map<string, CompEdge[]>,
  start: string,
  goal: string,
  maxDepth = 6
): CompEdge[][] {
  const results: CompEdge[][] = [];

  function dfs(node: string, visitedNodes: Set<string>, usedComps: Set<ComponentId>, path: CompEdge[]) {
    if (path.length > maxDepth) return;
    if (node === goal) {
      results.push([...path]);
      return;
    }
    const edges = adj.get(node) ?? [];
    for (const edge of edges) {
      if (usedComps.has(edge.compId)) continue;
      if (visitedNodes.has(edge.to)) continue;
      visitedNodes.add(edge.to);
      usedComps.add(edge.compId);
      path.push(edge);
      dfs(edge.to, visitedNodes, usedComps, path);
      path.pop();
      usedComps.delete(edge.compId);
      visitedNodes.delete(edge.to);
    }
  }

  dfs(start, new Set([start]), new Set(), []);
  return results;
}

function buildAdjacency(
  uf: UnionFind,
  components: Record<ComponentId, PlacedComponent>,
  options: { includeLimiter: boolean; ledBidirectional: boolean }
): Map<string, CompEdge[]> {
  const adj = new Map<string, CompEdge[]>();
  const addEdge = (from: string, to: string, compId: ComponentId) => {
    const f = uf.find(from);
    const t = uf.find(to);
    if (f === t) return;
    const list = adj.get(f) ?? [];
    list.push({ compId, from: f, to: t });
    adj.set(f, list);
  };

  for (const comp of Object.values(components)) {
    if (comp.id === "r470" && !options.includeLimiter) continue;
    if (comp.id === "led") {
      addEdge(comp.pinA, comp.pinB, "led");
      if (options.ledBidirectional) {
        addEdge(comp.pinB, comp.pinA, "led");
      }
    } else {
      addEdge(comp.pinA, comp.pinB, comp.id);
      addEdge(comp.pinB, comp.pinA, comp.id);
    }
  }
  return adj;
}

/**
 * Evaluates actual electrical continuity of the interactive breadboard.
 * Checks internal strips, user jumper wires, component legs, LED polarity,
 * sense-node ADC tap (GPIO34), and mandatory 470-ohm limiter safety.
 */
export function evaluateBreadboardCircuit(state: BreadboardState): CircuitEvaluation {
  const uf = new UnionFind();
  const register = (pinId: string) => {
    const strip = getCopperStripId(pinId);
    uf.union(pinId, strip);
  };

  for (const wire of state.wires) {
    register(wire.from);
    register(wire.to);
    uf.union(wire.from, wire.to);
  }
  for (const comp of Object.values(state.components)) {
    register(comp.pinA);
    register(comp.pinB);
  }

  const netGpio18 = uf.find("esp:GPIO18");
  const netGpio34 = uf.find("esp:GPIO34");
  const netGnd = uf.find("esp:GND");

  // 1. Direct short check (GPIO18 wired straight to GND with no components).
  if (netGpio18 === netGnd) {
    return {
      status: "safety_blocked",
      issue: "safety_short_circuit",
      recommendedScenario: "open_led_path",
      summary: "Safety Block — Direct Short to GND",
      detail:
        "GPIO18 is directly shorted to GND without the mandatory 470 Ω resistor. Remove the short wire before running a test.",
      hasPathWithLimiter: false,
      hasSenseTap: false,
      ledForwardConducting: false,
      ledReversedDetected: false,
      previewCurrentMa: 0,
      previewSenseMv: 0,
    };
  }

  // 2. Bypassed limiter safety check (path conducts from GPIO18 -> GND without r470).
  const adjNoLimiter = buildAdjacency(uf, state.components, {
    includeLimiter: false,
    ledBidirectional: false,
  });
  const bypassedPaths = findPaths(adjNoLimiter, netGpio18, netGnd);
  if (bypassedPaths.length > 0) {
    return {
      status: "safety_blocked",
      issue: "safety_bypassed_limiter",
      recommendedScenario: "open_led_path",
      summary: "Safety Block — 470 Ω Resistor Bypassed",
      detail:
        "Current would flow from GPIO18 to GND without the mandatory 470 Ω series resistor. Place the 470 Ω resistor in series before turning output ON.",
      hasPathWithLimiter: false,
      hasSenseTap: false,
      ledForwardConducting: false,
      ledReversedDetected: false,
      previewCurrentMa: 0,
      previewSenseMv: 0,
    };
  }

  // 3. Forward-biased LED paths including components.
  const adjForward = buildAdjacency(uf, state.components, {
    includeLimiter: true,
    ledBidirectional: false,
  });
  const forwardPaths = findPaths(adjForward, netGpio18, netGnd);
  const fullForwardPaths = forwardPaths.filter((p) => {
    const ids = new Set(p.map((e) => e.compId));
    return ids.has("r470") && ids.has("led") && ids.has("r100");
  });

  if (fullForwardPaths.length > 0) {
    // Verify low-side sense tap: GPIO34 must touch the non-GND side of the 100-ohm shunt.
    const sensePath = fullForwardPaths.find((p) => {
      const shuntEdge = p[p.length - 1];
      return shuntEdge.compId === "r100" && shuntEdge.from === netGpio34;
    });

    if (!sensePath) {
      // Also allow GPIO34 connected to either shunt side if shunt is non-last, otherwise prompt sense tap.
      const shuntNodeA = uf.find(state.components.r100.pinA);
      const shuntNodeB = uf.find(state.components.r100.pinB);
      const tappedWrongSide = netGpio34 === netGnd;
      const onShunt = netGpio34 === shuntNodeA || netGpio34 === shuntNodeB;
      return {
        status: "open",
        issue: "sense_disconnected",
        recommendedScenario: "open_led_path",
        summary: "Sense Wire Missing (GPIO34)",
        detail: tappedWrongSide
          ? "GPIO34 is connected to GND instead of the sense node between the LED cathode and the 100 Ω shunt resistor."
          : onShunt
            ? "Make sure the 100 Ω shunt sits on the GND side of the LED and GPIO34 connects between the LED and the 100 Ω shunt."
            : "The LED path conducts, but GPIO34 is not wired to the sense node between the LED cathode and the 100 Ω shunt — so BenchMate measures ~0 mV.",
        hasPathWithLimiter: true,
        hasSenseTap: false,
        ledForwardConducting: true,
        ledReversedDetected: false,
        previewCurrentMa: 0.02,
        previewSenseMv: 2,
      };
    }

    return {
      status: "healthy",
      issue: "none",
      recommendedScenario: "healthy_led_path",
      summary: "Complete Circuit — Ready to Measure",
      detail:
        "GPIO18 → 470 Ω → LED (forward) → Sense Node (GPIO34) → 100 Ω Shunt → GND is connected properly.",
      hasPathWithLimiter: true,
      hasSenseTap: true,
      ledForwardConducting: true,
      ledReversedDetected: false,
      previewCurrentMa: 2.3,
      previewSenseMv: 230,
    };
  }

  // 4. Check whether LED is reversed (conducts only if treated bidirectionally).
  const adjBi = buildAdjacency(uf, state.components, {
    includeLimiter: true,
    ledBidirectional: true,
  });
  const biPaths = findPaths(adjBi, netGpio18, netGnd).filter((p) => {
    const ids = new Set(p.map((e) => e.compId));
    return ids.has("r470") && ids.has("led") && ids.has("r100");
  });
  if (biPaths.length > 0) {
    return {
      status: "open",
      issue: "led_reversed",
      recommendedScenario: "open_led_path",
      summary: "Open Path — No Current Flowing",
      detail:
        "The path is blocked so shunt current drops near 0 mA. (Tip: click the LED and press 'Flip LED' to check its anode/cathode polarity — remember the backend rule reports only a non-conducting path from current alone!)",
      hasPathWithLimiter: false,
      hasSenseTap:
        netGpio34 === uf.find(state.components.r100.pinA) ||
        netGpio34 === uf.find(state.components.r100.pinB),
      ledForwardConducting: false,
      ledReversedDetected: true,
      previewCurrentMa: 0.02,
      previewSenseMv: 2,
    };
  }

  // 5. Missing shunt in an otherwise conducting limiter+LED path.
  const withoutShunt = forwardPaths.some((p) => {
    const ids = new Set(p.map((e) => e.compId));
    return ids.has("r470") && ids.has("led") && !ids.has("r100");
  });
  if (withoutShunt) {
    return {
      status: "open",
      issue: "missing_shunt",
      recommendedScenario: "open_led_path",
      summary: "100 Ω Shunt Not in Path",
      detail:
        "Connect the 100 Ω shunt resistor between the LED cathode (sense node) and GND so GPIO34 can measure current.",
      hasPathWithLimiter: true,
      hasSenseTap: false,
      ledForwardConducting: false,
      ledReversedDetected: false,
      previewCurrentMa: 0.02,
      previewSenseMv: 2,
    };
  }

  return {
    status: "open",
    issue: "open_path",
    recommendedScenario: "open_led_path",
    summary: "Open Circuit — Path Not Conducting",
    detail:
      "Connect GPIO18 → 470 Ω → LED (anode + to cathode −) → 100 Ω shunt → GND, and tap GPIO34 at the node between the LED cathode and 100 Ω shunt.",
    hasPathWithLimiter: false,
    hasSenseTap: false,
    ledForwardConducting: false,
    ledReversedDetected: false,
    previewCurrentMa: 0.02,
    previewSenseMv: 2,
  };
}
