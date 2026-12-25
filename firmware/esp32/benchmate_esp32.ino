/*
 * BenchMate AI - ESP32 telemetry firmware starter
 *
 * Default pin map is for a classic ESP32-WROOM-32 DevKit V1 ONLY.
 * Verify the board/chip before wiring. Change the pins for ESP32-S3/C3/C6.
 *
 * LED path:
 * GPIO18 -> 470R -> LED anode -> LED cathode -> SENSE NODE -> 100R -> GND
 * GPIO34 reads SENSE NODE (ADC1 input). GPIO27 button to GND (INPUT_PULLUP).
 * GPIO35 reads the wiper of a 10k potentiometer connected between 3V3 and GND.
 *
 * Serial protocol: JSON Lines at 115200 baud.
 * Allowed commands: {"type":"command","id":"...","action":"ping"}
 *                 {"type":"command","id":"...","action":"set_led","value":true|false}
 * The LED output automatically turns OFF after 10 seconds.
 *
 * Install ArduinoJson 6.x (for example 6.21.x) from Library Manager.
 */

#include <Arduino.h>
#include <ArduinoJson.h>
#include "board_pins.h"

static constexpr float SHUNT_OHMS = 100.0f;
static constexpr uint32_t TELEMETRY_INTERVAL_MS = 250;
static constexpr uint32_t LED_AUTO_OFF_MS = 10000;
static constexpr uint8_t ADC_SAMPLES = 24;

static const char* DEVICE_ID = "benchmate-esp32-01";
static const char* FIRMWARE_VERSION = "0.1.0";

static bool ledEnabled = false;
static uint32_t ledTurnedOnAt = 0;
static uint32_t lastTelemetryAt = 0;
static uint32_t sequenceNumber = 0;
static String inputLine;

uint32_t readAveragedMilliVolts(uint8_t pin) {
  uint32_t sum = 0;
  for (uint8_t i = 0; i < ADC_SAMPLES; ++i) {
    sum += analogReadMilliVolts(pin);
    delayMicroseconds(250);
  }
  return sum / ADC_SAMPLES;
}

uint16_t readAveragedRaw(uint8_t pin) {
  uint32_t sum = 0;
  for (uint8_t i = 0; i < ADC_SAMPLES; ++i) {
    sum += analogRead(pin);
    delayMicroseconds(250);
  }
  return static_cast<uint16_t>(sum / ADC_SAMPLES);
}

void sendAck(const char* id, bool ok, const char* message) {
  StaticJsonDocument<192> ack;
  ack["type"] = "ack";
  ack["id"] = id ? id : "";
  ack["ok"] = ok;
  ack["message"] = message;
  serializeJson(ack, Serial);
  Serial.println();
}

void processCommand(const String& line) {
  StaticJsonDocument<256> command;
  const DeserializationError error = deserializeJson(command, line);
  if (error) return;  // Ignore malformed/non-command lines.

  const char* type = command["type"] | "";
  const char* action = command["action"] | "";
  const char* id = command["id"] | "";

  if (strcmp(type, "command") != 0) return;

  if (strcmp(action, "ping") == 0) {
    sendAck(id, true, "pong");
    return;
  }

  if (strcmp(action, "set_led") == 0) {
    const bool requestedState = command["value"] | false;
    ledEnabled = requestedState;
    digitalWrite(BoardPins::LED_OUT, ledEnabled ? HIGH : LOW);
    if (ledEnabled) {
      ledTurnedOnAt = millis();
      sendAck(id, true, "LED test output enabled; 10-second auto-off armed");
    } else {
      sendAck(id, true, "LED test output disabled");
    }
    return;
  }

  sendAck(id, false, "unsupported command");
}

void readSerialCommands() {
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n') {
      inputLine.trim();
      if (inputLine.length() > 0) processCommand(inputLine);
      inputLine = "";
    } else if (c != '\r' && inputLine.length() < 240) {
      inputLine += c;
    } else if (inputLine.length() >= 240) {
      inputLine = "";  // Drop overlong lines rather than parsing partial commands.
    }
  }
}

void publishTelemetry() {
  const uint32_t senseMilliVolts = readAveragedMilliVolts(BoardPins::CURRENT_SENSE_ADC);
  const uint16_t senseRaw = readAveragedRaw(BoardPins::CURRENT_SENSE_ADC);
  const uint16_t potRaw = readAveragedRaw(BoardPins::POT_ADC);
  const float currentMilliAmps = static_cast<float>(senseMilliVolts) / SHUNT_OHMS;

  StaticJsonDocument<512> telemetry;
  telemetry["schema_version"] = "1.0";
  telemetry["type"] = "telemetry";
  telemetry["source"] = "physical";
  telemetry["device_id"] = DEVICE_ID;
  telemetry["firmware_version"] = FIRMWARE_VERSION;
  telemetry["board_profile"] = BoardPins::PROFILE;
  telemetry["sequence"] = sequenceNumber++;
  telemetry["timestamp_ms"] = millis();

  JsonObject gpio = telemetry.createNestedObject("gpio");
  gpio["led_output"] = ledEnabled;
  gpio["button_pressed"] = (digitalRead(BoardPins::BUTTON) == LOW);

  JsonObject analogValues = telemetry.createNestedObject("analog");
  analogValues["led_sense_raw"] = senseRaw;
  analogValues["led_sense_mv"] = senseMilliVolts;
  analogValues["pot_raw"] = potRaw;

  JsonObject derived = telemetry.createNestedObject("derived");
  derived["led_current_ma"] = currentMilliAmps;

  serializeJson(telemetry, Serial);
  Serial.println();
}

void setup() {
  pinMode(BoardPins::LED_OUT, OUTPUT);
  digitalWrite(BoardPins::LED_OUT, LOW);
  ledEnabled = false;

  pinMode(BoardPins::BUTTON, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(BoardPins::CURRENT_SENSE_ADC, ADC_11db);
  analogSetPinAttenuation(BoardPins::POT_ADC, ADC_11db);

  Serial.begin(115200);
  inputLine.reserve(256);
  delay(300);
  sendAck("boot", true, "BenchMate firmware ready; LED output is OFF");
}

void loop() {
  readSerialCommands();

  if (ledEnabled && (millis() - ledTurnedOnAt >= LED_AUTO_OFF_MS)) {
    ledEnabled = false;
    digitalWrite(BoardPins::LED_OUT, LOW);
    sendAck("auto-off", true, "LED output automatically disabled after timeout");
  }

  const uint32_t now = millis();
  if (now - lastTelemetryAt >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryAt = now;
    publishTelemetry();
  }
}
