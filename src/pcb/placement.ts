import type { HeaterRouteParams, HeatingAreaShape, PadAnchor } from '../types';
import { pcbUnitToMm } from '../units';
import { assertPcbDocument } from './document';
import { regionSourceBounds } from './regionBounds';

function readPad(pad: IPCB_PrimitivePad): PadAnchor {
	const shape = pad.getState_Pad();
	if (!shape || typeof shape[1] !== 'number' || typeof shape[2] !== 'number') {
		throw new Error('heater.error.unsupportedExistingPad');
	}
	const width = pcbUnitToMm(shape[1]);
	const height = shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON ? width : pcbUnitToMm(shape[2]);
	if (![width, height].every(value => Number.isFinite(value) && value > 0)
		|| (shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON && (!Number.isInteger(shape[2]) || shape[2] < 3))) {
		throw new Error('heater.error.unsupportedExistingPad');
	}
	const circular = shape[0] === EPCB_PrimitivePadShapeType.ELLIPSE && Math.abs(width - height) < 0.001;
	const connectionDiameter = shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON
		? width * Math.cos(Math.PI / shape[2])
		: Math.min(width, height);
	return {
		primitiveId: pad.getState_PrimitiveId(),
		point: { x: pcbUnitToMm(pad.getState_X()), y: pcbUnitToMm(pad.getState_Y()) },
		padNumber: pad.getState_PadNumber(),
		netName: pad.getState_Net(),
		layer: pad.getState_Layer(),
		diameterMm: connectionDiameter,
		keepoutDiameterMm: circular ? width : Math.hypot(width, height),
		isRound: circular,
		isExisting: true,
	};
}

export async function readBoardPlacement(shape: HeatingAreaShape, customPads: boolean, useNtcKeepouts: boolean): Promise<{
	startPad?: PadAnchor;
	endPad?: PadAnchor;
	ntcKeepouts: NonNullable<HeaterRouteParams['ntcKeepouts']>;
}> {
	if (!customPads && !useNtcKeepouts)
		return { startPad: undefined, endPad: undefined, ntcKeepouts: [] };
	try {
		await assertPcbDocument();
		const bounds = shape.bounds;
		let pads: PadAnchor[] = [];
		if (customPads) {
			const boardPads = (await eda.pcb_PrimitivePad.getAll()).filter((pad) => {
				const x = pcbUnitToMm(pad.getState_X());
				const y = pcbUnitToMm(pad.getState_Y());
				return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
			});
			if (boardPads.length < 2) {
				throw new Error('heater.error.placeTwoPads');
			}
			let selectedPads = boardPads;
			if (boardPads.length > 2) {
				const selected = new Set(await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId());
				selectedPads = boardPads.filter(pad => selected.has(pad.getState_PrimitiveId()));
				if (selectedPads.length !== 2) {
					throw new Error('heater.error.selectTwoPads');
				}
			}
			pads = selectedPads.map(readPad).sort((a, b) => a.padNumber.localeCompare(b.padNumber, undefined, { numeric: true }) || a.primitiveId.localeCompare(b.primitiveId));
		}
		const ntcKeepouts: NonNullable<HeaterRouteParams['ntcKeepouts']> = [];
		if (useNtcKeepouts) {
			// The API's rule filter matches the entire rule list, so filter locally.
			const regions = await eda.pcb_PrimitiveRegion.getAll();
			for (const region of regions) {
				const rules = region.getState_RuleType();
				if (!rules.includes(EPCB_PrimitiveRegionRuleType.NO_WIRES)
					&& !rules.includes(EPCB_PrimitiveRegionRuleType.NO_COMPONENTS)) {
					continue;
				}
				const polygon = region.getState_ComplexPolygon();
				if (typeof polygon?.getSource !== 'function') {
					throw new TypeError('heater.error.readKeepoutFailed');
				}
				const { left, right, top, bottom } = regionSourceBounds(polygon.getSource());
				if (right < bounds.left || left > bounds.right || bottom < bounds.top || top > bounds.bottom) {
					continue;
				}
				// Conservative bounds include curved and rotated regions without clipping them.
				ntcKeepouts.push({
					primitiveId: region.getState_PrimitiveId(),
					center: { x: (left + right) / 2, y: (top + bottom) / 2 },
					widthMm: right - left,
					heightMm: bottom - top,
					clearanceMm: 0.05,
				});
			}
			if (useNtcKeepouts && ntcKeepouts.length === 0) {
				throw new Error('heater.error.placeNtcKeepout');
			}
		}
		return { startPad: pads[0], endPad: pads[1], ntcKeepouts };
	}
	catch (error) {
		console.error('[Heater]', 'Could not read existing pads or placement keepouts', error);
		throw error;
	}
}
