import type { SelectedHeatingSetup } from '../types';
import { assertPcbDocument } from './document';
import { readBoardOutlineAreaShape } from './outline';

export async function readSelectedHeatingSetup(defaultNetName: string): Promise<SelectedHeatingSetup> {
	await assertPcbDocument();
	const areaShape = await readBoardOutlineAreaShape();
	if (!areaShape) {
		throw new Error(eda.sys_I18n.text('heater.error.needAreaShape'));
	}
	return {
		areaShape,
		netName: defaultNetName,
		warnings: [],
	};
}
