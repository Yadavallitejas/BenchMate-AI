# BenchMate AI — Physical Hardware Checklist

> This checklist assumes a classic ESP32-WROOM-32 DevKit V1. Do not use the default pin map until the exact board marking and chip variant have been checked.

## Parts

- ESP32 DevKit with USB data cable
- Breadboard and jumper wires
- Red LED
- 470 Ω resistor (mandatory current limiter)
- 100 Ω resistor (low-side current shunt)
- Optional: 10 kΩ potentiometer and momentary push button
- Optional multimeter for calibration cross-check

## Safety before power-up

- [ ] Confirm the exact ESP32 module/chip and board pinout.
- [ ] Use only the board's 3.3 V logic domain; never connect 5 V to an ESP32 GPIO/ADC pin.
- [ ] Confirm the 470 Ω resistor is in series with the LED. Never bypass it.
- [ ] Confirm there are no shorts from 3V3 to GND.
- [ ] Keep the LED output OFF while changing wiring.
- [ ] Do not connect mains, motors, batteries, or unknown external supplies to this MVP circuit.

## Default classic ESP32-WROOM-32 wiring

LED current path:

1. GPIO18 → 470 Ω resistor → LED anode (long leg).
2. LED cathode (short leg / flat side) → sense node.
3. Sense node → 100 Ω shunt resistor → ESP32 GND.
4. Sense node → GPIO34 (ADC1 input).
5. ESP32 GND is the common ground.

Optional inputs:

- Button: GPIO27 to GND; firmware uses `INPUT_PULLUP` (pressed reads LOW).
- Potentiometer: outer pins to 3V3 and GND; wiper to GPIO35.

## Firmware and serial check

- [ ] Install Arduino IDE or PlatformIO and the Espressif ESP32 board package.
- [ ] Install ArduinoJson 6.x.
- [ ] Open `firmware/esp32/benchmate_esp32.ino` with its sibling `board_pins.h`.
- [ ] Verify the board profile and pin assignments before compiling/flashing.
- [ ] Select the correct ESP32 board and USB serial port.
- [ ] Flash firmware; LED must boot OFF.
- [ ] Open serial monitor at 115200 baud and confirm JSONL telemetry appears.
- [ ] Confirm a fresh sequence number and advancing timestamp.
- [ ] Confirm source is `physical` and board profile matches the real board.

## Measurement calibration

- [ ] Inspect the powered-off circuit before first test.
- [ ] Start with LED output OFF; sense voltage should be close to zero.
- [ ] Run LED test ON with healthy wiring and collect at least 20 stable frames.
- [ ] Store the median measured current as the healthy baseline.
- [ ] If available, compare the estimate against a multimeter in series with the load. Never put an ammeter directly across a supply.
- [ ] Do not use universal current thresholds; tune from the actual circuit and calibration.

## Safe fault demonstration

1. Turn LED output OFF from the application.
2. Remove a jumper in the monitored LED path to create an open circuit. Do not remove or bypass the 470 Ω resistor.
3. Run a short test. BenchMate should report that the monitored path is not conducting as expected, not claim a specific cause.
4. Restore the jumper with output OFF.
5. Run the test again and verify current returns to the calibrated healthy band.

## Acceptance evidence

- [ ] Device ID, firmware version and live physical badge visible.
- [ ] Current estimate changes with LED output.
- [ ] Open path produces a low-current warning.
- [ ] Restoring the connection returns current to the calibrated band.
- [ ] Disconnecting USB marks telemetry stale/disconnected within two seconds.
- [ ] No simulated telemetry is shown during a physical session.

## Board-variant warning

GPIO18, GPIO34, GPIO27 and GPIO35 are the default pins for a classic ESP32-WROOM-32 DevKit V1 only. ESP32-S3, C3, C6 and other boards differ. Update `board_pins.h`, validate ADC-capable pins and check the board schematic before wiring.
