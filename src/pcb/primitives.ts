import type { Point, Segment } from '../types';
import { pcbUnitToMm } from '../units';

export interface PrimitiveBaseLike {
	getState_PrimitiveType?: () => unknown;
}

export interface LinePrimitiveLike extends PrimitiveBaseLike {
	getState_StartX: () => number;
	getState_StartY: () => number;
	getState_EndX: () => number;
	getState_EndY: () => number;
	getState_Layer?: () => string | number;
}

export interface PadPrimitiveLike extends PrimitiveBaseLike {
	getState_X: () => number;
	getState_Y: () => number;
	getState_PrimitiveId: () => string;
	getState_PadNumber: () => string;
	getState_Net?: () => string | undefined;
	getState_Layer?: () => string | number;
	getState_Pad?: () => unknown;
}

export type ArcPrimitiveLike = LinePrimitiveLike;

export interface LineSegment {
	start: Point;
	end: Point;
}

export function toLayer(layer: Segment['layer']): TPCB_LayersOfLine {
	return layer === 'bottom' ? EPCB_LayerId.BOTTOM : EPCB_LayerId.TOP;
}

/**
 * 不同图元对象返回 id 的字段名略有差异，这里统一收敛成字符串 id。
 */
export function extractPrimitiveId(primitive: unknown): string | undefined {
	if (!primitive || typeof primitive !== 'object') {
		return undefined;
	}
	const maybe = primitive as {
		getState_PrimitiveId?: () => string;
		primitiveId?: string;
		id?: string;
		uuid?: string;
	};
	if (typeof maybe.getState_PrimitiveId === 'function') {
		return maybe.getState_PrimitiveId();
	}
	if (typeof maybe.primitiveId === 'string') {
		return maybe.primitiveId;
	}
	if (typeof maybe.id === 'string') {
		return maybe.id;
	}
	if (typeof maybe.uuid === 'string') {
		return maybe.uuid;
	}
	return undefined;
}

function hasMethods(value: unknown, methods: string[]): boolean {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const record = value as Record<string, unknown>;
	return methods.every(method => typeof record[method] === 'function');
}

export function isPadPrimitiveLike(primitive: unknown): primitive is PadPrimitiveLike {
	return hasMethods(primitive, [
		'getState_X',
		'getState_Y',
		'getState_PrimitiveId',
		'getState_PadNumber',
	]);
}

export function samePoint(a: Point, b: Point): boolean {
	return Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
}

export function sourcePoint(x: number, y: number): Point {
	return {
		x: pcbUnitToMm(x),
		y: pcbUnitToMm(y),
	};
}

export function lineSegmentFromPrimitive(primitive: LinePrimitiveLike): LineSegment {
	return {
		start: sourcePoint(primitive.getState_StartX(), primitive.getState_StartY()),
		end: sourcePoint(primitive.getState_EndX(), primitive.getState_EndY()),
	};
}
