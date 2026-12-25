/**
 * DEVELOPER-ONLY parser test fixture.
 * NEVER import this file into application runtime code or display it as physical telemetry.
 */
export const SAMPLE_SERIAL_LINES = {
  bootAck: '{"type":"ack","id":"boot","ok":true,"message":"BenchMate firmware ready; LED output is OFF"}',
  autoOffAck: '{"type":"ack","id":"auto-off","ok":true,"message":"LED output automatically disabled after timeout"}',
  validTelemetry:
    '{"schema_version":"1.0","type":"telemetry","source":"physical","device_id":"benchmate-esp32-01","firmware_version":"0.1.0","board_profile":"esp32-wroom32-devkit-v1","sequence":42,"timestamp_ms":10500,"gpio":{"led_output":true,"button_pressed":false},"analog":{"led_sense_raw":312,"led_sense_mv":230,"pot_raw":2048},"derived":{"led_current_ma":2.3}}',
  unknownType: '{"type":"debug","message":"noise"}',
  malformedJson: '{"type":"telemetry", broken',
  extraField:
    '{"schema_version":"1.0","type":"telemetry","source":"physical","device_id":"benchmate-esp32-01","firmware_version":"0.1.0","board_profile":"esp32-wroom32-devkit-v1","sequence":43,"timestamp_ms":10750,"extra":true,"gpio":{"led_output":false,"button_pressed":false},"analog":{"led_sense_raw":0,"led_sense_mv":0,"pot_raw":0},"derived":{"led_current_ma":0}}',
  outOfRangeMv:
    '{"schema_version":"1.0","type":"telemetry","source":"physical","device_id":"benchmate-esp32-01","firmware_version":"0.1.0","board_profile":"esp32-wroom32-devkit-v1","sequence":44,"timestamp_ms":11000,"gpio":{"led_output":true,"button_pressed":false},"analog":{"led_sense_raw":4095,"led_sense_mv":3600,"pot_raw":2048},"derived":{"led_current_ma":36.0}}',
} as const;
