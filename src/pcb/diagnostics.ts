const DEBUG_PREFIX = '[heater-debug]';
const DEBUG_LOG_ENABLED = false;

/**
 * EasyEDA API 抛出的错误形态并不总是标准 Error。
 * 统一转成可读文本后，外层流程只需要关心业务上下文。
 */
export function describeReadError(error: unknown): string {
	if (error instanceof Error && error.message.trim()) {
		return error.message;
	}
	if (typeof error === 'string' && error.trim()) {
		return error;
	}
	if (error && typeof error === 'object') {
		const record = error as Record<string, unknown>;
		if (typeof record.message === 'string' && record.message.trim()) {
			return record.message;
		}
		if (typeof record.error === 'string' && record.error.trim()) {
			return record.error;
		}
		try {
			return JSON.stringify(record);
		}
		catch {
			return String(error);
		}
	}
	return eda.sys_I18n.text('heater.error.unknown');
}

export function debugLog(message: string, data?: unknown): void {
	if (!DEBUG_LOG_ENABLED) {
		return;
	}
	if (data === undefined) {
		console.warn(DEBUG_PREFIX, message);
		return;
	}
	console.warn(DEBUG_PREFIX, message, data);
}

export function debugError(message: string, error: unknown): void {
	if (!DEBUG_LOG_ENABLED) {
		return;
	}
	console.error(DEBUG_PREFIX, message, error);
}

export async function withReadContext<T>(label: string, action: () => Promise<T>): Promise<T> {
	try {
		return await action();
	}
	catch (error) {
		throw new Error(`${label}: ${describeReadError(error)}`);
	}
}

/**
 * 多数读取流程是“尽力读取多个来源”，某类图元不存在时不应中断整个板框识别。
 */
export async function readOptionalPrimitiveList<T>(action: () => Promise<T[]>): Promise<T[]> {
	try {
		return await action();
	}
	catch {
		return [];
	}
}

export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => {
			window.setTimeout(() => reject(new Error(message)), timeoutMs);
		}),
	]);
}
