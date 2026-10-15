import type { HeatingAreaShape, Point } from '../types';
import type { ArcPrimitiveLike, LineSegment } from './primitives';
import { areaShapeFromRing, boundsFromPoints, rectToAreaShape } from '../geometry';
import { pcbUnitToMm } from '../units';
import { BOARD_OUTLINE_LINE_LAYER, BOARD_OUTLINE_REGION_LAYER } from './constants';
import { readOptionalPrimitiveList, withReadContext } from './diagnostics';
import { lineSegmentFromPrimitive, samePoint, sourcePoint } from './primitives';

type PolygonSourceItem = 'L' | 'ARC' | 'CARC' | 'C' | 'R' | 'CIRCLE' | number | string;
type PolygonSource = PolygonSourceItem[];
const GENERATED_PAD_BOARD_OUTLINE_MAX_RADIUS_MM = 5;

function rotatePoint(point: Point, center: Point, degrees: number): Point {
	if (Math.abs(degrees) < 0.0001) {
		return point;
	}
	const radians = degrees * Math.PI / 180;
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	const dx = point.x - center.x;
	const dy = point.y - center.y;
	return {
		x: center.x + dx * cos - dy * sin,
		y: center.y + dx * sin + dy * cos,
	};
}

function circlePoints(center: Point, radiusMm: number, count = 48): Point[] {
	const points: Point[] = [];
	for (let index = 0; index < count; index += 1) {
		const angle = (index / count) * Math.PI * 2;
		points.push({
			x: center.x + Math.cos(angle) * radiusMm,
			y: center.y + Math.sin(angle) * radiusMm,
		});
	}
	points.push({ ...points[0] });
	return points;
}

function readNumber(source: PolygonSource, index: number): number | undefined {
	const value = source[index];
	return typeof value === 'number' ? value : undefined;
}

function isCommand(value: PolygonSourceItem | undefined): value is string {
	return typeof value === 'string';
}

/**
 * EasyEDA 的 polygon source 是命令流，这里只抽取布线面积需要的外轮廓点。
 * 圆弧以终点参与闭环，圆形则采样为多边形，保证后续几何算法统一处理。
 */
function parsePolygonSource(source: PolygonSource): Point[] {
	if (source.length === 0) {
		return [];
	}

	if (source[0] === 'R') {
		const x = readNumber(source, 1);
		const y = readNumber(source, 2);
		const width = readNumber(source, 3);
		const height = readNumber(source, 4);
		const rotation = readNumber(source, 5) ?? 0;
		if (x === undefined || y === undefined || width === undefined || height === undefined) {
			return [];
		}
		const leftTop = sourcePoint(x, y);
		const widthMm = pcbUnitToMm(width);
		const heightMm = pcbUnitToMm(height);
		const center = { x: leftTop.x + widthMm / 2, y: leftTop.y - heightMm / 2 };
		const points = [
			leftTop,
			{ x: leftTop.x + widthMm, y: leftTop.y },
			{ x: leftTop.x + widthMm, y: leftTop.y - heightMm },
			{ x: leftTop.x, y: leftTop.y - heightMm },
		].map(point => rotatePoint(point, center, rotation));
		points.push({ ...points[0] });
		return points;
	}

	if (source[0] === 'CIRCLE') {
		const cx = readNumber(source, 1);
		const cy = readNumber(source, 2);
		const radius = readNumber(source, 3);
		if (cx === undefined || cy === undefined || radius === undefined) {
			return [];
		}
		return circlePoints(sourcePoint(cx, cy), pcbUnitToMm(radius));
	}

	const points: Point[] = [];
	let index = 0;
	while (index < source.length) {
		const token = source[index];
		if (typeof token === 'number' && typeof source[index + 1] === 'number') {
			points.push(sourcePoint(token, source[index + 1] as number));
			index += 2;
			continue;
		}
		if (token === 'ARC' || token === 'CARC') {
			const endX = readNumber(source, index + 2);
			const endY = readNumber(source, index + 3);
			if (endX !== undefined && endY !== undefined) {
				points.push(sourcePoint(endX, endY));
			}
			index += 4;
			continue;
		}
		if (token === 'L' || token === 'C') {
			index += 1;
			while (typeof source[index] === 'number' && typeof source[index + 1] === 'number') {
				points.push(sourcePoint(source[index] as number, source[index + 1] as number));
				index += 2;
				if (isCommand(source[index])) {
					break;
				}
			}
			continue;
		}
		index += 1;
	}

	if (points.length > 2 && !samePoint(points[0], points[points.length - 1])) {
		points.push({ ...points[0] });
	}
	return points;
}

function normalizeComplexPolygonSource(source: PolygonSource | PolygonSource[]): PolygonSource[] {
	if (source.length === 0) {
		return [];
	}
	return Array.isArray(source[0]) ? source as PolygonSource[] : [source as PolygonSource];
}

function isGeneratedPadBoardOutlineSource(source: PolygonSource): boolean {
	if (source[0] !== 'CIRCLE') {
		return false;
	}
	const radius = readNumber(source, 3);
	return radius !== undefined && pcbUnitToMm(radius) <= GENERATED_PAD_BOARD_OUTLINE_MAX_RADIUS_MM;
}

function isGeneratedPadBoardOutlinePolyline(primitive: { getState_Polygon: () => { getSource: () => unknown } }): boolean {
	return isGeneratedPadBoardOutlineSource(primitive.getState_Polygon().getSource() as PolygonSource);
}

function ringFromLineSegments(segments: LineSegment[]): Point[] | undefined {
	if (segments.length < 3) {
		return undefined;
	}

	const used = new Set<number>();
	const ring: Point[] = [{ ...segments[0].start }, { ...segments[0].end }];
	used.add(0);

	while (used.size < segments.length) {
		const current = ring[ring.length - 1];
		let matched = false;
		for (let index = 0; index < segments.length; index += 1) {
			if (used.has(index)) {
				continue;
			}
			const segment = segments[index];
			if (samePoint(current, segment.start)) {
				ring.push({ ...segment.end });
				used.add(index);
				matched = true;
				break;
			}
			if (samePoint(current, segment.end)) {
				ring.push({ ...segment.start });
				used.add(index);
				matched = true;
				break;
			}
		}
		if (!matched) {
			break;
		}
		if (samePoint(ring[0], ring[ring.length - 1])) {
			break;
		}
	}

	return ring.length >= 4 && samePoint(ring[0], ring[ring.length - 1]) ? ring : undefined;
}

function closedLineSegmentsToArea(lines: LineSegment[]): HeatingAreaShape | undefined {
	const ring = ringFromLineSegments(lines);
	if (ring) {
		return areaShapeFromRing(ring, 'selected');
	}
	return undefined;
}

function lineSegmentsBoundsToArea(lines: LineSegment[]): HeatingAreaShape | undefined {
	if (lines.length === 0) {
		return undefined;
	}
	const points = lines.flatMap(segment => [segment.start, segment.end]);
	const bounds = boundsFromPoints(points);
	return rectToAreaShape({
		x1: bounds.left,
		y1: bounds.top,
		x2: bounds.right,
		y2: bounds.bottom,
	}, 'selected');
}

function largestAreaShape(shapes: HeatingAreaShape[]): HeatingAreaShape | undefined {
	if (shapes.length === 0) {
		return undefined;
	}
	return [...shapes]
		.sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0];
}

/**
 * 读取板框优先使用线段闭环；若线段不完整，再尝试 polyline / region 的 polygon 数据。
 */
export async function readBoardOutlineAreaShape(): Promise<HeatingAreaShape | undefined> {
	const [lines, arcs, polylines, regions] = await Promise.all([
		// Some clients bind filtered polygon getters to the unfiltered index.
		// Read complete collections and apply the layer filter locally.
		readOptionalPrimitiveList(() => eda.pcb_PrimitiveLine.getAll()),
		readOptionalPrimitiveList(() => eda.pcb_PrimitiveArc.getAll()),
		readOptionalPrimitiveList(() => eda.pcb_PrimitivePolyline.getAll()),
		readOptionalPrimitiveList(() => eda.pcb_PrimitiveRegion.getAll()),
	]);
	const shapes: HeatingAreaShape[] = [];
	const lineSegments: LineSegment[] = [];

	await withReadContext('parse board outline segments failed', async () => {
		for (const primitive of [...lines, ...arcs] as ArcPrimitiveLike[]) {
			if (primitive.getState_Layer?.() !== BOARD_OUTLINE_LINE_LAYER)
				continue;
			lineSegments.push(lineSegmentFromPrimitive(primitive));
		}
	});
	const lineArea = closedLineSegmentsToArea(lineSegments);
	if (lineArea) {
		shapes.push({ ...lineArea, source: 'selected' });
	}
	await withReadContext('parse board outline polyline failed', async () => {
		for (const primitive of polylines) {
			if (primitive.getState_Layer() !== BOARD_OUTLINE_LINE_LAYER)
				continue;
			if (isGeneratedPadBoardOutlinePolyline(primitive)) {
				continue;
			}
			const ring = parsePolygonSource(primitive.getState_Polygon().getSource() as unknown as PolygonSource);
			if (ring.length >= 4) {
				shapes.push(areaShapeFromRing(ring, 'selected'));
			}
		}
	});
	await withReadContext('parse board outline region failed', async () => {
		for (const primitive of regions) {
			if (primitive.getState_Layer() !== BOARD_OUTLINE_REGION_LAYER)
				continue;
			for (const source of normalizeComplexPolygonSource(primitive.getState_ComplexPolygon().getSource() as unknown as PolygonSource | PolygonSource[])) {
				const ring = parsePolygonSource(source);
				if (ring.length >= 4) {
					shapes.push(areaShapeFromRing(ring, 'selected'));
				}
			}
		}
	});

	return largestAreaShape(shapes) ?? lineSegmentsBoundsToArea(lineSegments);
}
