import type { Segment, TrackGroup } from '../types';
import { mmToPcbUnit } from '../units';
import { debugError, debugLog } from './diagnostics';
import { assertPcbDocument } from './document';
import { extractPrimitiveId, toLayer } from './primitives';

const POINT_EPS_MM = 0.001;
const ARC_FIT_EPS_MM = 0.002;
const ARC_MIN_SEGMENTS = 3;
const TRACK_LOG_PREFIX = '[heater-track]';

function nextPaint(): Promise<void> {
	return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

function logTrackCreation(message: string, data?: unknown): void {
	console.warn(TRACK_LOG_PREFIX, message, data ?? '');
}

function samePoint(a: Segment['start'], b: Segment['start']): boolean {
	return Math.hypot(a.x - b.x, a.y - b.y) <= POINT_EPS_MM;
}

function orderedPolylinePoints(segments: Segment[]): Segment['start'][] | undefined {
	const first = segments[0];
	if (!first) {
		return undefined;
	}
	const points: Segment['start'][] = [{ ...first.start }, { ...first.end }];
	for (const segment of segments.slice(1)) {
		const last = points[points.length - 1];
		if (samePoint(last, segment.start)) {
			points.push({ ...segment.end });
			continue;
		}
		if (samePoint(last, segment.end)) {
			points.push({ ...segment.start });
			continue;
		}
		return undefined;
	}
	return points;
}

interface CircularRun {
	endIndex: number;
	sweepDegrees: number;
}

function normalizeSignedAngle(angleRad: number): number {
	let normalized = angleRad % (Math.PI * 2);
	if (normalized <= -Math.PI) {
		normalized += Math.PI * 2;
	}
	if (normalized > Math.PI) {
		normalized -= Math.PI * 2;
	}
	return normalized;
}

function circleFromThreePoints(a: Segment['start'], b: Segment['start'], c: Segment['start']): { center: Segment['start']; radius: number } | undefined {
	const ab = a.x * a.x + a.y * a.y;
	const bb = b.x * b.x + b.y * b.y;
	const cb = c.x * c.x + c.y * c.y;
	const denominator = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
	if (Math.abs(denominator) <= POINT_EPS_MM) {
		return undefined;
	}
	const center = {
		x: (ab * (b.y - c.y) + bb * (c.y - a.y) + cb * (a.y - b.y)) / denominator,
		y: (ab * (c.x - b.x) + bb * (a.x - c.x) + cb * (b.x - a.x)) / denominator,
	};
	return { center, radius: Math.hypot(a.x - center.x, a.y - center.y) };
}

function circularRunAt(points: Segment['start'][], startIndex: number): CircularRun | undefined {
	if (startIndex + ARC_MIN_SEGMENTS > points.length - 1) {
		return undefined;
	}
	const circle = circleFromThreePoints(points[startIndex], points[startIndex + 1], points[startIndex + 2]);
	if (!circle || circle.radius <= POINT_EPS_MM) {
		return undefined;
	}
	const angles = points.map(point => Math.atan2(point.y - circle.center.y, point.x - circle.center.x));
	const firstStep = normalizeSignedAngle(angles[startIndex + 1] - angles[startIndex]);
	if (Math.abs(firstStep) <= POINT_EPS_MM) {
		return undefined;
	}
	const direction = Math.sign(firstStep);
	let sweepRad = firstStep;
	let endIndex = startIndex + 1;
	for (let index = startIndex + 2; index < points.length; index += 1) {
		const point = points[index];
		if (Math.abs(Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius) > ARC_FIT_EPS_MM) {
			break;
		}
		const step = normalizeSignedAngle(angles[index] - angles[index - 1]);
		if (Math.abs(step) <= POINT_EPS_MM || Math.sign(step) !== direction) {
			break;
		}
		sweepRad += step;
		endIndex = index;
	}
	if (endIndex - startIndex < ARC_MIN_SEGMENTS) {
		return undefined;
	}
	return { endIndex, sweepDegrees: sweepRad * 180 / Math.PI };
}

function polylineSourceFromSegments(segments: Segment[]): TPCB_PolygonSourceArray | undefined {
	const points = orderedPolylinePoints(segments);
	if (!points || points.length < 2) {
		return undefined;
	}
	const source: TPCB_PolygonSourceArray = [
		mmToPcbUnit(points[0].x),
		mmToPcbUnit(points[0].y),
		'L',
	];
	let writingLine = true;
	for (let index = 0; index < points.length - 1;) {
		const arc = segments[index]?.allowArcInPolyline ? circularRunAt(points, index) : undefined;
		if (arc) {
			const end = points[arc.endIndex];
			source.push('ARC', arc.sweepDegrees, mmToPcbUnit(end.x), mmToPcbUnit(end.y));
			writingLine = false;
			index = arc.endIndex;
			continue;
		}
		const end = points[index + 1];
		if (!writingLine) {
			source.push('L');
			writingLine = true;
		}
		source.push(mmToPcbUnit(end.x), mmToPcbUnit(end.y));
		index += 1;
	}
	return source;
}

async function createTrackPolyline(
	segments: Segment[],
	lineWidthMm: number,
	netName: string,
): Promise<string | undefined> {
	if (segments.length === 0) {
		return undefined;
	}
	const firstLayer = segments[0].layer;
	if (!segments.every(segment => segment.layer === firstLayer)) {
		return undefined;
	}
	const source = polylineSourceFromSegments(segments);
	if (!source) {
		return undefined;
	}
	const arcCount = source.filter(token => token === 'ARC').length;
	const mode = arcCount > 0 ? 'polyline-L-ARC' : 'polyline-L';
	logTrackCreation('polyline attempt', {
		mode,
		segments: segments.length,
		arcCount,
		sourceTokens: source.length,
	});
	console.warn(TRACK_LOG_PREFIX, 'polyline source', source);
	console.warn(TRACK_LOG_PREFIX, 'polyline source JSON', JSON.stringify(source));
	const polygon = eda.pcb_MathPolygon.createPolygon(source);
	if (!polygon) {
		logTrackCreation('polyline rejected', { mode, reason: 'createPolygon returned undefined' });
		return undefined;
	}
	const primitive = await eda.pcb_PrimitivePolyline.create(
		netName,
		toLayer(firstLayer),
		polygon,
		mmToPcbUnit(lineWidthMm),
		false,
	);
	const id = extractPrimitiveId(primitive);
	logTrackCreation('polyline result', { mode, created: Boolean(id) });
	return id;
}

async function createTrackLines(
	segments: Segment[],
	lineWidthMm: number,
	netName: string,
	ids: string[],
): Promise<void> {
	for (const [index, segment] of segments.entries()) {
		if (index === 0 || index % 25 === 0 || index === segments.length - 1) {
			debugLog('pcb.createTrackSegments:progress', { index, count: segments.length });
		}
		if (index > 0 && index % 25 === 0) {
			await nextPaint();
		}
		const primitive = await eda.pcb_PrimitiveLine.create(
			netName,
			toLayer(segment.layer),
			mmToPcbUnit(segment.start.x),
			mmToPcbUnit(segment.start.y),
			mmToPcbUnit(segment.end.x),
			mmToPcbUnit(segment.end.y),
			mmToPcbUnit(lineWidthMm),
			false,
		);
		const id = extractPrimitiveId(primitive);
		if (!id) {
			throw new Error(eda.sys_I18n.text('heater.error.missingPrimitiveId'));
		}
		ids.push(id);
	}
}

/**
 * 将计算出的中心线段批量写入 PCB。若中途失败，会清理已创建图元，避免留下半成品。
 */
export async function createTrackSegments(
	segments: Segment[],
	lineWidthMm: number,
	netName: string,
): Promise<string[]> {
	await assertPcbDocument();
	const ids: string[] = [];
	const start = performance.now();
	debugLog('pcb.createTrackSegments:start', { count: segments.length, lineWidthMm, netName });
	try {
		try {
			const polylineId = await createTrackPolyline(segments, lineWidthMm, netName);
			if (polylineId) {
				ids.push(polylineId);
				debugLog('pcb.createTrackSegments:done', { count: ids.length, mode: 'polyline', ms: Math.round(performance.now() - start) });
				return ids;
			}
		}
		catch (error) {
			debugError('pcb.createTrackSegments:polylineFallback', error);
			console.error(TRACK_LOG_PREFIX, 'polyline failed; falling back to lines', error);
		}
		logTrackCreation('line fallback', { mode: 'lines', segments: segments.length });
		await createTrackLines(segments, lineWidthMm, netName, ids);
		debugLog('pcb.createTrackSegments:done', { count: ids.length, mode: 'lines', ms: Math.round(performance.now() - start) });
		return ids;
	}
	catch (error) {
		debugError('pcb.createTrackSegments:error', { created: ids.length, ms: Math.round(performance.now() - start), error });
		if (ids.length > 0) {
			await removePrimitives(ids);
		}
		throw error;
	}
}

export async function createTrackGroups(groups: TrackGroup[]): Promise<string[]> {
	await assertPcbDocument();
	const ids: string[] = [];
	const start = performance.now();
	debugLog('pcb.createTrackGroups:start', {
		groups: groups.length,
		segments: groups.reduce((sum, group) => sum + group.segments.length, 0),
	});
	try {
		for (const [index, group] of groups.entries()) {
			debugLog('pcb.createTrackGroups:group', { index, segments: group.segments.length, netName: group.netName });
			const createdIds = await createTrackSegments(group.segments, group.lineWidthMm, group.netName);
			ids.push(...createdIds);
		}
		debugLog('pcb.createTrackGroups:done', { count: ids.length, ms: Math.round(performance.now() - start) });
		return ids;
	}
	catch (error) {
		debugError('pcb.createTrackGroups:error', { created: ids.length, ms: Math.round(performance.now() - start), error });
		if (ids.length > 0) {
			await removePrimitives(ids);
		}
		throw error;
	}
}

export async function removePrimitives(ids: string[]): Promise<void> {
	if (ids.length === 0) {
		return;
	}
	const deleteAttempts: Array<(primitiveIds: string[]) => Promise<boolean>> = [
		primitiveIds => eda.pcb_PrimitiveLine.delete(primitiveIds),
		primitiveIds => eda.pcb_PrimitivePolyline.delete(primitiveIds),
		primitiveIds => eda.pcb_PrimitivePad.delete(primitiveIds),
	];
	for (const deletePrimitives of deleteAttempts) {
		try {
			await deletePrimitives(ids);
		}
		catch {
			// Missing or already-deleted generated primitives should not break cleanup.
		}
	}
}

export async function removeTrackPrimitivesByNet(netNames: string[]): Promise<string[]> {
	await assertPcbDocument();
	const uniqueNetNames = [...new Set(netNames.map(netName => netName.trim()).filter(Boolean))];
	const ids = new Set<string>();
	for (const netName of uniqueNetNames) {
		try {
			const lines = await eda.pcb_PrimitiveLine.getAll(netName);
			for (const line of lines) {
				const id = extractPrimitiveId(line);
				if (id) {
					ids.add(id);
				}
			}
		}
		catch {
			// 按网络名清理是辅助操作，失败时不阻塞重置或重新生成。
		}
		try {
			const polylines = await eda.pcb_PrimitivePolyline.getAll(netName);
			for (const polyline of polylines) {
				const id = extractPrimitiveId(polyline);
				if (id) {
					ids.add(id);
				}
			}
		}
		catch {
			// Polyline lookup is best-effort for generated circular pad rings.
		}
	}
	const primitiveIds = [...ids];
	if (primitiveIds.length > 0) {
		await removePrimitives(primitiveIds);
	}
	return primitiveIds;
}
