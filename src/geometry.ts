/**
 * 电热膜走线几何算法。
 *
 * 阅读顺序建议：
 * 1. 从文件末尾的 `generateHeaterRoute` 看主流程分支。
 * 2. 再看 `estimateSpacingOptions` / `estimateFillSpacingOptions` 理解候选间距如何排序。
 * 3. 最后按需要进入蛇形线、圆形区域、同侧焊盘等具体路径构造函数。
 */
import type {
	Bounds,
	HeaterRouteParams,
	HeaterRouteResult,
	HeatingAreaShape,
	Orientation,
	PadAnchor,
	Point,
	RectArea,
	RouteMetrics,
	Segment,
	SpacingOption,
	TraceShapeAvailability,
	TraceShapeMode,
} from './types';
import {
	actualLineWidthFromLength,
	lineLengthRatio,
	resistanceFromGeometry,
	resistanceFromPower,
	targetLineLength,
	targetLineLengthFromResistance,
} from './electrical';
import { MinHeap } from './minHeap';
import { assertSerpentinePadClearance, separateSerpentinePadCopper } from './padClearance';
import { assertGridPlacementInvariants, assertNtcClearance, padOuterRadius, placementIssues, withNtcRoutingHole, withoutInactiveNtcKeepouts } from './placement';
import { assertRouteClearance, routeCopperSpacing } from './routeClearance';

const EPS = 0.000001;
const BOUNDARY_EPS = 0.01;
const AREA_PRIORITY_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3];
const DEFAULT_PAD_DIAMETER_MM = 3;
const PAD_RING_LINE_WIDTH_MM = 0.5;
const NARROW_PAD_RING_LINE_WIDTH_MM = 0.25;
const NARROW_PAD_DIAMETER_THRESHOLD_MM = 2;
const PAD_EXTRA_CLEARANCE_MM = 0.5;
const PREFERRED_WIDTH_TO_SPACING_RATIO = 1.1;
const FALLBACK_WIDTH_TO_SPACING_RATIO = 1.2;
const ASTAR_CONNECTOR_ENABLED = true;
const ASTAR_PROFILE_ENABLED = true;
const SERPENTINE_ARC_MAX_STEP_RAD = Math.PI / 14;
const SERPENTINE_ARC_MIN_RADIUS_MM = 0.15;

interface AStarProfileStats {
	calls: number;
	success: number;
	fail: number;
	skipped: number;
	ms: number;
}

const astarProfileStats: AStarProfileStats = {
	calls: 0,
	success: 0,
	fail: 0,
	skipped: 0,
	ms: 0,
};

function resetAStarProfileStats(): void {
	astarProfileStats.calls = 0;
	astarProfileStats.success = 0;
	astarProfileStats.fail = 0;
	astarProfileStats.skipped = 0;
	astarProfileStats.ms = 0;
}

function logAStarProfileStats(context: string): void {
	if (!ASTAR_PROFILE_ENABLED) {
		return;
	}
	console.warn('[heater-profile]', 'geometry.astar:summary', {
		context,
		enabled: ASTAR_CONNECTOR_ENABLED,
		calls: astarProfileStats.calls,
		success: astarProfileStats.success,
		fail: astarProfileStats.fail,
		skipped: astarProfileStats.skipped,
		ms: Math.round(astarProfileStats.ms),
	});
}

type Side = 'left' | 'right' | 'top' | 'bottom';
type IntervalSide = 'left' | 'right';

interface ScanInterval {
	y: number;
	startX: number;
	endX: number;
}

interface RowCandidate {
	entry: Point;
	exit: Point;
	connector: Point[];
	score: number;
}

interface CoverageEstimate {
	orientation: Orientation;
	count: number;
	pitchMm: number;
	spacingMm: number;
	heaterLengthMm: number;
	rowCount: number;
	valid: boolean;
}

interface LeadChannel {
	side: Side;
	widthMm: number;
	lineMm?: number;
}

interface ScanReserve {
	intervalSide?: IntervalSide;
	crossSide?: 'top' | 'bottom';
	widthMm: number;
	lineMm?: number;
}

interface ScanPath {
	points: Point[];
	rowCount: number;
	pitchMm: number;
	spacingMm: number;
}

interface CircularPath extends ScanPath {
	gapAngleRad: number;
	outerRadiusMm: number;
	innerRadiusMm: number;
}

interface CandidateScanPath {
	points: Point[];
	score: number;
	completedRows?: number;
}

interface GridCell {
	c: number;
	r: number;
}

interface GridExpansionSizing {
	traceWidthMm: number;
	spacingMm: number;
	pitchMm: number;
	theoreticalLengthMm: number;
	edgeClearanceMm: number;
	routingMarginMm?: number;
}

interface GridExpansionLayout {
	cols: number;
	rows: number;
	pitchMm: number;
	lineWidthMm: number;
	spacingMm: number;
	edgeClearanceMm: number;
	offsetX: number;
	offsetY: number;
}

interface RouteCoverageMetrics {
	coverage: number;
	edgeCoverage: number;
	blankRatio: number;
	uniformity: number;
}

interface GridNode {
	x: number;
	y: number;
	g: number;
	f: number;
	key: string;
	parent?: string;
	order: number;
}

interface PadKeepout {
	center: Point;
	radiusMm: number;
	endCapMarginMm?: number;
	projectionSide?: Side;
	projectionDepthMm?: number;
}

export function normalizeBounds(area: RectArea): Bounds {
	return boundsFromPoints([
		{ x: area.x1, y: area.y1 },
		{ x: area.x2, y: area.y2 },
	]);
}

export function boundsFromPoints(points: Point[]): Bounds {
	const xs = points.map(point => point.x);
	const ys = points.map(point => point.y);
	const left = Math.min(...xs);
	const right = Math.max(...xs);
	const top = Math.min(...ys);
	const bottom = Math.max(...ys);
	const width = right - left;
	const height = bottom - top;
	return {
		left,
		right,
		top,
		bottom,
		width,
		height,
		centerX: left + width / 2,
		centerY: top + height / 2,
	};
}

export function rectToAreaShape(area: RectArea, source: HeatingAreaShape['source'] = 'manual'): HeatingAreaShape {
	const bounds = normalizeBounds(area);
	return {
		kind: 'polygon',
		source,
		bounds,
		rings: [[
			{ x: bounds.left, y: bounds.top },
			{ x: bounds.right, y: bounds.top },
			{ x: bounds.right, y: bounds.bottom },
			{ x: bounds.left, y: bounds.bottom },
			{ x: bounds.left, y: bounds.top },
		]],
	};
}

export function areaShapeFromRing(ring: Point[], source: HeatingAreaShape['source'] = 'selected'): HeatingAreaShape {
	const closed = closeRing(cleanRing(ring));
	return {
		kind: 'polygon',
		source,
		bounds: boundsFromPoints(closed),
		rings: [closed],
	};
}

export function effectiveBounds(params: HeaterRouteParams): Bounds {
	const bounds = params.areaShape?.bounds ?? normalizeBounds(params.area);
	const inset = routingInset(params);
	const left = bounds.left + inset;
	const right = bounds.right - inset;
	const top = bounds.top + inset;
	const bottom = bounds.bottom - inset;
	const width = right - left;
	const height = bottom - top;
	return {
		left,
		right,
		top,
		bottom,
		width,
		height,
		centerX: left + width / 2,
		centerY: top + height / 2,
	};
}

export function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

export function segmentLength(segment: Segment): number {
	return distance(segment.start, segment.end);
}

export function polygonArea(points: Point[]): number {
	let sum = 0;
	for (let index = 0; index < points.length; index += 1) {
		const current = points[index];
		const next = points[(index + 1) % points.length];
		sum += current.x * next.y - next.x * current.y;
	}
	return sum / 2;
}

export function heatingAreaMm2(shape: HeatingAreaShape): number {
	if (shape.rings.length === 0) {
		return 0;
	}
	const [outer, ...holes] = shape.rings;
	const outerArea = Math.abs(polygonArea(outer));
	const holeArea = holes.reduce((sum, ring) => sum + Math.abs(polygonArea(ring)), 0);
	return Math.max(0, outerArea - holeArea);
}

function cleanRing(points: Point[]): Point[] {
	const cleaned: Point[] = [];
	for (const point of points) {
		const last = cleaned[cleaned.length - 1];
		if (!last || distance(last, point) > EPS) {
			cleaned.push({ ...point });
		}
	}
	return cleaned;
}

function closeRing(points: Point[]): Point[] {
	if (points.length === 0) {
		return points;
	}
	const first = points[0];
	const last = points[points.length - 1];
	if (distance(first, last) <= EPS) {
		return points;
	}
	return [...points, { ...first }];
}

function toScanPoint(point: Point, orientation: Orientation): Point {
	return orientation === 'horizontal'
		? { ...point }
		: { x: point.y, y: point.x };
}

function fromScanPoint(point: Point, orientation: Orientation): Point {
	return orientation === 'horizontal'
		? { ...point }
		: { x: point.y, y: point.x };
}

function toScanShape(shape: HeatingAreaShape, orientation: Orientation): HeatingAreaShape {
	const rings = shape.rings.map(ring => ring.map(point => toScanPoint(point, orientation)));
	const points = rings.flat();
	return {
		kind: 'polygon',
		source: shape.source,
		rings,
		bounds: boundsFromPoints(points),
	};
}

function pointInRing(point: Point, ring: Point[]): boolean {
	let inside = false;
	for (let index = 0, previousIndex = ring.length - 1; index < ring.length; previousIndex = index, index += 1) {
		const current = ring[index];
		const previous = ring[previousIndex];
		const intersects = ((current.y > point.y) !== (previous.y > point.y))
			&& point.x < ((previous.x - current.x) * (point.y - current.y)) / (previous.y - current.y + EPS) + current.x;
		if (intersects) {
			inside = !inside;
		}
	}
	return inside;
}

function pointInShape(shape: HeatingAreaShape, point: Point): boolean {
	let inside = false;
	for (const ring of shape.rings) {
		if (pointInRing(point, ring)) {
			inside = !inside;
		}
	}
	return inside;
}

function pointOnShapeBoundary(shape: HeatingAreaShape, point: Point): boolean {
	return shape.rings.some(ring =>
		ring.slice(1).some((ringPoint, index) => pointToSegmentDistance(point, ring[index], ringPoint) <= BOUNDARY_EPS),
	);
}

export function pointInShapeOrBoundary(shape: HeatingAreaShape, point: Point): boolean {
	return pointInShape(shape, point) || pointOnShapeBoundary(shape, point);
}

function segmentInsideShape(shape: HeatingAreaShape, start: Point, end: Point): boolean {
	const steps = Math.max(4, Math.ceil(distance(start, end) / 1.5));
	for (let index = 0; index <= steps; index += 1) {
		const ratio = index / steps;
		const point = {
			x: start.x + (end.x - start.x) * ratio,
			y: start.y + (end.y - start.y) * ratio,
		};
		if (!pointInShapeOrBoundary(shape, point)) {
			return false;
		}
	}
	return true;
}

function pointToSegmentDistance(point: Point, start: Point, end: Point): number {
	const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
	if (lengthSquared <= EPS) {
		return distance(point, start);
	}
	const t = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
	return distance(point, {
		x: start.x + t * (end.x - start.x),
		y: start.y + t * (end.y - start.y),
	});
}

function closestPointOnSegment(point: Point, start: Point, end: Point): Point {
	const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
	if (lengthSquared <= EPS) {
		return { ...start };
	}
	const t = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
	return {
		x: start.x + t * (end.x - start.x),
		y: start.y + t * (end.y - start.y),
	};
}

function nearestPointOnShapeBoundary(shape: HeatingAreaShape, point: Point): { point: Point; distanceMm: number } {
	let nearest = { ...point };
	let nearestDistance = Number.POSITIVE_INFINITY;
	for (const ring of shape.rings) {
		for (let index = 0; index < ring.length - 1; index += 1) {
			const candidate = closestPointOnSegment(point, ring[index], ring[index + 1]);
			const candidateDistance = distance(point, candidate);
			if (candidateDistance < nearestDistance) {
				nearest = candidate;
				nearestDistance = candidateDistance;
			}
		}
	}
	return { point: nearest, distanceMm: nearestDistance };
}

function normalizeRoutingPoint(shape: HeatingAreaShape, params: HeaterRouteParams, point: Point): Point {
	if (pointInShapeOrBoundary(shape, point)) {
		return point;
	}
	const nearest = nearestPointOnShapeBoundary(shape, point);
	const toleranceMm = Math.max(leadChannelWidth(params) * 2, params.lineWidthMm * 8 + params.minSpacingMm * 2);
	return nearest.distanceMm <= toleranceMm ? nearest.point : point;
}

function normalizeRoutingParams(params: HeaterRouteParams): HeaterRouteParams {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const lineWidthParams = {
		...params,
		lineWidthMode: 'fixed' as const,
		lineWidthMm: selectedLineWidthMm(params),
	};
	return {
		...lineWidthParams,
		startPoint: normalizeRoutingPoint(shape, lineWidthParams, params.startPoint),
		endPoint: normalizeRoutingPoint(shape, lineWidthParams, params.endPoint),
	};
}

function orientation(a: Point, b: Point, c: Point): number {
	const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
	if (Math.abs(value) <= EPS) {
		return 0;
	}
	return value > 0 ? 1 : 2;
}

function onSegment(a: Point, b: Point, c: Point): boolean {
	return b.x <= Math.max(a.x, c.x) + EPS
		&& b.x + EPS >= Math.min(a.x, c.x)
		&& b.y <= Math.max(a.y, c.y) + EPS
		&& b.y + EPS >= Math.min(a.y, c.y);
}

function segmentsIntersect(aStart: Point, aEnd: Point, bStart: Point, bEnd: Point): boolean {
	const o1 = orientation(aStart, aEnd, bStart);
	const o2 = orientation(aStart, aEnd, bEnd);
	const o3 = orientation(bStart, bEnd, aStart);
	const o4 = orientation(bStart, bEnd, aEnd);
	if (o1 !== o2 && o3 !== o4) {
		return true;
	}
	return (o1 === 0 && onSegment(aStart, bStart, aEnd))
		|| (o2 === 0 && onSegment(aStart, bEnd, aEnd))
		|| (o3 === 0 && onSegment(bStart, aStart, bEnd))
		|| (o4 === 0 && onSegment(bStart, aEnd, bEnd));
}

function segmentToSegmentDistance(aStart: Point, aEnd: Point, bStart: Point, bEnd: Point): number {
	if (segmentsIntersect(aStart, aEnd, bStart, bEnd)) {
		return 0;
	}
	return Math.min(
		pointToSegmentDistance(aStart, bStart, bEnd),
		pointToSegmentDistance(aEnd, bStart, bEnd),
		pointToSegmentDistance(bStart, aStart, aEnd),
		pointToSegmentDistance(bEnd, aStart, aEnd),
	);
}

function occupiedSegments(points: Point[]): Segment[] {
	const segments: Segment[] = [];
	for (let index = 1; index < points.length; index += 1) {
		if (distance(points[index - 1], points[index]) > EPS) {
			segments.push({ start: points[index - 1], end: points[index], layer: 'top', role: 'heater' });
		}
	}
	return segments;
}

function _padKeepoutRadiusMm(params: HeaterRouteParams, diameterMm: number | undefined): number {
	const padRadiusMm = (Number.isFinite(diameterMm) && diameterMm && diameterMm > 0
		? diameterMm
		: DEFAULT_PAD_DIAMETER_MM) / 2;
	return padRadiusMm + params.lineWidthMm / 2 + PAD_EXTRA_CLEARANCE_MM;
}

function padKeepouts(params: HeaterRouteParams, shape?: HeatingAreaShape, projectionDepthMm = 0): PadKeepout[] {
	void params;
	void shape;
	void projectionDepthMm;
	return [];
}

function padProjectionInwardDistanceMm(keepout: PadKeepout, y: number): number | undefined {
	if (keepout.projectionSide === 'top') {
		return y - keepout.center.y;
	}
	if (keepout.projectionSide === 'bottom') {
		return keepout.center.y - y;
	}
	return undefined;
}

function padKeepoutBlockedHalfWidthMm(keepout: PadKeepout, y: number): number | undefined {
	const dy = Math.abs(y - keepout.center.y);
	if (dy < keepout.radiusMm) {
		return Math.sqrt(Math.max(0, keepout.radiusMm ** 2 - dy ** 2)) + (keepout.endCapMarginMm ?? 0);
	}
	const inwardDistance = padProjectionInwardDistanceMm(keepout, y);
	if (
		inwardDistance !== undefined
		&& inwardDistance >= -EPS
		&& inwardDistance <= (keepout.projectionDepthMm ?? 0) + EPS
	) {
		return keepout.radiusMm + (keepout.endCapMarginMm ?? 0);
	}
	return undefined;
}

function pointInsidePadKeepout(point: Point, keepout: PadKeepout, allowedTouchPoints: Point[] = []): boolean {
	if (allowedTouchPoints.some(allowed => distance(point, allowed) <= EPS)) {
		return false;
	}
	const halfWidth = padKeepoutBlockedHalfWidthMm(keepout, point.y);
	return halfWidth !== undefined && Math.abs(point.x - keepout.center.x) < halfWidth - EPS;
}

function segmentIntersectsPadKeepout(start: Point, end: Point, keepout: PadKeepout, allowedTouchPoints: Point[] = []): boolean {
	const touchesAllowedPad = allowedTouchPoints.some(allowed =>
		distance(allowed, keepout.center) <= EPS
		&& (distance(start, allowed) <= EPS || distance(end, allowed) <= EPS),
	);
	if (touchesAllowedPad) {
		return false;
	}
	if (segmentParallelToSide(start, end, 'top')) {
		const halfWidth = padKeepoutBlockedHalfWidthMm(keepout, start.y);
		if (halfWidth !== undefined) {
			const minX = Math.min(start.x, end.x);
			const maxX = Math.max(start.x, end.x);
			return maxX > keepout.center.x - halfWidth + EPS && minX < keepout.center.x + halfWidth - EPS;
		}
	}
	if (segmentParallelToSide(start, end, 'left')) {
		const minY = Math.min(start.y, end.y);
		const maxY = Math.max(start.y, end.y);
		const xDistance = Math.abs(start.x - keepout.center.x);
		if (xDistance < keepout.radiusMm - EPS) {
			const circleDy = Math.sqrt(Math.max(0, keepout.radiusMm ** 2 - xDistance ** 2));
			if (maxY > keepout.center.y - circleDy + EPS && minY < keepout.center.y + circleDy - EPS) {
				return true;
			}
		}
		if (keepout.projectionSide === 'top' || keepout.projectionSide === 'bottom') {
			const projectionDepthMm = keepout.projectionDepthMm ?? 0;
			const projectionMinY = keepout.projectionSide === 'top'
				? keepout.center.y
				: keepout.center.y - projectionDepthMm;
			const projectionMaxY = keepout.projectionSide === 'top'
				? keepout.center.y + projectionDepthMm
				: keepout.center.y;
			if (
				xDistance < keepout.radiusMm - EPS
				&& maxY > projectionMinY + EPS
				&& minY < projectionMaxY - EPS
			) {
				return true;
			}
		}
	}
	return pointToSegmentDistance(keepout.center, start, end) < keepout.radiusMm - EPS;
}

function pathBlockedByPadKeepouts(path: Point[], keepouts: PadKeepout[], allowedTouchPoints: Point[] = []): boolean {
	for (let index = 1; index < path.length; index += 1) {
		const start = path[index - 1];
		const end = path[index];
		if (keepouts.some(keepout =>
			pointInsidePadKeepout(start, keepout, allowedTouchPoints)
			|| pointInsidePadKeepout(end, keepout, allowedTouchPoints)
			|| segmentIntersectsPadKeepout(start, end, keepout, allowedTouchPoints),
		)) {
			return true;
		}
	}
	return false;
}

function pointBlockedByOccupied(point: Point, occupied: Segment[], params: HeaterRouteParams, start: Point, end: Point): boolean {
	if (distance(point, start) <= params.lineWidthMm || distance(point, end) <= params.lineWidthMm) {
		return false;
	}
	const clearance = centerlineClearanceMm(params);
	return occupied.some(segment => pointToSegmentDistance(point, segment.start, segment.end) < clearance);
}

function occupiedSegmentsNearPoint(occupied: Segment[], clearance: number): (point: Point) => Segment[] {
	if (occupied.length < 16)
		return () => occupied;
	const buckets = new Map<string, Segment[]>();
	const longSegments: Segment[] = [];
	for (const segment of occupied) {
		const left = Math.floor((Math.min(segment.start.x, segment.end.x) - clearance) / clearance);
		const right = Math.floor((Math.max(segment.start.x, segment.end.x) + clearance) / clearance);
		const top = Math.floor((Math.min(segment.start.y, segment.end.y) - clearance) / clearance);
		const bottom = Math.floor((Math.max(segment.start.y, segment.end.y) + clearance) / clearance);
		if ((right - left + 1) * (bottom - top + 1) > 256) {
			longSegments.push(segment);
			continue;
		}
		for (let x = left; x <= right; x += 1) {
			for (let y = top; y <= bottom; y += 1) {
				const key = `${x},${y}`;
				const bucket = buckets.get(key);
				if (bucket)
					bucket.push(segment);
				else
					buckets.set(key, [segment]);
			}
		}
	}
	return (point) => {
		const nearby = buckets.get(`${Math.floor(point.x / clearance)},${Math.floor(point.y / clearance)}`) ?? [];
		return longSegments.length ? [...nearby, ...longSegments] : nearby;
	};
}

function segmentTouchesPoint(segment: Segment, point: Point): boolean {
	return distance(segment.start, point) <= EPS || distance(segment.end, point) <= EPS;
}

function pathBlockedByOccupied(
	path: Point[],
	occupied: Segment[],
	params: HeaterRouteParams,
	allowedTouchPoints: Point[] = [],
): boolean {
	const clearance = centerlineClearanceMm(params);
	for (let index = 1; index < path.length; index += 1) {
		const start = path[index - 1];
		const end = path[index];
		if (occupied.some((segment) => {
			const touchesAllowedPoint = allowedTouchPoints.some(point =>
				segmentTouchesPoint(segment, point) && (distance(start, point) <= EPS || distance(end, point) <= EPS),
			);
			return !touchesAllowedPoint && segmentToSegmentDistance(start, end, segment.start, segment.end) < clearance;
		})) {
			return true;
		}
	}
	return false;
}

function subtractBlockedRange(intervals: ScanInterval[], blockStartX: number, blockEndX: number): ScanInterval[] {
	const next: ScanInterval[] = [];
	for (const interval of intervals) {
		if (blockEndX <= interval.startX + EPS || blockStartX >= interval.endX - EPS) {
			next.push(interval);
			continue;
		}
		if (blockStartX - interval.startX > EPS) {
			next.push({ ...interval, endX: Math.min(blockStartX, interval.endX) });
		}
		if (interval.endX - blockEndX > EPS) {
			next.push({ ...interval, startX: Math.max(blockEndX, interval.startX) });
		}
	}
	return next;
}

function applyPadKeepoutsToIntervals(intervals: ScanInterval[], y: number, keepouts: PadKeepout[] = []): ScanInterval[] {
	let next = intervals;
	for (const keepout of keepouts) {
		const dx = padKeepoutBlockedHalfWidthMm(keepout, y);
		if (dx === undefined) {
			continue;
		}
		next = subtractBlockedRange(next, keepout.center.x - dx, keepout.center.x + dx);
	}
	return next;
}

function applyEdgePadKeepoutsToIntervals(
	intervals: ScanInterval[],
	y: number,
	side: IntervalSide,
	keepouts: PadKeepout[] = [],
): ScanInterval[] {
	let next = intervals;
	for (const keepout of keepouts) {
		const dx = padKeepoutBlockedHalfWidthMm(keepout, y);
		if (dx === undefined) {
			continue;
		}
		const blockStartX = keepout.center.x - dx;
		const blockEndX = keepout.center.x + dx;
		next = next
			.map((interval) => {
				if (blockEndX <= interval.startX + EPS || blockStartX >= interval.endX - EPS) {
					return interval;
				}
				return side === 'left'
					? { ...interval, startX: Math.max(interval.startX, blockEndX) }
					: { ...interval, endX: Math.min(interval.endX, blockStartX) };
			})
			.filter(interval => interval.endX - interval.startX > EPS);
	}
	return next;
}

function scanIntervalsAtY(
	shape: HeatingAreaShape,
	y: number,
	inset: number,
	reserve?: ScanReserve,
	pitchOverrideMm?: number,
	keepouts?: PadKeepout[],
	edgeKeepoutSide?: IntervalSide,
	_centerWithinUsableWidth = false,
): ScanInterval[] {
	const xs: number[] = [];
	for (const ring of shape.rings) {
		for (let index = 0; index < ring.length - 1; index += 1) {
			const start = ring[index];
			const end = ring[index + 1];
			if ((start.y > y) === (end.y > y)) {
				continue;
			}
			const x = start.x + ((y - start.y) * (end.x - start.x)) / (end.y - start.y);
			xs.push(x);
		}
	}

	xs.sort((a, b) => a - b);
	const intervals: ScanInterval[] = [];
	const fixedStep = pitchOverrideMm && pitchOverrideMm > EPS ? pitchOverrideMm : undefined;
	for (let index = 0; index + 1 < xs.length; index += 2) {
		const baseStartX = xs[index] + inset;
		const baseEndX = xs[index + 1] - inset;
		const startX = reserve?.intervalSide === 'left'
			? Math.max(baseStartX, fixedStep && reserve.lineMm !== undefined ? reserve.lineMm + fixedStep : baseStartX + reserve.widthMm)
			: baseStartX;
		const endX = reserve?.intervalSide === 'right'
			? Math.min(baseEndX, fixedStep && reserve.lineMm !== undefined ? reserve.lineMm - fixedStep : baseEndX - reserve.widthMm)
			: baseEndX;
		if (endX - startX > EPS) {
			intervals.push({ y, startX, endX });
		}
	}
	if (edgeKeepoutSide) {
		return applyEdgePadKeepoutsToIntervals(intervals, y, edgeKeepoutSide, keepouts);
	}
	return applyPadKeepoutsToIntervals(intervals, y, keepouts);
}

function scanRows(
	shape: HeatingAreaShape,
	count: number,
	inset: number,
	reserve?: ScanReserve,
	pitchOverrideMm?: number,
	keepouts?: PadKeepout[],
	edgeKeepoutSide?: IntervalSide,
): ScanInterval[][] {
	const baseCrossMin = shape.bounds.top + inset;
	const baseCrossMax = shape.bounds.bottom - inset;
	const fixedStep = pitchOverrideMm && pitchOverrideMm > EPS ? pitchOverrideMm : undefined;
	const reservedLineMm = reserve?.lineMm;
	const crossMin = reserve?.crossSide === 'top'
		? Math.max(baseCrossMin, fixedStep && reservedLineMm !== undefined ? reservedLineMm + fixedStep : baseCrossMin + reserve.widthMm)
		: baseCrossMin;
	const crossMax = reserve?.crossSide === 'bottom'
		? Math.min(baseCrossMax, fixedStep && reservedLineMm !== undefined ? reservedLineMm - fixedStep : baseCrossMax - reserve.widthMm)
		: baseCrossMax;
	const crossLength = crossMax - crossMin;
	if (crossLength <= EPS || count < 2) {
		return [];
	}

	const rows: ScanInterval[][] = [];
	const step = fixedStep ?? crossLength / (count - 1);
	const rowCount = fixedStep
		? Math.max(2, Math.floor((crossLength + EPS) / step) + 1)
		: count;
	const usedCrossLength = step * (rowCount - 1);
	const firstY = crossMin + (crossLength - usedCrossLength) / 2;
	const centerWithinUsableWidth = Boolean(fixedStep);
	for (let index = 0; index < rowCount; index += 1) {
		const y = firstY + index * step;
		const intervals = scanIntervalsAtY(shape, y, inset, reserve, fixedStep, keepouts, edgeKeepoutSide, centerWithinUsableWidth)
			.filter(interval => interval.endX - interval.startX > inset);
		if (intervals.length > 0) {
			rows.push(intervals);
		}
	}
	return rows;
}

function targetSingleLayerResistance(params: HeaterRouteParams): number {
	const totalResistance = resistanceFromPower(params.voltageV, params.targetPowerW);
	return params.doubleLayer ? totalResistance * 2 : totalResistance;
}

function recommendedMarginMm(params: HeaterRouteParams): number {
	const bounds = params.areaShape?.bounds ?? normalizeBounds(params.area);
	const base = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100);
	if (params.productType === 'silicone') {
		return Math.min(5, Math.max(2.5, base));
	}
	if (params.productType === 'pi') {
		return Math.min(5, Math.max(1, base));
	}
	return Math.max(0, base);
}

function routingInset(params: HeaterRouteParams): number {
	return recommendedMarginMm(params) + params.lineWidthMm / 2;
}

function edgeBalancedInset(params: HeaterRouteParams, pitchMm: number): number {
	return Math.max(params.lineWidthMm / 2, pitchMm - params.lineWidthMm / 2);
}

function edgeBalancedPitch(params: HeaterRouteParams, crossLengthMm: number, count: number): number {
	if (count < 2) {
		return crossLengthMm;
	}
	return (crossLengthMm + params.lineWidthMm) / (count + 1);
}

function edgeBalancedCount(params: HeaterRouteParams, crossLengthMm: number, targetPitchMm: number): number {
	const count = Math.floor((crossLengthMm + params.lineWidthMm) / Math.max(targetPitchMm, EPS)) - 1;
	return Math.max(2, count);
}

function leadChannelWidth(params: HeaterRouteParams): number {
	return params.lineWidthMm * 5 + minimumWireSpacingMm(params) * 4 + 0.5;
}

function sameSideLeadChannel(params: HeaterRouteParams, shape: HeatingAreaShape): LeadChannel | undefined {
	if (params.ignorePadLeadChannel || params.freeRouteEndpoints) {
		return undefined;
	}
	const startSide = nearestSide(shape.bounds, params.startPoint);
	const endSide = nearestSide(shape.bounds, params.endPoint);
	const baseChannelWidth = leadChannelWidth(params);
	const horizontallyAligned = Math.abs(params.startPoint.y - params.endPoint.y) <= baseChannelWidth * 2;
	const verticallyAligned = Math.abs(params.startPoint.x - params.endPoint.x) <= baseChannelWidth * 2;
	if (startSide !== endSide && !horizontallyAligned && !verticallyAligned && distance(params.startPoint, params.endPoint) > baseChannelWidth * 2) {
		return undefined;
	}
	const side = startSide === endSide ? startSide : pairedPadEntrySide(params, shape.bounds);
	const padDepths = [params.startPoint, params.endPoint].map((point) => {
		if (side === 'left') {
			return point.x - shape.bounds.left;
		}
		if (side === 'right') {
			return shape.bounds.right - point.x;
		}
		if (side === 'top') {
			return point.y - shape.bounds.top;
		}
		return shape.bounds.bottom - point.y;
	});
	const clearance = params.lineWidthMm + params.minSpacingMm;
	const channelWidth = Math.max(baseChannelWidth, Math.max(...padDepths) + clearance);
	if (startSide !== endSide) {
		const crossSize = side === 'left' || side === 'right' ? shape.bounds.width : shape.bounds.height;
		const maxInferredChannelWidth = Math.max(baseChannelWidth * 1.1, crossSize * 0.35);
		if (channelWidth > maxInferredChannelWidth) {
			return undefined;
		}
	}
	return {
		side,
		widthMm: channelWidth,
		lineMm: [params.startPoint, params.endPoint].reduce((sum, point) => {
			if (side === 'left' || side === 'right') {
				return sum + point.x;
			}
			return sum + point.y;
		}, 0) / 2,
	};
}

function pairedPadEntrySide(params: HeaterRouteParams, bounds: Bounds): Side {
	const points = [params.startPoint, params.endPoint];
	const sideScores = {
		left: Math.max(...points.map(point => Math.abs(point.x - bounds.left))),
		right: Math.max(...points.map(point => Math.abs(point.x - bounds.right))),
		top: Math.max(...points.map(point => Math.abs(point.y - bounds.top))),
		bottom: Math.max(...points.map(point => Math.abs(point.y - bounds.bottom))),
	} satisfies Record<Side, number>;
	const entries = Object.entries(sideScores) as Array<[Side, number]>;
	entries.sort((a, b) => a[1] - b[1]);
	return entries[0][0];
}

function reserveForOrientation(channel: LeadChannel | undefined, orientation: Orientation): ScanReserve | undefined {
	if (!channel) {
		return undefined;
	}
	const scanSide = orientation === 'horizontal'
		? channel.side
		: ({
				left: 'top',
				right: 'bottom',
				top: 'left',
				bottom: 'right',
			} satisfies Record<Side, Side>)[channel.side];
	return {
		intervalSide: scanSide === 'left' || scanSide === 'right' ? scanSide : undefined,
		crossSide: scanSide === 'top' || scanSide === 'bottom' ? scanSide : undefined,
		widthMm: channel.widthMm,
		lineMm: channel.lineMm,
	};
}

function estimatePowerForLength(params: HeaterRouteParams, lengthMm: number): {
	resistance: number;
	power: number;
} {
	const single = resistanceFromGeometry(
		lengthMm,
		params.lineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalent = params.doubleLayer ? single / 2 : single;
	return {
		resistance: equivalent,
		power: (params.voltageV * params.voltageV) / equivalent,
	};
}

function estimatePowerForWidth(params: HeaterRouteParams, lengthMm: number, lineWidthMm: number): {
	resistance: number;
	power: number;
} {
	const single = resistanceFromGeometry(
		lengthMm,
		lineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalent = params.doubleLayer ? single / 2 : single;
	return {
		resistance: equivalent,
		power: (params.voltageV * params.voltageV) / equivalent,
	};
}

function scanParamsForOrientation(params: HeaterRouteParams, shape: HeatingAreaShape, orientation: Orientation): HeaterRouteParams {
	return {
		...params,
		areaShape: shape,
		startPoint: toScanPoint(params.startPoint, orientation),
		endPoint: toScanPoint(params.endPoint, orientation),
		startPad: params.startPad
			? {
					...params.startPad,
					point: toScanPoint(params.startPad.point, orientation),
				}
			: undefined,
		endPad: params.endPad
			? {
					...params.endPad,
					point: toScanPoint(params.endPad.point, orientation),
				}
			: undefined,
	};
}

function estimateCoverage(params: HeaterRouteParams, orientation: Orientation, count: number, pitchOverrideMm?: number): CoverageEstimate | undefined {
	const originalShape = params.areaShape ?? rectToAreaShape(params.area);
	const shape = toScanShape(originalShape, orientation);
	const scanParams = scanParamsForOrientation(params, shape, orientation);
	const pitchMm = pitchOverrideMm && pitchOverrideMm > EPS
		? pitchOverrideMm
		: edgeBalancedPitch(params, shape.bounds.height, count);
	const inset = pitchOverrideMm && pitchOverrideMm > EPS
		? edgeBalancedInset(params, pitchMm)
		: edgeBalancedInset(params, pitchMm);
	const channel = sameSideLeadChannel(params, originalShape);
	const reserve = reserveForOrientation(channel, orientation);
	const keepouts = scanParams.startPad || scanParams.endPad
		? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams))
		: [];
	const rows = scanRows(shape, count, inset, reserve, channel ? pitchMm : pitchOverrideMm, keepouts);
	if (rows.length === 0) {
		return undefined;
	}
	const spacingMm = pitchMm - params.lineWidthMm;
	const heaterLengthMm = rows.reduce(
		(sum, row) => sum + row.reduce((rowSum, interval) => rowSum + interval.endX - interval.startX, 0),
		0,
	);
	return {
		orientation,
		count,
		pitchMm,
		spacingMm,
		heaterLengthMm,
		rowCount: rows.length,
		valid: spacingMm + EPS >= minimumWireSpacingMm(params),
	};
}

function maxSpacingMm(params: HeaterRouteParams): number {
	return Math.max(3, params.lineWidthMm * 2);
}

function preferredWireSpacingMm(params: HeaterRouteParams, lineWidthMm = params.lineWidthMm): number {
	return Math.max(params.minSpacingMm, lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO);
}

function minimumWireSpacingMm(params: HeaterRouteParams, lineWidthMm = params.lineWidthMm): number {
	return Math.max(params.minSpacingMm, lineWidthMm / FALLBACK_WIDTH_TO_SPACING_RATIO);
}

function centerlineClearanceMm(params: HeaterRouteParams, lineWidthMm = params.lineWidthMm): number {
	return lineWidthMm + minimumWireSpacingMm(params, lineWidthMm);
}

function spacingPreferencePenalty(params: HeaterRouteParams, spacingMm: number, lineWidthMm = params.lineWidthMm): number {
	const preferredSpacing = preferredWireSpacingMm(params, lineWidthMm);
	const minimumSpacing = minimumWireSpacingMm(params, lineWidthMm);
	if (spacingMm + EPS < minimumSpacing) {
		return 100 + (minimumSpacing - spacingMm) / Math.max(minimumSpacing, EPS);
	}
	const ratioPenalty = Math.abs(spacingMm - preferredSpacing) / Math.max(preferredSpacing, EPS);
	const largerThanWidthPenalty = spacingMm >= lineWidthMm
		? (spacingMm - lineWidthMm) / Math.max(lineWidthMm, EPS) + 2
		: 0;
	return ratioPenalty + largerThanWidthPenalty;
}

function analyzeRouteCoverage(shape: HeatingAreaShape, segments: Segment[], lineWidthMm: number, spacingMm: number): RouteCoverageMetrics {
	const area = Math.max(heatingAreaMm2(shape), EPS);
	const targetCellCount = 1600;
	const rawCellSize = Math.sqrt(area / targetCellCount);
	const cellSize = Math.min(Math.max(rawCellSize, 0.5), 2);
	const thermalRadius = Math.max(lineWidthMm / 2, spacingMm * 0.45);
	const heatSigma = Math.max(lineWidthMm / 2 + spacingMm * 0.35, 0.5);
	const edgeBandMm = Math.max(spacingMm, lineWidthMm) * 1.5;
	let total = 0;
	let covered = 0;
	let edgeTotal = 0;
	let edgeCovered = 0;
	let heatSum = 0;
	let heatSquareSum = 0;
	let maxBlankDistance = 0;

	for (let y = shape.bounds.top + cellSize / 2; y <= shape.bounds.bottom; y += cellSize) {
		for (let x = shape.bounds.left + cellSize / 2; x <= shape.bounds.right; x += cellSize) {
			const point = { x, y };
			if (!pointInShapeOrBoundary(shape, point)) {
				continue;
			}
			total += 1;
			const nearestTraceDistance = segments.reduce(
				(nearest, segment) => Math.min(nearest, pointToSegmentDistance(point, segment.start, segment.end)),
				Number.POSITIVE_INFINITY,
			);
			const isCovered = nearestTraceDistance <= thermalRadius;
			const heat = Math.exp(-(nearestTraceDistance ** 2) / (2 * heatSigma ** 2));
			heatSum += heat;
			heatSquareSum += heat ** 2;
			if (isCovered) {
				covered += 1;
			}
			else {
				maxBlankDistance = Math.max(maxBlankDistance, nearestTraceDistance);
			}
			const edgeDistance = nearestPointOnShapeBoundary(shape, point).distanceMm;
			if (edgeDistance <= edgeBandMm) {
				edgeTotal += 1;
				if (isCovered) {
					edgeCovered += 1;
				}
			}
		}
	}

	if (total === 0) {
		return { coverage: 0, edgeCoverage: 0, blankRatio: 1, uniformity: 0 };
	}
	const meanHeat = heatSum / total;
	const heatVariance = Math.max(0, heatSquareSum / total - meanHeat ** 2);
	const heatCv = Math.sqrt(heatVariance) / Math.max(meanHeat, EPS);
	const allowedBlankDistance = Math.max(spacingMm, lineWidthMm) * 2;
	return {
		coverage: covered / total,
		edgeCoverage: edgeTotal > 0 ? edgeCovered / edgeTotal : covered / total,
		blankRatio: Math.min(1, maxBlankDistance / Math.max(allowedBlankDistance, EPS)),
		uniformity: Math.max(0, 1 - heatCv),
	};
}

function startFromRightSide(params: HeaterRouteParams, shape: HeatingAreaShape, orientation: Orientation): boolean {
	const start = toScanPoint(params.startPoint, orientation);
	return Math.abs(start.x - shape.bounds.right) < Math.abs(start.x - shape.bounds.left);
}

function orderedRow(row: ScanInterval[], rowIndex: number, startFromRight: boolean): {
	forward: boolean;
	ordered: ScanInterval[];
} {
	const forward = startFromRight ? rowIndex % 2 !== 0 : rowIndex % 2 === 0;
	return {
		forward,
		ordered: forward ? row : [...row].reverse(),
	};
}

function shouldStartFromLastRow(params: HeaterRouteParams, shape: HeatingAreaShape, orientation: Orientation): boolean {
	const start = toScanPoint(params.startPoint, orientation);
	return Math.abs(start.y - shape.bounds.bottom) < Math.abs(start.y - shape.bounds.top);
}

function orderedRowsForStart(
	rows: ScanInterval[][],
	params: HeaterRouteParams,
	shape: HeatingAreaShape,
	orientation: Orientation,
): ScanInterval[][] {
	if (!shouldStartFromLastRow(params, shape, orientation)) {
		return rows;
	}
	return [...rows].reverse();
}

function rowSegmentPoints(interval: ScanInterval, forward: boolean): {
	start: Point;
	end: Point;
} {
	return {
		start: { x: forward ? interval.startX : interval.endX, y: interval.y },
		end: { x: forward ? interval.endX : interval.startX, y: interval.y },
	};
}

function estimateEndpointCost(params: HeaterRouteParams, orientation: Orientation, count: number): number {
	if (params.freeRouteEndpoints) {
		return 0;
	}
	const originalShape = params.areaShape ?? rectToAreaShape(params.area);
	const shape = toScanShape(originalShape, orientation);
	const scanParams = scanParamsForOrientation(params, shape, orientation);
	const pitchMm = edgeBalancedPitch(params, shape.bounds.height, count);
	const inset = edgeBalancedInset(params, pitchMm);
	const channel = sameSideLeadChannel(params, originalShape);
	const reserve = reserveForOrientation(channel, orientation);
	const keepouts = scanParams.startPad || scanParams.endPad
		? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams))
		: [];
	const rows = scanRows(shape, count, inset, reserve, channel ? pitchMm : undefined, keepouts);
	if (rows.length === 0) {
		return Number.POSITIVE_INFINITY;
	}
	const orderedRows = orderedRowsForStart(rows, params, shape, orientation);
	const fromRight = startFromRightSide(params, shape, orientation);
	const first = orderedRow(orderedRows[0], 0, fromRight);
	const firstPoints = rowSegmentPoints(first.ordered[0], first.forward);
	const lastRowIndex = orderedRows.length - 1;
	const last = orderedRow(orderedRows[lastRowIndex], lastRowIndex, fromRight);
	const lastPoints = rowSegmentPoints(last.ordered[last.ordered.length - 1], last.forward);
	const routeStart = fromScanPoint(firstPoints.start, orientation);
	const routeEnd = fromScanPoint(lastPoints.end, orientation);
	return distance(params.startPoint, routeStart) + distance(routeEnd, params.endPoint);
}

function recommendedLineWidthRange(params: HeaterRouteParams): { min: number; max: number } {
	if (params.productType === 'silicone') {
		return { min: 1.3, max: 3 };
	}
	if (params.productType === 'pi') {
		return { min: 0.25, max: 3 };
	}
	return { min: 0.01, max: Number.POSITIVE_INFINITY };
}

function selectedLineWidthMm(params: HeaterRouteParams): number {
	const fixedWidth = Number.isFinite(params.lineWidthMm) && params.lineWidthMm > 0
		? params.lineWidthMm
		: 1.5;
	if ((params.lineWidthMode ?? 'auto') === 'fixed') {
		return fixedWidth;
	}
	const range = recommendedLineWidthRange(params);
	const preferred = params.productType === 'pi' ? 1.5 : Math.max(1.5, range.min);
	if (isResistancePriority(params)) {
		return Math.min(Math.max(preferred, range.min), range.max);
	}
	return areaPriorityLineWidthFromFill(params, Math.min(Math.max(preferred, range.min), range.max));
}

function clampRecommendedLineWidth(params: HeaterRouteParams, lineWidthMm: number): number {
	const range = recommendedLineWidthRange(params);
	return Math.min(Math.max(lineWidthMm, range.min), range.max);
}

function clampAutoAreaLineWidth(params: HeaterRouteParams, lineWidthMm: number): number {
	const range = recommendedLineWidthRange(params);
	return Math.max(lineWidthMm, range.min);
}

function areaPriorityLineWidthFromFill(params: HeaterRouteParams, initialLineWidthMm: number): number {
	const range = recommendedLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	let best: { lineWidthMm: number; score: number; resistanceOhm: number } | undefined;

	const evaluate = (lineWidthMm: number): number | undefined => {
		const candidateParams: HeaterRouteParams = {
			...params,
			lineWidthMode: 'fixed',
			lineWidthMm,
		};
		const option = estimateFillSpacingOptions(candidateParams)[0];
		if (!option) {
			return undefined;
		}
		const estimated = estimatePowerForWidth(candidateParams, option.estimatedLengthMm, lineWidthMm);
		const resistanceError = Math.abs(estimated.resistance - targetResistanceOhm) / Math.max(targetResistanceOhm, EPS);
		const spacingPenalty = option.spacingMm <= EPS ? 100 : 0;
		const score = resistanceError + spacingPenalty;
		if (!best || score < best.score) {
			best = { lineWidthMm, score, resistanceOhm: estimated.resistance };
		}
		return estimated.resistance;
	};

	for (const lineWidthMm of AREA_PRIORITY_LINE_WIDTHS_MM) {
		if (lineWidthMm >= range.min && lineWidthMm <= range.max) {
			evaluate(lineWidthMm);
		}
	}
	evaluate(clampRecommendedLineWidth(params, initialLineWidthMm));
	return best?.lineWidthMm ?? clampAutoAreaLineWidth(params, initialLineWidthMm);
}

function actualWidthForEstimatedLength(params: HeaterRouteParams, lengthMm: number): number {
	return actualLineWidthFromLength(
		lengthMm,
		targetSingleLayerResistance(params),
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
}

function sopOptionScore(params: HeaterRouteParams, option: SpacingOption, preferred: Orientation): number {
	const width = actualWidthForEstimatedLength(params, option.estimatedLengthMm);
	const range = recommendedLineWidthRange(params);
	const widthRangePenalty = width < range.min
		? (range.min - width) / Math.max(range.min, EPS) + 10
		: width > range.max
			? (width - range.max) / Math.max(range.max, EPS) + 10
			: 0;
	const widthPenalty = Math.abs(width - params.lineWidthMm) / Math.max(params.lineWidthMm, EPS);
	const spacingPenalty = option.spacingMm <= EPS
		? 100
		: spacingPreferencePenalty(params, option.spacingMm, width);
	const orientationPenalty = option.orientation === preferred ? 0 : 0.1;
	const endpointPenalty = estimateEndpointCost(params, option.orientation, option.count)
		/ Math.max(params.areaShape.bounds.width, params.areaShape.bounds.height, 1);
	return widthRangePenalty * 10 + widthPenalty * 3 + spacingPenalty + orientationPenalty + endpointPenalty;
}

function evenCeil(value: number): number {
	const integer = Math.max(2, Math.ceil(value));
	return integer % 2 === 0 ? integer : integer + 1;
}

function sopCountCandidates(targetLengthMm: number, runLengthMm: number): number[] {
	const base = evenCeil(targetLengthMm / Math.max(runLengthMm, EPS));
	const candidates = new Set<number>();
	for (let offset = -6; offset <= 6; offset += 1) {
		const count = base + offset * 2;
		if (count >= 2 && count <= 700) {
			candidates.add(count);
		}
	}
	return [...candidates].sort((a, b) => Math.abs(a - base) - Math.abs(b - base) || a - b);
}

function sopOrientationRunLength(params: HeaterRouteParams, orientation: Orientation): number {
	const shape = toScanShape(params.areaShape ?? rectToAreaShape(params.area), orientation);
	const inset = routingInset(params);
	return Math.max(0, shape.bounds.width - inset * 2);
}

function nearestSide(bounds: Bounds, point: Point): Side {
	const distances = [
		{ side: 'left' as const, value: Math.abs(point.x - bounds.left) },
		{ side: 'right' as const, value: Math.abs(point.x - bounds.right) },
		{ side: 'top' as const, value: Math.abs(point.y - bounds.top) },
		{ side: 'bottom' as const, value: Math.abs(point.y - bounds.bottom) },
	];
	distances.sort((a, b) => a.value - b.value);
	return distances[0].side;
}

function preferredOrientation(params: HeaterRouteParams, bounds: Bounds): Orientation {
	if (params.forcedOrientation) {
		return params.forcedOrientation;
	}
	const startSide = nearestSide(bounds, params.startPoint);
	const endSide = nearestSide(bounds, params.endPoint);
	if ((startSide === 'top' || startSide === 'bottom') && (endSide === 'top' || endSide === 'bottom')) {
		return 'vertical';
	}
	return bounds.width >= bounds.height ? 'horizontal' : 'vertical';
}

/**
 * 按目标电阻估算候选行距。
 * 这里不真正生成完整路径，只给 UI 和后续路由流程提供可排序的候选参数。
 */
export function estimateSpacingOptions(input: HeaterRouteParams): SpacingOption[] {
	const params = withoutInactiveNtcKeepouts(input);
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const targetResistance = targetSingleLayerResistance(params);
	const ratio = lineLengthRatio(targetResistance, params.materialThicknessMm, params.materialResistivity);
	const targetLengthMm = targetLineLength(ratio, params.lineWidthMm, params.groupCount);
	const preferred = preferredOrientation(params, shape.bounds);
	const options: SpacingOption[] = [];

	const orientations = params.forcedOrientation ? [params.forcedOrientation] : (['horizontal', 'vertical'] as const);
	for (const orientation of orientations) {
		const runLengthMm = sopOrientationRunLength(params, orientation);
		for (const count of sopCountCandidates(targetLengthMm, runLengthMm)) {
			const estimate = estimateCoverage(params, orientation, count);
			if (!estimate || !estimate.valid) {
				continue;
			}
			const estimated = estimatePowerForLength(params, estimate.heaterLengthMm);
			const warnings: string[] = [];
			if (params.cornerStyle === 'arc') {
				warnings.push('heater.warning.arcApproximation');
			}
			options.push({
				orientation,
				count,
				pitchMm: estimate.pitchMm,
				spacingMm: estimate.spacingMm,
				targetLengthMm,
				estimatedLengthMm: estimate.heaterLengthMm,
				estimatedResistanceOhm: estimated.resistance,
				estimatedPowerW: estimated.power,
				powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
				leadLengthMm: distanceToBoundsCenter(params.startPoint, shape.bounds) + distanceToBoundsCenter(params.endPoint, shape.bounds),
				valid: estimate.valid,
				warnings,
			});
		}
	}

	return options.sort((a, b) => sopOptionScore(params, a, preferred) - sopOptionScore(params, b, preferred));
}

function fillCountCandidates(params: HeaterRouteParams, orientation: Orientation): number[] {
	const shape = toScanShape(params.areaShape ?? rectToAreaShape(params.area), orientation);
	const crossLength = shape.bounds.height;
	if (crossLength <= params.lineWidthMm) {
		return [];
	}
	const preferredPitch = params.lineWidthMm + preferredWireSpacingMm(params);
	const fallbackPitch = params.lineWidthMm + minimumWireSpacingMm(params);
	const preferredBase = Math.min(700, edgeBalancedCount(params, crossLength, preferredPitch));
	const fallbackBase = Math.min(700, edgeBalancedCount(params, crossLength, fallbackPitch));
	const candidates = new Set<number>();
	for (const base of [preferredBase, fallbackBase]) {
		for (let offset = -8; offset <= 8; offset += 1) {
			const count = base + offset;
			if (count >= 2 && count <= 700) {
				candidates.add(count);
			}
		}
	}
	return [...candidates].sort((a, b) => Math.abs(a - preferredBase) - Math.abs(b - preferredBase) || b - a);
}

function fillOptionScore(params: HeaterRouteParams, option: SpacingOption, preferred: Orientation): number {
	const spacingPenalty = spacingPreferencePenalty(params, option.spacingMm);
	const orientationPenalty = option.orientation === preferred ? 0 : 0.1;
	const endpointPenalty = estimateEndpointCost(params, option.orientation, option.count)
		/ Math.max(params.areaShape.bounds.width, params.areaShape.bounds.height, 1);
	const densityReward = option.estimatedLengthMm / Math.max(heatingAreaMm2(params.areaShape ?? rectToAreaShape(params.area)), EPS);
	return spacingPenalty + orientationPenalty + endpointPenalty - densityReward * 0.01;
}

function estimateFillSpacingOptions(params: HeaterRouteParams): SpacingOption[] {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const preferred = preferredOrientation(params, shape.bounds);
	const targetResistance = targetSingleLayerResistance(params);
	const targetLengthMm = targetLineLengthFromResistance(params, targetResistance);
	const options: SpacingOption[] = [];
	const orientations = params.forcedOrientation ? [params.forcedOrientation] : (['horizontal', 'vertical'] as const);
	for (const orientation of orientations) {
		for (const count of fillCountCandidates(params, orientation)) {
			const estimate = estimateCoverage(params, orientation, count);
			if (!estimate || !estimate.valid) {
				continue;
			}
			const estimated = estimatePowerForLength(params, estimate.heaterLengthMm);
			const warnings: string[] = [];
			if (params.cornerStyle === 'arc') {
				warnings.push('heater.warning.arcApproximation');
			}
			options.push({
				orientation,
				count,
				pitchMm: estimate.pitchMm,
				spacingMm: estimate.spacingMm,
				targetLengthMm,
				estimatedLengthMm: estimate.heaterLengthMm,
				estimatedResistanceOhm: estimated.resistance,
				estimatedPowerW: estimated.power,
				powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
				leadLengthMm: distanceToBoundsCenter(params.startPoint, shape.bounds) + distanceToBoundsCenter(params.endPoint, shape.bounds),
				valid: estimate.valid,
				warnings,
			});
		}
	}
	return options.sort((a, b) => fillOptionScore(params, a, preferred) - fillOptionScore(params, b, preferred));
}

function estimateCircularAreaOption(params: HeaterRouteParams, validateConnections = false): SpacingOption | undefined {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const pitchMm = params.lineWidthMm + preferredWireSpacingMm(params);
	const spacingMm = pitchMm - params.lineWidthMm;
	const targetLengthMm = targetLineLengthFromResistance(params, targetSingleLayerResistance(params));
	const draft: SpacingOption = {
		orientation: 'horizontal',
		count: 2,
		pitchMm,
		spacingMm,
		targetLengthMm,
		estimatedLengthMm: 0,
		estimatedResistanceOhm: 0,
		estimatedPowerW: 0,
		powerErrorRatio: 0,
		leadLengthMm: 0,
		valid: spacingMm + EPS >= minimumWireSpacingMm(params),
		warnings: ['heater.warning.arcApproximation'],
	};
	try {
		const path = buildCircularAreaPath(params, draft);
		if (params.customPadPositions && validateConnections)
			assertRouteClearance(pointsToSegments(path.points, 'top', 'heater'), params.lineWidthMm, spacingMm);
		const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
		const lengthMm = pathLength(path.points);
		const estimated = estimatePowerForLength(params, lengthMm);
		return {
			...draft,
			count: path.rowCount,
			warnings: params.customPadPositions ? [...draft.warnings, 'heater.warning.circularPadCoverage'] : draft.warnings,
			pitchMm: path.pitchMm,
			spacingMm: path.spacingMm,
			estimatedLengthMm: lengthMm,
			estimatedResistanceOhm: estimated.resistance,
			estimatedPowerW: estimated.power,
			powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
			leadLengthMm:
				distance(params.startPoint, polarPoint(center, path.outerRadiusMm, pointAngle(center, params.startPoint)))
				+ distance(params.endPoint, polarPoint(center, path.innerRadiusMm, pointAngle(center, params.endPoint))),
			valid: path.spacingMm + EPS >= minimumWireSpacingMm(params),
		};
	}
	catch {
		return undefined;
	}
}

function distanceToBoundsCenter(point: Point, bounds: Bounds): number {
	return Math.hypot(point.x - bounds.centerX, point.y - bounds.centerY);
}

function simplifyPath(points: Point[]): Point[] {
	if (points.length <= 2) {
		return points;
	}
	const simplified: Point[] = [points[0]];
	for (let index = 1; index < points.length - 1; index += 1) {
		const previous = simplified[simplified.length - 1];
		const current = points[index];
		const next = points[index + 1];
		const cross = (current.x - previous.x) * (next.y - current.y) - (current.y - previous.y) * (next.x - current.x);
		if (Math.abs(cross) > EPS) {
			simplified.push(current);
		}
	}
	simplified.push(points[points.length - 1]);
	return simplified;
}

function normalizedVector(from: Point, to: Point): Point | undefined {
	const length = distance(from, to);
	if (length <= EPS) {
		return undefined;
	}
	return {
		x: (to.x - from.x) / length,
		y: (to.y - from.y) / length,
	};
}

function signedMinorAngleDelta(startAngleRad: number, endAngleRad: number): number {
	let delta = endAngleRad - startAngleRad;
	while (delta > Math.PI) {
		delta -= Math.PI * 2;
	}
	while (delta < -Math.PI) {
		delta += Math.PI * 2;
	}
	return delta;
}

function serpentineCornerRadiusMm(params: HeaterRouteParams, pitchMm: number): number {
	if (params.traceShapeMode === 'gridExpansion') {
		return Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, pitchMm * 0.5 - 0.001);
	}
	const spacingMm = Math.max(0, pitchMm - params.lineWidthMm);
	const visibleRadiusMm = Math.max(params.lineWidthMm * 1.5, spacingMm * 0.45);
	const clearanceRadiusMm = Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, pitchMm * 0.32);
	return Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, Math.min(visibleRadiusMm, clearanceRadiusMm));
}

function roundedSerpentinePath(points: Point[], params: HeaterRouteParams, shape: HeatingAreaShape, pitchMm: number): Point[] {
	if (params.cornerStyle !== 'arc' || points.length <= 2) {
		return points;
	}
	const requestedRadiusMm = serpentineCornerRadiusMm(params, pitchMm);
	const rounded: Point[] = [{ ...points[0] }];
	for (let index = 1; index < points.length - 1; index += 1) {
		const prev = points[index - 1];
		const corner = points[index];
		const next = points[index + 1];
		const inLength = distance(prev, corner);
		const outLength = distance(corner, next);
		const towardPrev = normalizedVector(corner, prev);
		const towardNext = normalizedVector(corner, next);
		if (!towardPrev || !towardNext || inLength <= EPS || outLength <= EPS) {
			addPathPoint(rounded, corner);
			continue;
		}
		const dot = Math.max(-1, Math.min(1, towardPrev.x * towardNext.x + towardPrev.y * towardNext.y));
		const turnAngle = Math.acos(dot);
		if (turnAngle <= Math.PI / 18 || Math.abs(Math.PI - turnAngle) <= Math.PI / 18) {
			addPathPoint(rounded, corner);
			continue;
		}
		const maxTangentMm = Math.min(inLength, outLength) * 0.42;
		const radiusMm = Math.min(requestedRadiusMm, maxTangentMm * Math.tan(turnAngle / 2));
		const unsafeWideTraceArc = params.traceShapeMode === 'gridExpansion'
			&& radiusMm <= params.lineWidthMm / 2 + 0.001;
		if (radiusMm < SERPENTINE_ARC_MIN_RADIUS_MM || unsafeWideTraceArc) {
			addPathPoint(rounded, corner);
			continue;
		}
		const tangentMm = radiusMm / Math.tan(turnAngle / 2);
		const entry = {
			x: corner.x + towardPrev.x * tangentMm,
			y: corner.y + towardPrev.y * tangentMm,
		};
		const exit = {
			x: corner.x + towardNext.x * tangentMm,
			y: corner.y + towardNext.y * tangentMm,
		};
		const bisectorLength = Math.hypot(towardPrev.x + towardNext.x, towardPrev.y + towardNext.y);
		if (bisectorLength <= EPS) {
			addPathPoint(rounded, corner);
			continue;
		}
		const centerDistanceMm = radiusMm / Math.sin(turnAngle / 2);
		const center = {
			x: corner.x + ((towardPrev.x + towardNext.x) / bisectorLength) * centerDistanceMm,
			y: corner.y + ((towardPrev.y + towardNext.y) / bisectorLength) * centerDistanceMm,
		};
		const startAngle = Math.atan2(entry.y - center.y, entry.x - center.x);
		const delta = signedMinorAngleDelta(startAngle, Math.atan2(exit.y - center.y, exit.x - center.x));
		const steps = Math.max(3, Math.ceil(Math.abs(delta) / SERPENTINE_ARC_MAX_STEP_RAD));
		const arcPoints: Point[] = [entry];
		for (let step = 1; step < steps; step += 1) {
			const angle = startAngle + (delta * step) / steps;
			arcPoints.push(polarPoint(center, radiusMm, angle));
		}
		arcPoints.push(exit);
		if (!arcPoints.every(point => pointInShapeOrBoundary(shape, point))) {
			addPathPoint(rounded, corner);
			continue;
		}
		for (const point of arcPoints) {
			addPathPoint(rounded, point);
		}
	}
	addPathPoint(rounded, points[points.length - 1]);
	return rounded;
}

function gridKey(x: number, y: number): string {
	return `${x},${y}`;
}

function reconstructPath(nodes: Map<string, GridNode>, endKey: string, step: number, bounds: Bounds, start: Point, end: Point): Point[] {
	const points: Point[] = [];
	let key: string | undefined = endKey;
	while (key) {
		const node = nodes.get(key);
		if (!node) {
			break;
		}
		points.push({
			x: bounds.left + node.x * step,
			y: bounds.top + node.y * step,
		});
		key = node.parent;
	}
	points.reverse();
	return simplifyPath([start, ...points, end]);
}

function findAStarConnector(
	shape: HeatingAreaShape,
	start: Point,
	end: Point,
	params: HeaterRouteParams,
	occupied: Segment[],
	keepouts: PadKeepout[] = [],
): Point[] | undefined {
	const span = Math.max(shape.bounds.width, shape.bounds.height);
	const step = Math.max(0.5, params.lineWidthMm / 2, span / 180);
	const bounds = {
		left: shape.bounds.left,
		right: shape.bounds.right,
		top: shape.bounds.top,
		bottom: shape.bounds.bottom,
		width: shape.bounds.width,
		height: shape.bounds.height,
		centerX: shape.bounds.centerX,
		centerY: shape.bounds.centerY,
	};
	const maxX = Math.ceil(bounds.width / step);
	const maxY = Math.ceil(bounds.height / step);
	const toGrid = (point: Point) => ({
		x: Math.max(0, Math.min(maxX, Math.round((point.x - bounds.left) / step))),
		y: Math.max(0, Math.min(maxY, Math.round((point.y - bounds.top) / step))),
	});
	const startGrid = toGrid(start);
	const endGrid = toGrid(end);
	const startKey = gridKey(startGrid.x, startGrid.y);
	const endKey = gridKey(endGrid.x, endGrid.y);
	const open = new Map<string, GridNode>();
	const frontier = new MinHeap<GridNode>((a, b) => a.f - b.f || a.order - b.order);
	let insertionOrder = 0;
	// Geometry and occupied copper are immutable during this connector search.
	// A grid point can be approached from four neighbors; classify it only once.
	const blocked = new Uint8Array((maxX + 1) * (maxY + 1));
	const nearbyOccupied = occupiedSegmentsNearPoint(occupied, centerlineClearanceMm(params));
	const seen = new Map<string, GridNode>();
	const closed = new Set<string>();
	const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
	const heuristic = (x: number, y: number) => Math.hypot(x - endGrid.x, y - endGrid.y);

	open.set(startKey, { ...startGrid, g: 0, f: heuristic(startGrid.x, startGrid.y), key: startKey, order: insertionOrder++ });
	seen.set(startKey, open.get(startKey)!);
	frontier.push(open.get(startKey)!);

	for (let iterations = 0; open.size > 0 && iterations < 30000; iterations += 1) {
		let current: GridNode | undefined;
		do {
			current = frontier.pop();
		} while (current && open.get(current.key) !== current);
		if (!current) {
			break;
		}
		if (current.key === endKey) {
			return reconstructPath(seen, endKey, step, bounds, start, end);
		}
		open.delete(current.key);
		closed.add(current.key);

		for (const [dx, dy] of directions) {
			const nextX = current.x + dx;
			const nextY = current.y + dy;
			if (nextX < 0 || nextY < 0 || nextX > maxX || nextY > maxY) {
				continue;
			}
			const nextKey = gridKey(nextX, nextY);
			if (closed.has(nextKey)) {
				continue;
			}
			const moveCost = Math.hypot(dx, dy);
			const g = current.g + moveCost;
			const existing = seen.get(nextKey);
			if (existing && g >= existing.g) {
				continue;
			}
			const point = {
				x: bounds.left + nextX * step,
				y: bounds.top + nextY * step,
			};
			const cellIndex = nextY * (maxX + 1) + nextX;
			if (blocked[cellIndex] === 0) {
				blocked[cellIndex] = nextKey !== endKey && (
					!pointInShapeOrBoundary(shape, point)
					|| keepouts.some(keepout => pointInsidePadKeepout(point, keepout, [start, end]))
					|| pointBlockedByOccupied(point, nearbyOccupied(point), params, start, end)
				)
					? 2
					: 1;
			}
			if (blocked[cellIndex] === 2) {
				continue;
			}
			const node = {
				x: nextX,
				y: nextY,
				g,
				f: g + heuristic(nextX, nextY),
				key: nextKey,
				parent: current.key,
				order: existing?.order ?? insertionOrder++,
			};
			seen.set(nextKey, node);
			open.set(nextKey, node);
			frontier.push(node);
		}
	}
	return undefined;
}

function safeConnectorPath(
	shape: HeatingAreaShape,
	start: Point,
	end: Point,
	params: HeaterRouteParams,
	occupied: Segment[],
	keepouts: PadKeepout[] = [],
): Point[] | undefined {
	if (distance(start, end) <= EPS) {
		return [start];
	}
	const directPath = directConnectorPoints(start, end);
	const directInside = directPath.slice(1).every((point, index) => segmentInsideShape(shape, directPath[index], point));
	if (
		directInside
		&& !pathBlockedByOccupied(directPath, occupied, params, [start, end])
		&& !pathBlockedByPadKeepouts(directPath, keepouts, [start, end])
	) {
		return directPath;
	}
	if (!ASTAR_CONNECTOR_ENABLED) {
		astarProfileStats.skipped += 1;
		return undefined;
	}
	astarProfileStats.calls += 1;
	const astarStartedAt = performance.now();
	const routed = findAStarConnector(shape, start, end, params, occupied, keepouts);
	astarProfileStats.ms += performance.now() - astarStartedAt;
	if (
		routed
		&& !pathBlockedByOccupied(routed, occupied, params, [start, end])
		&& !pathBlockedByPadKeepouts(routed, keepouts, [start, end])
	) {
		astarProfileStats.success += 1;
		return routed;
	}
	astarProfileStats.fail += 1;
	return undefined;
}

function safePadChannelConnectorPath(
	shape: HeatingAreaShape,
	start: Point,
	end: Point,
	params: HeaterRouteParams,
	occupied: Segment[],
	padAtStart: boolean,
	keepouts: PadKeepout[] = [],
): Point[] | undefined {
	const via = padAtStart
		? { x: start.x, y: end.y }
		: { x: end.x, y: start.y };
	let path = distance(via, start) <= EPS || distance(via, end) <= EPS
		? [start, end]
		: [start, via, end];
	if (params.traceShapeMode === 'serpentine' && params.useNtcKeepouts) {
		const padPoint = padAtStart ? start : end;
		const routePoint = padAtStart ? end : start;
		const side = nearestSide(shape.bounds, padPoint);
		const otherPad = padAtStart ? params.endPoint : params.startPoint;
		const tangent = (point: Point) => side === 'left' || side === 'right' ? point.y : point.x;
		const otherAxis = tangent(otherPad);
		const crossesOtherPad = otherAxis > Math.min(tangent(padPoint), tangent(routePoint)) + EPS
			&& otherAxis < Math.max(tangent(padPoint), tangent(routePoint)) - EPS;
		const pitch = params.lineWidthMm + Math.max(params.minSpacingMm, preferredWireSpacingMm(params));
		const offset = (ntcPadChannelOffsetMm(params) + (crossesOtherPad ? pitch : 0)) * (side === 'left' || side === 'top' ? 1 : -1);
		const stub = side === 'left' || side === 'right'
			? { x: padPoint.x + offset, y: padPoint.y }
			: { x: padPoint.x, y: padPoint.y + offset };
		const rail = side === 'left' || side === 'right'
			? { x: stub.x, y: routePoint.y }
			: { x: routePoint.x, y: stub.y };
		path = padAtStart ? [start, stub, rail, end] : [start, rail, stub, end];
		path = path.filter((point, index) => !index || distance(point, path[index - 1]) > EPS);
	}
	const allowedPadConnectionPoints = path;
	const blockedKeepouts = keepouts.filter(keepout => distance(keepout.center, padAtStart ? start : end) > EPS);
	const inside = path.slice(1).every((point, index) => segmentInsideShape(shape, path[index], point));
	if (
		inside
		&& !pathBlockedByOccupied(path, occupied, params, [start, end])
		&& !pathBlockedByPadKeepouts(path, blockedKeepouts, allowedPadConnectionPoints)
	) {
		return path;
	}
	return safeConnectorPath(shape, start, end, params, occupied, blockedKeepouts);
}

function ntcPadChannelOffsetMm(params: HeaterRouteParams): number {
	const padRadius = Math.max(0, ...[params.startPad, params.endPad].map(pad => pad ? padOuterRadius(pad) : 0));
	return padRadius + params.lineWidthMm / 2 + Math.max(params.minSpacingMm, preferredWireSpacingMm(params)) + 0.01;
}

function addPathPoint(points: Point[], point: Point): void {
	const last = points[points.length - 1];
	if (!last || distance(last, point) > EPS) {
		points.push(point);
	}
}

function appendConnector(points: Point[], connector: Point[]): void {
	for (const point of connector.slice(1)) {
		addPathPoint(points, point);
	}
}

function pathLength(points: Point[]): number {
	return points.reduce((sum, point, index) => {
		if (index === 0) {
			return sum;
		}
		return sum + distance(points[index - 1], point);
	}, 0);
}

function chooseRowCandidate(
	shape: HeatingAreaShape,
	current: Point,
	row: ScanInterval[],
	rowIndex: number,
	fromRight: boolean,
	scanPath: Point[],
	params: HeaterRouteParams,
	forcePadChannelConnector: boolean,
	keepouts: PadKeepout[] = [],
	strictDirection = false,
): RowCandidate | undefined {
	const occupied = occupiedSegments(scanPath.slice(0, -1));
	const candidates: RowCandidate[] = [];
	const { forward, ordered } = orderedRow(row, rowIndex, fromRight);
	for (const interval of ordered) {
		const primary = rowSegmentPoints(interval, forward);
		const variants = strictDirection ? [primary] : [primary, { start: primary.end, end: primary.start }];
		for (const variant of variants) {
			const connector = forcePadChannelConnector
				? safePadChannelConnectorPath(shape, current, variant.start, params, occupied, true, keepouts)
				: safeConnectorPath(shape, current, variant.start, params, occupied, keepouts);
			if (
				!connector
				|| pathBlockedByOccupied([variant.start, variant.end], occupied, params, [variant.start])
				|| pathBlockedByPadKeepouts([variant.start, variant.end], keepouts, [variant.start, variant.end])
			) {
				continue;
			}
			const connectorLength = connector.reduce((sum, point, index) => {
				if (index === 0) {
					return sum;
				}
				return sum + distance(connector[index - 1], point);
			}, 0);
			candidates.push({
				entry: variant.start,
				exit: variant.end,
				connector,
				score: connectorLength - distance(variant.start, variant.end) * 0.02,
			});
		}
	}
	candidates.sort((a, b) => a.score - b.score);
	return candidates[0];
}

function buildContinuousSerpentinePath(
	rows: ScanInterval[][],
	fromRight: boolean,
	shape: HeatingAreaShape,
	params: HeaterRouteParams,
	orientation: Orientation,
	usePadChannelConnectors: boolean,
	keepouts: PadKeepout[] = [],
	forceFirstDirection = false,
): Point[] {
	const start = toScanPoint(params.startPoint, orientation);
	const end = toScanPoint(params.endPoint, orientation);
	const points: Point[] = [start];
	let current: Point = start;
	let bestCompleted: CandidateScanPath | undefined;
	const sameSideEndSide = nearestSide(shape.bounds, end);
	const sameSideStartSide = nearestSide(shape.bounds, start);
	const maxEndPadAxisDistance = (params.lineWidthMm + preferredWireSpacingMm(params)) * 1.5
		+ (params.traceShapeMode === 'serpentine' && params.useNtcKeepouts ? ntcPadChannelOffsetMm(params) + params.lineWidthMm + params.minSpacingMm : 0);
	const rememberCompletion = (completedRows: number) => {
		if (
			usePadChannelConnectors
			&& sameSideStartSide === sameSideEndSide
			&& Math.abs(pointAxis(current, sameSideEndSide) - pointAxis(end, sameSideEndSide)) > maxEndPadAxisDistance
		) {
			return;
		}
		const occupied = occupiedSegments(points.slice(0, -1));
		const connector = usePadChannelConnectors
			? safePadChannelConnectorPath(shape, current, end, params, occupied, false, keepouts)
			: safeConnectorPath(shape, current, end, params, occupied, keepouts);
		if (connector) {
			const completed = [...points];
			for (const point of connector.slice(1)) {
				const last = completed[completed.length - 1];
				if (!last || distance(last, point) > EPS) {
					completed.push(point);
				}
			}
			const connectorLength = pathLength(connector);
			const routeScore = isResistancePriority(params)
				? scanPathScore(params, completed)
				: scanPathScore(params, points) - connectorLength * 2;
			const score = routeScore + completed.length * 0.001;
			if (!bestCompleted || score > bestCompleted.score) {
				bestCompleted = { points: completed, score, completedRows };
			}
		}
	};
	for (const [rowIndex, row] of rows.entries()) {
		const candidate = chooseRowCandidate(
			shape,
			current,
			row,
			rowIndex,
			fromRight,
			points,
			params,
			usePadChannelConnectors && points.length === 1,
			keepouts,
			forceFirstDirection && points.length === 1,
		);
		if (!candidate) {
			throw new Error('heater.error.noSpacingSolution');
		}
		appendConnector(points, candidate.connector);
		addPathPoint(points, candidate.exit);
		current = candidate.exit;
		rememberCompletion(rowIndex + 1);
	}
	if (!bestCompleted || bestCompleted.completedRows !== rows.length) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return bestCompleted.points;
}

function scanPathScore(params: HeaterRouteParams, points: Point[]): number {
	const lengthMm = pathLength(points);
	if (isResistancePriority(params)) {
		return lengthMm;
	}
	return lengthMm;
}

function splitScanCut(rows: ScanInterval[][]): number | undefined {
	const cuts = rows.filter(row => row.length > 1).flatMap(row => row.slice(1).map((interval, index) =>
		(row[index].endX + interval.startX) / 2));
	return cuts.sort((a, b) => a - b)[Math.floor(cuts.length / 2)];
}

function buildBestContinuousSerpentinePath(
	rows: ScanInterval[][],
	shape: HeatingAreaShape,
	params: HeaterRouteParams,
	orientation: Orientation,
	usePadChannelConnectors: boolean,
	keepouts: PadKeepout[] = [],
): Point[] {
	// A hole can split a scan line into several intervals. Route each vertical
	// strip separately so choosing the nearest interval cannot discard its peer.
	const cut = splitScanCut(rows);
	if (cut !== undefined) {
		const pitch = Math.min(...rows.slice(1).map((row, index) => Math.abs(row[0].y - rows[index][0].y)).filter(step => step > EPS));
		const halfPitch = pitch / 2;
		params = { ...params, minSpacingMm: Math.max(params.minSpacingMm, pitch - params.lineWidthMm) };
		const strips = [-1, 1].map(side => rows.map(row => row.flatMap((interval) => {
			const startX = side < 0 ? interval.startX : Math.max(interval.startX, cut + halfPitch);
			const endX = side < 0 ? Math.min(interval.endX, cut - halfPitch) : interval.endX;
			return endX - startX > params.lineWidthMm ? [{ ...interval, startX, endX }] : [];
		})).filter(row => row.length));
		if (strips.every(strip => strip.every(row => row.length === 1))) {
			for (const stripOrder of [strips, [...strips].reverse()]) {
				for (const reverse of [false, true]) {
					const first = reverse ? [...stripOrder[0]].reverse() : stripOrder[0];
					const second = reverse ? stripOrder[1] : [...stripOrder[1]].reverse();
					for (const startRight of [false, true]) {
						try {
							const points = buildContinuousSerpentinePath([...first, ...second], startRight, shape, params, orientation, usePadChannelConnectors, keepouts, true);
							if (routeCopperSpacing(occupiedSegments(points), params.lineWidthMm, params.minSpacingMm) + 0.001 < params.minSpacingMm)
								continue;
							return points;
						}
						catch { /* Try the other strip traversal. */ }
					}
				}
			}
		}
		throw new Error('heater.error.noSpacingSolution');
	}
	const startBiasedRows = orderedRowsForStart(rows, params, shape, orientation);
	const fromRight = startFromRightSide(params, shape, orientation);
	const rowOrders = [
		startBiasedRows,
		[...startBiasedRows].reverse(),
		rows,
		[...rows].reverse(),
	];
	const paths: CandidateScanPath[] = [];
	const seen = new Set<string>();

	for (const rowOrder of rowOrders) {
		for (const startRight of [fromRight, !fromRight]) {
			const key = `${startRight}:${rowOrder.map(row => row[0]?.y.toFixed(6) ?? '').join('|')}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			try {
				const points = buildContinuousSerpentinePath(
					rowOrder,
					startRight,
					shape,
					params,
					orientation,
					usePadChannelConnectors,
					keepouts,
				);
				paths.push({
					points,
					score: scanPathScore(params, points),
				});
			}
			catch {
				// Other row orders may still provide a valid continuous route.
			}
		}
	}

	paths.sort((a, b) => b.score - a.score);
	if (!paths[0]) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return paths[0].points;
}

function buildFreeEndpointSerpentinePath(
	rows: ScanInterval[][],
	fromRight: boolean,
): Point[] {
	const points: Point[] = [];
	for (const [rowIndex, row] of rows.entries()) {
		const { forward, ordered } = orderedRow(row, rowIndex, fromRight);
		for (const interval of ordered) {
			const segment = rowSegmentPoints(interval, forward);
			addPathPoint(points, segment.start);
			addPathPoint(points, segment.end);
		}
	}
	return points;
}

function sideInwardSign(side: Side): number {
	return side === 'bottom' || side === 'right' ? -1 : 1;
}

function pointAxis(point: Point, side: Side): number {
	return side === 'left' || side === 'right' ? point.x : point.y;
}

function withAxis(point: Point, side: Side, axis: number): Point {
	return side === 'left' || side === 'right'
		? { x: axis, y: point.y }
		: { x: point.x, y: axis };
}

function segmentParallelToSide(start: Point, end: Point, side: Side): boolean {
	return side === 'left' || side === 'right'
		? Math.abs(start.x - end.x) <= EPS
		: Math.abs(start.y - end.y) <= EPS;
}

function innerParallelAxis(points: Point[], side: Side, railAxis: number): number | undefined {
	const inward = sideInwardSign(side);
	let nearestDistance = Number.POSITIVE_INFINITY;
	let nearestAxis: number | undefined;
	for (let index = 1; index < points.length; index += 1) {
		const start = points[index - 1];
		const end = points[index];
		if (!segmentParallelToSide(start, end, side)) {
			continue;
		}
		const axis = pointAxis(start, side);
		const inwardDistance = (axis - railAxis) * inward;
		if (inwardDistance > EPS && inwardDistance < nearestDistance) {
			nearestDistance = inwardDistance;
			nearestAxis = axis;
		}
	}
	return nearestAxis;
}

function shiftEndpointRail(points: Point[], side: Side, targetRailAxis: number, atStart: boolean): Point[] {
	if (points.length < 2) {
		return points;
	}
	const ordered = atStart ? points : [...points].reverse();
	const pad = ordered[0];
	const railAxis = pointAxis(pad, side);
	const shifted: Point[] = [pad];
	let index = 1;
	if (Math.abs(railAxis - targetRailAxis) > EPS) {
		shifted.push(withAxis(pad, side, targetRailAxis));
	}
	for (; index < ordered.length; index += 1) {
		const point = ordered[index];
		if (Math.abs(pointAxis(point, side) - railAxis) <= EPS) {
			shifted.push(withAxis(point, side, targetRailAxis));
			continue;
		}
		break;
	}
	shifted.push(...ordered.slice(index));
	const result = atStart ? shifted : shifted.reverse();
	return simplifyPath(result);
}

function _alignSameSideReturnRailSpacing(points: Point[], params: HeaterRouteParams, shape: HeatingAreaShape, pitchMm: number): Point[] {
	const startSide = nearestSide(shape.bounds, params.startPoint);
	const endSide = nearestSide(shape.bounds, params.endPoint);
	if (startSide !== endSide || points.length < 3) {
		return points;
	}
	const railAxis = pointAxis(params.startPoint, startSide);
	if (Math.abs(railAxis - pointAxis(params.endPoint, startSide)) > Math.max(params.lineWidthMm, EPS)) {
		return points;
	}
	const innerAxis = innerParallelAxis(points, startSide, railAxis);
	if (innerAxis === undefined) {
		return points;
	}
	const targetRailAxis = innerAxis - sideInwardSign(startSide) * pitchMm;
	let aligned = shiftEndpointRail(points, startSide, targetRailAxis, true);
	aligned = shiftEndpointRail(aligned, startSide, targetRailAxis, false);
	return aligned;
}

function directConnectorPoints(start: Point, end: Point): Point[] {
	if (distance(start, end) <= EPS) {
		return [start];
	}
	if (Math.abs(start.x - end.x) <= EPS || Math.abs(start.y - end.y) <= EPS) {
		return [start, end];
	}
	return [start, { x: start.x, y: end.y }, end];
}

function padDiameterMm(pad: PadAnchor): number {
	return Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: DEFAULT_PAD_DIAMETER_MM;
}

function padRingLineWidthMm(pad: PadAnchor): number {
	return padDiameterMm(pad) < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
}

function padRingContactRadiusMm(params: HeaterRouteParams, pad: PadAnchor, currentDistanceMm: number): number {
	const padRadiusMm = padDiameterMm(pad) / 2;
	if (pad.isExisting) {
		return Math.max(0, padRadiusMm - Math.min(params.lineWidthMm / 2, padRadiusMm / 2));
	}
	const ringLineWidthMm = padRingLineWidthMm(pad);
	const ringInnerRadiusMm = padRadiusMm;
	const ringOuterRadiusMm = padRadiusMm + ringLineWidthMm;
	const minOverlapMm = Math.min(ringLineWidthMm * 0.75, Math.max(params.lineWidthMm / 2, 0.05));
	const contactMinRadiusMm = ringInnerRadiusMm + minOverlapMm;
	const contactMaxRadiusMm = ringOuterRadiusMm - Math.min(ringLineWidthMm * 0.25, 0.05);
	const preferredRadiusMm = Math.max(contactMinRadiusMm, Math.min(contactMaxRadiusMm, currentDistanceMm));
	return Math.max(ringInnerRadiusMm, Math.min(ringOuterRadiusMm, preferredRadiusMm));
}

function padConnectionSearchRadiusMm(params: HeaterRouteParams, pad: PadAnchor): number {
	return padDiameterMm(pad) / 2 + padRingLineWidthMm(pad) + Math.max(params.lineWidthMm, params.minSpacingMm, 0.5);
}

function padConnectionTrimRadiusMm(params: HeaterRouteParams, pad: PadAnchor, currentDistanceMm: number): number {
	return padRingContactRadiusMm(params, pad, currentDistanceMm);
}

function padTraceEndpointAtRadius(params: HeaterRouteParams, pad: PadAnchor, target: Point, radiusMm: number): Point {
	const legLength = distance(pad.point, target);
	if (legLength <= EPS) {
		return pad.point;
	}
	const trimMm = Math.min(radiusMm, legLength);
	const ratio = trimMm / legLength;
	return {
		x: pad.point.x + (target.x - pad.point.x) * ratio,
		y: pad.point.y + (target.y - pad.point.y) * ratio,
	};
}

function padRingCenterRadiusMm(pad: PadAnchor): number {
	const padDiameterMm = Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: DEFAULT_PAD_DIAMETER_MM;
	const ringLineWidthMm = padDiameterMm < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
	return padDiameterMm / 2 + ringLineWidthMm / 2;
}

function _padTraceEndpoint(params: HeaterRouteParams, pad: PadAnchor, neighbor: Point): Point {
	const legLength = distance(pad.point, neighbor);
	if (legLength <= EPS) {
		return pad.point;
	}
	return padTraceEndpointAtRadius(params, pad, neighbor, padRingCenterRadiusMm(pad));
}

function padTraceConnectionPoint(params: HeaterRouteParams, pad: PadAnchor, current: Point, neighbor: Point): Point {
	const target = distance(current, pad.point) > EPS ? current : neighbor;
	const currentDistanceMm = distance(current, pad.point);
	return padTraceEndpointAtRadius(params, pad, target, padConnectionTrimRadiusMm(params, pad, currentDistanceMm));
}

function pointNearPadConnectionArea(params: HeaterRouteParams, point: Point, pad: PadAnchor): boolean {
	return distance(point, pad.point) <= padConnectionSearchRadiusMm(params, pad);
}

function trimPadEndpointOverlap(points: Point[], params: HeaterRouteParams): Point[] {
	if (points.length < 2) {
		return points;
	}
	const trimmed = [...points];
	const first = trimmed[0];
	const last = trimmed[trimmed.length - 1];
	if (params.startPad && pointNearPadConnectionArea(params, first, params.startPad)) {
		trimmed[0] = padTraceConnectionPoint(params, params.startPad, first, trimmed[1]);
	}
	if (params.endPad && pointNearPadConnectionArea(params, last, params.endPad)) {
		trimmed[trimmed.length - 1] = padTraceConnectionPoint(params, params.endPad, last, trimmed[trimmed.length - 2]);
	}
	return simplifyPath(trimmed);
}

function buildScanPath(params: HeaterRouteParams, orientation: Orientation, count: number, pitchOverrideMm?: number): ScanPath {
	const originalShape = params.areaShape ?? rectToAreaShape(params.area);
	const shape = toScanShape(originalShape, orientation);
	const scanParams = scanParamsForOrientation(params, shape, orientation);
	const sameSideChannel = sameSideLeadChannel(params, originalShape);
	const reserve = reserveForOrientation(sameSideChannel, orientation);
	const pitchMm = pitchOverrideMm && pitchOverrideMm > EPS
		? pitchOverrideMm
		: edgeBalancedPitch(params, shape.bounds.height, count);
	if (reserve && params.traceShapeMode === 'serpentine' && params.useNtcKeepouts && reserve.lineMm !== undefined) {
		const side = reserve.crossSide ?? reserve.intervalSide;
		const offset = ntcPadChannelOffsetMm({ ...scanParams, minSpacingMm: Math.max(scanParams.minSpacingMm, pitchMm - params.lineWidthMm) });
		reserve.lineMm += (side === 'top' || side === 'left' ? 1 : -1) * offset;
		reserve.widthMm += offset;
	}
	const inset = edgeBalancedInset(params, pitchMm);
	const keepouts = scanParams.startPad || scanParams.endPad
		? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams))
		: [];
	let rows = scanRows(shape, count, inset, reserve, pitchOverrideMm, keepouts);
	const cut = splitScanCut(rows);
	if (reserve?.crossSide && params.traceShapeMode === 'serpentine' && params.useNtcKeepouts && reserve.lineMm !== undefined
		&& cut !== undefined && (cut < Math.min(scanParams.startPoint.x, scanParams.endPoint.x) || cut > Math.max(scanParams.startPoint.x, scanParams.endPoint.x))) {
		// When both pads lie in one strip, one return lead must pass the other
		// pad. Give it a separate rail instead of crossing that pad's lead.
		reserve.lineMm += reserve.crossSide === 'top' ? pitchMm : -pitchMm;
		reserve.widthMm += pitchMm;
		rows = scanRows(shape, count, inset, reserve, pitchOverrideMm, keepouts);
	}
	if (rows.length === 0) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const spacingMm = pitchMm - params.lineWidthMm;
	const scanPath: Point[] = [];
	const continuousPath = params.freeRouteEndpoints
		? buildFreeEndpointSerpentinePath(rows, startFromRightSide(params, shape, 'horizontal'))
		: buildBestContinuousSerpentinePath(rows, shape, scanParams, 'horizontal', Boolean(sameSideChannel), keepouts);
	scanPath.push(...continuousPath);
	const routedPoints = clampPathToShape(simplifyPath(scanPath).map(point => fromScanPoint(point, orientation)), originalShape);
	const padTrimmedPoints = params.freeRouteEndpoints ? routedPoints : trimPadEndpointOverlap(routedPoints, params);
	const separatedPoints = separateSerpentinePadCopper(padTrimmedPoints, params);
	const roundedPoints = roundedSerpentinePath(simplifyPath(separatedPoints), params, originalShape, pitchMm);
	return {
		points: clampPathToShape(roundedPoints, originalShape),
		rowCount: rows.length,
		pitchMm,
		spacingMm,
	};
}

function clampPointToBounds(point: Point, bounds: Bounds): Point {
	return {
		x: Math.min(Math.max(point.x, bounds.left), bounds.right),
		y: Math.min(Math.max(point.y, bounds.top), bounds.bottom),
	};
}

function clampPointToInsetBounds(point: Point, bounds: Bounds, insetMm: number): Point {
	const inset = Math.max(0, insetMm);
	if (bounds.width <= inset * 2 || bounds.height <= inset * 2) {
		return clampPointToBounds(point, bounds);
	}
	return clampPointToBounds(point, {
		left: bounds.left + inset,
		right: bounds.right - inset,
		top: bounds.top + inset,
		bottom: bounds.bottom - inset,
		width: bounds.width - inset * 2,
		height: bounds.height - inset * 2,
		centerX: bounds.centerX,
		centerY: bounds.centerY,
	});
}

function clampPathToShape(points: Point[], shape: HeatingAreaShape): Point[] {
	return points.map(point => pointInShapeOrBoundary(shape, point)
		? point
		: clampPointToBounds(point, shape.bounds));
}

function pointsToSegments(points: Point[], layer: Segment['layer'], role: Segment['role']): Segment[] {
	const segments: Segment[] = [];
	for (let index = 1; index < points.length; index += 1) {
		const start = points[index - 1];
		const end = points[index];
		if (distance(start, end) > EPS) {
			segments.push({ start, end, layer, role });
		}
	}
	return segments;
}

function polarPoint(center: Point, radiusMm: number, angleRad: number): Point {
	return {
		x: center.x + Math.cos(angleRad) * radiusMm,
		y: center.y + Math.sin(angleRad) * radiusMm,
	};
}

function pointAngle(center: Point, point: Point): number {
	const angle = Math.atan2(point.y - center.y, point.x - center.x);
	return angle >= 0 ? angle : angle + Math.PI * 2;
}

function normalizeAngleRad(angleRad: number): number {
	return (angleRad % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
}

function _angleDistanceRad(a: number, b: number): number {
	const diff = Math.abs(a - b) % (Math.PI * 2);
	return Math.min(diff, Math.PI * 2 - diff);
}

function halfAngleForChord(chordMm: number, radiusMm: number): number {
	return Math.asin(Math.min(0.95, chordMm / Math.max(radiusMm * 2, EPS)));
}

function clockwiseDeltaRad(from: number, to: number): number {
	return (to - from + Math.PI * 2) % (Math.PI * 2);
}

function counterClockwiseDeltaRad(from: number, to: number): number {
	return (from - to + Math.PI * 2) % (Math.PI * 2);
}

function appendArcPoints(points: Point[], center: Point, radiusMm: number, startAngleRad: number, endAngleRad: number, clockwise: boolean): void {
	const delta = clockwise ? clockwiseDeltaRad(startAngleRad, endAngleRad) : counterClockwiseDeltaRad(startAngleRad, endAngleRad);
	const maxStepRad = Math.min(Math.PI / 40, 2 * Math.acos(Math.max(-1, 1 - 0.0001 / Math.max(radiusMm, 0.0001))));
	const steps = Math.max(8, Math.ceil(delta / maxStepRad));
	for (let step = 1; step <= steps; step += 1) {
		const ratio = step / steps;
		const angle = clockwise
			? startAngleRad + delta * ratio
			: startAngleRad - delta * ratio;
		addPathPoint(points, polarPoint(center, radiusMm, angle));
	}
}

function appendChordSemicircleBridge(
	points: Point[],
	start: Point,
	end: Point,
	bulgeToward: Point,
): void {
	const chordLengthMm = distance(start, end);
	if (chordLengthMm <= 0.001) {
		addPathPoint(points, end);
		return;
	}
	const bridgeCenter = {
		x: (start.x + end.x) / 2,
		y: (start.y + end.y) / 2,
	};
	const radiusMm = chordLengthMm / 2;
	const axis = {
		x: (end.x - start.x) / chordLengthMm,
		y: (end.y - start.y) / chordLengthMm,
	};
	let normal = { x: -axis.y, y: axis.x };
	if ((bulgeToward.x - bridgeCenter.x) * normal.x + (bulgeToward.y - bridgeCenter.y) * normal.y < 0) {
		normal = { x: -normal.x, y: -normal.y };
	}
	const maxStepRad = Math.min(Math.PI / 40, 2 * Math.acos(Math.max(-1, 1 - 0.0001 / Math.max(radiusMm, 0.0001))));
	const steps = Math.max(8, Math.ceil(Math.PI / maxStepRad));
	for (let step = 1; step <= steps; step += 1) {
		const angle = Math.PI - Math.PI * (step / steps);
		addPathPoint(points, {
			x: bridgeCenter.x + radiusMm * (Math.cos(angle) * axis.x + Math.sin(angle) * normal.x),
			y: bridgeCenter.y + radiusMm * (Math.cos(angle) * axis.y + Math.sin(angle) * normal.y),
		});
	}
}

function _appendFoldbackSemicircleBridge(
	points: Point[],
	center: Point,
	radiusMm: number,
	startAngleRad: number,
	endAngleRad: number,
	foldbackDepthMm: number,
	chordMm: number,
): void {
	const turnRadiusMm = Math.max(EPS, radiusMm - foldbackDepthMm);
	const bridgeMidAngle = clockwiseDeltaRad(startAngleRad, endAngleRad) <= counterClockwiseDeltaRad(startAngleRad, endAngleRad)
		? normalizeAngleRad(startAngleRad + clockwiseDeltaRad(startAngleRad, endAngleRad) / 2)
		: normalizeAngleRad(startAngleRad - counterClockwiseDeltaRad(startAngleRad, endAngleRad) / 2);
	const signedStartOffset = (() => {
		const offset = normalizeAngleRad(startAngleRad - bridgeMidAngle);
		return offset > Math.PI ? offset - Math.PI * 2 : offset;
	})();
	const turnHalfAngle = halfAngleForChord(chordMm, turnRadiusMm);
	const startTurnAngle = normalizeAngleRad(bridgeMidAngle + Math.sign(signedStartOffset || 1) * turnHalfAngle);
	const endTurnAngle = normalizeAngleRad(bridgeMidAngle - Math.sign(signedStartOffset || 1) * turnHalfAngle);
	const start = polarPoint(center, radiusMm, startAngleRad);
	const startTurn = polarPoint(center, turnRadiusMm, startTurnAngle);
	const endTurn = polarPoint(center, turnRadiusMm, endTurnAngle);
	const end = polarPoint(center, radiusMm, endAngleRad);
	addPathPoint(points, start);
	addPathPoint(points, startTurn);
	appendChordSemicircleBridge(points, startTurn, endTurn, center);
	addPathPoint(points, end);
}

function circularRadiusInsideShape(shape: HeatingAreaShape, center: Point, angleRad: number, insetMm: number): number {
	const rayEnd = {
		x: center.x + Math.cos(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
		y: center.y + Math.sin(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
	};
	let nearest = Number.POSITIVE_INFINITY;
	for (const ring of shape.rings) {
		for (let index = 1; index < ring.length; index += 1) {
			const start = ring[index - 1];
			const end = ring[index];
			const dx = rayEnd.x - center.x;
			const dy = rayEnd.y - center.y;
			const ex = end.x - start.x;
			const ey = end.y - start.y;
			const denominator = dx * ey - dy * ex;
			if (Math.abs(denominator) <= EPS) {
				continue;
			}
			const qx = start.x - center.x;
			const qy = start.y - center.y;
			const t = (qx * ey - qy * ex) / denominator;
			const u = (qx * dy - qy * dx) / denominator;
			if (t > EPS && u >= -EPS && u <= 1 + EPS) {
				nearest = Math.min(nearest, t * Math.hypot(dx, dy));
			}
		}
	}
	return Math.max(0, nearest - insetMm);
}

function circularOuterRadius(shape: HeatingAreaShape, center: Point, insetMm: number): number {
	let radius = Number.POSITIVE_INFINITY;
	const samples = 96;
	for (let index = 0; index < samples; index += 1) {
		radius = Math.min(radius, circularRadiusInsideShape(shape, center, (Math.PI * 2 * index) / samples, insetMm));
	}
	return Number.isFinite(radius) ? radius : 0;
}

function circularEntrySide(params: HeaterRouteParams, shape: HeatingAreaShape): Side {
	const startSide = nearestSide(shape.bounds, params.startPoint);
	const endSide = nearestSide(shape.bounds, params.endPoint);
	return startSide === endSide ? startSide : pairedPadEntrySide(params, shape.bounds);
}

function circularLocalFrame(center: Point, entrySide: Side, normal?: Point): {
	toLocal: (point: Point) => Point;
	fromLocal: (point: Point) => Point;
} {
	const toLocal = (point: Point): Point => {
		const dx = point.x - center.x;
		const dy = point.y - center.y;
		if (normal)
			return { x: dx * normal.y - dy * normal.x, y: dx * normal.x + dy * normal.y };
		switch (entrySide) {
			case 'top':
				return { x: -dx, y: -dy };
			case 'left':
				return { x: dy, y: -dx };
			case 'right':
				return { x: -dy, y: dx };
			case 'bottom':
			default:
				return { x: dx, y: dy };
		}
	};
	const fromLocal = (point: Point): Point => {
		if (normal)
			return { x: center.x + point.x * normal.y + point.y * normal.x, y: center.y - point.x * normal.x + point.y * normal.y };
		switch (entrySide) {
			case 'top':
				return { x: center.x - point.x, y: center.y - point.y };
			case 'left':
				return { x: center.x - point.y, y: center.y + point.x };
			case 'right':
				return { x: center.x + point.y, y: center.y - point.x };
			case 'bottom':
			default:
				return { x: center.x + point.x, y: center.y + point.y };
		}
	};
	return { toLocal, fromLocal };
}

function circularLocalEndpoint(sideSign: -1 | 1, vertical: 'top' | 'bottom', radiusMm: number, halfGapMm: number): Point {
	return circularLocalEndpointAtGap(sideSign, vertical, radiusMm, halfGapMm);
}

function circularLocalEndpointAtGap(sideSign: -1 | 1, vertical: 'top' | 'bottom', radiusMm: number, halfGapMm: number): Point {
	const safeHalfGapMm = Math.min(Math.max(0, halfGapMm), Math.max(0, radiusMm - EPS));
	const y = Math.sqrt(Math.max(0, radiusMm * radiusMm - safeHalfGapMm * safeHalfGapMm));
	return {
		x: sideSign * safeHalfGapMm,
		y: vertical === 'bottom' ? y : -y,
	};
}

function _circularLocalEndpointFromPad(
	pad: Point,
	sideSign: -1 | 1,
	vertical: 'top' | 'bottom',
	radiusMm: number,
): Point {
	const x = Math.min(Math.max(pad.x, -radiusMm + EPS), radiusMm - EPS);
	const y = Math.sqrt(Math.max(0, radiusMm * radiusMm - x * x));
	return {
		x,
		y: vertical === 'bottom' ? y : -y,
	};
}

function appendCircularSideArcWithGaps(
	points: Point[],
	radiusMm: number,
	sideSign: -1 | 1,
	fromVertical: 'top' | 'bottom',
	toVertical: 'top' | 'bottom',
	fromHalfGapMm: number,
	toHalfGapMm: number,
): void {
	const center = { x: 0, y: 0 };
	const start = circularLocalEndpointAtGap(sideSign, fromVertical, radiusMm, fromHalfGapMm);
	const end = circularLocalEndpointAtGap(sideSign, toVertical, radiusMm, toHalfGapMm);
	addPathPoint(points, start);
	const clockwise = (sideSign < 0 && fromVertical === 'bottom') || (sideSign > 0 && fromVertical === 'top');
	appendArcPoints(points, center, radiusMm, pointAngle(center, start), pointAngle(center, end), clockwise);
}

function appendCircularCenterTurn(
	points: Point[],
	sideSign: -1 | 1,
	vertical: 'top' | 'bottom',
	radiusMm: number,
): void {
	const start = { x: sideSign * radiusMm, y: 0 };
	const end = { x: -sideSign * radiusMm, y: 0 };
	const bulgeToward = { x: 0, y: vertical === 'top' ? radiusMm : -radiusMm };
	addPathPoint(points, start);
	appendChordSemicircleBridge(points, start, end, bulgeToward);
}

function buildCircularAreaPath(params: HeaterRouteParams, option: SpacingOption): CircularPath {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const inset = routingInset(params);
	const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
	let outerRadiusMm = circularOuterRadius(shape, center, inset);
	const pitchMm = option.pitchMm;
	const spacingMm = option.spacingMm;
	if (outerRadiusMm <= params.lineWidthMm || pitchMm <= params.lineWidthMm) {
		throw new Error('heater.error.noSpacingSolution');
	}
	let entryNormal: Point | undefined;
	if (params.customPadPositions && nearestSide(shape.bounds, params.startPoint) === nearestSide(shape.bounds, params.endPoint)) {
		const startDirection = normalizedVector(center, params.startPoint);
		const endDirection = normalizedVector(center, params.endPoint);
		if (startDirection && endDirection)
			entryNormal = normalizedVector({ x: 0, y: 0 }, { x: startDirection.x + endDirection.x, y: startDirection.y + endDirection.y });
	}
	const frame = circularLocalFrame(center, circularEntrySide(params, shape), entryNormal);
	const localStart = frame.toLocal(params.startPoint);
	const localEnd = frame.toLocal(params.endPoint);
	if (params.customPadPositions && Math.abs(localStart.x) + Math.abs(localEnd.x) < EPS)
		throw new Error('heater.error.noSpacingSolution');
	if (params.customPadPositions) {
		// Existing pads can lie inside the old outer radius. Keep the circular
		// body behind both pads so an inward lead cannot cross intervening rings.
		for (const pad of [params.startPad, params.endPad]) {
			if (pad)
				outerRadiusMm = Math.min(outerRadiusMm, distance(center, pad.point) - padOuterRadius(pad) - params.minSpacingMm - params.lineWidthMm / 2);
		}
	}

	const centerlineGapMm = Math.max(pitchMm, params.lineWidthMm);
	const localBoxes = (params.ntcKeepouts ?? []).map((ntc) => {
		const expansion = ntc.clearanceMm + params.minSpacingMm + params.lineWidthMm / 2 + 0.05;
		const corners = [-1, 1].flatMap(x => [-1, 1].map(y => frame.toLocal({
			x: ntc.center.x + x * (ntc.widthMm / 2 + expansion),
			y: ntc.center.y + y * (ntc.heightMm / 2 + expansion),
		})));
		const box = { left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)), top: Math.min(...corners.map(p => p.y)), bottom: Math.max(...corners.map(p => p.y)) };
		return box;
	});
	// Automatic terminals may end up inside the circular body after a board
	// resize or a width solve. Reserve their entry corridors locally; otherwise
	// the outward terminal lead cuts across the intermediate rings.
	const automaticLeadBoxes = params.customPadPositions
		? []
		: [params.startPad, params.endPad].flatMap((pad) => {
				if (!pad)
					return [];
				const point = frame.toLocal(pad.point);
				const clearance = padOuterRadius(pad) + Math.max(params.minSpacingMm, spacingMm) + params.lineWidthMm / 2 + 0.05;
				if (point.y <= 0 || distance(center, pad.point) - clearance > outerRadiusMm)
					return [];
				return [{ left: point.x - clearance, right: point.x + clearance, top: point.y - clearance, bottom: outerRadiusMm + clearance }];
			});
	const routingBoxes = [...localBoxes, ...automaticLeadBoxes];
	let centerTurnRadiusMm = centerlineGapMm / 2;
	// Only reservations intersecting the center turn enlarge the inner radius.
	for (const box of localBoxes) {
		const nearestRadius = Math.hypot(Math.max(box.left, 0, -box.right), Math.max(box.top, 0, -box.bottom));
		if (nearestRadius <= centerTurnRadiusMm) {
			centerTurnRadiusMm = Math.max(centerTurnRadiusMm, Math.hypot(Math.max(Math.abs(box.left), Math.abs(box.right)), Math.max(Math.abs(box.top), Math.abs(box.bottom))));
		}
	}
	const innerBodyRadiusMm = centerTurnRadiusMm;
	const sideRingCount = Math.floor((outerRadiusMm - innerBodyRadiusMm) / pitchMm);
	const radiusCount = sideRingCount;
	if (radiusCount < 2) {
		throw new Error('heater.error.noSpacingSolution');
	}

	const radii = Array.from(
		{ length: radiusCount },
		(_, index) => localBoxes.length ? outerRadiusMm - pitchMm * index : innerBodyRadiusMm + pitchMm * (radiusCount - index),
	);
	const ringGap = (index: number, end: 'top' | 'bottom'): number => {
		// Preserve the original circular geometry when no reservation is enabled.
		if (!routingBoxes.length)
			return centerlineGapMm / 2;
		const pair = end === 'top' ? index - index % 2 : index % 2 ? index : index - 1;
		if (pair < 0)
			return centerlineGapMm / 2;
		if (pair + 1 >= radii.length)
			return centerTurnRadiusMm;
		const inner = radii[pair + 1];
		const outer = radii[pair];
		let angle = Math.asin(Math.min(1, centerlineGapMm / 2 / inner));
		for (const box of routingBoxes) {
			const near = Math.max(0, end === 'top' ? -box.bottom : box.top);
			const far = end === 'top' ? -box.top : box.bottom;
			const maxX = Math.max(Math.abs(box.left), Math.abs(box.right));
			const minX = Math.max(0, box.left, -box.right);
			if (far <= 0 || Math.hypot(minX, near) > outer || Math.hypot(maxX, far) < inner)
				continue;
			// Maximum angle occupied by the box within this pair's annulus.
			const radius = Math.min(outer, Math.max(inner, Math.hypot(maxX, near)));
			const x = Math.min(maxX, Math.sqrt(Math.max(0, radius * radius - near * near)));
			angle = Math.max(angle, Math.asin(Math.min(1, x / radius)));
		}
		// Both endpoints of a foldback share an angle. Its radial connector
		// cannot cut inside another ring or reduce its centerline spacing.
		return radii[index] * Math.sin(angle);
	};
	const innerSideRadius = radii[radii.length - 1];
	if (innerSideRadius - centerTurnRadiusMm < pitchMm - EPS) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const startSide: -1 | 1 = localStart.x <= localEnd.x ? -1 : 1;
	const outerStartHalfGapMm = Math.min(Math.abs(localStart.x), Math.max(0, radii[0] - EPS));
	const outerEndHalfGapMm = Math.min(Math.abs(localEnd.x), Math.max(0, radii[0] - EPS));
	const localPoints: Point[] = [];
	let side: -1 | 1 = startSide;
	let vertical: 'top' | 'bottom' = 'bottom';

	addPathPoint(localPoints, localStart);
	addPathPoint(localPoints, circularLocalEndpointAtGap(side, 'bottom', radii[0], outerStartHalfGapMm));
	appendCircularSideArcWithGaps(localPoints, radii[0], side, 'bottom', 'top', outerStartHalfGapMm, ringGap(0, 'top'));
	vertical = 'top';
	if (radii.length > 1) {
		addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[1], ringGap(1, vertical)));
	}
	for (let index = 1; index < radii.length; index += 1) {
		const radiusMm = radii[index];
		const nextVertical: 'top' | 'bottom' = vertical === 'bottom' ? 'top' : 'bottom';
		appendCircularSideArcWithGaps(localPoints, radiusMm, side, vertical, nextVertical, ringGap(index, vertical), ringGap(index, nextVertical));
		vertical = nextVertical;
		if (index < radii.length - 1) {
			addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[index + 1], ringGap(index + 1, vertical)));
		}
	}
	side = -side as -1 | 1;
	appendCircularCenterTurn(localPoints, -side as -1 | 1, vertical, centerTurnRadiusMm);
	addPathPoint(localPoints, circularLocalEndpoint(side, vertical, innerSideRadius, ringGap(radii.length - 1, vertical)));
	for (let index = radii.length - 1; index >= 1; index -= 1) {
		const radiusMm = radii[index];
		const nextVertical: 'top' | 'bottom' = vertical === 'bottom' ? 'top' : 'bottom';
		appendCircularSideArcWithGaps(localPoints, radiusMm, side, vertical, nextVertical, ringGap(index, vertical), ringGap(index, nextVertical));
		vertical = nextVertical;
		if (index > 1) {
			addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[index - 1], ringGap(index - 1, vertical)));
		}
	}
	addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[0], ringGap(0, vertical)));
	appendCircularSideArcWithGaps(localPoints, radii[0], side, vertical, 'bottom', ringGap(0, vertical), outerEndHalfGapMm);
	addPathPoint(localPoints, localEnd);

	const points = localPoints.map(point => frame.fromLocal(point));
	if (!segmentInsideShape(shape, points[0], points[1])
		|| !segmentInsideShape(shape, points[points.length - 2], points[points.length - 1])) {
		throw new Error('heater.error.noSpacingSolution');
	}

	if (points.length < 4) {
		throw new Error('heater.error.noSpacingSolution');
	}

	return {
		points,
		rowCount: radii.length,
		pitchMm,
		spacingMm,
		gapAngleRad: 2 * halfAngleForChord(centerlineGapMm, outerRadiusMm),
		outerRadiusMm,
		innerRadiusMm: centerTurnRadiusMm,
	};
}

function buildMetrics(
	params: HeaterRouteParams,
	shape: HeatingAreaShape,
	path: ScanPath,
	option: SpacingOption,
	topLayerSegments: Segment[],
	heaterSegments: Segment[],
	leadSegmentsForMetrics: Segment[],
): RouteMetrics {
	const singleLayerHeaterLengthMm = heaterSegments.reduce((sum, segment) => sum + segmentLength(segment), 0);
	const singleLayerLeadLengthMm = leadSegmentsForMetrics.reduce((sum, segment) => sum + segmentLength(segment), 0);
	const singleLayerLengthMm = singleLayerHeaterLengthMm + singleLayerLeadLengthMm;
	const totalLengthMm = singleLayerLengthMm * (params.doubleLayer ? 2 : 1);
	const areaMm2 = Math.max(heatingAreaMm2(shape), EPS);
	const targetResistanceOhm = targetSingleLayerResistance(params);
	const sopRatio = lineLengthRatio(targetResistanceOhm, params.materialThicknessMm, params.materialResistivity);
	const theoreticalLengthMm = targetLineLength(sopRatio, params.lineWidthMm, params.groupCount);
	const actualLineWidthMm = params.lineWidthMm;
	const longestSegmentMm = topLayerSegments.reduce((longest, segment) => Math.max(longest, segmentLength(segment)), 0);
	const fillRate = Math.min(1, (singleLayerHeaterLengthMm * actualLineWidthMm) / areaMm2);
	return {
		areaWidthMm: shape.bounds.width,
		areaHeightMm: shape.bounds.height,
		usableWidthMm: effectiveBounds(params).width,
		usableHeightMm: effectiveBounds(params).height,
		heatingAreaMm2: areaMm2,
		rowCount: path.rowCount,
		orientation: option.orientation,
		pitchMm: path.pitchMm,
		spacingMm: path.spacingMm,
		centerLineSpacingMm: path.pitchMm,
		wireSpacingMm: path.spacingMm,
		safeMarginMm: recommendedMarginMm(params),
		targetResistanceOhm,
		sopRatio,
		theoreticalLengthMm,
		actualLineWidthMm,
		longestSegmentMm,
		singleLayerHeaterLengthMm,
		singleLayerLeadLengthMm,
		singleLayerLengthMm,
		totalLengthMm,
		fillRate,
		targetLengthMm: theoreticalLengthMm,
	};
}

function buildRouteForPlan(params: HeaterRouteParams, option: SpacingOption): HeaterRouteResult {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const path = buildScanPath(params, option.orientation, option.count, option.pitchMm);
	if (path.spacingMm + EPS < minimumWireSpacingMm(params)) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const heaterTop = pointsToSegments(path.points, 'top', 'heater');
	const topLayerSegments = heaterTop;
	const bottomLayerSegments: Segment[] = [];
	const segments = [...topLayerSegments, ...bottomLayerSegments];
	const metrics = buildMetrics(params, shape, path, option, topLayerSegments, heaterTop, []);
	const estimated = estimatePowerForWidth(params, metrics.singleLayerLengthMm, metrics.actualLineWidthMm);
	const spacingOption: SpacingOption = {
		...option,
		pitchMm: path.pitchMm,
		spacingMm: path.spacingMm,
		estimatedLengthMm: metrics.singleLayerLengthMm,
		estimatedResistanceOhm: estimated.resistance,
		estimatedPowerW: estimated.power,
		powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
		leadLengthMm: 0,
		valid: path.spacingMm > EPS,
	};

	const route: HeaterRouteResult = {
		segments,
		topLayerSegments,
		bottomLayerSegments,
		metrics,
		spacingOption,
		warnings: params.cornerStyle === 'arc' ? ['heater.warning.arcApproximation'] : [],
	};
	assertSerpentinePadClearance(params, route);
	if (params.useNtcKeepouts) {
		assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
		assertNtcClearance(params, route);
	}
	return route;
}

function buildCircularAreaRoute(params: HeaterRouteParams, option: SpacingOption): HeaterRouteResult {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const path = buildCircularAreaPath(params, option);
	if (path.spacingMm + EPS < minimumWireSpacingMm(params)) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const heaterTop = pointsToSegments(path.points, 'top', 'heater').map(segment => ({
		...segment,
		allowArcInPolyline: true,
	}));
	const topLayerSegments = heaterTop;
	const bottomLayerSegments: Segment[] = [];
	const segments = [...topLayerSegments, ...bottomLayerSegments];
	const metrics = buildMetrics(params, shape, path, option, topLayerSegments, heaterTop, []);
	const estimated = estimatePowerForWidth(params, metrics.singleLayerLengthMm, metrics.actualLineWidthMm);
	const spacingOption: SpacingOption = {
		...option,
		count: path.rowCount,
		pitchMm: path.pitchMm,
		spacingMm: path.spacingMm,
		estimatedLengthMm: metrics.singleLayerLengthMm,
		estimatedResistanceOhm: estimated.resistance,
		estimatedPowerW: estimated.power,
		powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
		leadLengthMm: 0,
		valid: path.spacingMm > EPS,
	};

	return {
		segments,
		topLayerSegments,
		bottomLayerSegments,
		metrics,
		spacingOption,
		warnings: ['heater.warning.arcApproximation'],
	};
}

function gridExpansionDirectionForPad(shape: HeatingAreaShape, point: Point): Point {
	const side = nearestSide(shape.bounds, point);
	if (side === 'left') {
		return { x: 1, y: 0 };
	}
	if (side === 'right') {
		return { x: -1, y: 0 };
	}
	if (side === 'top') {
		return { x: 0, y: 1 };
	}
	return { x: 0, y: -1 };
}

function gridExpansionPadDiameter(pad: PadAnchor | undefined): number {
	return Number.isFinite(pad?.diameterMm) && pad?.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: DEFAULT_PAD_DIAMETER_MM;
}

function gridExpansionRoutingPadDiameter(): number {
	return 2;
}

function gridExpansionPadOuterRadius(pad: PadAnchor | undefined): number {
	if (pad?.isExisting) {
		return (pad.keepoutDiameterMm ?? gridExpansionPadDiameter(pad)) / 2;
	}
	const diameterMm = gridExpansionPadDiameter(pad);
	const ringLineWidthMm = diameterMm < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
	return Math.max(gridExpansionRoutingPadDiameter() / 2, diameterMm / 2 + ringLineWidthMm);
}

function gridExpansionPadKeepoutRadius(pad: PadAnchor | undefined, params: HeaterRouteParams): number {
	const padRadiusMm = gridExpansionPadOuterRadius(pad);
	return padRadiusMm + params.lineWidthMm / 2 + Math.max(params.minSpacingMm, 0.2);
}

function gridExpansionPadContactOffset(pad: PadAnchor | undefined, params: HeaterRouteParams): number {
	return Math.max(0, gridExpansionPadDiameter(pad) / 2 - params.lineWidthMm / 2);
}

function gridExpansionPadSizeMm(_params: HeaterRouteParams): number {
	return Math.max(
		gridExpansionRoutingPadDiameter(),
		gridExpansionRoutingPadDiameter(),
	);
}

function edgeBalancedGridExpansionLayout(
	bounds: Bounds,
	lineWidthMm: number,
	spacingMm: number,
	minEdgeClearanceMm: number,
	lockSpacing: boolean,
): GridExpansionLayout | undefined {
	// Release-critical invariant: gridExpansion keeps one internal copper spacing
	// and one equal copper clearance on all four board edges. Do not alter this
	// layout without explicit user notice and measured four-edge verification.
	const desiredPitchMm = lineWidthMm + spacingMm;
	const minPitchMm = Math.max(0.2, desiredPitchMm * 0.5);
	const maxCols = Math.max(2, Math.floor((bounds.width - lineWidthMm - minEdgeClearanceMm * 2) / minPitchMm) + 1);
	const maxRows = Math.max(2, Math.floor((bounds.height - lineWidthMm - minEdgeClearanceMm * 2) / minPitchMm) + 1);
	let best: (GridExpansionLayout & { score: number }) | undefined;
	const addCandidate = (cols: number, rows: number, pitchMm: number): void => {
		if (!Number.isFinite(pitchMm) || pitchMm < 0.2) {
			return;
		}
		const candidateLineWidthMm = lockSpacing ? pitchMm - spacingMm : lineWidthMm;
		const candidateSpacingMm = lockSpacing ? spacingMm : pitchMm - lineWidthMm;
		if (candidateLineWidthMm < 0.25 || candidateSpacingMm < 0.25) {
			return;
		}
		const edgeX = (bounds.width - (cols - 1) * pitchMm - candidateLineWidthMm) / 2;
		const edgeY = (bounds.height - (rows - 1) * pitchMm - candidateLineWidthMm) / 2;
		if (edgeX + EPS < minEdgeClearanceMm || edgeY + EPS < minEdgeClearanceMm || Math.abs(edgeX - edgeY) > 0.001) {
			return;
		}
		const score = Math.abs(pitchMm - desiredPitchMm) / Math.max(desiredPitchMm, EPS)
			+ Math.abs(candidateLineWidthMm - lineWidthMm) / Math.max(lineWidthMm, EPS) * 0.25
			- (cols * rows) * 0.000001;
		const candidateHasEvenRows = rows % 2 === 0;
		const bestHasEvenRows = best ? best.rows % 2 === 0 : false;
		// A dual-band path mirrors exactly only with an even row count. Prefer a
		// valid even-row candidate while retaining the same uniform pitch and
		// four-edge clearance constraints.
		if (!best || (candidateHasEvenRows && !bestHasEvenRows) || (candidateHasEvenRows === bestHasEvenRows && score < best.score)) {
			best = {
				cols,
				rows,
				pitchMm,
				lineWidthMm: candidateLineWidthMm,
				spacingMm: candidateSpacingMm,
				edgeClearanceMm: (edgeX + edgeY) / 2,
				offsetX: bounds.left + edgeX + candidateLineWidthMm / 2,
				offsetY: bounds.top + edgeY + candidateLineWidthMm / 2,
				score,
			};
		}
	};

	if (Math.abs(bounds.width - bounds.height) <= 0.001) {
		const maxCount = Math.max(2, Math.min(maxCols, maxRows));
		// A square board can keep the same pitch with any equal row/column count.
		// Test all counts so an over-dense maximum candidate does not incorrectly
		// mark an otherwise valid layout as unavailable.
		for (let count = 2; count <= maxCount; count += 1) {
			addCandidate(count, count, desiredPitchMm);
		}
	}
	for (let cols = 2; cols <= maxCols; cols += 1) {
		for (let rows = 2; rows <= maxRows; rows += 1) {
			const countDelta = cols - rows;
			if (countDelta === 0) {
				continue;
			}
			addCandidate(cols, rows, (bounds.width - bounds.height) / countDelta);
		}
	}
	return best;
}

function gridExpansionSizing(params: HeaterRouteParams, fixedSpacingMm?: number): GridExpansionSizing {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const marginMm = Math.max(0, params.marginMm);
	const usableWidthMm = shape.bounds.width - 2 * marginMm;
	const usableHeightMm = shape.bounds.height - 2 * marginMm;
	const padSizeMm = gridExpansionPadSizeMm(params);
	const usableAreaMm2 = Math.max(0, usableWidthMm * usableHeightMm - 2 * padSizeMm * padSizeMm);
	const targetResistanceOhm = targetSingleLayerResistance(params);
	const thicknessMm = params.materialThicknessMm;
	const groupCount = Math.max(1, params.groupCount);
	if (
		usableAreaMm2 <= EPS
		|| targetResistanceOhm <= EPS
		|| thicknessMm <= EPS
		|| params.materialResistivity <= EPS
	) {
		throw new Error('heater.error.noSpacingSolution');
	}

	const k = (usableAreaMm2 * params.materialResistivity)
		/ (1000 * targetResistanceOhm * thicknessMm * groupCount);
	let traceWidthMm: number;
	let spacingMm: number;
	const resolvedFixedSpacingMm = fixedSpacingMm
		?? ((params.lineWidthMode ?? 'auto') === 'fixed' && params.spacingMode !== 'manual'
			? undefined
			: params.manualSpacingMm);
	if (resolvedFixedSpacingMm !== undefined && resolvedFixedSpacingMm > EPS) {
		spacingMm = resolvedFixedSpacingMm;
		const discriminant = spacingMm * spacingMm + 4 * k;
		if (discriminant < 0) {
			throw new Error('heater.error.noSpacingSolution');
		}
		traceWidthMm = (-spacingMm + Math.sqrt(discriminant)) / 2;
	}
	else {
		traceWidthMm = selectedLineWidthMm(params);
		spacingMm = k / Math.max(traceWidthMm, EPS) - traceWidthMm;
	}

	let pitchMm = traceWidthMm + spacingMm;
	const balancedLayout = edgeBalancedGridExpansionLayout(
		shape.bounds,
		traceWidthMm,
		spacingMm,
		marginMm,
		resolvedFixedSpacingMm !== undefined && resolvedFixedSpacingMm > EPS,
	);
	if (!balancedLayout) {
		throw new Error('heater.error.noSpacingSolution');
	}
	traceWidthMm = balancedLayout.lineWidthMm;
	spacingMm = balancedLayout.spacingMm;
	pitchMm = balancedLayout.pitchMm;
	const theoreticalLengthMm = usableAreaMm2 / Math.max(pitchMm, EPS);
	if (
		traceWidthMm < 0.25
		|| spacingMm < 0.25
		|| theoreticalLengthMm > 50000
		|| pitchMm < 0.2
		|| !Number.isFinite(traceWidthMm)
		|| !Number.isFinite(spacingMm)
		|| !Number.isFinite(theoreticalLengthMm)
	) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return {
		traceWidthMm,
		spacingMm,
		pitchMm,
		theoreticalLengthMm,
		edgeClearanceMm: balancedLayout.edgeClearanceMm,
	};
}

function gridCellKey(cell: GridCell): string {
	return `${cell.c},${cell.r}`;
}

function gridLogNumber(value: number): number {
	return Number.isFinite(value) ? Number(value.toFixed(4)) : value;
}

function sameGridCell(a: GridCell, b: GridCell): boolean {
	return a.c === b.c && a.r === b.r;
}

function adjacentGridCells(a: GridCell, b: GridCell): boolean {
	return Math.abs(a.c - b.c) + Math.abs(a.r - b.r) === 1;
}

function findGridConnector(
	start: GridCell,
	end: GridCell,
	blocked: boolean[][],
	occupied: Set<string>,
	allowOccupiedEnd = true,
): GridCell[] | undefined {
	if (sameGridCell(start, end)) {
		return [start];
	}
	const rows = blocked.length;
	const cols = blocked[0]?.length ?? 0;
	const dirs: GridCell[] = [
		{ c: 0, r: 1 },
		{ c: 0, r: -1 },
		{ c: 1, r: 0 },
		{ c: -1, r: 0 },
	];
	const queue: GridCell[][] = [[start]];
	const visited = new Set([gridCellKey(start)]);
	const endKey = gridCellKey(end);
	for (let index = 0; index < queue.length; index += 1) {
		const currentPath = queue[index];
		const current = currentPath[currentPath.length - 1];
		if (sameGridCell(current, end)) {
			return currentPath;
		}
		for (const dir of dirs) {
			const next = { c: current.c + dir.c, r: current.r + dir.r };
			if (next.c < 0 || next.c >= cols || next.r < 0 || next.r >= rows || blocked[next.r][next.c]) {
				continue;
			}
			const nextKey = gridCellKey(next);
			if (visited.has(nextKey)) {
				continue;
			}
			if (occupied.has(nextKey) && (!allowOccupiedEnd || nextKey !== endKey)) {
				continue;
			}
			visited.add(nextKey);
			queue.push([...currentPath, next]);
		}
	}
	return undefined;
}

function appendGridCells(path: GridCell[], cells: GridCell[], occupied: Set<string>): void {
	for (const cell of cells) {
		const last = path[path.length - 1];
		if (last && sameGridCell(last, cell)) {
			continue;
		}
		path.push(cell);
		occupied.add(gridCellKey(cell));
	}
}

function _columnRuns(c: number, rows: number, blocked: boolean[][]): GridCell[][] {
	const runs: GridCell[][] = [];
	let current: GridCell[] = [];
	for (let r = 0; r < rows; r += 1) {
		if (blocked[r][c]) {
			if (current.length > 0) {
				runs.push(current);
				current = [];
			}
			continue;
		}
		current.push({ c, r });
	}
	if (current.length > 0) {
		runs.push(current);
	}
	return runs;
}

function buildBandComb(
	columns: number[],
	rowStart: number,
	rowEnd: number,
	blocked: boolean[][],
	startDownward: boolean,
): GridCell[] | undefined {
	const path: GridCell[] = [];
	const occupied = new Set<string>();
	const minRow = Math.min(rowStart, rowEnd);
	const maxRow = Math.max(rowStart, rowEnd);
	let downward = startDownward;
	for (const c of columns) {
		const column = Array.from({ length: maxRow - minRow + 1 }, (_, index) => ({
			c,
			r: downward ? minRow + index : maxRow - index,
		})).filter(cell => !blocked[cell.r][cell.c]);
		if (column.length === 0) {
			downward = !downward;
			continue;
		}
		const current = path[path.length - 1];
		if (current && !adjacentGridCells(current, column[0])) {
			const connector = findGridConnector(current, column[0], blocked, occupied);
			if (!connector) {
				return undefined;
			}
			appendGridCells(path, connector.slice(1), occupied);
		}
		appendGridCells(path, column, occupied);
		downward = !downward;
	}
	return path.length > 1 ? path : undefined;
}

function gridCellDistanceSq(a: GridCell, b: GridCell): number {
	const dc = a.c - b.c;
	const dr = a.r - b.r;
	return dc * dc + dr * dr;
}

function orientGridPathStart(path: GridCell[], anchor: GridCell): GridCell[] {
	const firstDistance = gridCellDistanceSq(path[0], anchor);
	const lastDistance = gridCellDistanceSq(path[path.length - 1], anchor);
	return lastDistance < firstDistance ? [...path].reverse() : path;
}

function buildAnchoredBandComb(
	columns: number[],
	rowStart: number,
	rowEnd: number,
	blocked: boolean[][],
	anchor: GridCell,
	exitAnchor: GridCell,
): GridCell[] | undefined {
	const candidates = [true, false]
		.map(startDownward => buildBandComb(columns, rowStart, rowEnd, blocked, startDownward))
		.filter((path): path is GridCell[] => Boolean(path))
		.map(path => orientGridPathStart(path, anchor));
	if (candidates.length === 0) {
		return undefined;
	}
	candidates.sort((a, b) => {
		const startScore = gridCellDistanceSq(a[0], anchor) - gridCellDistanceSq(b[0], anchor);
		if (startScore !== 0) {
			return startScore;
		}
		return gridCellDistanceSq(a[a.length - 1], exitAnchor) - gridCellDistanceSq(b[b.length - 1], exitAnchor);
	});
	return candidates[0];
}

function buildInflatedGridPathInRows(
	blocked: boolean[][],
	start: GridCell,
	end: GridCell,
	rowMin: number,
	rowMax: number,
): GridCell[] | undefined {
	const rows = blocked.length;
	const cols = blocked[0]?.length ?? 0;
	const minRow = Math.max(0, Math.min(rowMin, rowMax));
	const maxRow = Math.min(rows - 1, Math.max(rowMin, rowMax));
	if (start.r < minRow || start.r > maxRow || end.r < minRow || end.r > maxRow) {
		return undefined;
	}
	const isAvailable = (cell: GridCell): boolean =>
		cell.c >= 0 && cell.c < cols && cell.r >= minRow && cell.r <= maxRow && !blocked[cell.r][cell.c];
	const dirs: GridCell[] = [
		{ c: 0, r: 1 },
		{ c: 0, r: -1 },
		{ c: 1, r: 0 },
		{ c: -1, r: 0 },
	];
	const queue: GridCell[][] = [[start]];
	const visited = new Set([gridCellKey(start)]);
	let path: GridCell[] | undefined;
	for (let index = 0; index < queue.length; index += 1) {
		const currentPath = queue[index];
		const current = currentPath[currentPath.length - 1];
		if (sameGridCell(current, end)) {
			path = currentPath;
			break;
		}
		for (const dir of dirs) {
			const next = { c: current.c + dir.c, r: current.r + dir.r };
			if (!isAvailable(next)) {
				continue;
			}
			const key = gridCellKey(next);
			if (visited.has(key)) {
				continue;
			}
			visited.add(key);
			queue.push([...currentPath, next]);
		}
	}
	if (!path) {
		return undefined;
	}
	const occupied = blocked.map(row => [...row]);
	for (const cell of path) {
		occupied[cell.r][cell.c] = true;
	}
	let changed = true;
	for (let loop = 0; changed && loop < 5000; loop += 1) {
		changed = false;
		for (let index = 0; index < path.length - 1; index += 1) {
			const a = path[index];
			const b = path[index + 1];
			if (a.r === b.r) {
				for (const dr of [-1, 1]) {
					const na = { c: a.c, r: a.r + dr };
					const nb = { c: b.c, r: b.r + dr };
					if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
						path.splice(index + 1, 0, na, nb);
						occupied[na.r][na.c] = true;
						occupied[nb.r][nb.c] = true;
						changed = true;
						break;
					}
				}
			}
			if (changed) {
				break;
			}
		}
		if (changed) {
			continue;
		}
		for (let index = 0; index < path.length - 1; index += 1) {
			const a = path[index];
			const b = path[index + 1];
			if (a.c === b.c) {
				for (const dc of [-1, 1]) {
					const na = { c: a.c + dc, r: a.r };
					const nb = { c: b.c + dc, r: b.r };
					if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
						path.splice(index + 1, 0, na, nb);
						occupied[na.r][na.c] = true;
						occupied[nb.r][nb.c] = true;
						changed = true;
						break;
					}
				}
			}
			if (changed) {
				break;
			}
		}
	}
	return path;
}

function buildInflatedGridPathInCols(
	blocked: boolean[][],
	start: GridCell,
	end: GridCell,
	colMin: number,
	colMax: number,
): GridCell[] | undefined {
	const rows = blocked.length;
	const cols = blocked[0]?.length ?? 0;
	const minCol = Math.max(0, Math.min(colMin, colMax));
	const maxCol = Math.min(cols - 1, Math.max(colMin, colMax));
	if (start.c < minCol || start.c > maxCol || end.c < minCol || end.c > maxCol) {
		return undefined;
	}
	const isAvailable = (cell: GridCell): boolean =>
		cell.c >= minCol && cell.c <= maxCol && cell.r >= 0 && cell.r < rows && !blocked[cell.r][cell.c];
	const dirs: GridCell[] = [
		{ c: 0, r: 1 },
		{ c: 0, r: -1 },
		{ c: 1, r: 0 },
		{ c: -1, r: 0 },
	];
	const queue: GridCell[][] = [[start]];
	const visited = new Set([gridCellKey(start)]);
	let path: GridCell[] | undefined;
	for (let index = 0; index < queue.length; index += 1) {
		const currentPath = queue[index];
		const current = currentPath[currentPath.length - 1];
		if (sameGridCell(current, end)) {
			path = currentPath;
			break;
		}
		for (const dir of dirs) {
			const next = { c: current.c + dir.c, r: current.r + dir.r };
			if (!isAvailable(next)) {
				continue;
			}
			const key = gridCellKey(next);
			if (visited.has(key)) {
				continue;
			}
			visited.add(key);
			queue.push([...currentPath, next]);
		}
	}
	if (!path) {
		return undefined;
	}
	const occupied = blocked.map(row => [...row]);
	for (const cell of path) {
		occupied[cell.r][cell.c] = true;
	}
	let changed = true;
	for (let loop = 0; changed && loop < 5000; loop += 1) {
		changed = false;
		for (let index = 0; index < path.length - 1; index += 1) {
			const a = path[index];
			const b = path[index + 1];
			if (a.r === b.r) {
				for (const dr of [-1, 1]) {
					const na = { c: a.c, r: a.r + dr };
					const nb = { c: b.c, r: b.r + dr };
					if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
						path.splice(index + 1, 0, na, nb);
						occupied[na.r][na.c] = true;
						occupied[nb.r][nb.c] = true;
						changed = true;
						break;
					}
				}
			}
			if (changed) {
				break;
			}
		}
		if (changed) {
			continue;
		}
		for (let index = 0; index < path.length - 1; index += 1) {
			const a = path[index];
			const b = path[index + 1];
			if (a.c === b.c) {
				for (const dc of [-1, 1]) {
					const na = { c: a.c + dc, r: a.r };
					const nb = { c: b.c + dc, r: b.r };
					if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
						path.splice(index + 1, 0, na, nb);
						occupied[na.r][na.c] = true;
						occupied[nb.r][nb.c] = true;
						changed = true;
						break;
					}
				}
			}
			if (changed) {
				break;
			}
		}
	}
	return path;
}

function buildDualBandCombGridPath(
	blocked: boolean[][],
	start: GridCell,
	end: GridCell,
): GridCell[] | undefined {
	const rows = blocked.length;
	const cols = blocked[0]?.length ?? 0;
	if (cols < 6 || rows < 6) {
		return undefined;
	}
	const horizontalPadPair = Math.abs(start.c - end.c) >= Math.abs(start.r - end.r);
	if (horizontalPadPair) {
		const split = Math.max(1, Math.min(cols - 2, Math.floor((cols - 2) / 2)));
		const leftEnd = split;
		const rightStart = split + 1;
		const bridgeRow = (start.r + end.r) / 2 < rows / 2 ? rows - 1 : 0;
		const startIsLeft = start.c <= end.c;
		const leftStart = startIsLeft ? start : end;
		const rightEnd = startIsLeft ? end : start;
		const leftBridge = { c: leftEnd, r: bridgeRow };
		const rightBridge = { c: rightStart, r: bridgeRow };
		const leftPath = buildInflatedGridPathInCols(blocked, leftStart, leftBridge, 0, leftEnd);
		const rightPath = buildInflatedGridPathInCols(blocked, rightBridge, rightEnd, rightStart, cols - 1);
		if (leftPath && rightPath) {
			const combined = [
				...leftPath,
				...rightPath,
			].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
			return startIsLeft ? combined : [...combined].reverse();
		}
	}
	const bandRows = Math.max(1, Math.floor(rows / 2));
	const upperStartRow = 0;
	const upperEnd = upperStartRow + bandRows - 1;
	const lowerStart = upperEnd + 1;
	// Keep every grid row in a band. For an odd row count, the lower band
	// receives the extra row instead of leaving the board-side row unused.
	const lowerEndRow = rows - 1;
	const bandsAreMirrored = upperEnd - upperStartRow === lowerEndRow - lowerStart;
	const padsOnLeft = (start.c + end.c) / 2 < cols / 2;
	const bridgeColumn = padsOnLeft ? cols - 1 : 0;
	const startIsUpper = start.r <= end.r;
	const upperStart = startIsUpper ? start : end;
	const lowerEnd = startIsUpper ? end : start;
	const upperBridge = { c: bridgeColumn, r: upperEnd };
	const lowerBridge = { c: bridgeColumn, r: lowerStart };
	const upperPathStart = upperStart.r >= upperStartRow && upperStart.r <= upperEnd
		? upperStart
		: { c: Math.max(0, Math.min(cols - 1, upperStart.c)), r: Math.max(upperStartRow, Math.min(upperEnd, upperStart.r)) };
	const upperPath = buildInflatedGridPathInRows(blocked, upperPathStart, upperBridge, upperStartRow, upperEnd);
	if (upperPath && bandsAreMirrored) {
		const mirrorRowSum = upperStartRow + lowerEndRow;
		const mirroredLowerPath = [...upperPath]
			.reverse()
			.map(cell => ({ c: cell.c, r: mirrorRowSum - cell.r }))
			.filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
		const mirroredLowerPathValid = mirroredLowerPath.length > 1
			&& mirroredLowerPath.every(cell => cell.c >= 0 && cell.c < cols && cell.r >= lowerStart && cell.r <= lowerEndRow && !blocked[cell.r][cell.c]);
		if (mirroredLowerPathValid) {
			const mirrorStartOccupied = new Set([
				...upperPath.map(gridCellKey),
				...mirroredLowerPath.map(gridCellKey),
			]);
			mirrorStartOccupied.delete(gridCellKey(upperPath[0]));
			const mirrorStartConnector = sameGridCell(upperStart, upperPath[0])
				? [upperStart]
				: findGridConnector(upperStart, upperPath[0], blocked, mirrorStartOccupied);
			if (!mirrorStartConnector) {
				return undefined;
			}
			const mirrorBridgeOccupied = new Set([
				...upperPath.map(gridCellKey),
				...mirroredLowerPath.map(gridCellKey),
				...mirrorStartConnector.map(gridCellKey),
			]);
			mirrorBridgeOccupied.delete(gridCellKey(upperPath[upperPath.length - 1]));
			mirrorBridgeOccupied.delete(gridCellKey(mirroredLowerPath[0]));
			const mirrorBridge = findGridConnector(upperPath[upperPath.length - 1], mirroredLowerPath[0], blocked, mirrorBridgeOccupied);
			if (mirrorBridge) {
				const mirrorEndOccupied = new Set([
					...mirrorStartConnector.map(gridCellKey),
					...upperPath.map(gridCellKey),
					...mirroredLowerPath.map(gridCellKey),
					...mirrorBridge.map(gridCellKey),
				]);
				mirrorEndOccupied.delete(gridCellKey(mirroredLowerPath[mirroredLowerPath.length - 1]));
				const mirrorEndConnector = findGridConnector(mirroredLowerPath[mirroredLowerPath.length - 1], lowerEnd, blocked, mirrorEndOccupied);
				if (mirrorEndConnector) {
					const combined = [
						...mirrorStartConnector,
						...upperPath.slice(1),
						...mirrorBridge.slice(1),
						...mirroredLowerPath.slice(1),
						...mirrorEndConnector.slice(1),
					].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
					return startIsUpper ? combined : [...combined].reverse();
				}
			}
		}
	}
	const lowerPath = buildInflatedGridPathInRows(blocked, lowerBridge, lowerEnd, lowerStart, lowerEndRow);
	if (upperPath && lowerPath) {
		const combined = [
			...upperPath,
			...lowerPath,
		].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
		return startIsUpper ? combined : [...combined].reverse();
	}
	const columns = Array.from({ length: cols }, (_, index) => padsOnLeft ? index : cols - 1 - index);
	const padEdgeColumn = padsOnLeft ? 0 : cols - 1;
	const padChannelColumn = Math.max(0, Math.min(cols - 1, Math.round((start.c + end.c) / 2)));
	const reservedColumns = new Set([bridgeColumn, padEdgeColumn, padChannelColumn]);
	const bandColumns = columns.filter(c => !reservedColumns.has(c));
	const bandExitColumn = padsOnLeft ? bridgeColumn - 1 : bridgeColumn + 1;
	const upperExit = { c: bandExitColumn, r: upperEnd };
	const lowerExit = { c: bandExitColumn, r: lowerStart };
	const startBand = startIsUpper
		? buildAnchoredBandComb(bandColumns, upperStartRow, upperEnd, blocked, start, upperExit)
		: buildAnchoredBandComb(bandColumns, lowerStart, lowerEndRow, blocked, start, lowerExit);
	const endBand = startIsUpper
		? buildAnchoredBandComb(bandColumns, lowerStart, lowerEndRow, blocked, end, lowerExit)
		: buildAnchoredBandComb(bandColumns, upperStartRow, upperEnd, blocked, end, upperExit);
	if (!startBand || !endBand) {
		console.warn('[heater-grid-expansion]', 'dualComb:bandFailed', {
			rows,
			cols,
			bandRows,
			upperEnd,
			lowerStart,
			bridgeColumn,
			padEdgeColumn,
			padChannelColumn,
			bandExitColumn,
			padsOnLeft,
			startIsUpper,
			startBand: startBand?.length ?? 0,
			endBand: endBand?.length ?? 0,
		});
		return undefined;
	}
	const startOccupied = new Set([
		...startBand.map(gridCellKey),
		...endBand.map(gridCellKey),
	]);
	startOccupied.delete(gridCellKey(startBand[0]));
	const startConnector = findGridConnector(start, startBand[0], blocked, startOccupied);
	if (!startConnector) {
		console.warn('[heater-grid-expansion]', 'dualComb:startConnectorFailed', { start, first: startBand[0], bandRows, upperEnd, lowerStart, bridgeColumn, padEdgeColumn, padChannelColumn, bandExitColumn, padsOnLeft, startIsUpper });
		return undefined;
	}
	const bridgeOccupied = new Set([
		...startBand.map(gridCellKey),
		...endBand.map(gridCellKey),
		...startConnector.map(gridCellKey),
	]);
	bridgeOccupied.delete(gridCellKey(startBand[startBand.length - 1]));
	bridgeOccupied.delete(gridCellKey(endBand[endBand.length - 1]));
	const bridgeStart = startBand[startBand.length - 1];
	const bridgeEnd = endBand[endBand.length - 1];
	const bridgeViaStart = { c: bridgeColumn, r: bridgeStart.r };
	const bridgeViaEnd = { c: bridgeColumn, r: bridgeEnd.r };
	const directBridge = [
		bridgeStart,
		bridgeViaStart,
		...Array.from({ length: Math.abs(bridgeViaEnd.r - bridgeViaStart.r) }, (_, index) => ({
			c: bridgeColumn,
			r: bridgeViaStart.r + Math.sign(bridgeViaEnd.r - bridgeViaStart.r) * (index + 1),
		})),
		bridgeEnd,
	].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
	const directBridgeValid = directBridge.every((cell, index) => {
		if (cell.c < 0 || cell.c >= cols || cell.r < 0 || cell.r >= rows || blocked[cell.r][cell.c]) {
			return false;
		}
		const key = gridCellKey(cell);
		return !bridgeOccupied.has(key) || index === 0 || index === directBridge.length - 1;
	});
	const bridge = directBridgeValid
		? directBridge
		: findGridConnector(bridgeStart, bridgeEnd, blocked, bridgeOccupied);
	if (!bridge) {
		console.warn('[heater-grid-expansion]', 'dualComb:bridgeFailed', {
			from: bridgeStart,
			to: bridgeEnd,
			bandRows,
			upperEnd,
			lowerStart,
			bridgeColumn,
			padEdgeColumn,
			padChannelColumn,
			bandExitColumn,
			padsOnLeft,
			startIsUpper,
		});
		return undefined;
	}
	const endOccupied = new Set([
		...startBand.map(gridCellKey),
		...endBand.map(gridCellKey),
		...startConnector.map(gridCellKey),
		...bridge.map(gridCellKey),
	]);
	endOccupied.delete(gridCellKey(endBand[0]));
	const endConnector = findGridConnector(endBand[0], end, blocked, endOccupied);
	if (!endConnector) {
		console.warn('[heater-grid-expansion]', 'dualComb:endConnectorFailed', { from: endBand[0], end, bandRows, upperEnd, lowerStart, bridgeColumn, padEdgeColumn, padChannelColumn, bandExitColumn, padsOnLeft, startIsUpper });
		return undefined;
	}
	return [
		...startConnector,
		...startBand.slice(1),
		...bridge.slice(1),
		...endBand.slice(0, -1).reverse(),
		...endConnector.slice(1),
	];
}

function buildColumnCombGridPath(
	blocked: boolean[][],
	start: GridCell,
	end: GridCell,
): GridCell[] | undefined {
	return buildDualBandCombGridPath(blocked, start, end);
}

function buildGridExpansionPath(params: HeaterRouteParams, pitchMm: number): ScanPath {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const bounds = shape.bounds;
	const marginMm = Math.max(0, params.marginMm);
	const padSizeMm = gridExpansionPadSizeMm(params);
	const layout = edgeBalancedGridExpansionLayout(
		bounds,
		params.lineWidthMm,
		Math.max(0, pitchMm - params.lineWidthMm),
		marginMm,
		true,
	);
	if (!layout) {
		throw new Error('heater.error.noSpacingSolution');
	}
	pitchMm = layout.pitchMm;
	const { cols, rows, offsetX, offsetY } = layout;
	if (cols < 2 || rows < 2) {
		throw new Error('heater.error.noSpacingSolution');
	}
	if (
		Math.abs(params.startPoint.x - params.endPoint.x) < padSizeMm + 1
		&& Math.abs(params.startPoint.y - params.endPoint.y) < padSizeMm + 1
	) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const gridToPoint = (cell: GridCell): Point => ({
		x: offsetX + cell.c * layout.pitchMm,
		y: offsetY + cell.r * layout.pitchMm,
	});
	const pointToGrid = (point: Point): GridCell => ({
		c: Math.max(0, Math.min(cols - 1, Math.round((point.x - offsetX) / layout.pitchMm))),
		r: Math.max(0, Math.min(rows - 1, Math.round((point.y - offsetY) / layout.pitchMm))),
	});
	const blocked = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
	const startDir = gridExpansionDirectionForPad(shape, params.startPoint);
	const endDir = gridExpansionDirectionForPad(shape, params.endPoint);
	const markPadKeepout = (padPoint: Point, pad: PadAnchor | undefined, dir: Point): void => {
		const padRadiusMm = gridExpansionPadOuterRadius(pad);
		const clearanceMm = padRadiusMm + pitchMm * 0.8;
		const channelHalfWidthMm = pitchMm * 0.9;
		for (let r = 0; r < rows; r += 1) {
			for (let c = 0; c < cols; c += 1) {
				const point = gridToPoint({ c, r });
				if (!pointInShapeOrBoundary(shape, point)) {
					blocked[r][c] = true;
					continue;
				}
				if (distance(point, padPoint) >= clearanceMm) {
					continue;
				}
				const relX = point.x - padPoint.x;
				const relY = point.y - padPoint.y;
				const projection = relX * dir.x + relY * dir.y;
				const perpendicular = Math.abs(relX * -dir.y + relY * dir.x);
				if (projection >= padRadiusMm - 0.1 && perpendicular <= channelHalfWidthMm) {
					continue;
				}
				blocked[r][c] = true;
			}
		}
	};
	markPadKeepout(params.startPoint, params.startPad, startDir);
	markPadKeepout(params.endPoint, params.endPad, endDir);

	const findExitGridPoint = (padPoint: Point, pad: PadAnchor | undefined, dir: Point): GridCell | undefined => {
		const padRadiusMm = gridExpansionPadOuterRadius(pad);
		const target = {
			x: padPoint.x + dir.x * (padRadiusMm + pitchMm * 0.5),
			y: padPoint.y + dir.y * (padRadiusMm + pitchMm * 0.5),
		};
		const preferred = pointToGrid(target);
		if (!blocked[preferred.r]?.[preferred.c]) {
			const preferredPoint = gridToPoint(preferred);
			const relX = preferredPoint.x - padPoint.x;
			const relY = preferredPoint.y - padPoint.y;
			const projection = relX * dir.x + relY * dir.y;
			if (projection >= padRadiusMm * 0.5) {
				return preferred;
			}
		}
		let best: { cell: GridCell; distanceMm: number } | undefined;
		for (let r = 0; r < rows; r += 1) {
			for (let c = 0; c < cols; c += 1) {
				if (blocked[r][c]) {
					continue;
				}
				const point = gridToPoint({ c, r });
				const relX = point.x - padPoint.x;
				const relY = point.y - padPoint.y;
				const projection = relX * dir.x + relY * dir.y;
				if (projection < padRadiusMm * 0.5) {
					continue;
				}
				const perpendicular = Math.abs(relX * -dir.y + relY * dir.x);
				if (perpendicular > pitchMm * 1.5) {
					continue;
				}
				const distanceMm = distance(point, target);
				if (!best || distanceMm < best.distanceMm) {
					best = { cell: { c, r }, distanceMm };
				}
			}
		}
		return best?.cell;
	};
	const start = findExitGridPoint(params.startPoint, params.startPad, startDir);
	const end = findExitGridPoint(params.endPoint, params.endPad, endDir);
	if (!start || !end) {
		throw new Error('heater.error.noSpacingSolution');
	}
	// Reserve the actual pad-to-grid lead before filling the remaining cells.
	// The pad's circular keepout alone leaves other rows too close to this lead.
	for (const [padPoint, cell, pad, dir] of [
		[params.startPoint, start, params.startPad, startDir],
		[params.endPoint, end, params.endPad, endDir],
	] as const) {
		const contact = { x: padPoint.x + dir.x * gridExpansionPadContactOffset(pad, params), y: padPoint.y + dir.y * gridExpansionPadContactOffset(pad, params) };
		for (let r = 0; r < rows; r += 1) {
			for (let c = 0; c < cols; c += 1) {
				if (pointToSegmentDistance(gridToPoint({ c, r }), contact, gridToPoint(cell)) < pitchMm - EPS)
					blocked[r][c] = true;
			}
		}
	}
	blocked[start.r][start.c] = false;
	blocked[end.r][end.c] = false;

	const dirs: GridCell[] = [
		{ c: 0, r: 1 },
		{ c: 0, r: -1 },
		{ c: 1, r: 0 },
		{ c: -1, r: 0 },
	];
	const queue: GridCell[][] = [[start]];
	const visited = new Set([gridCellKey(start)]);
	let path: GridCell[] | undefined;
	let pathStrategy: 'dual-band-grid-inflation' | 'bfs-inflation' = 'bfs-inflation';
	const candidateCombPath = buildColumnCombGridPath(blocked, start, end);
	// Filtering blocked cells out of a comb can create jumps or revisit a
	// connector. Reject that candidate and use the connected BFS inflation path.
	const combPath = candidateCombPath
		&& new Set(candidateCombPath.map(gridCellKey)).size === candidateCombPath.length
		&& candidateCombPath.every((cell, index) => !blocked[cell.r][cell.c]
			&& (index === 0 || adjacentGridCells(candidateCombPath[index - 1], cell)))
		? candidateCombPath
		: undefined;
	if (combPath) {
		path = combPath;
		pathStrategy = 'dual-band-grid-inflation';
	}
	console.warn('[heater-grid-expansion]', 'route:start', {
		cols,
		rows,
		pitchMm: gridLogNumber(pitchMm),
		lineWidthMm: gridLogNumber(params.lineWidthMm),
		spacingMm: gridLogNumber(Math.max(0, pitchMm - params.lineWidthMm)),
		start,
		end,
		strategy: pathStrategy,
		combCells: combPath?.length ?? 0,
	});
	if (!path) {
		for (let index = 0; index < queue.length; index += 1) {
			const currentPath = queue[index];
			const current = currentPath[currentPath.length - 1];
			if (current.c === end.c && current.r === end.r) {
				path = currentPath;
				break;
			}
			for (const dir of dirs) {
				const next = { c: current.c + dir.c, r: current.r + dir.r };
				if (next.c < 0 || next.c >= cols || next.r < 0 || next.r >= rows || blocked[next.r][next.c]) {
					continue;
				}
				const nextKey = gridCellKey(next);
				if (visited.has(nextKey)) {
					continue;
				}
				visited.add(nextKey);
				queue.push([...currentPath, next]);
			}
		}
	}
	if (!path) {
		console.warn('[heater-grid-expansion]', 'route:failed', {
			cols,
			rows,
			combTried: true,
			bfsVisited: visited.size,
		});
		throw new Error('heater.error.noSpacingSolution');
	}
	for (const cell of path) {
		blocked[cell.r][cell.c] = true;
	}

	let inflationLoops = 0;
	if (pathStrategy === 'bfs-inflation') {
		let changed = true;
		for (let loop = 0; changed && loop < 5000; loop += 1) {
			inflationLoops = loop + 1;
			changed = false;
			for (let index = 0; index < path.length - 1; index += 1) {
				const a = path[index];
				const b = path[index + 1];
				if (a.r === b.r) {
					for (const dr of [-1, 1]) {
						const na = { c: a.c, r: a.r + dr };
						const nb = { c: b.c, r: b.r + dr };
						if (na.r >= 0 && na.r < rows && nb.r >= 0 && nb.r < rows && !blocked[na.r][na.c] && !blocked[nb.r][nb.c]) {
							path.splice(index + 1, 0, na, nb);
							blocked[na.r][na.c] = true;
							blocked[nb.r][nb.c] = true;
							changed = true;
							break;
						}
					}
				}
				if (changed) {
					break;
				}
			}
			if (changed) {
				continue;
			}
			for (let index = 0; index < path.length - 1; index += 1) {
				const a = path[index];
				const b = path[index + 1];
				if (a.c === b.c) {
					for (const dc of [-1, 1]) {
						const na = { c: a.c + dc, r: a.r };
						const nb = { c: b.c + dc, r: b.r };
						if (na.c >= 0 && na.c < cols && nb.c >= 0 && nb.c < cols && !blocked[na.r][na.c] && !blocked[nb.r][nb.c]) {
							path.splice(index + 1, 0, na, nb);
							blocked[na.r][na.c] = true;
							blocked[nb.r][nb.c] = true;
							changed = true;
							break;
						}
					}
				}
				if (changed) {
					break;
				}
			}
		}
	}
	console.warn('[heater-grid-expansion]', 'route:selected', {
		strategy: pathStrategy,
		cells: path.length,
		inflationLoops,
	});

	const exitPoint = (padPoint: Point, pad: PadAnchor | undefined, dir: Point): Point => {
		const offsetMm = gridExpansionPadContactOffset(pad, params);
		return clampPointToInsetBounds({
			x: padPoint.x + dir.x * offsetMm,
			y: padPoint.y + dir.y * offsetMm,
		}, shape.bounds, params.lineWidthMm / 2);
	};
	const attachPadToNearestSerpentine = (
		exit: Point,
		padPoint: Point,
		pad: PadAnchor | undefined,
		dir: Point,
		pathPoints: Point[],
		side: 'start' | 'end',
	): Point[] => {
		if (pathPoints.length < 3) {
			return side === 'start' ? [exit, ...pathPoints] : [...pathPoints, exit];
		}
		const firstSegmentIndex = side === 'start' ? 1 : Math.max(0, pathPoints.length - 3);
		const lastSegmentIndex = side === 'start'
			? Math.min(pathPoints.length - 2, 10)
			: Math.max(0, pathPoints.length - 11);
		const maxAttachDistanceMm = Math.max(pitchMm * 3, gridExpansionPadKeepoutRadius(pad, params) + pitchMm);
		let best: { point: Point; segmentIndex: number; score: number } | undefined;
		const scanSegment = (segmentIndex: number): void => {
			const candidate = closestPointOnSegment(exit, pathPoints[segmentIndex], pathPoints[segmentIndex + 1]);
			if (!pointInShapeOrBoundary(shape, candidate)) {
				return;
			}
			const relX = candidate.x - padPoint.x;
			const relY = candidate.y - padPoint.y;
			const projection = relX * dir.x + relY * dir.y;
			if (projection < gridExpansionPadContactOffset(pad, params)) {
				return;
			}
			const attachDistanceMm = distance(exit, candidate);
			if (attachDistanceMm > maxAttachDistanceMm) {
				return;
			}
			const retained = side === 'start'
				? [candidate, ...pathPoints.slice(segmentIndex + 1)]
				: [...pathPoints.slice(0, segmentIndex + 1), candidate];
			if (!segmentInsideShape(shape, exit, candidate)
				|| pathBlockedByOccupied([exit, candidate], occupiedSegments(retained), params, [candidate])) {
				return;
			}
			const orderPenalty = side === 'start'
				? segmentIndex * pitchMm * 0.05
				: (pathPoints.length - segmentIndex) * pitchMm * 0.05;
			const score = attachDistanceMm + orderPenalty;
			if (!best || score < best.score) {
				best = { point: candidate, segmentIndex, score };
			}
		};
		if (side === 'start') {
			for (let index = firstSegmentIndex; index <= lastSegmentIndex; index += 1) {
				scanSegment(index);
			}
			return best
				? [exit, best.point, ...pathPoints.slice(best.segmentIndex + 1)]
				: [exit, ...pathPoints];
		}
		for (let index = firstSegmentIndex; index >= lastSegmentIndex; index -= 1) {
			scanSegment(index);
		}
		return best
			? [...pathPoints.slice(0, best.segmentIndex + 1), best.point, exit]
			: [...pathPoints, exit];
	};
	const pathPoints = path.map(gridToPoint);
	const startExit = exitPoint(params.startPoint, params.startPad, startDir);
	const endExit = exitPoint(params.endPoint, params.endPad, endDir);
	const centerPoints = attachPadToNearestSerpentine(
		startExit,
		params.startPoint,
		params.startPad,
		startDir,
		attachPadToNearestSerpentine(
			endExit,
			params.endPoint,
			params.endPad,
			endDir,
			pathPoints,
			'end',
		),
		'start',
	);
	const simplifiedPoints = simplifyPath(centerPoints);
	const roundedPoints = roundedSerpentinePath(simplifiedPoints, params, shape, pitchMm);
	return {
		points: clampPathToShape(roundedPoints, shape),
		rowCount: path.length,
		pitchMm,
		spacingMm: Math.max(0, pitchMm - params.lineWidthMm),
	};
}

function buildGridExpansionRouteForSizing(params: HeaterRouteParams, sizing: GridExpansionSizing): HeaterRouteResult {
	const routingParams = normalizeRoutingParams(withNtcRoutingHole({
		...params,
		marginMm: sizing.routingMarginMm ?? params.marginMm,
		lineWidthMode: 'fixed',
		lineWidthMm: sizing.traceWidthMm,
		manualSpacingMm: sizing.spacingMm,
		spacingMode: 'manual',
	}, sizing.traceWidthMm, sizing.pitchMm / 2));
	const targetPitchMm = sizing.pitchMm;
	const path = buildGridExpansionPath(routingParams, targetPitchMm);
	if (path.spacingMm + EPS < 0.25) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const shape = routingParams.areaShape ?? rectToAreaShape(routingParams.area);
	const heaterTop = pointsToSegments(path.points, 'top', 'heater');
	const topLayerSegments = heaterTop;
	const segments = [...topLayerSegments];
	const targetLengthMm = targetLineLengthFromResistance(routingParams, targetSingleLayerResistance(routingParams));
	const estimated = estimatePowerForWidth(routingParams, pathLength(path.points), routingParams.lineWidthMm);
	const option: SpacingOption = {
		orientation: preferredOrientation(routingParams, shape.bounds),
		count: path.rowCount,
		pitchMm: path.pitchMm,
		spacingMm: path.spacingMm,
		targetLengthMm,
		estimatedLengthMm: pathLength(path.points),
		estimatedResistanceOhm: estimated.resistance,
		estimatedPowerW: estimated.power,
		powerErrorRatio: (estimated.power - routingParams.targetPowerW) / routingParams.targetPowerW,
		leadLengthMm: 0,
		valid: true,
		warnings: ['heater.warning.resistanceBestEffort'],
	};
	return {
		segments,
		topLayerSegments,
		bottomLayerSegments: [],
		metrics: buildMetrics(routingParams, shape, path, option, topLayerSegments, heaterTop, []),
		spacingOption: option,
		warnings: option.warnings,
	};
}

function buildGridExpansionRoute(params: HeaterRouteParams, fixedSpacingMm?: number): HeaterRouteResult {
	const spacing = fixedSpacingMm ?? (params.spacingMode === 'manual' ? params.manualSpacingMm : undefined);
	const initialSizing = gridExpansionSizing(params, spacing);
	const initial = buildGridExpansionRouteForSizing(params, initialSizing);
	if (!params.customPadPositions && !params.useNtcKeepouts) {
		return initial;
	}
	let initialValid = true;
	try {
		assertRouteClearance(initial.segments, initial.metrics.actualLineWidthMm, initial.metrics.wireSpacingMm);
		assertNtcClearance(params, initial);
		assertGridPlacementInvariants(params, initial);
	}
	catch {
		initialValid = false;
	}
	// Explicitly locked width AND spacing are geometry requests, not an electrical
	// degree of freedom. Never change either behind the caller's back.
	if ((params.lineWidthMode === 'fixed' && spacing !== undefined)
		|| (initialValid && Math.abs(initial.spacingOption.powerErrorRatio) <= 0.01)) {
		return initial;
	}
	// Area/pitch is only an initial estimate. Pad corridors, reservations and
	// rounded turns change the real resistance. Search distinct balanced layouts,
	// retaining the fixed parameter and all existing clearance constraints.
	const key = (sizing: GridExpansionSizing): string => `${sizing.traceWidthMm.toFixed(8)}:${sizing.pitchMm.toFixed(8)}:${sizing.edgeClearanceMm.toFixed(8)}`;
	const candidates = new Map<string, GridExpansionSizing>();
	const boardBounds = params.areaShape.bounds;
	const maxExtraMargin = Math.min(boardBounds.width, boardBounds.height) / 8;
	for (let index = -32; index <= 32; index += 1) {
		for (let marginStep = 0; marginStep <= 6; marginStep += 1) {
			try {
				const routingMarginMm = params.marginMm + maxExtraMargin * marginStep / 6;
				const sizing = gridExpansionSizing({ ...params, marginMm: routingMarginMm, targetPowerW: params.targetPowerW * 2 ** (index / 16) }, spacing);
				sizing.routingMarginMm = routingMarginMm;
				candidates.set(key(sizing), sizing);
			}
			catch {
			// Some electrical estimates cannot satisfy the manufacturing limits.
			}
		}
	}
	candidates.delete(key(initialSizing));
	const measured = [{ sizing: initialSizing, route: initial }];
	const evaluated = new Set([key(initialSizing)]);
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const padSize = gridExpansionPadSizeMm(params);
	const usableArea = (shape.bounds.width - 2 * params.marginMm) * (shape.bounds.height - 2 * params.marginMm) - 2 * padSize ** 2;
	const initialK = usableArea * params.materialResistivity
		/ (1000 * targetSingleLayerResistance(params) * params.materialThicknessMm * Math.max(1, params.groupCount));
	const refine = (sizing: GridExpansionSizing, route: HeaterRouteResult): void => {
		try {
			const correctedK = sizing.traceWidthMm * sizing.pitchMm * params.targetPowerW / route.spacingOption.estimatedPowerW;
			const next = gridExpansionSizing({ ...params, targetPowerW: params.targetPowerW * correctedK / initialK }, spacing);
			if (!evaluated.has(key(next)))
				candidates.set(key(next), next);
		}
		catch {
			// Feedback can reach an infeasible manufacturing boundary.
		}
	};
	refine(initialSizing, initial);
	let best = initialValid ? initial : undefined;
	for (let attempt = 0; attempt < 8 && candidates.size > 0; attempt += 1) {
		const prediction = (sizing: GridExpansionSizing): number => {
			const nearest = measured.reduce((a, b) => Math.abs(Math.log(a.sizing.pitchMm / sizing.pitchMm)) < Math.abs(Math.log(b.sizing.pitchMm / sizing.pitchMm)) ? a : b);
			return nearest.route.spacingOption.estimatedPowerW
				* sizing.traceWidthMm / nearest.sizing.traceWidthMm
				* sizing.pitchMm / nearest.sizing.pitchMm
				* ((boardBounds.width - 2 * nearest.sizing.edgeClearanceMm) * (boardBounds.height - 2 * nearest.sizing.edgeClearanceMm))
				/ ((boardBounds.width - 2 * sizing.edgeClearanceMm) * (boardBounds.height - 2 * sizing.edgeClearanceMm));
		};
		const sizing = [...candidates.values()].sort((a, b) => Math.abs(prediction(a) - params.targetPowerW) - Math.abs(prediction(b) - params.targetPowerW))[0];
		candidates.delete(key(sizing));
		evaluated.add(key(sizing));
		try {
			const route = buildGridExpansionRouteForSizing(params, sizing);
			assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
			assertNtcClearance(params, route);
			assertGridPlacementInvariants(params, route);
			measured.push({ sizing, route });
			refine(sizing, route);
			if (!best || Math.abs(route.spacingOption.powerErrorRatio) < Math.abs(best.spacingOption.powerErrorRatio)) {
				best = route;
			}
			if (Math.abs(best.spacingOption.powerErrorRatio) <= 0.01) {
				break;
			}
		}
		catch {
			// Invalid pad connections are not usable power-matching candidates.
		}
	}
	if (!best) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return best;
}

function resistancePriorityRouteScore(params: HeaterRouteParams, route: HeaterRouteResult, materialIndex = 0): {
	coverage: RouteCoverageMetrics;
	errorRatio: number;
	score: number;
} {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const coverage = analyzeRouteCoverage(shape, route.topLayerSegments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
	const errorRatio = Math.abs(route.spacingOption.powerErrorRatio);
	const coverageScore = Math.min(coverage.coverage / 0.92, 1);
	const edgeCoverageScore = Math.min(coverage.edgeCoverage / 0.88, 1);
	const resistanceScore = Math.max(0, 1 - errorRatio / 0.15);
	const blankScore = Math.max(0, 1 - coverage.blankRatio);
	const spacingLimit = maxSpacingMm(params);
	const spacingScore = route.metrics.wireSpacingMm <= spacingLimit
		? 1
		: Math.max(0, 1 - (route.metrics.wireSpacingMm - spacingLimit) / Math.max(spacingLimit, EPS));
	const currentDensity = params.voltageV
		/ Math.max(route.spacingOption.estimatedResistanceOhm, EPS)
		/ Math.max(route.metrics.actualLineWidthMm * params.materialThicknessMm, EPS);
	const currentDensityScore = Math.max(0, 1 - Math.max(0, currentDensity - 20) / 20);
	const materialScore = Math.max(0, 1 - materialIndex * 0.03);
	const score = coverageScore * 0.28
		+ edgeCoverageScore * 0.16
		+ resistanceScore * 0.22
		+ coverage.uniformity * 0.14
		+ blankScore * 0.1
		+ spacingScore * 0.06
		+ currentDensityScore * 0.03
		+ materialScore * 0.01;
	return { coverage, errorRatio, score };
}

function buildResistancePriorityRoute(params: HeaterRouteParams): HeaterRouteResult | undefined {
	const allOptions = estimateFillSpacingOptions(params);
	const options = allOptions.filter(option => option.spacingMm <= maxSpacingMm(params));
	const fallbackOptions = (options.length > 0 ? options : allOptions).slice(0, 6);
	let best: { route: HeaterRouteResult; score: number } | undefined;
	for (const option of fallbackOptions) {
		try {
			const route = buildRouteForPlan(params, option);
			const evaluated = resistancePriorityRouteScore(params, route);
			if (!best || evaluated.score > best.score) {
				best = { route, score: evaluated.score };
			}
			if (evaluated.score >= 0.92 && evaluated.errorRatio <= 0.06 && evaluated.coverage.coverage >= 0.9) {
				break;
			}
		}
		catch {
			// Keep evaluating the remaining full-coverage candidates.
		}
	}
	if (!best) {
		return undefined;
	}
	return best.route;
}

function isResistancePriority(params: HeaterRouteParams): boolean {
	const mode = params.optimizationMode ?? 'resistance';
	return mode === 'resistance' || mode === 'power' || mode === 'area';
}

/**
 * 给面板下拉项使用的轻量可用性检查，避免用户选择当前参数下无法布线的形态。
 */
export function evaluateTraceShapeMode(input: HeaterRouteParams, mode: TraceShapeMode): TraceShapeAvailability {
	const params = withoutInactiveNtcKeepouts(input);
	if (mode === 'circular') {
		const option = estimateCircularAreaOption(normalizeRoutingParams({ ...params, traceShapeMode: mode }), true);
		return {
			mode,
			available: Boolean(option),
			reasonKey: option ? undefined : 'heater.shape.unavailable.noRoute',
			estimatedPowerW: option?.estimatedPowerW,
			powerErrorRatio: option?.powerErrorRatio,
		};
	}
	if (mode === 'gridExpansion') {
		try {
			const route = buildGridExpansionRoute({ ...params, traceShapeMode: mode });
			return {
				mode,
				available: true,
				estimatedPowerW: route.spacingOption.estimatedPowerW,
				powerErrorRatio: route.spacingOption.powerErrorRatio,
			};
		}
		catch {
			return {
				mode,
				available: false,
				reasonKey: 'heater.shape.unavailable.noRoute',
			};
		}
	}
	const available = mode === 'auto' || mode === 'serpentine';
	return {
		mode,
		available,
		reasonKey: available
			? undefined
			: isResistancePriority(params) ? 'heater.shape.unavailable.noRoute' : 'heater.shape.unavailable.areaMode',
	};
}

function generateManualRoute(params: HeaterRouteParams): HeaterRouteResult {
	const routingParams = normalizeRoutingParams(params);
	const manualSpacingMm = Math.max(routingParams.manualSpacingMm, minimumWireSpacingMm(routingParams));
	if (routingParams.traceShapeMode === 'circular') {
		const option = estimateCircularAreaOption(routingParams);
		if (!option) {
			throw new Error('heater.error.noSpacingSolution');
		}
		const route = buildCircularAreaRoute(routingParams, {
			...option,
			spacingMm: manualSpacingMm,
			pitchMm: routingParams.lineWidthMm + manualSpacingMm,
			valid: true,
			warnings: option.warnings,
		});
		route.warnings = [...new Set([...route.warnings, ...route.spacingOption.warnings])];
		return route;
	}
	if (routingParams.traceShapeMode === 'gridExpansion') {
		const route = buildGridExpansionRoute(routingParams, Math.max(routingParams.manualSpacingMm, 0.25));
		route.warnings = [...new Set([...route.warnings, ...route.spacingOption.warnings])];
		return route;
	}
	const shape = routingParams.areaShape ?? rectToAreaShape(routingParams.area);
	const preferred = preferredOrientation(routingParams, shape.bounds);
	const scanShape = toScanShape(shape, preferred);
	const crossLength = scanShape.bounds.height;
	const targetPitchMm = routingParams.lineWidthMm + manualSpacingMm;
	const count = edgeBalancedCount(routingParams, crossLength, targetPitchMm);
	const pitchMm = edgeBalancedPitch(routingParams, crossLength, count);
	const spacingMm = pitchMm - routingParams.lineWidthMm;
	const estimate = estimateCoverage(routingParams, preferred, count, pitchMm);
	if (!estimate) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const estimated = estimatePowerForLength(routingParams, estimate.heaterLengthMm);
	const option: SpacingOption = {
		orientation: preferred,
		count,
		pitchMm,
		spacingMm,
		targetLengthMm: targetLineLengthFromResistance(routingParams, targetSingleLayerResistance(routingParams)),
		estimatedLengthMm: estimate.heaterLengthMm,
		estimatedResistanceOhm: estimated.resistance,
		estimatedPowerW: estimated.power,
		powerErrorRatio: (estimated.power - routingParams.targetPowerW) / routingParams.targetPowerW,
		leadLengthMm: 0,
		valid: true,
		warnings: [],
	};
	const route = buildRouteForPlan(routingParams, option);
	route.warnings = [...new Set([...route.warnings, ...option.warnings])];
	return route;
}

/**
 * 统一归一化入口参数，例如固定自动线宽、把轻微越界的焊盘点吸附回板框边界。
 */
export function prepareHeaterRouteParams(input: HeaterRouteParams): HeaterRouteParams {
	const params = withoutInactiveNtcKeepouts(input);
	if (params.traceShapeMode === 'gridExpansion') {
		const shape = params.areaShape ?? rectToAreaShape(params.area);
		return {
			...params,
			startPoint: normalizeRoutingPoint(shape, params, params.startPoint),
			endPoint: normalizeRoutingPoint(shape, params, params.endPoint),
		};
	}
	return normalizeRoutingParams(params);
}

/**
 * 电热膜走线生成主入口。
 * 自动模式优先根据优化目标选择面积覆盖或电阻优先路径，手动模式则尊重用户给定间距。
 */
function generateHeaterRouteCore(params: HeaterRouteParams): HeaterRouteResult {
	resetAStarProfileStats();
	try {
		if (params.traceShapeMode === 'gridExpansion') {
			const route = buildGridExpansionRoute(params, params.spacingMode === 'manual' ? Math.max(params.manualSpacingMm, 0.25) : undefined);
			route.warnings = [...new Set([...route.warnings, ...route.spacingOption.warnings])];
			return route;
		}
		const routingParams = prepareHeaterRouteParams(params);
		if (routingParams.spacingMode === 'manual') {
			return generateManualRoute(routingParams);
		}

		const areaPriority = !isResistancePriority(routingParams);
		if (routingParams.traceShapeMode === 'circular') {
			const option = estimateCircularAreaOption(routingParams);
			if (!option) {
				throw new Error('heater.error.noSpacingSolution');
			}
			const route = buildCircularAreaRoute(routingParams, option);
			route.warnings = [...new Set([...route.warnings, ...option.warnings])];
			return route;
		}
		if (routingParams.traceShapeMode === 'gridExpansion') {
			const route = buildGridExpansionRoute(routingParams);
			route.warnings = [...new Set([...route.warnings, ...route.spacingOption.warnings])];
			return route;
		}
		if (!areaPriority) {
			const resistanceRoute = buildResistancePriorityRoute(routingParams);
			if (resistanceRoute) {
				resistanceRoute.warnings = [...new Set([...resistanceRoute.warnings, 'heater.warning.resistanceBestEffort'])];
				return resistanceRoute;
			}
		}
		const options = estimateFillSpacingOptions(routingParams);
		if (options.length === 0) {
			throw new Error('heater.error.noSpacingSolution');
		}

		let route: HeaterRouteResult | undefined;
		let selectedOption: SpacingOption | undefined;
		for (const option of options) {
			try {
				route = buildRouteForPlan(routingParams, option);
				selectedOption = option;
				break;
			}
			catch {
			// Keep trying lower-ranked plans until one satisfies the hard routing constraints.
			}
		}
		if (!route && !areaPriority) {
			for (const option of options) {
				try {
					route = buildRouteForPlan(routingParams, option);
					selectedOption = option;
					break;
				}
				catch {
				// Final fallback: generate a dense manufacturable route if exact SOP matching cannot be routed.
				}
			}
		}
		if (!route || !selectedOption) {
			throw new Error('heater.error.noSpacingSolution');
		}
		route.spacingOption = {
			...route.spacingOption,
			warnings: selectedOption.warnings,
		};
		route.warnings = [...new Set([...route.warnings, ...selectedOption.warnings])];
		return route;
	}
	finally {
		logAStarProfileStats('generateHeaterRoute');
	}
}

export function generateHeaterRoute(input: HeaterRouteParams): HeaterRouteResult {
	const params = withoutInactiveNtcKeepouts(input);
	const errors = placementIssues(params);
	if (errors.length > 0) {
		throw new Error(errors[0]);
	}
	let routingParams = params.traceShapeMode === 'gridExpansion' || params.traceShapeMode === 'circular' ? params : withNtcRoutingHole(params);
	if (params.traceShapeMode === 'serpentine' && params.useNtcKeepouts && !params.forcedOrientation) {
		const side = nearestSide(params.areaShape.bounds, params.startPoint);
		if (side === nearestSide(params.areaShape.bounds, params.endPoint)) {
			routingParams = { ...routingParams, forcedOrientation: side === 'left' || side === 'right' ? 'vertical' : 'horizontal' };
		}
	}
	const route = generateHeaterRouteCore(routingParams);
	assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
	assertSerpentinePadClearance(params, route);
	assertNtcClearance(params, route);
	assertGridPlacementInvariants(params, route);
	return route;
}
