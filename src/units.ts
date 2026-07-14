export const MM_PER_MIL = 0.0254;
export const MIL_PER_MM = 1 / MM_PER_MIL;

export function mmToPcbUnit(mm: number): number {
	return mm * MIL_PER_MM;
}

export function pcbUnitToMm(unit: number): number {
	return unit * MM_PER_MIL;
}

export function round(value: number, digits = 3): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

export function formatNumber(value: number, digits = 2): string {
	if (!Number.isFinite(value)) {
		return '--';
	}
	const roundedValue = round(value, digits);
	const displayValue = Object.is(roundedValue, -0) ? 0 : roundedValue;
	return displayValue.toLocaleString(undefined, {
		maximumFractionDigits: digits,
		minimumFractionDigits: 0,
	});
}
