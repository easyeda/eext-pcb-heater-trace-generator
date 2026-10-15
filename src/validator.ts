import type { HeaterRouteParams, ValidationIssue } from './types';
import { effectiveBounds, heatingAreaMm2, normalizeBounds } from './geometry';
import { placementIssues } from './placement';

function isPositive(value: number): boolean {
	return Number.isFinite(value) && value > 0;
}

function samePoint(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
	return Math.abs(a.x - b.x) < 0.000001 && Math.abs(a.y - b.y) < 0.000001;
}

export function validateParams(params: HeaterRouteParams): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const bounds = normalizeBounds(params.area);
	const shape = params.areaShape;

	if (!isPositive(bounds.width) || !isPositive(bounds.height)) {
		issues.push({ field: 'area', messageKey: 'heater.error.invalidArea', level: 'error' });
	}
	if (!shape || shape.rings.length === 0 || !isPositive(heatingAreaMm2(shape))) {
		issues.push({ field: 'areaShape', messageKey: 'heater.error.needAreaShape', level: 'error' });
	}
	if (!params.startPad || !params.endPad) {
		issues.push({ field: 'pads', messageKey: 'heater.error.needTwoPads', level: 'error' });
	}
	if (!isPositive(params.lineWidthMm)) {
		issues.push({ field: 'lineWidthMm', messageKey: 'heater.error.invalidLineWidth', level: 'error' });
	}
	if (params.spacingMode === 'manual' && !isPositive(params.manualSpacingMm)) {
		issues.push({ field: 'manualSpacingMm', messageKey: 'heater.error.invalidSpacing', level: 'error' });
	}
	if (params.marginMm < 0 || !Number.isFinite(params.marginMm)) {
		issues.push({ field: 'marginMm', messageKey: 'heater.error.invalidMargin', level: 'error' });
	}
	if (!isPositive(params.voltageV)) {
		issues.push({ field: 'voltageV', messageKey: 'heater.error.invalidVoltage', level: 'error' });
	}
	if (!isPositive(params.targetPowerW)) {
		issues.push({ field: 'targetPowerW', messageKey: 'heater.error.invalidTargetPower', level: 'error' });
	}
	if (!isPositive(params.materialThicknessMm)) {
		issues.push({ field: 'materialThicknessMm', messageKey: 'heater.error.invalidThickness', level: 'error' });
	}
	if (!isPositive(params.materialResistivity)) {
		issues.push({ field: 'materialResistivity', messageKey: 'heater.error.invalidResistivity', level: 'error' });
	}
	if (!Number.isInteger(params.groupCount) || params.groupCount < 1) {
		issues.push({ field: 'groupCount', messageKey: 'heater.error.invalidGroupCount', level: 'error' });
	}
	if (samePoint(params.startPoint, params.endPoint)) {
		issues.push({ field: 'points', messageKey: 'heater.error.samePoints', level: 'error' });
	}

	try {
		if (params.traceShapeMode === 'gridExpansion') {
			const marginMm = Math.max(0, params.marginMm);
			const usableWidthMm = shape.bounds.width - marginMm * 2;
			const usableHeightMm = shape.bounds.height - marginMm * 2;
			if (usableWidthMm <= 0 || usableHeightMm <= 0) {
				issues.push({ field: 'area', messageKey: 'heater.error.areaTooSmall', level: 'error' });
			}
		}
		else {
			const usable = effectiveBounds(params);
			if (usable.width <= params.lineWidthMm || usable.height <= params.lineWidthMm) {
				issues.push({ field: 'area', messageKey: 'heater.error.areaTooSmall', level: 'error' });
			}
		}
	}
	catch {
		if (params.traceShapeMode !== 'gridExpansion') {
			issues.push({ field: 'area', messageKey: 'heater.error.areaTooSmall', level: 'error' });
		}
	}

	if (shape?.rings.length) {
		issues.push(...placementIssues(params).map(messageKey => ({ messageKey, level: 'error' as const })));
	}
	return issues;
}

export function hasBlockingIssue(issues: ValidationIssue[]): boolean {
	return issues.some(issue => issue.level === 'error');
}
