import type { HardwareCommand } from "../api/types";
import {
  JsonLineSplitter,
  parseSerialLine,
  serializeAllowlistedCommand,
  type ParsedSerialMessage,
} from "./parser";

export const ESP32_BAUD_RATE = 115200;

export type SerialConnectionState =
  | "unsupported"
  | "disconnected"
  | "requesting"
  | "connected"
  | "stale"
  | "permission_denied"
  | "error";

interface MinimalSerialPort {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  addEventListener?(type: "disconnect", listener: () => void): void;
  removeEventListener?(type: "disconnect", listener: () => void): void;
}

interface MinimalNavigatorSerial {
  requestPort(): Promise<MinimalSerialPort>;
}

function getSerialApi(): MinimalNavigatorSerial | null {
  const nav = navigator as Navigator & { serial?: MinimalNavigatorSerial };
  return nav.serial ?? null;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && getSerialApi() !== null;
}

export interface WebSerialCallbacks {
  onMessage: (msg: ParsedSerialMessage) => void;
  onStateChange: (state: SerialConnectionState, detail?: string) => void;
}

export class WebSerialClient {
  private port: MinimalSerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readLoopPromise: Promise<void> | null = null;
  private splitter = new JsonLineSplitter();
  private closing = false;
  private readonly callbacks: WebSerialCallbacks;

  private readonly handleDisconnect = () => {
    if (!this.closing) {
      this.callbacks.onStateChange("disconnected", "USB serial device disconnected.");
      void this.cleanupPort();
    }
  };

  constructor(callbacks: WebSerialCallbacks) {
    this.callbacks = callbacks;
  }

  /**
   * Must be invoked directly from a user click/gesture.
   * Connects at 115200 baud and emits parsed ACK / Telemetry / Malformed / Unknown messages.
   */
  async connect(): Promise<void> {
    const serial = getSerialApi();
    if (!serial) {
      this.callbacks.onStateChange(
        "unsupported",
        "Web Serial API is unavailable in this browser. Use Chrome or Edge on desktop."
      );
      return;
    }

    this.closing = false;
    this.callbacks.onStateChange("requesting", "Waiting for browser serial port permission…");

    try {
      const port = await serial.requestPort();
      await port.open({ baudRate: ESP32_BAUD_RATE });
      this.port = port;
      this.splitter.reset();
      port.addEventListener?.("disconnect", this.handleDisconnect);
      this.callbacks.onStateChange("connected", `Serial port open at ${ESP32_BAUD_RATE} baud.`);
      this.readLoopPromise = this.startReading(port);
    } catch (err) {
      if (err instanceof DOMException && (err.name === "NotFoundError" || err.name === "SecurityError")) {
        this.callbacks.onStateChange(
          "permission_denied",
          "Serial port selection was cancelled or permission was denied."
        );
        return;
      }
      this.callbacks.onStateChange(
        "error",
        err instanceof Error ? err.message : "Failed to open ESP32 serial port."
      );
    }
  }

  private async startReading(port: MinimalSerialPort): Promise<void> {
    if (!port.readable) {
      this.callbacks.onStateChange("error", "Selected serial port has no readable stream.");
      return;
    }

    const decoder = new TextDecoder();
    const reader = port.readable.getReader();
    this.reader = reader;

    try {
      while (!this.closing) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        const text = decoder.decode(value, { stream: true });
        for (const line of this.splitter.push(text)) {
          const parsed = parseSerialLine(line);
          if (parsed !== null) {
            this.callbacks.onMessage(parsed);
          }
        }
      }
    } catch (err) {
      if (!this.closing) {
        this.callbacks.onStateChange(
          "error",
          err instanceof Error ? `Serial read error: ${err.message}` : "Serial read error."
        );
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released on abrupt unplug.
      }
      if (this.reader === reader) {
        this.reader = null;
      }
      if (!this.closing) {
        await this.cleanupPort();
        this.callbacks.onStateChange("disconnected", "Serial stream ended.");
      }
    }
  }

  /**
   * Sends ONLY allow-listed firmware commands (`ping` or `set_led` with boolean value).
   * Callers must require explicit learner confirmation (or critical over-limit safety shutoff).
   */
  async sendAllowlistedCommand(command: HardwareCommand): Promise<void> {
    if (!this.port || !this.port.writable) {
      throw new Error("Cannot send command: ESP32 serial port is not connected.");
    }
    const serialized = serializeAllowlistedCommand(command);
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(serialized));
    } finally {
      writer.releaseLock();
    }
  }

  async disconnect(): Promise<void> {
    this.closing = true;
    try {
      await this.reader?.cancel();
    } catch {
      // Ignore cancel errors when disconnecting an unplugged device.
    }
    await this.readLoopPromise?.catch(() => undefined);
    await this.cleanupPort();
    this.callbacks.onStateChange("disconnected", "Disconnected by learner.");
  }

  private async cleanupPort(): Promise<void> {
    const port = this.port;
    this.port = null;
    this.readLoopPromise = null;
    if (!port) return;
    port.removeEventListener?.("disconnect", this.handleDisconnect);
    try {
      await port.close();
    } catch {
      // Port may already be closed after USB unplug.
    }
  }
}
