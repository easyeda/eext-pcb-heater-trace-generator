import type { HeaterRouteParams, HeaterRouteResult } from './types';
import { calculateElectrical } from './electrical';
import { generateHeaterRoute } from './geometry';

export interface ExistingPadPowerFit {
	params: HeaterRouteParams;
	route: HeaterRouteResult;
	powerError: number;
}

/** Solve against connected copper, not a template whose pad positions can move. */
export function fitExistingPadPower(input: HeaterRouteParams, minWidth: number, maxWidth: number, initialWidth: number): ExistingPadPowerFit | undefined {
	if (!input.customPadPositions || input.traceShapeMode === 'gridExpansion')
		return undefined;
	const evaluated = new Set<number>();
	const samples: ExistingPadPowerFit[] = [];
	let best: ExistingPadPowerFit | undefined;
	let width = initialWidth;
	for (let attempt = 0; attempt < 10; attempt += 1) {
		width = Math.round(Math.max(minWidth, Math.min(maxWidth, width)) * 10000) / 10000;
		if (evaluated.has(width)) {
			const seed = [minWidth, maxWidth, (minWidth + maxWidth) / 2, initialWidth / 2, initialWidth * 2]
				.map(value => Math.round(Math.max(minWidth, Math.min(maxWidth, value)) * 10000) / 10000)
				.find(value => !evaluated.has(value));
			if (seed === undefined)
				break;
			width = seed;
		}
		evaluated.add(width);
		try {
			const params: HeaterRouteParams = { ...input, lineWidthMode: 'fixed', lineWidthMm: width, spacingMode: 'auto', optimizationMode: 'resistance' };
			const route = generateHeaterRoute(params);
			const powerError = calculateElectrical(params, route, params.ambientTemperatureC).powerErrorRatio;
			const sample = { params, route, powerError };
			samples.push(sample);
			if (!best || Math.abs(powerError) < Math.abs(best.powerError))
				best = sample;
			if (Math.abs(powerError) <= 0.01)
				return sample;
			// Width feedback uses the actual retained length, including both leads.
			// Reroute at every width because pad clearance and ring count may change.
			width /= 1 + powerError;
			const below = samples.filter(value => value.powerError < 0).sort((a, b) => b.powerError - a.powerError)[0];
			const above = samples.filter(value => value.powerError > 0).sort((a, b) => a.powerError - b.powerError)[0];
			if (below && above) {
				const low = Math.min(below.params.lineWidthMm, above.params.lineWidthMm);
				const high = Math.max(below.params.lineWidthMm, above.params.lineWidthMm);
				if (width <= low || width >= high)
					width = (low + high) / 2;
			}
		}
		catch {
			// Recover a routable width without moving the existing pads.
			width = Math.max(minWidth, width / 2);
		}
	}
	return best;
}
