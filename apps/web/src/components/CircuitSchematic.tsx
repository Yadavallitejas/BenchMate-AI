interface CircuitSchematicProps {
  ledOutput?: boolean | null;
  shuntOhms?: number;
  limiterOhms?: number;
  ledPin?: string;
  sensePin?: string;
}

/**
 * Static educational schematic for the LED current-sense path.
 * Never animates fake waveforms or invents electrical values.
 */
export function CircuitSchematic({
  ledOutput = null,
  shuntOhms = 100,
  limiterOhms = 470,
  ledPin = "GPIO18",
  sensePin = "GPIO34",
}: CircuitSchematicProps) {
  const pathActive = ledOutput === true;
  const strokeColor = pathActive ? "#22c55e" : "#64748b";

  return (
    <figure className="schematic-wrap">
      <svg
        viewBox="0 0 360 155"
        role="img"
        aria-labelledby="schematic-title schematic-desc"
        className="schematic-svg"
      >
        <title id="schematic-title">LED Current-Sense Circuit Schematic</title>
        <desc id="schematic-desc">
          {ledPin} connects through a mandatory {limiterOhms} ohm current-limiting resistor to the
          LED anode, LED cathode to the sense node, sense node to a {shuntOhms} ohm low-side shunt
          resistor to GND, and sense node tapped by {sensePin} ADC1 input.
        </desc>

        {/* Main series path */}
        <line x1="20" y1="60" x2="72" y2="60" stroke={strokeColor} strokeWidth="2.5" />
        <line x1="132" y1="60" x2="164" y2="60" stroke={strokeColor} strokeWidth="2.5" />
        <line x1="204" y1="60" x2="250" y2="60" stroke={strokeColor} strokeWidth="2.5" />
        <line x1="250" y1="60" x2="250" y2="74" stroke={strokeColor} strokeWidth="2.5" />
        <line x1="250" y1="114" x2="250" y2="132" stroke="#94a3b8" strokeWidth="2.5" />

        {/* GPIO pin terminal */}
        <rect x="4" y="46" width="52" height="28" rx="4" fill="#1c222b" stroke="#38bdf8" strokeWidth="1.5" />
        <text x="30" y="64" textAnchor="middle" fill="#e6ebf2" fontSize="10" fontFamily="monospace">
          {ledPin}
        </text>

        {/* 470 ohm mandatory resistor */}
        <rect x="72" y="48" width="60" height="24" rx="3" fill="#2b2416" stroke="#f59e0b" strokeWidth="1.5" />
        <text x="102" y="64" textAnchor="middle" fill="#fde68a" fontSize="10" fontFamily="monospace">
          {limiterOhms} Ω
        </text>
        <text x="102" y="41" textAnchor="middle" fill="#94a1b2" fontSize="8.5" fontFamily="sans-serif">
          MANDATORY
        </text>

        {/* LED symbol */}
        <polygon
          points="164,46 164,74 196,60"
          fill={pathActive ? "rgba(34,197,94,0.28)" : "#1c222b"}
          stroke={pathActive ? "#4ade80" : "#cbd5e1"}
          strokeWidth="1.8"
        />
        <line x1="198" y1="46" x2="198" y2="74" stroke={pathActive ? "#4ade80" : "#cbd5e1"} strokeWidth="2" />
        <text x="182" y="88" textAnchor="middle" fill="#94a1b2" fontSize="8.5" fontFamily="sans-serif">
          LED (A → K)
        </text>

        {/* Sense node */}
        <circle cx="250" cy="60" r="4.5" fill="#a78bfa" />
        <line x1="250" y1="60" x2="294" y2="60" stroke="#a78bfa" strokeWidth="2" strokeDasharray="4 3" />
        <rect x="294" y="46" width="58" height="28" rx="4" fill="#1c222b" stroke="#a78bfa" strokeWidth="1.5" />
        <text x="323" y="64" textAnchor="middle" fill="#ddd6fe" fontSize="10" fontFamily="monospace">
          {sensePin}
        </text>
        <text x="323" y="40" textAnchor="middle" fill="#a78bfa" fontSize="8" fontFamily="sans-serif">
          ADC1 SENSE
        </text>

        {/* 100 ohm low-side shunt */}
        <rect x="234" y="74" width="32" height="40" rx="3" fill="#2b2416" stroke="#f59e0b" strokeWidth="1.5" />
        <text x="250" y="98" textAnchor="middle" fill="#fde68a" fontSize="9.5" fontFamily="monospace">
          {shuntOhms}Ω
        </text>
        <text x="298" y="97" textAnchor="start" fill="#94a1b2" fontSize="8.5" fontFamily="sans-serif">
          Shunt
        </text>

        {/* GND symbol */}
        <line x1="234" y1="132" x2="266" y2="132" stroke="#94a3b8" strokeWidth="2" />
        <line x1="240" y1="138" x2="260" y2="138" stroke="#94a3b8" strokeWidth="2" />
        <line x1="246" y1="144" x2="254" y2="144" stroke="#94a3b8" strokeWidth="2" />
        <text x="218" y="139" textAnchor="end" fill="#94a1b2" fontSize="9" fontFamily="monospace">
          GND
        </text>
      </svg>
      <figcaption className="muted small">
        3.3 V logic only. Never connect 5 V to ESP32 pins or bypass the {limiterOhms} Ω resistor.
      </figcaption>
    </figure>
  );
}
