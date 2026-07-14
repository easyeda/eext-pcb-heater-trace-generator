import type { HeaterRouteParams, MaterialPreset, ProductType } from './types';

export interface MaterialDefinition {
	preset: MaterialPreset;
	labelKey: string;
	thicknessMm: number;
	resistivity: number;
	specLabel: string;
	recommendedProducts: ProductType[];
	readonly: boolean;
}

export const MATERIALS: Record<MaterialPreset, MaterialDefinition> = {
	'cu-0.03': {
		preset: 'cu-0.03',
		labelKey: 'heater.material.cu003',
		thicknessMm: 0.03,
		resistivity: 0.067,
		specLabel: '250/360/500',
		recommendedProducts: ['pi', 'silicone'],
		readonly: true,
	},
	'cu-0.05': {
		preset: 'cu-0.05',
		labelKey: 'heater.material.cu005',
		thicknessMm: 0.05,
		resistivity: 0.067,
		specLabel: '250/360/500',
		recommendedProducts: ['pi', 'silicone'],
		readonly: true,
	},
	'sus304-0.03': {
		preset: 'sus304-0.03',
		labelKey: 'heater.material.sus304003',
		thicknessMm: 0.03,
		resistivity: 0.768,
		specLabel: '250/360/500',
		recommendedProducts: ['pi', 'silicone'],
		readonly: true,
	},
	'sus304-0.05': {
		preset: 'sus304-0.05',
		labelKey: 'heater.material.sus304005',
		thicknessMm: 0.05,
		resistivity: 0.768,
		specLabel: '250/360/500',
		recommendedProducts: ['pi', 'silicone'],
		readonly: true,
	},
	'fecral-0.03': {
		preset: 'fecral-0.03',
		labelKey: 'heater.material.fecral003',
		thicknessMm: 0.03,
		resistivity: 1.36,
		specLabel: '378',
		recommendedProducts: ['pi'],
		readonly: true,
	},
	'brass-0.03': {
		preset: 'brass-0.03',
		labelKey: 'heater.material.brass003',
		thicknessMm: 0.03,
		resistivity: 0.07,
		specLabel: '250/360/500',
		recommendedProducts: ['pi', 'silicone'],
		readonly: true,
	},
	'custom': {
		preset: 'custom',
		labelKey: 'heater.material.custom',
		thicknessMm: 0.03,
		resistivity: 0.768,
		specLabel: '-',
		recommendedProducts: ['custom'],
		readonly: false,
	},
};

export const DEFAULT_PARAMS: HeaterRouteParams = {
	area: {
		x1: 0,
		y1: 0,
		x2: 80,
		y2: 40,
	},
	areaShape: {
		kind: 'polygon',
		source: 'default',
		bounds: {
			left: 0,
			right: 80,
			top: 0,
			bottom: 40,
			width: 80,
			height: 40,
			centerX: 40,
			centerY: 20,
		},
		rings: [[
			{ x: 0, y: 0 },
			{ x: 80, y: 0 },
			{ x: 80, y: 40 },
			{ x: 0, y: 40 },
			{ x: 0, y: 0 },
		]],
	},
	startPoint: {
		x: -5,
		y: 0,
	},
	endPoint: {
		x: -5,
		y: 40,
	},
	spacingMode: 'auto',
	lineWidthMode: 'auto',
	optimizationMode: 'resistance',
	traceShapeMode: 'gridExpansion',
	lineWidthMm: 1.5,
	manualSpacingMm: 0.8,
	minSpacingMm: 0.5,
	marginMm: 1,
	voltageV: 50,
	targetPowerW: 50,
	productType: 'pi',
	materialPreset: 'sus304-0.03',
	materialThicknessMm: MATERIALS['sus304-0.03'].thicknessMm,
	materialResistivity: MATERIALS['sus304-0.03'].resistivity,
	groupCount: 1,
	doubleLayer: false,
	cornerStyle: 'arc',
	ambientTemperatureC: 25,
	coolingScene: 'natural',
	netName: '30V',
};

export const FR4_WARNING_TEMPERATURE_C = 105;
