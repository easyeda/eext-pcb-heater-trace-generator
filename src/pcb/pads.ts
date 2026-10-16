import type { PadAnchor } from '../types';
import { mmToPcbUnit } from '../units';
import { assertPcbDocument } from './document';
import { extractPrimitiveId } from './primitives';

const DEFAULT_PAD_DRILL_MM = 1;

/** Keep reused power pads on the same net as the generated heater copper. */
export async function assignExistingPadNets(pads: PadAnchor[], netName: string): Promise<void> {
	await assertPcbDocument();
	const existingPads = pads.filter(pad => pad.isExisting);
	const primitives = await Promise.all(existingPads.map(pad => eda.pcb_PrimitivePad.get(pad.primitiveId)));
	if (primitives.some(pad => !pad)) {
		throw new Error('heater.error.placementChanged');
	}
	for (const [index, primitive] of primitives.entries()) {
		if (primitive!.getState_Net() !== netName) {
			await primitive!.toAsync().setState_Net(netName).done();
			const updated = await eda.pcb_PrimitivePad.get(existingPads[index].primitiveId);
			if (updated?.getState_Net() !== netName) {
				throw new Error('heater.error.placementChanged');
			}
		}
		existingPads[index].netName = netName;
	}
}

export async function createRoundPad(pad: PadAnchor, netName: string, drillMm = DEFAULT_PAD_DRILL_MM): Promise<string | undefined> {
	await assertPcbDocument();
	const diameterMm = Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: 3;
	const primitive = await eda.pcb_PrimitivePad.create(
		EPCB_LayerId.MULTI,
		pad.padNumber,
		mmToPcbUnit(pad.point.x),
		mmToPcbUnit(pad.point.y),
		0,
		[
			EPCB_PrimitivePadShapeType.ELLIPSE,
			mmToPcbUnit(diameterMm),
			mmToPcbUnit(diameterMm),
		],
		netName,
		[
			EPCB_PrimitivePadHoleType.ROUND,
			mmToPcbUnit(drillMm),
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
	return extractPrimitiveId(primitive);
}

export async function createRoundPads(pads: PadAnchor[], netName: string): Promise<string[]> {
	const ids = await Promise.all(pads.map(pad => createRoundPad(pad, netName)));
	return ids.filter((id): id is string => Boolean(id));
}
