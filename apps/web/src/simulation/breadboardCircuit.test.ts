import assert from "node:assert/strict";
import test from "node:test";
import {
  createHealthyStarterState,
  evaluateBreadboardCircuit,
  getHolesOnSameStrip,
  holeId,
} from "./breadboardCircuit.ts";

test("starter circuit is electrically complete and healthy", () => {
  const res = evaluateBreadboardCircuit(createHealthyStarterState());
  assert.equal(res.status, "healthy");
  assert.equal(res.issue, "none");
  assert.equal(res.recommendedScenario, "healthy_led_path");
  assert.equal(res.hasSenseTap, true);
  assert.equal(res.ledForwardConducting, true);
});

test("breadboard center ravine isolates top rows (a-e) from bottom rows (f-j)", () => {
  const topStrip = getHolesOnSameStrip(holeId("b", 5));
  assert.equal(topStrip.length, 5);
  assert.ok(topStrip.includes(holeId("a", 5)));
  assert.ok(topStrip.includes(holeId("e", 5)));
  assert.ok(!topStrip.includes(holeId("f", 5)));
});

test("removing a jumper wire produces open_path without bypassing safety", () => {
  const state = createHealthyStarterState();
  state.wires = state.wires.filter((w) => w.id !== "w-gnd");
  const res = evaluateBreadboardCircuit(state);
  assert.equal(res.status, "open");
  assert.equal(res.issue, "open_path");
  assert.equal(res.recommendedScenario, "open_led_path");
});

test("removing GPIO34 sense wire produces sense_disconnected", () => {
  const state = createHealthyStarterState();
  state.wires = state.wires.filter((w) => w.id !== "w-gpio34");
  const res = evaluateBreadboardCircuit(state);
  assert.equal(res.status, "open");
  assert.equal(res.issue, "sense_disconnected");
  assert.equal(res.recommendedScenario, "open_led_path");
});

test("flipping LED polarity blocks conduction and flags led_reversed", () => {
  const state = createHealthyStarterState();
  const { pinA, pinB } = state.components.led;
  state.components.led = { ...state.components.led, pinA: pinB, pinB: pinA, flipped: true };
  const res = evaluateBreadboardCircuit(state);
  assert.equal(res.status, "open");
  assert.equal(res.issue, "led_reversed");
  assert.equal(res.recommendedScenario, "open_led_path");
  assert.equal(res.ledReversedDetected, true);
});

test("bypassing mandatory 470 ohm resistor triggers safety_blocked", () => {
  const state = createHealthyStarterState();
  // Wire GPIO18 directly across the 470 ohm resistor to column 6.
  state.wires.push({ id: "w-bypass", from: "esp:GPIO18", to: holeId("a", 6), color: "#ef4444" });
  const res = evaluateBreadboardCircuit(state);
  assert.equal(res.status, "safety_blocked");
  assert.equal(res.issue, "safety_bypassed_limiter");
  assert.equal(res.recommendedScenario, "open_led_path");
});

test("direct short from GPIO18 to GND triggers safety_short_circuit", () => {
  const state = createHealthyStarterState();
  state.wires.push({ id: "w-short", from: "esp:GPIO18", to: "esp:GND", color: "#ef4444" });
  const res = evaluateBreadboardCircuit(state);
  assert.equal(res.status, "safety_blocked");
  assert.equal(res.issue, "safety_short_circuit");
});
