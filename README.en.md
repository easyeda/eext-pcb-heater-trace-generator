# Heater Trace Generator

![alt text](images/image.png)

An EasyEDA Pro extension that generates serpentine PCB heater traces from a heating area, electrical target, and process parameters.

## Features

- Generates serpentine traces inside a rectangular heating area.
- Auto-calculates recommended spacing from target power by default.
- Provides a manual spacing mode for advanced users.
- Supports top-layer generation and dual-layer top + bottom parallel generation.
- Connects supply start/end points with lead traces.
- Supports 90°, 45°, and arc-approximation corners.
- Shows live spacing, length, resistance, current, power, fill rate, and estimated temperature.
- Supports preview, generate, clear preview, clear generated traces, and reset.
- Supports Simplified Chinese and English.

## Usage

1. Install the packaged `.eext` file in EasyEDA Pro.
2. Open a PCB document.
3. Open "Heater Trace Generator" from the PCB menu.
4. Enter or pick the heating area and supply start/end points.
5. Set voltage, target power, trace width, material parameters, and process limits.
6. Click "Preview" to inspect the route.
7. Click "Generate" to create real PCB trace primitives.

## Notes

The extension runs locally and does not upload project data. Thermal results are simplified estimates and are not a substitute for professional thermal simulation.

## Development

```shell
npm install
npm run build
```

The packaged extension is generated at:

```text
build/dist/pcb-heater-trace-generator_v1.2.60.eext
```
