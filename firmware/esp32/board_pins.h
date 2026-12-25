#pragma once

#include <Arduino.h>

// DEFAULT PROFILE ONLY: classic ESP32-WROOM-32 DevKit V1.
// Verify the exact board/chip and its ADC-capable pins before wiring.
namespace BoardPins {
static constexpr uint8_t LED_OUT = 18;
static constexpr uint8_t CURRENT_SENSE_ADC = 34;
static constexpr uint8_t BUTTON = 27;
static constexpr uint8_t POT_ADC = 35;
static constexpr char PROFILE[] = "esp32-wroom32-devkit-v1";
}  // namespace BoardPins
