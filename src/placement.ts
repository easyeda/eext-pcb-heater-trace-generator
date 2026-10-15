import type { HeaterRouteParams, HeaterRouteResult, HeatingAreaShape, PadAnchor, Point } from './types';

/** Old saved parameters may contain reservations after the checkbox is cleared. */
export function withoutInactiveNtcKeepouts(params: HeaterRouteParams): HeaterRouteParams {
	return !params.useNtcKeepouts && params.ntcKeepouts?.length ? { ...params, ntcKeepouts: undefined } : params;
}

function pointInsideRing(point: Point, ring: Point[]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const a = ring[i];
		const b = ring[j];
		if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
			inside = !inside;
		}
	}
	return inside;
}

export function placementIssues(params: HeaterRouteParams): string[] {
	const errors: string[] = [];
	const shape = params.areaShape;
	const contains = (point: Point): boolean => Number.isFinite(point.x) && Number.isFinite(point.y)
		&& pointInsideRing(point, shape.rings[0]) && !shape.rings.slice(1).some(ring => pointInsideRing(point, ring));
	if (params.customPadPositions) {
		if (!params.startPad?.isExisting || !params.endPad?.isExisting)
			errors.push('heater.error.placeTwoPads');
		for (const pad of [params.startPad, params.endPad]) {
			if (pad && !contains(pad.point))
				errors.push('heater.error.customPadOutside');
		}
	}
	if (params.useNtcKeepouts && !params.ntcKeepouts?.length)
		errors.push('heater.error.placeNtcKeepout');
	for (const ntc of params.useNtcKeepouts ? params.ntcKeepouts ?? [] : []) {
		if (![ntc.center.x, ntc.center.y, ntc.widthMm, ntc.heightMm, ntc.clearanceMm].every(Number.isFinite)
			|| ntc.widthMm <= 0 || ntc.heightMm <= 0 || ntc.clearanceMm < 0) {
			errors.push('heater.error.readKeepoutFailed');
			continue;
		}
		const box = ntcBounds(ntc, ntc.clearanceMm);
		for (const pad of [params.startPad, params.endPad]) {
			if (!pad)
				continue;
			const dx = Math.max(box.left - pad.point.x, 0, pad.point.x - box.right);
			const dy = Math.max(box.top - pad.point.y, 0, pad.point.y - box.bottom);
			if (Math.hypot(dx, dy) < padOuterRadius(pad)) {
				errors.push('heater.error.ntcPadOverlap');
				break;
			}
		}
	}
	return [...new Set(errors)];
}

export function ntcBounds(ntc: NonNullable<HeaterRouteParams['ntcKeepouts']>[number], expansionMm = 0): { left: number; right: number; top: number; bottom: number } {
	return { left: ntc.center.x - ntc.widthMm / 2 - expansionMm, right: ntc.center.x + ntc.widthMm / 2 + expansionMm, top: ntc.center.y - ntc.heightMm / 2 - expansionMm, bottom: ntc.center.y + ntc.heightMm / 2 + expansionMm };
}

export function withNtcRoutingHole(params: HeaterRouteParams, lineWidthMm = params.lineWidthMm, extraClearanceMm = 0): HeaterRouteParams {
	if (!params.useNtcKeepouts || !params.ntcKeepouts?.length)
		return params;
	const boxes = params.ntcKeepouts.map(ntc => ntcBounds(ntc, ntc.clearanceMm + lineWidthMm / 2 + params.minSpacingMm + extraClearanceMm));
	// Merge touching holes; overlapping even-odd rings would otherwise reopen copper areas.
	for (let i = 0; i < boxes.length; i += 1) {
		for (let j = i + 1; j < boxes.length; j += 1) {
			const a = boxes[i];
			const b = boxes[j];
			if (a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top) {
				boxes[i] = { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
				boxes.splice(j, 1);
				i = -1;
				break;
			}
		}
	}
	const rings = boxes.map(box => [{ x: box.left, y: box.top }, { x: box.left, y: box.bottom }, { x: box.right, y: box.bottom }, { x: box.right, y: box.top }, { x: box.left, y: box.top }]);
	const areaShape: HeatingAreaShape = { ...params.areaShape, rings: [...params.areaShape.rings, ...rings] };
	return { ...params, areaShape };
}

// Slab clipping detects even a very short crossing between grid points.
export function segmentCrossesBox(start: Point, end: Point, box: NonNullable<ReturnType<typeof ntcBounds>>): boolean {
	let low = 0;
	let high = 1;
	for (const [origin, delta, min, max] of [
		[start.x, end.x - start.x, box.left, box.right],
		[start.y, end.y - start.y, box.top, box.bottom],
	]) {
		if (Math.abs(delta) < 1e-10) {
			if (origin < min || origin > max) {
				return false;
			}
			continue;
		}
		const first = (min - origin) / delta;
		const last = (max - origin) / delta;
		low = Math.max(low, Math.min(first, last));
		high = Math.min(high, Math.max(first, last));
		if (low > high) {
			return false;
		}
	}
	return true;
}

export function assertNtcClearance(params: HeaterRouteParams, route: HeaterRouteResult): void {
	if (!params.useNtcKeepouts)
		return;
	for (const ntc of params.ntcKeepouts ?? []) {
		const box = ntcBounds(ntc, ntc.clearanceMm + params.minSpacingMm + route.metrics.actualLineWidthMm / 2 - 1e-6);
		if (route.segments.some(segment => segmentCrossesBox(segment.start, segment.end, box)))
			throw new Error('heater.error.ntcRouteCollision');
	}
}

export function padOuterRadius(pad: PadAnchor): number {
	const diameter = pad.keepoutDiameterMm ?? pad.diameterMm ?? 3;
	return diameter / 2 + (pad.isExisting ? 0 : diameter < 2 ? 0.25 : 0.5);
}

export function gridPlacementMeasurements(params: HeaterRouteParams, route: HeaterRouteResult): { edges: number[]; spacingMm: number } {
	const width = route.metrics.actualLineWidthMm;
	const points = route.segments.flatMap(segment => [segment.start, segment.end]);
	const bounds = params.areaShape.bounds;
	const edges = [
		Math.min(...points.map(point => point.x)) - bounds.left - width / 2,
		bounds.right - Math.max(...points.map(point => point.x)) - width / 2,
		Math.min(...points.map(point => point.y)) - bounds.top - width / 2,
		bounds.bottom - Math.max(...points.map(point => point.y)) - width / 2,
	];
	for (const pad of [params.startPad, params.endPad]) {
		if (!pad) {
			continue;
		}
		const radius = padOuterRadius(pad);
		const padEdges = [pad.point.x - bounds.left - radius, bounds.right - pad.point.x - radius, pad.point.y - bounds.top - radius, bounds.bottom - pad.point.y - radius];
		padEdges.forEach((edge, index) => {
			edges[index] = Math.min(edges[index], edge);
		});
	}
	let spacingMm = Number.POSITIVE_INFINITY;
	for (let i = 0; i < route.segments.length; i += 1) {
		for (let j = i + 2; j < route.segments.length; j += 1) {
			const a = route.segments[i];
			const b = route.segments[j];
			if (a.layer !== b.layer) {
				continue;
			}
			for (const [axis, cross] of [['x', 'y'], ['y', 'x']] as const) {
				if (Math.abs(a.start[cross] - a.end[cross]) > 1e-6 || Math.abs(b.start[cross] - b.end[cross]) > 1e-6) {
					continue;
				}
				const overlap = Math.min(Math.max(a.start[axis], a.end[axis]), Math.max(b.start[axis], b.end[axis]))
					- Math.max(Math.min(a.start[axis], a.end[axis]), Math.min(b.start[axis], b.end[axis]));
				const separation = Math.abs(a.start[cross] - b.start[cross]);
				if (overlap > 1e-6 && separation > 1e-6) {
					spacingMm = Math.min(spacingMm, separation - width);
				}
			}
		}
	}
	return { edges, spacingMm };
}

export function assertGridPlacementInvariants(params: HeaterRouteParams, route: HeaterRouteResult): void {
	if (params.traceShapeMode !== 'gridExpansion' || (!params.customPadPositions && !params.useNtcKeepouts)) {
		return;
	}
	const { edges, spacingMm } = gridPlacementMeasurements(params, route);
	if (Math.max(...edges) - Math.min(...edges) > 0.001 || spacingMm + 0.001 < route.metrics.wireSpacingMm) {
		throw new Error('heater.error.gridPlacementConflict');
	}
}
