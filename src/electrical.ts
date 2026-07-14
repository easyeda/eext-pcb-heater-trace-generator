import type { ElectricalResult, HeaterRouteParams, HeaterRouteResult, ThermalResult } from './types';
import { FR4_WARNING_TEMPERATURE_C } from './defaults';

const COPPER_TEMPERATURE_COEFFICIENT = 0.00393;

export function resistanceFromPower(voltage: number, power: number): number {
	return (voltage * voltage) / power;
}

export function lineLengthRatio(resistance: number, thicknessMm: number, materialResistivity: number): number {
	return (resistance * thicknessMm * 1000) / materialResistivity;
}

export function targetLineLength(
	ratio: number,
	lineWidthMm: number,
	groupCount: number,
): number {
	return groupCount * groupCount * ratio * lineWidthMm;
}

export function targetLineLengthFromResistance(params: HeaterRouteParams, resistanceOhm: number): number {
	return targetLineLength(
		lineLengthRatio(resistanceOhm, params.materialThicknessMm, params.materialResistivity),
		params.lineWidthMm,
		params.groupCount,
	);
}

export function actualLineWidthFromLength(
	lengthMm: number,
	resistanceOhm: number,
	thicknessMm: number,
	materialResistivity: number,
	groupCount: number,
): number {
	const divisor = 1000 * resistanceOhm * thicknessMm * Math.max(1, groupCount);
	return materialResistivity * lengthMm / divisor;
}

export function resistanceFromGeometry(
	lengthMm: number,
	lineWidthMm: number,
	thicknessMm: number,
	materialResistivity: number,
	groupCount: number,
): number {
	const divisor = 1000 * lineWidthMm * thicknessMm * Math.max(1, groupCount);
	return materialResistivity * lengthMm / divisor;
}

export function calculateElectrical(
	params: HeaterRouteParams,
	route: HeaterRouteResult,
	estimatedTemperatureC: number,
): ElectricalResult {
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const generatedLineWidthMm = route.metrics.actualLineWidthMm || params.lineWidthMm;
	const singleLayerResistanceOhm = resistanceFromGeometry(
		route.metrics.singleLayerLengthMm,
		generatedLineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalentResistanceOhm = params.doubleLayer
		? singleLayerResistanceOhm / 2
		: singleLayerResistanceOhm;
	const temperatureCompensatedResistanceOhm = equivalentResistanceOhm
		* (1 + COPPER_TEMPERATURE_COEFFICIENT * (estimatedTemperatureC - 25));
	const totalCurrentA = params.voltageV / equivalentResistanceOhm;
	const layerCurrentA = params.doubleLayer ? totalCurrentA / 2 : totalCurrentA;
	const powerW = params.voltageV * totalCurrentA;
	const voltageDropV = totalCurrentA * equivalentResistanceOhm;
	const currentDensityAmm2 = layerCurrentA / (generatedLineWidthMm * params.materialThicknessMm);

	return {
		targetResistanceOhm,
		singleLayerResistanceOhm,
		equivalentResistanceOhm,
		temperatureCompensatedResistanceOhm,
		totalCurrentA,
		layerCurrentA,
		powerW,
		voltageDropV,
		currentDensityAmm2,
		powerErrorRatio: (powerW - params.targetPowerW) / params.targetPowerW,
	};
}

export function heatTransferCoefficient(scene: HeaterRouteParams['coolingScene']): number {
	switch (scene) {
		case 'sealed':
			return 5;
		case 'forced-air':
			return 25;
		case 'natural':
		default:
			return 10;
	}
}

export function calculateThermal(
	params: HeaterRouteParams,
	route: HeaterRouteResult,
	powerW: number,
): ThermalResult {
	const areaM2 = Math.max(route.metrics.heatingAreaMm2 / 1000000, 0.000001);
	const h = heatTransferCoefficient(params.coolingScene);
	const deltaTemperatureC = powerW / (h * areaM2);
	const workingTemperatureC = params.ambientTemperatureC + deltaTemperatureC;

	return {
		heatTransferCoefficient: h,
		deltaTemperatureC,
		workingTemperatureC,
		temperatureWarning: workingTemperatureC >= FR4_WARNING_TEMPERATURE_C,
	};
}
