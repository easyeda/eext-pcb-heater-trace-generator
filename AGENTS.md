# PCB Heater Trace Generator Invariants

## Grid Expansion Geometry

- Internal trace-to-trace spacing and the four board-edge copper clearances are release-critical invariants for `gridExpansion`.
- Do not change, relax, or silently rebalance either invariant as part of another routing, pad, clipping, mirroring, or UI change.
- Before any change that can affect either invariant, explicitly tell the user. After the change, measure and report the left, right, top, and bottom copper clearances plus the actual internal trace spacing using the affected parameters.
- A visual improvement does not justify unequal spacing or unequal edge clearances. If the requested geometry cannot satisfy both, stop and report the conflict instead of emitting a compromised route.
