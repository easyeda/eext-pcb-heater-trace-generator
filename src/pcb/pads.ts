import type { PadAnchor } from '../types';
import { mmToPcbUnit } from '../units';
import { assertPcbDocument } from './document';
import { extractPrimitiveId } from './primitives';

const DEFAULT_PAD_DRILL_MM = 1;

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
