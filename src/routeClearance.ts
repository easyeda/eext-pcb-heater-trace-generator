import type { Point, Segment } from './types';

const EPS = 1e-6;
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (a: Point, b: Point, c: Point): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

interface SpacingInspection {
	spacingMm: number;
	pair?: number[];
}

const spacingCache = new WeakMap<Segment[], { widthMm: number; requiredSpacingMm: number; snapshot: Float64Array; result: SpacingInspection }>();

function matchesSnapshot(segments: Segment[], snapshot: Float64Array): boolean {
	if (snapshot.length !== segments.length * 5)
		return false;
	for (let i = 0; i < segments.length; i += 1) {
		const segment = segments[i];
		const offset = i * 5;
		if (snapshot[offset] !== segment.start.x || snapshot[offset + 1] !== segment.start.y
			|| snapshot[offset + 2] !== segment.end.x || snapshot[offset + 3] !== segment.end.y
			|| snapshot[offset + 4] !== (segment.layer === 'top' ? 0 : 1)) {
			return false;
		}
	}
	return true;
}

function pointSegmentDistance(p: Point, a: Point, b: Point): number {
	const length2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
	const t = length2 > EPS ** 2 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length2)) : 0;
	return distance(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

function segmentDistance(a: Segment, b: Segment): number {
	if (cross(a.start, a.end, b.start) * cross(a.start, a.end, b.end) < 0
		&& cross(b.start, b.end, a.start) * cross(b.start, b.end, a.end) < 0) {
		return 0;
	}
	return Math.min(pointSegmentDistance(a.start, b.start, b.end), pointSegmentDistance(a.end, b.start, b.end), pointSegmentDistance(b.start, a.start, a.end), pointSegmentDistance(b.end, a.start, a.end));
}

/** Check copper, including collinear retracing and connectors, before writing it. */
export function inspectRouteSpacing(segments: Segment[], widthMm: number, requiredSpacingMm: number): SpacingInspection {
	const cached = spacingCache.get(segments);
	if (cached && cached.widthMm === widthMm && cached.requiredSpacingMm === requiredSpacingMm && matchesSnapshot(segments, cached.snapshot))
		return { ...cached.result, pair: cached.result.pair?.slice() };
	const turns = [0];
	const breaks = [0];
	for (let i = 1; i < segments.length; i += 1) {
		const a = segments[i - 1];
		const b = segments[i];
		const connected = a.layer === b.layer && distance(a.end, b.start) < EPS;
		const angle = Math.atan2(a.end.y - a.start.y, a.end.x - a.start.x) - Math.atan2(b.end.y - b.start.y, b.end.x - b.start.x);
		turns[i] = turns[i - 1] + Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
		breaks[i] = breaks[i - 1] + (connected ? 0 : 1);
	}
	let minimum = Number.POSITIVE_INFINITY;
	let pair: number[] | undefined;
	const clearance = Math.max(EPS, widthMm + requiredSpacingMm);
	const boxes = segments.map(segment => ({ minX: Math.min(segment.start.x, segment.end.x), maxX: Math.max(segment.start.x, segment.end.x), minY: Math.min(segment.start.y, segment.end.y), maxY: Math.max(segment.start.y, segment.end.y) }));
	const compare = (i: number, j: number): void => {
		if (segments[i].layer !== segments[j].layer
			|| (breaks[j] === breaks[i] && turns[j] - turns[i] < Math.PI - EPS)) {
			return;
		}
		const a = boxes[i];
		const b = boxes[j];
		const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
		const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
		if (dx * dx + dy * dy > (clearance + EPS) ** 2)
			return;
		const spacing = segmentDistance(segments[i], segments[j]) - widthMm;
		if (spacing < minimum) {
			minimum = spacing;
			pair = [i, j];
		}
	};
	if (segments.length < 256) {
		for (let i = 0; i < segments.length; i += 1) {
			for (let j = i + 1; j < segments.length; j += 1)
				compare(i, j);
		}
	}
	else {
		// Index both axes: dense arc samples used to compare every segment with
		// whole columns of distant samples. Only nearby copper can violate spacing.
		const buckets = new Map<string, number[]>();
		const longSegments: number[] = [];
		for (let j = 0; j < segments.length; j += 1) {
			const box = boxes[j];
			const left = Math.floor((box.minX - clearance - EPS) / clearance);
			const right = Math.floor((box.maxX + clearance + EPS) / clearance);
			const top = Math.floor((box.minY - clearance - EPS) / clearance);
			const bottom = Math.floor((box.maxY + clearance + EPS) / clearance);
			const large = (right - left + 1) * (bottom - top + 1) > 256;
			if (large) {
				// Avoid allocating huge grids for long/diagonal segments.
				for (let i = 0; i < j; i += 1)
					compare(i, j);
			}
			else {
				const seen = new Set<number>();
				for (let x = left; x <= right; x += 1) {
					for (let y = top; y <= bottom; y += 1) {
						for (const i of buckets.get(`${segments[j].layer}:${x},${y}`) ?? []) {
							if (!seen.has(i)) {
								seen.add(i);
								compare(i, j);
							}
						}
					}
				}
				for (const i of longSegments)
					compare(i, j);
			}
			if (large) {
				longSegments.push(j);
				continue;
			}
			for (let x = Math.floor(box.minX / clearance); x <= Math.floor(box.maxX / clearance); x += 1) {
				for (let y = Math.floor(box.minY / clearance); y <= Math.floor(box.maxY / clearance); y += 1) {
					const key = `${segments[j].layer}:${x},${y}`;
					const bucket = buckets.get(key);
					if (bucket)
						bucket.push(j);
					else
						buckets.set(key, [j]);
				}
			}
		}
	}
	const result = { spacingMm: minimum, pair };
	const snapshot = new Float64Array(segments.length * 5);
	segments.forEach((segment, index) => {
		snapshot.set([segment.start.x, segment.start.y, segment.end.x, segment.end.y, segment.layer === 'top' ? 0 : 1], index * 5);
	});
	spacingCache.set(segments, { widthMm, requiredSpacingMm, snapshot, result });
	return { ...result, pair: pair?.slice() };
}

export function routeCopperSpacing(segments: Segment[], widthMm: number, requiredSpacingMm: number): number {
	return inspectRouteSpacing(segments, widthMm, requiredSpacingMm).spacingMm;
}

export function assertRouteClearance(segments: Segment[], widthMm: number, spacingMm: number): void {
	const result = inspectRouteSpacing(segments, widthMm, spacingMm);
	if (result.spacingMm + 0.001 < spacingMm) {
		console.error('[Heater]', 'Route copper clearance failed', JSON.stringify({ ...result, widthMm, requiredSpacingMm: spacingMm, segments: result.pair?.map(index => segments[index]) }));
		throw new Error('heater.error.routeOverlap');
	}
}
