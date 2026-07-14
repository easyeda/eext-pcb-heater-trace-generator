import type { AutoBoardSetupOptions, AutoBoardSetupPlan, HeaterRouteParams, HeatingAreaShape, RectArea } from '../types';
import { planAutoBoardSetup } from '../autoBoard';
import { mmToPcbUnit } from '../units';
import { BOARD_OUTLINE_LINE_LAYER } from './constants';
import { assertPcbDocument } from './document';
import { createPadRings } from './padRings';
import { extractPrimitiveId } from './primitives';

const BOARD_OUTLINE_LINE_WIDTH_MM = 0.15;
const PROFILE_PREFIX = '[heater-profile]';

function profileLog(message: string, data?: Record<string, unknown>): void {
	if (data === undefined) {
		console.warn(PROFILE_PREFIX, message);
		return;
	}
	console.warn(PROFILE_PREFIX, message, data);
}

function profileDone(message: string, startedAt: number, data?: Record<string, unknown>): void {
	profileLog(message, {
		ms: Math.round(performance.now() - startedAt),
		...(data ?? {}),
	});
}

export interface CreatedAutoBoardSetup {
	plan: AutoBoardSetupPlan;
	boardOutlineIds: string[];
	padIds: string[];
	padRingIds: string[];
}

type PolygonSourceItem = 'L' | 'ARC' | 'CARC' | 'C' | 'R' | 'CIRCLE' | number;
type PolygonSource = PolygonSourceItem[];

function boardOutlinePolygonSource(area: RectArea): PolygonSource {
	const left = mmToPcbUnit(Math.min(area.x1, area.x2));
	const right = mmToPcbUnit(Math.max(area.x1, area.x2));
	const top = mmToPcbUnit(Math.min(area.y1, area.y2));
	const bottom = mmToPcbUnit(Math.max(area.y1, area.y2));
	return [
		left,
		top,
		'L',
		right,
		top,
		right,
		bottom,
		left,
		bottom,
		left,
		top,
	];
}

async function createPolylineBoardOutline(source: PolygonSource): Promise<string | undefined> {
	const polygon = eda.pcb_MathPolygon.createPolygon(source as TPCB_PolygonSourceArray);
	if (!polygon) {
		return undefined;
	}
	const startedAt = performance.now();
	profileLog('autoBoard.polylineOutline:create:start');
	const primitive = await eda.pcb_PrimitivePolyline.create(
		'',
		BOARD_OUTLINE_LINE_LAYER,
		polygon,
		mmToPcbUnit(BOARD_OUTLINE_LINE_WIDTH_MM),
		false,
	);
	const id = extractPrimitiveId(primitive);
	profileDone('autoBoard.polylineOutline:create:done', startedAt, { hasId: Boolean(id) });
	return id;
}

async function createBoardOutline(area: RectArea): Promise<string[]> {
	const startedAt = performance.now();
	profileLog('autoBoard.boardOutline:start', {
		widthMm: Math.abs(area.x2 - area.x1),
		heightMm: Math.abs(area.y2 - area.y1),
	});
	const id = await createPolylineBoardOutline(boardOutlinePolygonSource(area));
	if (id) {
		profileDone('autoBoard.boardOutline:done', startedAt, { ids: 1, mode: 'polyline' });
		return [id];
	}
	const ids = await createBoardOutlineShape({
		kind: 'polygon',
		source: 'selected',
		bounds: {
			left: Math.min(area.x1, area.x2),
			right: Math.max(area.x1, area.x2),
			top: Math.min(area.y1, area.y2),
			bottom: Math.max(area.y1, area.y2),
			width: Math.abs(area.x2 - area.x1),
			height: Math.abs(area.y2 - area.y1),
			centerX: (area.x1 + area.x2) / 2,
			centerY: (area.y1 + area.y2) / 2,
		},
		rings: [[
			{ x: Math.min(area.x1, area.x2), y: Math.min(area.y1, area.y2) },
			{ x: Math.max(area.x1, area.x2), y: Math.min(area.y1, area.y2) },
			{ x: Math.max(area.x1, area.x2), y: Math.max(area.y1, area.y2) },
			{ x: Math.min(area.x1, area.x2), y: Math.max(area.y1, area.y2) },
			{ x: Math.min(area.x1, area.x2), y: Math.min(area.y1, area.y2) },
		]],
	});
	profileDone('autoBoard.boardOutline:done', startedAt, { ids: ids.length, mode: 'lineFallback' });
	return ids;
}

function shapeOutlineSegments(shape: HeatingAreaShape): Array<{
	startX: number;
	startY: number;
	endX: number;
	endY: number;
}> {
	const ring = shape.rings[0] ?? [];
	const segments: Array<{
		startX: number;
		startY: number;
		endX: number;
		endY: number;
	}> = [];
	for (let index = 1; index < ring.length; index += 1) {
		segments.push({
			startX: mmToPcbUnit(ring[index - 1].x),
			startY: mmToPcbUnit(ring[index - 1].y),
			endX: mmToPcbUnit(ring[index].x),
			endY: mmToPcbUnit(ring[index].y),
		});
	}
	return segments;
}

async function createBoardOutlineShape(shape: HeatingAreaShape): Promise<string[]> {
	const ids: string[] = [];
	const segments = shapeOutlineSegments(shape);
	for (const [index, segment] of segments.entries()) {
		const startedAt = performance.now();
		profileLog('autoBoard.boardOutlineLine:create:start', { index, total: segments.length });
		const primitive = await eda.pcb_PrimitiveLine.create(
			'',
			BOARD_OUTLINE_LINE_LAYER,
			segment.startX,
			segment.startY,
			segment.endX,
			segment.endY,
			mmToPcbUnit(BOARD_OUTLINE_LINE_WIDTH_MM),
			false,
		);
		const id = extractPrimitiveId(primitive);
		if (id) {
			ids.push(id);
		}
		profileDone('autoBoard.boardOutlineLine:create:done', startedAt, { index, hasId: Boolean(id) });
	}
	return ids;
}

async function createCircularBoardOutline(plan: AutoBoardSetupPlan): Promise<string[]> {
	const centerX = (plan.boardArea.x1 + plan.boardArea.x2) / 2;
	const centerY = (plan.boardArea.y1 + plan.boardArea.y2) / 2;
	const radiusMm = Math.abs(plan.boardArea.x2 - plan.boardArea.x1) / 2;
	try {
		const id = await createPolylineBoardOutline([
			'CIRCLE',
			mmToPcbUnit(centerX),
			mmToPcbUnit(centerY),
			mmToPcbUnit(radiusMm),
		]);
		if (id) {
			return [id];
		}
		throw new Error('create circle board outline failed');
	}
	catch {
		// Older EasyEDA runtimes may reject CIRCLE polygon sources on board outline.
	}
	return createBoardOutlineShape(plan.boardOutlineShape);
}

function padBoardOutlinePolygonSource(pad: AutoBoardSetupPlan['startPad']): PolygonSource {
	const radiusMm = pad.diameterMm / 2 + BOARD_OUTLINE_LINE_WIDTH_MM / 2;
	return [
		'CIRCLE',
		mmToPcbUnit(pad.anchor.point.x),
		mmToPcbUnit(pad.anchor.point.y),
		mmToPcbUnit(radiusMm),
	];
}

async function createPadBoardOutline(pad: AutoBoardSetupPlan['startPad']): Promise<string | undefined> {
	return createPolylineBoardOutline(padBoardOutlinePolygonSource(pad));
}

async function createPad(plan: AutoBoardSetupPlan, pad: AutoBoardSetupPlan['startPad']): Promise<string | undefined> {
	const startedAt = performance.now();
	profileLog('autoBoard.pad:create:start', {
		padNumber: pad.anchor.padNumber,
		x: pad.anchor.point.x,
		y: pad.anchor.point.y,
	});
	const primitive = await eda.pcb_PrimitivePad.create(
		EPCB_LayerId.MULTI,
		pad.anchor.padNumber,
		mmToPcbUnit(pad.anchor.point.x),
		mmToPcbUnit(pad.anchor.point.y),
		0,
		[
			EPCB_PrimitivePadShapeType.ELLIPSE,
			mmToPcbUnit(pad.diameterMm),
			mmToPcbUnit(pad.diameterMm),
		],
		plan.params.netName,
		[
			EPCB_PrimitivePadHoleType.ROUND,
			mmToPcbUnit(pad.drillMm),
		],
		0,
		0,
		0,
		true,
		EPCB_PrimitivePadType.NORMAL,
		undefined,
		null,
		null,
		false,
	);
	const id = extractPrimitiveId(primitive);
	profileDone('autoBoard.pad:create:done', startedAt, { padNumber: pad.anchor.padNumber, hasId: Boolean(id) });
	return id;
}

export async function createAutoBoardSetup(
	baseParams: HeaterRouteParams,
	options: AutoBoardSetupOptions = {},
): Promise<CreatedAutoBoardSetup> {
	const startedAt = performance.now();
	profileLog('autoBoard.setup:start');
	profileLog('autoBoard.assertPcbDocument:start');
	await assertPcbDocument();
	profileLog('autoBoard.assertPcbDocument:done');
	profileLog('autoBoard.plan:start');
	const plan = planAutoBoardSetup(baseParams, options);
	profileLog('autoBoard.plan:done', {
		boardShape: plan.boardShape,
		boardWidthMm: Math.abs(plan.boardArea.x2 - plan.boardArea.x1),
		boardHeightMm: Math.abs(plan.boardArea.y2 - plan.boardArea.y1),
	});
	const boardOutlineIds = plan.boardShape === 'circular'
		? await createCircularBoardOutline(plan)
		: await createBoardOutline(plan.boardArea);
	profileLog('autoBoard.pads:start');
	const padIds = (await Promise.all([
		createPad(plan, plan.startPad),
		createPad(plan, plan.endPad),
	])).filter((id): id is string => Boolean(id));
	profileLog('autoBoard.pads:done', { ids: padIds.length });
	if (padIds[0]) {
		plan.startPad.anchor.primitiveId = padIds[0];
		plan.params.startPad = plan.startPad.anchor;
	}
	if (padIds[1]) {
		plan.endPad.anchor.primitiveId = padIds[1];
		plan.params.endPad = plan.endPad.anchor;
	}
	profileLog('autoBoard.padRings:start', { pads: padIds.length });
	const padRingIds = await createPadRings([
		...(padIds[0] ? [plan.startPad.anchor] : []),
		...(padIds[1] ? [plan.endPad.anchor] : []),
	], plan.params.netName);
	profileLog('autoBoard.padRings:done', { ids: padRingIds.length });
	if (plan.params.freeRouteEndpoints) {
		profileDone('autoBoard.setup:done', startedAt, {
			boardOutlineIds: boardOutlineIds.length,
			padIds: padIds.length,
			padRingIds: padRingIds.length,
			mode: 'internalPads',
		});
		return {
			plan,
			boardOutlineIds,
			padIds,
			padRingIds,
		};
	}
	profileLog('autoBoard.padBoardOutlines:start', { pads: padIds.length });
	const padBoardOutlineIds = (await Promise.all([
		padIds[0] ? createPadBoardOutline(plan.startPad) : undefined,
		padIds[1] ? createPadBoardOutline(plan.endPad) : undefined,
	])).filter((id): id is string => Boolean(id));
	boardOutlineIds.push(...padBoardOutlineIds);
	profileLog('autoBoard.padBoardOutlines:done', { ids: padBoardOutlineIds.length });
	profileDone('autoBoard.setup:done', startedAt, {
		boardOutlineIds: boardOutlineIds.length,
		padIds: padIds.length,
		padRingIds: padRingIds.length,
	});

	return {
		plan,
		boardOutlineIds,
		padIds,
		padRingIds,
	};
}
