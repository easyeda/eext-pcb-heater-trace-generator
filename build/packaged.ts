import path from 'node:path';
import fs from 'fs-extra';
import ignore from 'ignore';
import JSZip from 'jszip';

import * as extensionConfig from '../extension.json';

/**
 * 将多行字符串拆分成字符串数组
 *
 * @param str - 多行字符串
 * @returns 字符串数组
 */
function multiLineStrToArray(str: string): Array<string> {
	return str.split(/[\r\n]+/);
}

/**
 * 检查 UUID 是否合法
 *
 * @param uuid - UUID
 * @returns 是否合法
 */
function testUuid(uuid?: string): uuid is string {
	const regExp = /^[a-z0-9]{32}$/;
	if (uuid && uuid !== '00000000000000000000000000000000') {
		return regExp.test(uuid.trim());
	}
	else {
		return false;
	}
}

/**
 * 获取正确的 UUID
 *
 * @param uuid - UUID
 * @returns UUID
 */
function fixUuid(uuid?: string): string {
	uuid = uuid?.trim() || undefined;
	if (testUuid(uuid)) {
		return uuid.trim();
	}
	else {
		return crypto.randomUUID().replaceAll('-', '');
	}
}

/**
 * 主逻辑方法
 */
function main() {
	if (!testUuid(extensionConfig.uuid)) {
		const newExtensionConfig = { ...extensionConfig };
		// @ts-expect-error - Removing default property from extension config
		delete newExtensionConfig.default;
		newExtensionConfig.uuid = fixUuid(extensionConfig.uuid);
		fs.writeJsonSync(path.join(__dirname, '../extension.json'), newExtensionConfig, { spaces: '\t', EOL: '\n', encoding: 'utf-8' });
	}
	const panelDistPath = path.join(__dirname, '../dist/panel.js');
	const panelIframePath = path.join(__dirname, '../iframe/panel.js');
	if (fs.existsSync(panelDistPath)) {
		fs.copyFileSync(panelDistPath, panelIframePath);
	}
	const panelStylePath = path.join(__dirname, '../iframe/style.css');
	const panelHtmlPath = path.join(__dirname, '../iframe/index.html');
	const panelScript = fs.existsSync(panelDistPath) ? fs.readFileSync(panelDistPath, { encoding: 'utf-8' }) : '';
	const panelStyle = fs.existsSync(panelStylePath) ? fs.readFileSync(panelStylePath, { encoding: 'utf-8' }) : '';
	const filepathListWithoutFilter = fs.readdirSync(path.join(__dirname, '../'), { encoding: 'utf-8', recursive: true });
	const edaignoreListWithoutResolve = multiLineStrToArray(fs.readFileSync(path.join(__dirname, '../.edaignore'), { encoding: 'utf-8' }));
	const edaignoreList: Array<string> = [];
	for (const edaignoreLine of edaignoreListWithoutResolve) {
		if (edaignoreLine.endsWith('/') || edaignoreLine.endsWith('\\')) {
			edaignoreList.push(edaignoreLine.slice(0, edaignoreLine.length - 1));
		}
		else {
			edaignoreList.push(edaignoreLine);
		}
	}
	const edaignore = ignore().add(edaignoreList);
	const filepathListWithoutResolve = edaignore.filter(filepathListWithoutFilter);
	const fileList: Array<string> = [];
	const folderList: Array<string> = []; // 无用数据
	for (const filepath of filepathListWithoutResolve) {
		if (fs.lstatSync(filepath).isFile()) {
			fileList.push(filepath.replace(/\\/g, '/'));
		}
		else {
			folderList.push(filepath.replace(/\\/g, '/'));
		}
	}

	const zip = new JSZip();
	for (const file of fileList) {
		if (file === 'iframe/index.html') {
			const panelHtml = fs.readFileSync(panelHtmlPath, { encoding: 'utf-8' })
				.replace('<link rel="stylesheet" href="./style.css" />', `<style>\n${panelStyle}\n</style>`)
				.replace('<script src="./panel.js"></script>', `<script>\n${panelScript}\n</script>`);
			zip.file(file, panelHtml);
		}
		else {
			zip.file(file, fs.createReadStream(path.join(__dirname, '../', file)));
		}
	}

	const outputDir = path.join(__dirname, 'dist');
	fs.ensureDirSync(outputDir);
	zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 9 } }).pipe(
		fs.createWriteStream(path.join(outputDir, `${extensionConfig.name}_v${extensionConfig.version}.eext`)),
	);
}

main();
