import type { SessionMode } from "../api/types";

export function ModeBadge({ mode }: { mode: SessionMode | null }) {
  if (mode === "physical") {
    return (
      <span className="badge badge-physical" aria-label="Session mode: Physical Device">
        <span className="badge-dot" aria-hidden="true" />
        PHYSICAL DEVICE
      </span>
    );
  }
  if (mode === "simulation") {
    return (
      <span className="badge badge-simulation" aria-label="Session mode: Simulation">
        <span className="badge-dot" aria-hidden="true" />
        SIMULATION
      </span>
    );
  }
  return (
    <span className="badge badge-none" aria-label="No active session">
      NO ACTIVE SESSION
    </span>
  );
}
