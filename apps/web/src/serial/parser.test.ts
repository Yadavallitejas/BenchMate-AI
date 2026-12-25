import assert from "node:assert/strict";
import test from "node:test";
import {
  JsonLineSplitter,
  SequenceTracker,
  parseSerialLine,
  serializeAllowlistedCommand,
} from "./parser.ts";
import { SAMPLE_SERIAL_LINES } from "./__fixtures__/sampleSerialLines.ts";

test("routes type=ack to ack handler and never as telemetry", () => {
  const boot = parseSerialLine(SAMPLE_SERIAL_LINES.bootAck);
  assert.ok(boot);
  assert.equal(boot.kind, "ack");
  if (boot.kind === "ack") {
    assert.equal(boot.ack.id, "boot");
    assert.equal(boot.ack.ok, true);
  }

  const autoOff = parseSerialLine(SAMPLE_SERIAL_LINES.autoOffAck);
  assert.ok(autoOff);
  assert.equal(autoOff.kind, "ack");
});

test("validates conforming telemetry frame", () => {
  const parsed = parseSerialLine(SAMPLE_SERIAL_LINES.validTelemetry);
  assert.ok(parsed);
  assert.equal(parsed.kind, "telemetry");
  if (parsed.kind === "telemetry") {
    assert.equal(parsed.telemetry.source, "physical");
    assert.equal(parsed.telemetry.sequence, 42);
    assert.equal(parsed.telemetry.analog.led_sense_mv, 230);
  }
});

test("rejects malformed json, unknown type, extra fields, and out-of-range mV", () => {
  assert.equal(parseSerialLine(SAMPLE_SERIAL_LINES.malformedJson)?.kind, "malformed");
  assert.equal(parseSerialLine(SAMPLE_SERIAL_LINES.unknownType)?.kind, "unknown");
  assert.equal(parseSerialLine(SAMPLE_SERIAL_LINES.extraField)?.kind, "malformed");
  assert.equal(parseSerialLine(SAMPLE_SERIAL_LINES.outOfRangeMv)?.kind, "malformed");
  assert.equal(parseSerialLine("   "), null);
});

test("splits partial chunks cleanly across newlines", () => {
  const splitter = new JsonLineSplitter();
  const half1 = SAMPLE_SERIAL_LINES.bootAck.slice(0, 20);
  const half2 = `${SAMPLE_SERIAL_LINES.bootAck.slice(20)}\r\n${SAMPLE_SERIAL_LINES.autoOffAck}\n`;
  assert.deepEqual(splitter.push(half1), []);
  const lines = splitter.push(half2);
  assert.equal(lines.length, 2);
  assert.equal(parseSerialLine(lines[0])?.kind, "ack");
  assert.equal(parseSerialLine(lines[1])?.kind, "ack");
});

test("sequence tracker flags duplicate and out-of-order frames", () => {
  const tracker = new SequenceTracker();
  assert.equal(tracker.checkAndAdvance(10).advancing, true);
  assert.equal(tracker.checkAndAdvance(10).advancing, false);
  assert.equal(tracker.checkAndAdvance(9).advancing, false);
  assert.equal(tracker.checkAndAdvance(11).advancing, true);
});

test("command allow-list serializer only permits ping and boolean set_led", () => {
  assert.equal(
    serializeAllowlistedCommand({ type: "command", id: "c1", action: "set_led", value: true }),
    '{"type":"command","id":"c1","action":"set_led","value":true}\n'
  );
  assert.equal(
    serializeAllowlistedCommand({ type: "command", id: "c2", action: "set_led", value: false }),
    '{"type":"command","id":"c2","action":"set_led","value":false}\n'
  );
  assert.equal(
    serializeAllowlistedCommand({ type: "command", id: "c3", action: "ping" }),
    '{"type":"command","id":"c3","action":"ping"}\n'
  );
  assert.throws(() =>
    serializeAllowlistedCommand({ type: "command", id: "c4", action: "set_led" })
  );
  assert.throws(() =>
    serializeAllowlistedCommand({
      type: "command",
      id: "c5",
      action: "write_gpio" as "ping",
    })
  );
  assert.throws(() =>
    serializeAllowlistedCommand({
      type: "telemetry" as "command",
      id: "c6",
      action: "ping",
    })
  );
});
