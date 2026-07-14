import type { Point } from '../types';
import { pcbUnitToMm } from '../units';

/**
 * 所有 PCB 写入和读取入口先确认项目与当前文档，避免在原理图或空项目中调用 PCB API。
 */
export async function assertPcbDocument(): Promise<void> {
	const project = await eda.dmt_Project.getCurrentProjectInfo();
	if (!project) {
		throw new Error(eda.sys_I18n.text('heater.error.noProject'));
	}
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!doc || doc.documentType !== EDMT_EditorDocumentType.PCB) {
		throw new Error(eda.sys_I18n.text('heater.error.noPcbDocument'));
	}
}

export async function getMousePositionMm(): Promise<Point | undefined> {
	const position = await eda.pcb_SelectControl.getCurrentMousePosition();
	if (!position) {
		return undefined;
	}
	return {
		x: pcbUnitToMm(position.x),
		y: pcbUnitToMm(position.y),
	};
}

export async function runDrcCheck(): Promise<boolean> {
	await assertPcbDocument();
	return eda.pcb_Drc.check(true, true, false);
}
