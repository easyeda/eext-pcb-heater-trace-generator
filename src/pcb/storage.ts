import { GENERATED_IDS_KEY, PARAMS_KEY, PREVIEW_IDS_KEY } from './constants';

function storedIdsKey(key: 'preview' | 'generated'): string {
	return key === 'preview' ? PREVIEW_IDS_KEY : GENERATED_IDS_KEY;
}

function isPlainConfig(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isUninitializedStorageError(error: unknown): boolean {
	return error instanceof TypeError
		&& error.message.includes('Cannot set properties of undefined');
}

async function setExtensionUserConfig(key: string, value: unknown): Promise<void> {
	try {
		await eda.sys_Storage.setExtensionUserConfig(key, value);
	}
	catch (error) {
		if (!isUninitializedStorageError(error)) {
			throw error;
		}
		const existing = eda.sys_Storage.getExtensionAllUserConfigs();
		await eda.sys_Storage.setExtensionAllUserConfigs({
			...(isPlainConfig(existing) ? existing : {}),
			[key]: value,
		});
	}
}

/**
 * 面板和插件主进程共享 sys_Storage，这里只保留序列化边界的薄包装。
 */
export function getStoredIds(key: 'preview' | 'generated'): string[] {
	const raw = eda.sys_Storage.getExtensionUserConfig(storedIdsKey(key));
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw.filter((id): id is string => typeof id === 'string');
}

export async function setStoredIds(key: 'preview' | 'generated', ids: string[]): Promise<void> {
	await setExtensionUserConfig(storedIdsKey(key), ids);
}

export function getStoredParams<T>(): T | undefined {
	const raw = eda.sys_Storage.getExtensionUserConfig(PARAMS_KEY);
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	return raw as T;
}

export async function setStoredParams<T>(params: T): Promise<void> {
	await setExtensionUserConfig(PARAMS_KEY, params);
}
