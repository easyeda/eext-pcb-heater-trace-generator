import type {
	AutoBoardSetupOptions,
	AutoBoardSetupPlan,
	AutoBoardTerminalSide,
	HeaterRouteParams,
	HeatingAreaShape,
	PadAnchor,
	Point,
	RectArea,
	Segment,
} from './types';
import { DEFAULT_PARAMS } from './defaults';
import { lineLengthRatio, resistanceFromGeometry, resistanceFromPower } from './electrical';
import { areaShapeFromRing, generateHeaterRoute, rectToAreaShape } from './geometry';
import { assertSerpentinePadClearance } from './padClearance';

const DEFAULT_AUTO_LINE_WIDTH_MM = 1.5;
const DEFAULT_BOARD_EDGE_CLEARANCE_MM = 2;
const DEFAULT_PAD_DIAMETER_MM = 2.5;
const NARROW_LINE_PAD_DIAMETER_MM = 2;
const NARROW_LINE_PAD_THRESHOLD_MM = 1;
const PAD_RING_LINE_WIDTH_MM = 0.5;
const NARROW_PAD_RING_LINE_WIDTH_MM = 0.25;
const NARROW_PAD_DIAMETER_THRESHOLD_MM = 2;
const DEFAULT_PAD_DRILL_MM = 1;
const DEFAULT_TERMINAL_SIDE: AutoBoardTerminalSide = 'left';
const DEFAULT_RECTANGULAR_ASPECT_RATIO = 1.5;
const DEFAULT_CIRCULAR_ASPECT_RATIO = 1;
const MAX_SCALE_EXPANSIONS = 8;
const SCALE_SEARCH_STEPS = 10;
const CIRCLE_OUTLINE_SEGMENTS = 96;
const PREFERRED_WIDTH_TO_SPACING_RATIO = 1.1;

interface CandidatePlan {
	plan: AutoBoardSetupPlan;
	score: number;
}

function positiveNumber(value: number | undefined, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function defaultPadDiameterMm(lineWidthMm: number): number {
	return lineWidthMm < NARROW_LINE_PAD_THRESHOLD_MM ? NARROW_LINE_PAD_DIAMETER_MM : DEFAULT_PAD_DIAMETER_MM;
}

function preferredWireSpacingMm(params: HeaterRouteParams, lineWidthMm: number): number {
	return Math.max(params.minSpacingMm, lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO);
}

function edgeBalancedPitch(lineWidthMm: number, crossLengthMm: number, targetPitchMm: number): number {
	const count = Math.max(2, Math.floor((crossLengthMm + lineWidthMm) / Math.max(targetPitchMm, 0.001)) - 1);
	return (crossLengthMm + lineWidthMm) / (count + 1);
}

function edgeBalancedCenterInsetMm(lineWidthMm: number, crossLengthMm: number, targetPitchMm: number): number {
	const pitchMm = edgeBalancedPitch(lineWidthMm, crossLengthMm, targetPitchMm);
	return Math.max(lineWidthMm / 2, pitchMm - lineWidthMm / 2);
}

function targetAutoBoardLineLength(params: HeaterRouteParams, resistanceOhm: number): number {
	return Math.max(1, params.groupCount)
		* lineLengthRatio(resistanceOhm, params.materialThicknessMm, params.materialResistivity)
		* params.lineWidthMm;
}

function autoBoardBaseParams(base: HeaterRouteParams, lineWidthMm: number, boardEdgeClearanceMm: number): HeaterRouteParams {
	if (base.traceShapeMode === 'gridExpansion') {
		return {
			...structuredClone(base),
			optimizationMode: 'resistance',
			traceShapeMode: base.traceShapeMode,
			lineWidthMm: base.lineWidthMode === 'fixed' ? lineWidthMm : base.lineWidthMm,
			marginMm: boardEdgeClearanceMm,
		};
	}
	return {
		...structuredClone(base),
		spacingMode: 'auto',
		lineWidthMode: 'fixed',
		optimizationMode: 'resistance',
		traceShapeMode: base.traceShapeMode,
		lineWidthMm,
		marginMm: boardEdgeClearanceMm,
	};
}

function autoBoardRouteMarginMm(params: HeaterRouteParams, area: RectArea): number {
	const widthMm = Math.abs(area.x2 - area.x1);
	const heightMm = Math.abs(area.y2 - area.y1);
	const base = Math.max(params.marginMm, Math.max(widthMm, heightMm) / 100);
	if (params.productType === 'silicone') {
		return Math.min(5, Math.max(2.5, base));
	}
	if (params.productType === 'pi') {
		return Math.min(5, Math.max(1, base));
	}
	return Math.max(0, base);
}

function rectFromSize(originX: number, originY: number, widthMm: number, heightMm: number): RectArea {
	return {
		x1: originX,
		y1: originY,
		x2: originX + widthMm,
		y2: originY + heightMm,
	};
}

function circleRing(center: Point, radiusMm: number, segments = CIRCLE_OUTLINE_SEGMENTS): Point[] {
	const points: Point[] = [];
	for (let index = 0; index < segments; index += 1) {
		const angle = (Math.PI * 2 * index) / segments;
		points.push({
			x: center.x + Math.cos(angle) * radiusMm,
			y: center.y + Math.sin(angle) * radiusMm,
		});
	}
	points.push(points[0]);
	return points;
}

function circleAreaShape(center: Point, radiusMm: number, source: HeatingAreaShape['source'] = 'selected'): HeatingAreaShape {
	return areaShapeFromRing(circleRing(center, radiusMm), source);
}

function plannedPad(
	pointX: number,
	pointY: number,
	padNumber: string,
	netName: string,
	diameterMm: number,
	drillMm: number,
): AutoBoardSetupPlan['startPad'] {
	const anchor: PadAnchor = {
		point: {
			x: pointX,
			y: pointY,
		},
		primitiveId: `auto-${padNumber}`,
		padNumber,
		netName,
		diameterMm,
		isRound: true,
	};
	return {
		anchor,
		diameterMm,
		drillMm,
	};
}

function terminalSide(value: AutoBoardSetupOptions['terminalSide']): AutoBoardTerminalSide {
	return value === 'left' || value === 'right' || value === 'top' || value === 'bottom' || value === 'diagonal' || value === 'sameSide'
		? value
		: DEFAULT_TERMINAL_SIDE;
}

function plannedPadCenters(
	side: AutoBoardTerminalSide,
	originX: number,
	originY: number,
	boardWidthMm: number,
	boardHeightMm: number,
	padCenterInsetMm: number,
	padCenterGapMm: number,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
	const centerX = originX + boardWidthMm / 2;
	const centerY = originY + boardHeightMm / 2;
	const halfGap = padCenterGapMm / 2;
	switch (side) {
		case 'diagonal':
			return {
				start: { x: originX + padCenterInsetMm, y: originY + padCenterInsetMm },
				end: { x: originX + boardWidthMm - padCenterInsetMm, y: originY + boardHeightMm - padCenterInsetMm },
			};
		case 'sameSide':
			return {
				start: { x: originX + padCenterInsetMm, y: originY + padCenterInsetMm },
				end: { x: originX + boardWidthMm - padCenterInsetMm, y: originY + padCenterInsetMm },
			};
		case 'right':
			return {
				start: { x: originX + boardWidthMm - padCenterInsetMm, y: centerY - halfGap },
				end: { x: originX + boardWidthMm - padCenterInsetMm, y: centerY + halfGap },
			};
		case 'top':
			return {
				start: { x: centerX - halfGap, y: originY + boardHeightMm - padCenterInsetMm },
				end: { x: centerX + halfGap, y: originY + boardHeightMm - padCenterInsetMm },
			};
		case 'bottom':
			return {
				start: { x: centerX - halfGap, y: originY + padCenterInsetMm },
				end: { x: centerX + halfGap, y: originY + padCenterInsetMm },
			};
		case 'left':
		default:
			return {
				start: { x: originX + padCenterInsetMm, y: centerY - halfGap },
				end: { x: originX + padCenterInsetMm, y: centerY + halfGap },
			};
	}
}

function clampPadCenterToRectBoard(point: Point, area: RectArea, padDiameterMm: number): Point {
	const radiusMm = padOuterRadiusMm(padDiameterMm);
	const left = Math.min(area.x1, area.x2) + radiusMm;
	const right = Math.max(area.x1, area.x2) - radiusMm;
	const top = Math.min(area.y1, area.y2) + radiusMm;
	const bottom = Math.max(area.y1, area.y2) - radiusMm;
	if (left > right || top > bottom) {
		return point;
	}
	return {
		x: Math.min(Math.max(point.x, left), right),
		y: Math.min(Math.max(point.y, top), bottom),
	};
}

function padRingLineWidthMm(padDiameterMm: number): number {
	return padDiameterMm < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
}

function padOuterRadiusMm(padDiameterMm: number): number {
	return Math.max(0, padDiameterMm / 2 + padRingLineWidthMm(padDiameterMm));
}

function plannedCircularPadCenters(
	side: AutoBoardTerminalSide,
	centerX: number,
	centerY: number,
	radiusMm: number,
	padCenterInsetMm: number,
	padCenterGapMm: number,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
	const halfGap = padCenterGapMm / 2;
	const innerRadius = Math.max(0, radiusMm - padCenterInsetMm);
	const axisOffset = Math.sqrt(Math.max(0, innerRadius * innerRadius - halfGap * halfGap));
	switch (side) {
		case 'diagonal':
			return {
				start: { x: centerX - axisOffset, y: centerY - halfGap },
				end: { x: centerX + axisOffset, y: centerY + halfGap },
			};
		case 'sameSide':
			return {
				start: { x: centerX - axisOffset, y: centerY - halfGap },
				end: { x: centerX + axisOffset, y: centerY - halfGap },
			};
		case 'right':
			return {
				start: { x: centerX + axisOffset, y: centerY - halfGap },
				end: { x: centerX + axisOffset, y: centerY + halfGap },
			};
		case 'top':
			return {
				start: { x: centerX - halfGap, y: centerY + axisOffset },
				end: { x: centerX + halfGap, y: centerY + axisOffset },
			};
		case 'bottom':
			return {
				start: { x: centerX - halfGap, y: centerY - axisOffset },
				end: { x: centerX + halfGap, y: centerY - axisOffset },
			};
		case 'left':
		default:
			return {
				start: { x: centerX - axisOffset, y: centerY - halfGap },
				end: { x: centerX - axisOffset, y: centerY + halfGap },
			};
	}
}

function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function routePointsFromSegments(segments: Segment[]): Point[] {
	const first = segments[0];
	if (!first) {
		return [];
	}
	const points: Point[] = [{ ...first.start }, { ...first.end }];
	for (const segment of segments.slice(1)) {
		points.push({ ...segment.end });
	}
	return points;
}

function pathLength(points: Point[]): number {
	let total = 0;
	for (let index = 1; index < points.length; index += 1) {
		total += distance(points[index - 1], points[index]);
	}
	return total;
}

function interpolatePointAtDistance(points: Point[], targetDistanceMm: number): Point {
	let travelledMm = 0;
	for (let index = 1; index < points.length; index += 1) {
		const start = points[index - 1];
		const end = points[index];
		const segmentLengthMm = distance(start, end);
		if (segmentLengthMm <= 0.001) {
			continue;
		}
		if (travelledMm + segmentLengthMm >= targetDistanceMm) {
			const ratio = Math.max(0, Math.min(1, (targetDistanceMm - travelledMm) / segmentLengthMm));
			return {
				x: start.x + (end.x - start.x) * ratio,
				y: start.y + (end.y - start.y) * ratio,
			};
		}
		travelledMm += segmentLengthMm;
	}
	return points[points.length - 1] ?? { x: 0, y: 0 };
}

function pointFitsInternalPad(point: Point, bounds: HeatingAreaShape['bounds'], padDiameterMm: number, lineWidthMm: number): boolean {
	const clearanceMm = padDiameterMm / 2 + lineWidthMm / 2;
	return point.x >= bounds.left + clearanceMm
		&& point.x <= bounds.right - clearanceMm
		&& point.y >= bounds.top + clearanceMm
		&& point.y <= bounds.bottom - clearanceMm;
}

function findInternalPadDistanceFromStart(
	points: Point[],
	bounds: HeatingAreaShape['bounds'],
	padDiameterMm: number,
	lineWidthMm: number,
	fromEnd = false,
): number | undefined {
	const totalLengthMm = pathLength(points);
	const stepMm = Math.max(0.25, lineWidthMm / 2);
	for (let offsetMm = 0; offsetMm <= totalLengthMm; offsetMm += stepMm) {
		const distanceMm = fromEnd ? totalLengthMm - offsetMm : offsetMm;
		const point = interpolatePointAtDistance(points, distanceMm);
		if (pointFitsInternalPad(point, bounds, padDiameterMm, lineWidthMm)) {
			return distanceMm;
		}
	}
	return undefined;
}

function slicePathBetweenDistances(points: Point[], startDistanceMm: number, endDistanceMm: number): Point[] {
	const startMm = Math.max(0, Math.min(startDistanceMm, endDistanceMm));
	const endMm = Math.max(startMm, Math.max(startDistanceMm, endDistanceMm));
	const sliced: Point[] = [interpolatePointAtDistance(points, startMm)];
	let travelledMm = 0;
	for (let index = 1; index < points.length; index += 1) {
		const start = points[index - 1];
		const end = points[index];
		const segmentLengthMm = distance(start, end);
		const segmentStartMm = travelledMm;
		const segmentEndMm = travelledMm + segmentLengthMm;
		travelledMm = segmentEndMm;
		if (segmentLengthMm <= 0.001 || segmentEndMm <= startMm || segmentStartMm >= endMm) {
			continue;
		}
		if (segmentEndMm < endMm) {
			sliced.push({ ...end });
		}
	}
	sliced.push(interpolatePointAtDistance(points, endMm));
	return sliced;
}

function pathSamples(points: Point[], stepMm: number): Array<{ point: Point; distanceMm: number }> {
	const totalLengthMm = pathLength(points);
	const samples: Array<{ point: Point; distanceMm: number }> = [];
	for (let distanceMm = 0; distanceMm <= totalLengthMm; distanceMm += stepMm) {
		samples.push({
			point: interpolatePointAtDistance(points, distanceMm),
			distanceMm,
		});
	}
	if (!samples.length || samples[samples.length - 1].distanceMm < totalLengthMm) {
		samples.push({
			point: interpolatePointAtDistance(points, totalLengthMm),
			distanceMm: totalLengthMm,
		});
	}
	return samples;
}

function bestConnectorDistancesForPads(
	points: Point[],
	params: HeaterRouteParams,
	startPad: AutoBoardSetupPlan['startPad'],
	endPad: AutoBoardSetupPlan['endPad'],
): { startDistanceMm: number; endDistanceMm: number } | undefined {
	const totalLengthMm = pathLength(points);
	if (totalLengthMm <= 0.001) {
		return undefined;
	}
	const stepMm = Math.max(0.5, params.lineWidthMm / 2);
	const minSeparationMm = Math.max(totalLengthMm * 0.35, (startPad.diameterMm + endPad.diameterMm) * 2);
	const padDiameterMm = Math.max(startPad.diameterMm, endPad.diameterMm);
	const samples = pathSamples(points, stepMm).filter(sample =>
		pointFitsInternalPad(sample.point, params.areaShape.bounds, padDiameterMm, params.lineWidthMm));
	let best: { startDistanceMm: number; endDistanceMm: number; score: number } | undefined;
	for (const start of samples) {
		for (const end of samples) {
			if (end.distanceMm - start.distanceMm < minSeparationMm) {
				continue;
			}
			const score = distance(start.point, startPad.anchor.point)
				+ distance(end.point, endPad.anchor.point)
				+ Math.abs(start.distanceMm / totalLengthMm - 0.18) * params.lineWidthMm * 2
				+ Math.abs(end.distanceMm / totalLengthMm - 0.82) * params.lineWidthMm * 2;
			if (!best || score < best.score) {
				best = {
					startDistanceMm: start.distanceMm,
					endDistanceMm: end.distanceMm,
					score,
				};
			}
		}
	}
	return best;
}

function segmentsFromPoints(points: Point[], template: Segment[]): Segment[] {
	const layer = template[0]?.layer ?? 'top';
	const role = template[0]?.role ?? 'heater';
	const segments: Segment[] = [];
	for (let index = 1; index < points.length; index += 1) {
		if (distance(points[index - 1], points[index]) > 0.001) {
			segments.push({
				start: points[index - 1],
				end: points[index],
				layer,
				role,
			});
		}
	}
	return segments;
}

function routeWithFreeEndpointPads(
	route: ReturnType<typeof generateHeaterRoute>,
	params: HeaterRouteParams,
	startPad: AutoBoardSetupPlan['startPad'],
	endPad: AutoBoardSetupPlan['endPad'],
): ReturnType<typeof generateHeaterRoute> {
	const points = routePointsFromSegments(route.topLayerSegments);
	if (points.length >= 2) {
		startPad.anchor.point = points[0];
		endPad.anchor.point = points[points.length - 1];
	}
	return route;
}

function routeWithSameSideInternalPads(
	route: ReturnType<typeof generateHeaterRoute>,
	params: HeaterRouteParams,
	startPad: AutoBoardSetupPlan['startPad'],
	endPad: AutoBoardSetupPlan['endPad'],
): ReturnType<typeof generateHeaterRoute> {
	const points = routePointsFromSegments(route.topLayerSegments);
	const totalLengthMm = pathLength(points);
	if (points.length < 2 || totalLengthMm <= 0.001) {
		return route;
	}
	const connectorDistances = bestConnectorDistancesForPads(points, params, startPad, endPad);
	const startDistanceMm = connectorDistances?.startDistanceMm
		?? findInternalPadDistanceFromStart(points, params.areaShape.bounds, startPad.diameterMm, params.lineWidthMm, false)
		?? totalLengthMm * 0.08;
	const endDistanceMm = connectorDistances?.endDistanceMm
		?? findInternalPadDistanceFromStart(points, params.areaShape.bounds, endPad.diameterMm, params.lineWidthMm, true)
		?? totalLengthMm * 0.92;
	if (endDistanceMm - startDistanceMm <= Math.max(startPad.diameterMm, endPad.diameterMm, params.lineWidthMm * 4)) {
		return route;
	}
	const slicedPoints = slicePathBetweenDistances(points, startDistanceMm, endDistanceMm);
	const segments = segmentsFromPoints(slicedPoints, route.topLayerSegments);
	const trimmedLengthMm = pathLength(slicedPoints);
	startPad.anchor.point = slicedPoints[0];
	endPad.anchor.point = slicedPoints[slicedPoints.length - 1];
	const metrics = {
		...route.metrics,
		singleLayerHeaterLengthMm: trimmedLengthMm,
		singleLayerLengthMm: trimmedLengthMm,
		totalLengthMm: params.doubleLayer ? trimmedLengthMm * 2 : trimmedLengthMm,
	};
	const estimatedResistanceOhm = resistanceFromGeometry(
		trimmedLengthMm,
		params.lineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalentResistanceOhm = params.doubleLayer ? estimatedResistanceOhm / 2 : estimatedResistanceOhm;
	const estimatedPowerW = (params.voltageV * params.voltageV) / Math.max(equivalentResistanceOhm, 0.001);
	return {
		...route,
		segments,
		topLayerSegments: segments,
		bottomLayerSegments: [],
		metrics,
		spacingOption: {
			...route.spacingOption,
			estimatedLengthMm: trimmedLengthMm,
			estimatedResistanceOhm: equivalentResistanceOhm,
			estimatedPowerW,
			powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW,
		},
	};
}

function buildPlanForSize(
	baseParams: HeaterRouteParams,
	options: Required<Pick<AutoBoardSetupOptions, 'lineWidthMm' | 'boardEdgeClearanceMm' | 'padDiameterMm' | 'padDrillMm' | 'padToPadMinGapMm' | 'terminalSide'>>,
	originX: number,
	originY: number,
	heatingWidthMm: number,
	heatingHeightMm: number,
	targetResistanceOhm: number,
	targetLineLengthMm: number,
	padCentersOverride?: { start: Point; end: Point },
	ignorePadLeadChannel = false,
	freeRouteEndpoints = false,
): AutoBoardSetupPlan {
	const circularBoard = baseParams.traceShapeMode === 'circular';
	const circularTraceDiameterMm = Math.max(heatingWidthMm, heatingHeightMm);
	const boardWidthMm = circularBoard
		? circularTraceDiameterMm + (options.boardEdgeClearanceMm + options.lineWidthMm / 2) * 2
		: heatingWidthMm + options.boardEdgeClearanceMm * 2;
	const boardHeightMm = circularBoard
		? boardWidthMm
		: heatingHeightMm + options.boardEdgeClearanceMm * 2;
	const boardArea = rectFromSize(originX, originY, boardWidthMm, boardHeightMm);
	const heatingArea = rectFromSize(
		originX + options.boardEdgeClearanceMm,
		originY + options.boardEdgeClearanceMm,
		heatingWidthMm,
		heatingHeightMm,
	);
	const routeMarginMm = autoBoardRouteMarginMm(baseParams, boardArea);
	const targetPitchMm = options.lineWidthMm + preferredWireSpacingMm(baseParams, options.lineWidthMm);
	const terminalCrossLengthMm = options.terminalSide === 'top' || options.terminalSide === 'bottom'
		? boardWidthMm
		: boardHeightMm;
	const balancedPadCenterInsetMm = edgeBalancedCenterInsetMm(options.lineWidthMm, terminalCrossLengthMm, targetPitchMm);
	const safePadCenterInsetMm = padOuterRadiusMm(options.padDiameterMm) + options.lineWidthMm + options.boardEdgeClearanceMm;
	let padCenterInsetMm = circularBoard
		? Math.max(routeMarginMm + options.lineWidthMm / 2, safePadCenterInsetMm)
		: Math.max(balancedPadCenterInsetMm, safePadCenterInsetMm);
	const padCenterGapMm = circularBoard
		? Math.max(options.padDiameterMm + options.lineWidthMm + preferredWireSpacingMm(baseParams, options.lineWidthMm), options.padDiameterMm * 2)
		: Math.max(options.padToPadMinGapMm, options.padDiameterMm + options.boardEdgeClearanceMm);
	const center = { x: originX + boardWidthMm / 2, y: originY + boardHeightMm / 2 };
	const boardRadiusMm = boardWidthMm / 2;
	const boardOutlineShape = circularBoard
		? circleAreaShape(center, boardRadiusMm, 'selected')
		: rectToAreaShape(boardArea, 'selected');
	const buildPads = (centerInsetMm: number): { startPad: AutoBoardSetupPlan['startPad']; endPad: AutoBoardSetupPlan['endPad'] } => {
		const padCenters = padCentersOverride ?? (circularBoard
			? plannedCircularPadCenters(
					options.terminalSide,
					center.x,
					center.y,
					boardRadiusMm,
					centerInsetMm,
					padCenterGapMm,
				)
			: plannedPadCenters(
					options.terminalSide,
					originX,
					originY,
					boardWidthMm,
					boardHeightMm,
					centerInsetMm,
					padCenterGapMm,
				));
		const safePadCenters = {
			start: clampPadCenterToRectBoard(padCenters.start, boardArea, options.padDiameterMm),
			end: clampPadCenterToRectBoard(padCenters.end, boardArea, options.padDiameterMm),
		};
		return {
			startPad: plannedPad(
				safePadCenters.start.x,
				safePadCenters.start.y,
				'1',
				baseParams.netName,
				options.padDiameterMm,
				options.padDrillMm,
			),
			endPad: plannedPad(
				safePadCenters.end.x,
				safePadCenters.end.y,
				'2',
				baseParams.netName,
				options.padDiameterMm,
				options.padDrillMm,
			),
		};
	};
	let { startPad, endPad } = buildPads(padCenterInsetMm);
	const buildParams = (): HeaterRouteParams => {
		const routeStartPoint = freeRouteEndpoints
			? { x: boardOutlineShape.bounds.left, y: boardOutlineShape.bounds.top }
			: startPad.anchor.point;
		const routeEndPoint = freeRouteEndpoints
			? { x: boardOutlineShape.bounds.right, y: boardOutlineShape.bounds.bottom }
			: endPad.anchor.point;
		return {
			...baseParams,
			area: boardArea,
			areaShape: boardOutlineShape,
			startPoint: routeStartPoint,
			endPoint: routeEndPoint,
			startPad: freeRouteEndpoints ? undefined : startPad.anchor,
			endPad: freeRouteEndpoints ? undefined : endPad.anchor,
			ignorePadLeadChannel,
			freeRouteEndpoints,
		};
	};
	const buildRoute = (routeParams: HeaterRouteParams): ReturnType<typeof generateHeaterRoute> => {
		const routingParams: HeaterRouteParams = {
			...routeParams,
			forcedOrientation: freeRouteEndpoints
				? options.terminalSide === 'diagonal' ? 'horizontal' : 'vertical'
				: undefined,
		};
		const generatedRoute = generateHeaterRoute(routingParams);
		return freeRouteEndpoints
			? routeWithFreeEndpointPads(generatedRoute, routeParams, startPad, endPad)
			: ignorePadLeadChannel && options.terminalSide === 'sameSide'
				? routeWithSameSideInternalPads(generatedRoute, routeParams, startPad, endPad)
				: generatedRoute;
	};
	let params = buildParams();
	let route = buildRoute(params);
	if (!padCentersOverride && !circularBoard && !freeRouteEndpoints) {
		const balancedInsetMm = Math.max(options.lineWidthMm / 2, route.metrics.pitchMm - options.lineWidthMm / 2);
		// The grid pitch may refine the preferred pad position, but it must never
		// pull a pad's outer ring or its lead back toward the board edge.
		const protectedInsetMm = Math.max(
			balancedInsetMm,
			padOuterRadiusMm(options.padDiameterMm) + options.lineWidthMm + options.boardEdgeClearanceMm,
		);
		if (Math.abs(protectedInsetMm - padCenterInsetMm) > 0.001) {
			padCenterInsetMm = protectedInsetMm;
			({ startPad, endPad } = buildPads(padCenterInsetMm));
			params = buildParams();
			route = buildRoute(params);
		}
	}
	if (freeRouteEndpoints) {
		params.startPoint = startPad.anchor.point;
		params.endPoint = endPad.anchor.point;
		params.startPad = startPad.anchor;
		params.endPad = endPad.anchor;
	}
	assertSerpentinePadClearance(params, route);
	const actualLineLengthMm = route.metrics.singleLayerLengthMm;
	const singleLayerResistanceOhm = resistanceFromGeometry(
		actualLineLengthMm,
		params.lineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalentResistanceOhm = params.doubleLayer ? singleLayerResistanceOhm / 2 : singleLayerResistanceOhm;
	const estimatedPowerW = (params.voltageV * params.voltageV) / Math.max(equivalentResistanceOhm, 0.001);
	const padAxisLengthMm = options.terminalSide === 'top' || options.terminalSide === 'bottom'
		? boardWidthMm
		: boardHeightMm;
	const warnings = [
		...route.warnings,
		...(padAxisLengthMm - padCenterInsetMm * 2 < padCenterGapMm ? ['heater.warning.autoBoardPadsClose'] : []),
	];

	return {
		params,
		boardArea,
		heatingArea,
		boardShape: circularBoard ? 'circular' : 'rectangular',
		boardOutlineShape,
		startPad,
		endPad,
		targetResistanceOhm,
		targetLineLengthMm,
		actualLineLengthMm,
		estimatedPowerW,
		powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW,
		boardEdgeClearanceMm: options.boardEdgeClearanceMm,
		route,
		warnings: [...new Set(warnings)],
	};
}

function evaluateCandidate(
	baseParams: HeaterRouteParams,
	options: Required<Pick<AutoBoardSetupOptions, 'lineWidthMm' | 'boardEdgeClearanceMm' | 'padDiameterMm' | 'padDrillMm' | 'padToPadMinGapMm' | 'terminalSide'>>,
	originX: number,
	originY: number,
	ratio: number,
	scale: number,
	areaEstimateMm2: number,
	targetResistanceOhm: number,
	targetLineLengthMm: number,
): CandidatePlan | undefined {
	const rawWidthMm = Math.sqrt(areaEstimateMm2 * ratio) * scale;
	const rawHeightMm = Math.sqrt(areaEstimateMm2 / ratio) * scale;
	const pitchMm = options.lineWidthMm + preferredWireSpacingMm(baseParams, options.lineWidthMm);
	const minPadAxisBoardLengthMm = options.boardEdgeClearanceMm * 2
		+ (options.boardEdgeClearanceMm + options.padDiameterMm / 2) * 2
		+ Math.max(options.padToPadMinGapMm, options.padDiameterMm + options.boardEdgeClearanceMm);
	const minHeatingWidthMm = Math.max(pitchMm * 6, options.lineWidthMm * 8);
	const minHeatingHeightMm = Math.max(pitchMm * 3, options.lineWidthMm * 8);
	const terminalOnHorizontalEdge = options.terminalSide === 'top' || options.terminalSide === 'bottom';
	const heatingWidthMm = Math.max(rawWidthMm, minHeatingWidthMm);
	const heatingHeightMm = Math.max(rawHeightMm, minHeatingHeightMm);
	const constrainedHeatingWidthMm = terminalOnHorizontalEdge
		? Math.max(heatingWidthMm, minPadAxisBoardLengthMm - options.boardEdgeClearanceMm * 2)
		: heatingWidthMm;
	const constrainedHeatingHeightMm = terminalOnHorizontalEdge
		? heatingHeightMm
		: Math.max(heatingHeightMm, minPadAxisBoardLengthMm - options.boardEdgeClearanceMm * 2);

	try {
		const plan = buildPlanForSize(
			baseParams,
			options,
			originX,
			originY,
			constrainedHeatingWidthMm,
			constrainedHeatingHeightMm,
			targetResistanceOhm,
			targetLineLengthMm,
		);
		const lineLengthError = Math.abs(plan.actualLineLengthMm - targetLineLengthMm) / Math.max(targetLineLengthMm, 0.001);
		const aspectPenalty = Math.abs(Math.log(ratio)) * 0.015;
		return {
			plan,
			score: Math.abs(plan.powerErrorRatio) + lineLengthError * 0.25 + aspectPenalty,
		};
	}
	catch {
		return undefined;
	}
}

function fixedRectangularBoardPlan(
	baseParams: HeaterRouteParams,
	options: Required<Pick<AutoBoardSetupOptions, 'lineWidthMm' | 'boardEdgeClearanceMm' | 'padDiameterMm' | 'padDrillMm' | 'padToPadMinGapMm' | 'terminalSide'>>,
	originX: number,
	originY: number,
	boardWidthMm: number,
	boardHeightMm: number,
	targetResistanceOhm: number,
	targetLineLengthMm: number,
): AutoBoardSetupPlan {
	const edgeClearanceMm = baseParams.traceShapeMode === 'circular'
		? (options.boardEdgeClearanceMm + options.lineWidthMm / 2) * 2
		: options.boardEdgeClearanceMm * 2;
	const heatingWidthMm = Math.max(
		options.lineWidthMm,
		boardWidthMm - edgeClearanceMm,
	);
	const heatingHeightMm = Math.max(
		options.lineWidthMm,
		boardHeightMm - edgeClearanceMm,
	);
	const padCentersOverride = baseParams.traceShapeMode === 'circular'
		? {
				start: baseParams.startPad?.point ?? baseParams.startPoint,
				end: baseParams.endPad?.point ?? baseParams.endPoint,
			}
		: undefined;
	const useFreeEndpointPads = !padCentersOverride && (options.terminalSide === 'diagonal' || options.terminalSide === 'sameSide');
	const useInternalPads = false;
	return buildPlanForSize(
		baseParams,
		options,
		originX,
		originY,
		heatingWidthMm,
		heatingHeightMm,
		targetResistanceOhm,
		targetLineLengthMm,
		padCentersOverride,
		useFreeEndpointPads || useInternalPads,
		useFreeEndpointPads,
	);
}

export function planAutoBoardSetup(
	base: HeaterRouteParams = DEFAULT_PARAMS,
	options: AutoBoardSetupOptions = {},
): AutoBoardSetupPlan {
	const lineWidthMm = positiveNumber(options.lineWidthMm, DEFAULT_AUTO_LINE_WIDTH_MM);
	const boardEdgeClearanceMm = positiveNumber(options.boardEdgeClearanceMm, DEFAULT_BOARD_EDGE_CLEARANCE_MM);
	const padDiameterMm = positiveNumber(options.padDiameterMm, defaultPadDiameterMm(lineWidthMm));
	const padDrillMm = positiveNumber(options.padDrillMm, DEFAULT_PAD_DRILL_MM);
	const padToPadMinGapMm = positiveNumber(options.padToPadMinGapMm, Math.max(padDiameterMm * 2, lineWidthMm * 4));
	const selectedTerminalSide = terminalSide(options.terminalSide);
	const defaultAspectRatio = base.traceShapeMode === 'circular'
		? DEFAULT_CIRCULAR_ASPECT_RATIO
		: DEFAULT_RECTANGULAR_ASPECT_RATIO;
	const aspectRatios = (options.aspectRatios?.length ? options.aspectRatios : [defaultAspectRatio])
		.map(ratio => positiveNumber(ratio, 1));
	const originX = options.origin?.x ?? 0;
	const originY = options.origin?.y ?? 0;
	const baseParams = autoBoardBaseParams(base, lineWidthMm, boardEdgeClearanceMm);
	const targetResistanceOhm = resistanceFromPower(baseParams.voltageV, baseParams.targetPowerW);
	const targetSingleLayerResistanceOhm = baseParams.doubleLayer ? targetResistanceOhm * 2 : targetResistanceOhm;
	const targetLineLengthMm = targetAutoBoardLineLength(baseParams, targetSingleLayerResistanceOhm);
	const pitchMm = lineWidthMm + preferredWireSpacingMm(baseParams, lineWidthMm);
	const areaEstimateMm2 = Math.max(targetLineLengthMm * pitchMm, lineWidthMm * lineWidthMm * 64);
	const normalizedOptions = { lineWidthMm, boardEdgeClearanceMm, padDiameterMm, padDrillMm, padToPadMinGapMm, terminalSide: selectedTerminalSide };
	const fixedBoardWidthMm = positiveNumber(options.boardWidthMm, 0);
	const fixedBoardHeightMm = positiveNumber(options.boardHeightMm, 0);
	if ((options.fixedBoardSize || baseParams.traceShapeMode !== 'circular') && fixedBoardWidthMm > 0 && fixedBoardHeightMm > 0) {
		return fixedRectangularBoardPlan(
			baseParams,
			normalizedOptions,
			originX,
			originY,
			fixedBoardWidthMm,
			fixedBoardHeightMm,
			targetResistanceOhm,
			targetLineLengthMm,
		);
	}
	let best: CandidatePlan | undefined;

	for (const ratio of aspectRatios) {
		let lowScale = 0.25;
		let highScale = 1;
		let highCandidate = evaluateCandidate(
			baseParams,
			normalizedOptions,
			originX,
			originY,
			ratio,
			highScale,
			areaEstimateMm2,
			targetResistanceOhm,
			targetLineLengthMm,
		);

		for (
			let expansion = 0;
			expansion < MAX_SCALE_EXPANSIONS && (!highCandidate || highCandidate.plan.actualLineLengthMm < targetLineLengthMm);
			expansion += 1
		) {
			lowScale = highScale;
			highScale *= 1.5;
			highCandidate = evaluateCandidate(
				baseParams,
				normalizedOptions,
				originX,
				originY,
				ratio,
				highScale,
				areaEstimateMm2,
				targetResistanceOhm,
				targetLineLengthMm,
			);
		}

		for (let step = 0; step < SCALE_SEARCH_STEPS; step += 1) {
			const scale = (lowScale + highScale) / 2;
			const candidate = evaluateCandidate(
				baseParams,
				normalizedOptions,
				originX,
				originY,
				ratio,
				scale,
				areaEstimateMm2,
				targetResistanceOhm,
				targetLineLengthMm,
			);
			if (!candidate) {
				lowScale = scale;
				continue;
			}
			if (!best || candidate.score < best.score) {
				best = candidate;
			}
			if (candidate.plan.actualLineLengthMm < targetLineLengthMm) {
				lowScale = scale;
			}
			else {
				highScale = scale;
			}
		}
	}

	if (!best) {
		throw new Error('heater.error.noSpacingSolution');
	}

	return best.plan;
}
