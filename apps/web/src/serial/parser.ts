import type { AckV1, HardwareCommand, TelemetryV1 } from "../api/types";

export type ParsedSerialMessage =
  | { kind: "ack"; ack: AckV1 }
  | { kind: "telemetry"; telemetry: TelemetryV1 }
  | { kind: "unknown"; rawLine: string; reason: string }
  | { kind: "malformed"; rawLine: string; reason: string };

const TELEMETRY_KEYS = new Set([
  "schema_version",
  "type",
  "source",
  "device_id",
  "firmware_version",
  "board_profile",
  "sequence",
  "timestamp_ms",
  "gpio",
  "analog",
  "derived",
]);

const GPIO_KEYS = new Set(["led_output", "button_pressed"]);
const ANALOG_KEYS = new Set(["led_sense_raw", "led_sense_mv", "pot_raw"]);
const DERIVED_KEYS = new Set(["led_current_ma"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(obj: Record<string, unknown>, allowed: Set<string>): string | null {
  for (const key of allowed) {
    if (!(key in obj)) {
      return `Missing required field '${key}'.`;
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return `Unexpected field '${key}'.`;
    }
  }
  return null;
}

function isNonBlankString(value: unknown, maxLen: number): value is string {
  return typeof value === "string" && value.trim().length >= 1 && value.length <= maxLen;
}

function isFiniteIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && Number.isFinite(value) && value >= min && value <= max;
}

function isFiniteNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** Validates an object strictly against schemas/telemetry.schema.json. */
export function validateTelemetryV1(
  obj: Record<string, unknown>
): { ok: true; telemetry: TelemetryV1 } | { ok: false; reason: string } {
  const keyErr = hasExactKeys(obj, TELEMETRY_KEYS);
  if (keyErr) return { ok: false, reason: keyErr };

  if (obj.schema_version !== "1.0") {
    return { ok: false, reason: "schema_version must be '1.0'." };
  }
  if (obj.type !== "telemetry") {
    return { ok: false, reason: "type must be 'telemetry'." };
  }
  if (obj.source !== "physical" && obj.source !== "simulation") {
    return { ok: false, reason: "source must be 'physical' or 'simulation'." };
  }
  if (!isNonBlankString(obj.device_id, 80)) {
    return { ok: false, reason: "device_id must be a non-empty string (<=80 chars)." };
  }
  if (!isNonBlankString(obj.firmware_version, 40)) {
    return { ok: false, reason: "firmware_version must be a non-empty string (<=40 chars)." };
  }
  if (!isNonBlankString(obj.board_profile, 80)) {
    return { ok: false, reason: "board_profile must be a non-empty string (<=80 chars)." };
  }
  if (!isFiniteIntInRange(obj.sequence, 0, Number.MAX_SAFE_INTEGER)) {
    return { ok: false, reason: "sequence must be a non-negative integer." };
  }
  if (!isFiniteIntInRange(obj.timestamp_ms, 0, Number.MAX_SAFE_INTEGER)) {
    return { ok: false, reason: "timestamp_ms must be a non-negative integer." };
  }

  if (!isPlainObject(obj.gpio)) return { ok: false, reason: "gpio must be an object." };
  const gpioErr = hasExactKeys(obj.gpio, GPIO_KEYS);
  if (gpioErr) return { ok: false, reason: `gpio: ${gpioErr}` };
  if (typeof obj.gpio.led_output !== "boolean" || typeof obj.gpio.button_pressed !== "boolean") {
    return { ok: false, reason: "gpio.led_output and gpio.button_pressed must be booleans." };
  }

  if (!isPlainObject(obj.analog)) return { ok: false, reason: "analog must be an object." };
  const analogErr = hasExactKeys(obj.analog, ANALOG_KEYS);
  if (analogErr) return { ok: false, reason: `analog: ${analogErr}` };
  if (!isFiniteIntInRange(obj.analog.led_sense_raw, 0, 4095)) {
    return { ok: false, reason: "analog.led_sense_raw must be an integer in 0..4095." };
  }
  if (!isFiniteNumberInRange(obj.analog.led_sense_mv, 0, 3300)) {
    return { ok: false, reason: "analog.led_sense_mv must be a finite number in 0..3300." };
  }
  if (!isFiniteIntInRange(obj.analog.pot_raw, 0, 4095)) {
    return { ok: false, reason: "analog.pot_raw must be an integer in 0..4095." };
  }

  if (!isPlainObject(obj.derived)) return { ok: false, reason: "derived must be an object." };
  const derivedErr = hasExactKeys(obj.derived, DERIVED_KEYS);
  if (derivedErr) return { ok: false, reason: `derived: ${derivedErr}` };
  if (!isFiniteNumberInRange(obj.derived.led_current_ma, 0, 100)) {
    return { ok: false, reason: "derived.led_current_ma must be a finite number in 0..100." };
  }

  return {
    ok: true,
    telemetry: obj as unknown as TelemetryV1,
  };
}

/**
 * Parse a single JSONL line from the ESP32 serial stream.
 * Explicitly routes type=ack to the ACK handler and type=telemetry to schema validation.
 * ACKs are NEVER treated as telemetry or sensor data.
 */
export function parseSerialLine(rawInput: string): ParsedSerialMessage | null {
  const line = rawInput.trim();
  if (!line) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return {
      kind: "malformed",
      rawLine: line,
      reason: "Line is not valid JSON.",
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      kind: "malformed",
      rawLine: line,
      reason: "JSON payload must be an object.",
    };
  }

  const msgType = parsed.type;
  if (msgType === "ack") {
    if (
      typeof parsed.id === "string" &&
      typeof parsed.ok === "boolean" &&
      typeof parsed.message === "string"
    ) {
      return {
        kind: "ack",
        ack: {
          type: "ack",
          id: parsed.id,
          ok: parsed.ok,
          message: parsed.message,
        },
      };
    }
    return {
      kind: "malformed",
      rawLine: line,
      reason: "ACK message must contain string id, boolean ok, and string message.",
    };
  }

  if (msgType === "telemetry") {
    const result = validateTelemetryV1(parsed);
    if (!result.ok) {
      return {
        kind: "malformed",
        rawLine: line,
        reason: `Invalid telemetry frame: ${result.reason}`,
      };
    }
    return {
      kind: "telemetry",
      telemetry: result.telemetry,
    };
  }

  return {
    kind: "unknown",
    rawLine: line,
    reason: `Unsupported message type '${String(msgType ?? "")}'.`,
  };
}

/** Buffers partial serial chunks into complete newline-delimited lines. */
export class JsonLineSplitter {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer += chunk;
    const parts = this.buffer.split("\n");
    this.buffer = parts.pop() ?? "";
    return parts.map((line) => line.replace(/\r$/, ""));
  }

  reset(): void {
    this.buffer = "";
  }
}

/** Tracks advancing telemetry sequence numbers; rejects duplicates/out-of-order frames. */
export class SequenceTracker {
  private lastSequence: number | null = null;

  checkAndAdvance(sequence: number): { advancing: boolean; reason: string | null } {
    if (this.lastSequence !== null && sequence <= this.lastSequence) {
      return {
        advancing: false,
        reason: `Sequence ${sequence} is duplicate or out of order (last: ${this.lastSequence}).`,
      };
    }
    this.lastSequence = sequence;
    return { advancing: true, reason: null };
  }

  reset(): void {
    this.lastSequence = null;
  }
}

/**
 * Strict allow-list serializer for outbound ESP32 commands.
 * Only `ping` and `set_led` (with explicit boolean `value`) may ever be serialized.
 */
export function serializeAllowlistedCommand(command: HardwareCommand): string {
  if (!command || command.type !== "command") {
    throw new Error("Blocked non-command payload.");
  }
  if (typeof command.id !== "string" || command.id.trim().length === 0) {
    throw new Error("Blocked command without non-empty id.");
  }
  if (command.action === "ping") {
    return `${JSON.stringify({ type: "command", id: command.id, action: "ping" })}\n`;
  }
  if (command.action === "set_led") {
    if (typeof command.value !== "boolean") {
      throw new Error("Blocked set_led command without boolean value.");
    }
    return `${JSON.stringify({
      type: "command",
      id: command.id,
      action: "set_led",
      value: command.value,
    })}\n`;
  }
  throw new Error(`Blocked unsupported firmware action '${String((command as { action?: unknown }).action)}'.`);
}
