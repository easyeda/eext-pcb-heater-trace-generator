import type { HeaterRouteParams, HeaterRouteResult } from './types';
import { calculateElectrical } from './electrical';
import { generateHeaterRoute } from './geometry';

export interface ExistingPadPowerFit {
	params: HeaterRouteParams;
	route: HeaterRouteResult;
	powerError: number;
}

/** Solve against connected copper, including fixed pads or NTC reservations. */
export function fitExistingPadPower(input: HeaterRouteParams, minWidth: number, maxWidth: number, initialWidth: number): ExistingPadPowerFit | undefined {
	const constrainedTrace = input.useNtcKeepouts && input.ntcKeepouts?.length;
	if ((!input.customPadPositions && !constrainedTrace) || input.traceShapeMode === 'gridExpansion')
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
			width /= params.traceShapeMode === 'circular' ? Math.sqrt(1 + powerError) : 1 + powerError;
			const below = samples.filter(value => value.powerError < 0).sort((a, b) => b.powerError - a.powerError)[0];
			const above = samples.filter(value => value.powerError > 0).sort((a, b) => a.powerError - b.powerError)[0];
			if (below && above) {
				const low = Math.min(below.params.lineWidthMm, above.params.lineWidthMm);
				const high = Math.max(below.params.lineWidthMm, above.params.lineWidthMm);
				const secant = (below.params.lineWidthMm * above.powerError - above.params.lineWidthMm * below.powerError) / (above.powerError - below.powerError);
				width = Math.max(low + (high - low) * 0.1, Math.min(high - (high - low) * 0.1, secant));
			}
		}
		catch {
			// A foldback count can be unroutable at one width. Try nearby counts
			// before halving the width and greatly increasing the search grid.
			const prediction = best ? best.params.lineWidthMm / (1 + best.powerError) : initialWidth;
			const nearby = best
				? [1.005, 0.995, 1.01, 0.99, 1.02, 0.98].map(scale => prediction * scale)
				: [Math.floor(initialWidth * 10) / 10, Math.ceil(initialWidth * 10) / 10, input.lineWidthMm];
			width = [...nearby, ...[0.95, 1.05, 0.9, 1.1, 0.8, 1.2, 0.65, 0.5].map(scale => initialWidth * scale)]
				.map(value => Math.round(Math.max(minWidth, Math.min(maxWidth, value)) * 10000) / 10000)
				.find(value => !evaluated.has(value)) ?? minWidth;
		}
	}
	return best;
}
