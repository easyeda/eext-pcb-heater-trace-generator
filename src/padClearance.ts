import type { HeaterRouteParams, HeaterRouteResult, PadAnchor, Point, Segment } from './types';
import { padOuterRadius } from './placement';

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

function pointSegmentDistance(point: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const length2 = dx * dx + dy * dy;
	const t = length2 > 1e-12 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2)) : 0;
	return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

function connectionSegments(segments: Segment[], pad: PadAnchor, atStart: boolean, width: number, spacing: number): Set<number> {
	const allowed = new Set<number>();
	const first = atStart ? segments[0]?.start : segments[segments.length - 1]?.end;
	const copperRadius = padOuterRadius(pad) + width / 2;
	if (!first || distance(first, pad.point) > copperRadius + 0.001)
		return allowed;
	for (let offset = 0; offset < segments.length; offset += 1) {
		const index = atStart ? offset : segments.length - 1 - offset;
		const segment = segments[index];
		const start = atStart ? segment.start : segment.end;
		const end = atStart ? segment.end : segment.start;
		// Only the contiguous, outward connection is intentional pad contact.
		if (distance(end, pad.point) + 1e-6 < distance(start, pad.point))
			break;
		allowed.add(index);
		if (distance(end, pad.point) >= copperRadius + spacing - 1e-6)
			break;
	}
	return allowed;
}

function segmentsFromPoints(points: Point[]): Segment[] {
	return points.slice(1).map((end, index) => ({ start: points[index], end, layer: 'top', role: 'heater' }));
}

/** Move nearby foldbacks inside the heating area, leaving both pad contacts fixed. */
export function separateSerpentinePadCopper(points: Point[], params: HeaterRouteParams): Point[] {
	if (params.traceShapeMode !== 'serpentine' && params.traceShapeMode !== 'auto')
		return points;
	const result = points.map(point => ({ ...point }));
	const bounds = params.areaShape.bounds;
	for (const [pad, atStart] of [[params.startPad, true], [params.endPad, false]] as const) {
		if (!pad)
			continue;
		const segments = segmentsFromPoints(result);
		const allowed = connectionSegments(segments, pad, atStart, params.lineWidthMm, params.minSpacingMm);
		const radius = padOuterRadius(pad) + params.lineWidthMm / 2 + params.minSpacingMm;
		const sides = [
			{ axis: 'x' as const, increasing: true, edgeDistance: pad.point.x - bounds.left },
			{ axis: 'x' as const, increasing: false, edgeDistance: bounds.right - pad.point.x },
			{ axis: 'y' as const, increasing: true, edgeDistance: pad.point.y - bounds.top },
			{ axis: 'y' as const, increasing: false, edgeDistance: bounds.bottom - pad.point.y },
		];
		const side = sides.sort((a, b) => a.edgeDistance - b.edgeDistance)[0];
		const boundary = pad.point[side.axis] + (side.increasing ? radius : -radius);
		for (let index = 0; index < segments.length; index += 1) {
			if (allowed.has(index) || pointSegmentDistance(pad.point, result[index], result[index + 1]) >= radius - 1e-6)
				continue;
			for (const pointIndex of [index, index + 1]) {
				if (pointIndex === 0 || pointIndex === result.length - 1)
					continue;
				result[pointIndex][side.axis] = side.increasing
					? Math.max(result[pointIndex][side.axis], boundary)
					: Math.min(result[pointIndex][side.axis], boundary);
			}
		}
	}
	return result;
}

export function serpentinePadCopperSpacing(params: HeaterRouteParams, route: HeaterRouteResult): number {
	let minimum = Infinity;
	for (const [pad, atStart] of [[params.startPad, true], [params.endPad, false]] as const) {
		if (!pad)
			continue;
		const allowed = connectionSegments(route.segments, pad, atStart, route.metrics.actualLineWidthMm, params.minSpacingMm);
		for (const [index, segment] of route.segments.entries()) {
			if (!allowed.has(index))
				minimum = Math.min(minimum, pointSegmentDistance(pad.point, segment.start, segment.end) - padOuterRadius(pad) - route.metrics.actualLineWidthMm / 2);
		}
	}
	return minimum;
}

export function assertSerpentinePadClearance(params: HeaterRouteParams, route: HeaterRouteResult): void {
	if ((params.traceShapeMode === 'serpentine' || params.traceShapeMode === 'auto')
		&& serpentinePadCopperSpacing(params, route) + 0.001 < params.minSpacingMm) {
		throw new Error('heater.error.padRouteCollision');
	}
}
