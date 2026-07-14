import type { PadAnchor } from '../types';
import { mmToPcbUnit } from '../units';
import { extractPrimitiveId } from './primitives';

const DEFAULT_PAD_DIAMETER_MM = 3;
const PAD_RING_LINE_WIDTH_MM = 0.5;
const NARROW_PAD_RING_LINE_WIDTH_MM = 0.25;
const NARROW_PAD_DIAMETER_THRESHOLD_MM = 2;
const PAD_RING_SEGMENTS = 64;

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

function padRingRadiusMm(pad: PadAnchor): number {
	return padDiameterMm(pad) / 2 + padRingLineWidthMm(pad) / 2;
}

function padRingPolylineSource(pad: PadAnchor): TPCB_PolygonSourceArray {
	const radiusMm = padRingRadiusMm(pad);
	const source: TPCB_PolygonSourceArray = [
		mmToPcbUnit(pad.point.x + radiusMm),
		mmToPcbUnit(pad.point.y),
		'L',
	];
	for (let index = 1; index <= PAD_RING_SEGMENTS; index += 1) {
		const angle = (Math.PI * 2 * index) / PAD_RING_SEGMENTS;
		source.push(
			mmToPcbUnit(pad.point.x + Math.cos(angle) * radiusMm),
			mmToPcbUnit(pad.point.y + Math.sin(angle) * radiusMm),
		);
	}
	return source;
}

async function createPadRingPolyline(pad: PadAnchor, netName: string): Promise<string | undefined> {
	const lineWidthMm = padRingLineWidthMm(pad);
	const polygon = eda.pcb_MathPolygon.createPolygon(padRingPolylineSource(pad));
	if (!polygon) {
		return undefined;
	}
	const primitive = await eda.pcb_PrimitivePolyline.create(
		netName,
		EPCB_LayerId.TOP,
		polygon,
		mmToPcbUnit(lineWidthMm),
		false,
	);
	return extractPrimitiveId(primitive);
}

async function createPadRingSegments(pad: PadAnchor, netName: string): Promise<string[]> {
	const ids: string[] = [];
	const radiusMm = padRingRadiusMm(pad);
	const lineWidthMm = padRingLineWidthMm(pad);
	try {
		for (let index = 0; index < PAD_RING_SEGMENTS; index += 1) {
			const startAngle = (Math.PI * 2 * index) / PAD_RING_SEGMENTS;
			const endAngle = (Math.PI * 2 * (index + 1)) / PAD_RING_SEGMENTS;
			const primitive = await eda.pcb_PrimitiveLine.create(
				netName,
				EPCB_LayerId.TOP,
				mmToPcbUnit(pad.point.x + Math.cos(startAngle) * radiusMm),
				mmToPcbUnit(pad.point.y + Math.sin(startAngle) * radiusMm),
				mmToPcbUnit(pad.point.x + Math.cos(endAngle) * radiusMm),
				mmToPcbUnit(pad.point.y + Math.sin(endAngle) * radiusMm),
				mmToPcbUnit(lineWidthMm),
				false,
			);
			const id = extractPrimitiveId(primitive);
			if (id) {
				ids.push(id);
			}
		}
		return ids;
	}
	catch {
		if (ids.length > 0) {
			await eda.pcb_PrimitiveLine.delete(ids);
		}
		return [];
	}
}

export async function createPadRing(pad: PadAnchor, netName: string): Promise<string[]> {
	if (pad.isRound === false) {
		return [];
	}
	try {
		const id = await createPadRingPolyline(pad, netName);
		if (id) {
			return [id];
		}
	}
	catch {
		// Some older runtimes reject CIRCLE polygon sources on copper layers.
	}
	return createPadRingSegments(pad, netName);
}

export async function createPadRings(pads: PadAnchor[], netName: string): Promise<string[]> {
	return (await Promise.all(pads.map(pad => createPadRing(pad, netName)))).flat();
}
