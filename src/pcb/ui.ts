import { PANEL_ID } from './constants';

export async function openHeaterPanel(): Promise<void> {
	const opened = await eda.sys_IFrame.openIFrame('/iframe/index.html', 440, 690, PANEL_ID, {
		title: eda.sys_I18n.text('heater.title'),
		maximizeButton: true,
		minimizeButton: true,
		minimizeStyle: 'collapsed',
	});
	if (!opened) {
		eda.sys_Dialog.showInformationMessage(
			eda.sys_I18n.text('heater.error.openPanelFailed'),
			eda.sys_I18n.text('heater.title'),
		);
	}
}

export function showToast(message: string): void {
	eda.sys_Message.showToastMessage(message);
}

export function showInfo(message: string, title = eda.sys_I18n.text('heater.title')): void {
	eda.sys_Dialog.showInformationMessage(message, title);
}

export function confirmDialog(
	message: string,
	title = eda.sys_I18n.text('heater.title'),
	mainButtonTitle = eda.sys_I18n.text('heater.confirm'),
	buttonTitle = eda.sys_I18n.text('heater.cancel'),
): Promise<boolean> {
	return new Promise((resolve) => {
		eda.sys_Dialog.showConfirmationMessage(message, title, mainButtonTitle, buttonTitle, (mainButtonClicked: boolean) => {
			resolve(mainButtonClicked);
		});
	});
}
