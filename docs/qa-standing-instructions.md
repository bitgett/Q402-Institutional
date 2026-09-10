# QA Standing Instructions

**Rule**: Any component that renders network payload must be validated with a real production response fixture — testing only loading/error paths is insufficient because preview environments structurally fail all fetches, making happy-path coverage impossible; the hero stats card outage (2026-09) was missed for exactly this reason.
