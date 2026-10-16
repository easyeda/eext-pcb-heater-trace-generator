import type { MaterialDefinition } from '../src/defaults';
import type {
	AutoBoardTerminalSide,
	CalculationResult,
	HeaterRouteParams,
	HeaterRouteResult,
	LineWidthMode,
	MaterialPreset,
	OptimizationMode,
	PadAnchor,
	Point,
	RectArea,
	Segment,
	SpacingMode,
	TraceShapeAvailability,
	TraceShapeMode,
	TrackGroup,
	TrackOutput,
	ValidationIssue,
} from '../src/types';
import { planAutoBoardSetup } from '../src/autoBoard';
import { DEFAULT_PARAMS, MATERIALS } from '../src/defaults';
import { calculateElectrical, calculateThermal, resistanceFromGeometry, resistanceFromPower } from '../src/electrical';
import { fitExistingPadPower } from '../src/existingPadPower';
import { areaShapeFromRing, evaluateTraceShapeMode, generateHeaterRoute, prepareHeaterRouteParams, rectToAreaShape } from '../src/geometry';
import { assertSerpentinePadClearance } from '../src/padClearance';
import {
	assignExistingPadNets,
	confirmDialog,
	createAutoBoardSetup,
	createPadRings,
	createRoundPads,
	createTrackGroups,
	createTrackSegments,
	getMousePositionMm,
	getStoredIds,
	getStoredParams,
	readBoardPlacement,
	readSelectedHeatingSetup,
	removePrimitives,
	removeTrackPrimitivesByNet,
	setStoredIds,
	setStoredParams,
	showInfo,
	showToast,
} from '../src/pcb';
import { assertGridPlacementInvariants, assertNtcClearance } from '../src/placement';
import { assertRouteClearance } from '../src/routeClearance';
import { formatNumber, round } from '../src/units';
import { hasBlockingIssue, validateParams } from '../src/validator';

let currentParams: HeaterRouteParams = structuredClone(DEFAULT_PARAMS);
let lastParallelLiteResult: ParallelLiteResult | undefined;
let currentTraceShapeAvailability: TraceShapeAvailability | undefined;
let generatedIds: string[] = [];
let busy = false;
let calculationBusy = false;
let activeLoadingButtonId: string | undefined;
let calculationRefreshTimer: number | undefined;
let calculationRefreshQueued = false;
let materialPresetManuallySelected = true;
let lastMaterialComparison: MaterialComparisonCandidate[] = [];
let lastRefreshCache: RefreshCache | undefined;
let refreshRequestId = 0;
let materialComparisonSelectionPollTimer: number | undefined;
let loadingButtonLockDepth = 0;
let existingBoardLoadInProgress = false;
const traceShapeAvailabilityCache = new Map<string, TraceShapeAvailability>();
const parallelLiteResultCache = new Map<string, ParallelLiteResult>();

const TRACE_SHAPE_MODES: TraceShapeMode[] = ['gridExpansion', 'serpentine', 'circular'];
const DEBUG_PREFIX = '[heater-debug]';
const DEBUG_LOG_ENABLED = false;
const PROFILE_PREFIX = '[heater-profile]';
const PROFILE_LOG_ENABLED = true;
const PARALLEL_LITE_BRANCH_COUNT = 2;
const PARALLEL_LITE_TARGET_SPACING_MM = 3;
const _PARALLEL_LITE_PAD_FANOUT_PITCH_MM = 3;
const DEFAULT_PAD_DIAMETER_MM = 2.5;
const AUTO_BOARD_PAD_DIAMETER_MM = 2.5;
const AUTO_BOARD_NARROW_LINE_PAD_DIAMETER_MM = 2;
const AUTO_BOARD_NARROW_LINE_PAD_THRESHOLD_MM = 1;
const PAD_RING_LINE_WIDTH_MM = 0.5;
const NARROW_PAD_RING_LINE_WIDTH_MM = 0.25;
const NARROW_PAD_DIAMETER_THRESHOLD_MM = 2;
const PREFERRED_WIDTH_TO_SPACING_RATIO = 1.2;
const SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO = 0.05;
const SINGLE_LINE_MIN_FILL_RATE = 0.85;
const PARALLEL_RESULT_IMPROVEMENT_EPSILON = 0.02;
const MATERIAL_CLOSE_RESISTANCE_EPSILON = 0.005;
const CIRCULAR_SINGLE_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3, 4, 5, 6];
const _PARALLEL_FALLBACK_SINGLE_COVERAGE_GATE = 0.7;
const RESULT_CACHE_LIMIT = 16;
const AUTO_RECOMMENDED_MATERIAL_PRESET: MaterialPreset = 'sus304';
const RESISTANCE_PRIORITY_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3];
const AUTO_LINE_WIDTH_BINARY_SEARCH_STEPS = 8;
const AUTO_LINE_WIDTH_MIN_INTERVAL_MM = 0.01;
const AUTO_RECOMMEND_ROUTE_EVALUATION_BUDGET = 12;
const LINE_WIDTH_SOLVER_MAX_EVALUATIONS = 5;
const LINE_WIDTH_SOLVER_NO_ROUTE_RECOVERY_MAX_EVALUATIONS = 8;
const LINE_WIDTH_SOLVER_UNBRACKETED_REFINEMENT_MAX_EVALUATIONS = 12;
const LINE_WIDTH_SOLVER_MIN_INTERVAL_MM = 0.005;
const LINE_WIDTH_SOLVER_TARGET_ERROR_RATIO = 0.01;
const SUPPRESSED_SETUP_TOAST_WARNINGS = new Set(['heater.warning.padNetsMissing']);
const MATERIAL_COMPARISON_VIEW_KEY = 'heater.materialComparisonView';
const MATERIAL_COMPARISON_SELECTION_KEY = 'heater.materialComparisonSelection';
const MATERIAL_COMPARISON_VIEW_ID = 'heaterMaterialComparisonView';
const CIRCLE_OUTLINE_SEGMENTS = 96;

type SetupMode = 'auto' | 'existing';

interface ParallelMaterialRecommendation {
	material: MaterialDefinition;
	lineWidthMm: number;
	laneSpacingMm: number;
	virtualLineWidthMm: number;
	branchResistanceOhm: number;
	equivalentResistanceOhm: number;
	totalPowerW: number;
	powerErrorRatio: number;
	branchLengthMm: number;
	branchSpacingMm: number;
	score: number;
}

interface ParallelLiteBranchResult {
	id: string;
	route: ReturnType<typeof generateHeaterRoute>;
	params: HeaterRouteParams;
	resistanceOhm: number;
	currentA: number;
	powerW: number;
}

interface ParallelLiteResult {
	output: TrackOutput;
	branches: ParallelLiteBranchResult[];
	recommendation: ParallelMaterialRecommendation;
	equivalentResistanceOhm: number;
	totalCurrentA: number;
	totalPowerW: number;
	powerErrorRatio: number;
}

type PadSide = 'top' | 'bottom' | 'left' | 'right';

type ParallelCombRoute = ReturnType<typeof generateHeaterRoute> & {
	centerlinePoints: Segment['start'][];
	cornerRadiusMm: number;
	entrySide: PadSide;
};

interface CombTemplate {
	route: ParallelCombRoute;
	recommendation: ParallelMaterialRecommendation;
}

interface PadKeepout {
	center: Segment['start'];
	radiusMm: number;
}

interface CircularParallelCandidate {
	branchSegments: Segment[][];
	positiveSegments: Segment[];
	negativeSegments: Segment[];
	rowCount: number;
	pitchMm: number;
	spacingMm: number;
	branchLengthMm: number;
	branchLengthsMm: number[];
	recommendation: ParallelMaterialRecommendation;
}

interface MaterialComparisonCandidate {
	material: MaterialDefinition;
	lineWidthMm: number;
	calculation?: CalculationResult;
	parallelResult?: ParallelLiteResult;
	routeMode: 'single' | 'parallel2';
	resistanceMatched: boolean;
	resistanceErrorRatio: number;
	coverage: number;
	fillRate: number;
	powerErrorRatio: number;
	errorMessage?: string;
	selected: boolean;
}

interface MaterialComparisonViewPayload {
	title: string;
	columns: string[];
	actionLabel: string;
	rows: Array<{
		index: number;
		selected: boolean;
		generatable: boolean;
		cells: string[];
	}>;
}

interface RefreshCache {
	inputKey: string;
	formKey: string;
	calculation: CalculationResult | undefined;
	parallelLiteResult: ParallelLiteResult | undefined;
	materialComparison: MaterialComparisonCandidate[];
	traceShapeAvailability: TraceShapeAvailability | undefined;
	issues: ValidationIssue[];
}

interface VirtualRouteCache {
	singleRoutes: Map<string, { params: HeaterRouteParams; route?: HeaterRouteResult; error?: unknown }>;
}

function debugLog(message: string, data?: unknown): void {
	if (!DEBUG_LOG_ENABLED) {
		return;
	}
	if (data === undefined) {
		console.warn(DEBUG_PREFIX, message);
		return;
	}
	console.warn(DEBUG_PREFIX, message, data);
}

function debugError(message: string, error: unknown): void {
	if (!DEBUG_LOG_ENABLED) {
		return;
	}
	console.error(DEBUG_PREFIX, message, error);
}

function profileLog(message: string, data?: unknown): void {
	if (!PROFILE_LOG_ENABLED) {
		return;
	}
	if (data === undefined) {
		console.warn(PROFILE_PREFIX, message);
		return;
	}
	console.warn(PROFILE_PREFIX, message, data);
}

function profileDone(message: string, startedAt: number, data?: Record<string, unknown>): void {
	profileLog(message, {
		ms: Math.round(performance.now() - startedAt),
		...(data ?? {}),
	});
}

function netNameFromVoltage(voltageV: number): string {
	if (!Number.isFinite(voltageV)) {
		return DEFAULT_PARAMS.netName;
	}
	const normalizedVoltage = Number(voltageV.toFixed(3));
	return `${normalizedVoltage}V`;
}

function timedSync<T>(label: string, action: () => T): T {
	const start = performance.now();
	debugLog(`${label}:start`);
	try {
		const result = action();
		debugLog(`${label}:done`, { ms: Math.round(performance.now() - start) });
		return result;
	}
	catch (error) {
		debugError(`${label}:error after ${Math.round(performance.now() - start)}ms`, error);
		throw error;
	}
}

async function _timedAsync<T>(label: string, action: () => Promise<T>): Promise<T> {
	const start = performance.now();
	debugLog(`${label}:start`);
	try {
		const result = await action();
		debugLog(`${label}:done`, { ms: Math.round(performance.now() - start) });
		return result;
	}
	catch (error) {
		debugError(`${label}:error after ${Math.round(performance.now() - start)}ms`, error);
		throw error;
	}
}

function nextPaint(): Promise<void> {
	return new Promise((resolve) => {
		window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
	});
}

function t(key: string, ...args: Array<string | number>): string {
	return eda.sys_I18n.text(key, undefined, undefined, ...args);
}

function input(id: string): HTMLInputElement {
	return document.getElementById(id) as HTMLInputElement;
}

function select(id: string): HTMLSelectElement {
	return document.getElementById(id) as HTMLSelectElement;
}

function button(id: string): HTMLButtonElement {
	return document.getElementById(id) as HTMLButtonElement;
}

function optionalElement(id: string): HTMLElement | undefined {
	return (document.getElementById(id) as HTMLElement | null) ?? undefined;
}

function optionalButton(id: string): HTMLButtonElement | undefined {
	return (document.getElementById(id) as HTMLButtonElement | null) ?? undefined;
}

function materialSelectValue(): string {
	return select('materialPreset').value || DEFAULT_PARAMS.materialPreset;
}

function isAutoMaterialRecommendationSelected(): boolean {
	if (traceShapeModeValue() === 'gridExpansion') {
		return false;
	}
	return input('autoMaterialRecommend').checked;
}

function optimizationModeValue(): OptimizationMode {
	return 'resistance';
}

function setOptimizationMode(value: OptimizationMode): void {
	const mode = value === 'power' ? 'resistance' : value;
	const inputElement = document.querySelector<HTMLInputElement>(`input[name="optimizationMode"][value="${mode}"]`);
	if (inputElement) {
		inputElement.checked = true;
	}
}

function syncOptimizationModeAvailability(): void {
	const resistanceInput = document.querySelector<HTMLInputElement>('input[name="optimizationMode"][value="resistance"]');
	const resistanceCard = resistanceInput?.closest<HTMLElement>('.mode-card');
	if (resistanceInput) {
		resistanceInput.disabled = busy;
	}
	if (resistanceCard) {
		resistanceCard.hidden = false;
		resistanceCard.classList.toggle('disabled', busy);
	}
}

function traceShapeModeValue(): TraceShapeMode {
	const value = document.querySelector<HTMLInputElement>('input[name="traceShapeMode"]:checked')?.value as TraceShapeMode | undefined;
	return value && TRACE_SHAPE_MODES.includes(value) ? value : DEFAULT_PARAMS.traceShapeMode;
}

function setTraceShapeMode(value: TraceShapeMode): void {
	const mode: TraceShapeMode = TRACE_SHAPE_MODES.includes(value) ? value : DEFAULT_PARAMS.traceShapeMode;
	const inputElement = document.querySelector<HTMLInputElement>(`input[name="traceShapeMode"][value="${mode}"]`);
	if (inputElement) {
		inputElement.checked = true;
	}
}

function gridCalcModeValue(): 'fixSpacing' | 'fixWidth' {
	const value = document.querySelector<HTMLInputElement>('input[name="gridCalcMode"]:checked')?.value;
	return value === 'fixWidth' ? 'fixWidth' : 'fixSpacing';
}

function setGridCalcMode(value: 'fixSpacing' | 'fixWidth'): void {
	const inputElement = document.querySelector<HTMLInputElement>(`input[name="gridCalcMode"][value="${value}"]`);
	if (inputElement) {
		inputElement.checked = true;
	}
}

function setupModeValue(): SetupMode {
	const value = document.querySelector<HTMLInputElement>('input[name="setupMode"]:checked')?.value;
	return value === 'existing' ? 'existing' : 'auto';
}

function resistancePriorityBlocksTraceShape(_mode: TraceShapeMode): boolean {
	return false;
}

function autoBoardPadDiameterMm(lineWidthMm: number): number {
	return lineWidthMm < AUTO_BOARD_NARROW_LINE_PAD_THRESHOLD_MM
		? AUTO_BOARD_NARROW_LINE_PAD_DIAMETER_MM
		: AUTO_BOARD_PAD_DIAMETER_MM;
}

function autoBoardPadDiameterInputMm(lineWidthMm: number): number {
	const fallback = autoBoardPadDiameterMm(lineWidthMm);
	const value = numberValue('autoPadDiameterMm', fallback);
	return value > 0 ? value : fallback;
}

function traceShapeHintKey(mode: TraceShapeMode): string {
	return `heater.shape.${mode}Hint`;
}

function traceShapeAvailabilityText(availability: TraceShapeAvailability): string {
	if (!availability.available) {
		return availability.reasonKey ? t(availability.reasonKey, ...(availability.args ?? [])) : t('heater.shape.unavailable.noRoute');
	}
	if (availability.estimatedPowerW === undefined) {
		return t(traceShapeHintKey(availability.mode));
	}
	return t('heater.shape.available', formatNumber(availability.estimatedPowerW, 1));
}

function cachedTraceShapeAvailability(params: HeaterRouteParams, mode: TraceShapeMode): TraceShapeAvailability {
	const key = `${mode}:${paramsCacheKey({
		...params,
		traceShapeMode: mode,
		optimizationMode: 'area',
	})}`;
	const cached = traceShapeAvailabilityCache.get(key);
	if (cached) {
		return cached;
	}
	const availability = evaluateTraceShapeMode(params, mode);
	traceShapeAvailabilityCache.set(key, availability);
	if (traceShapeAvailabilityCache.size > RESULT_CACHE_LIMIT) {
		const oldestKey = traceShapeAvailabilityCache.keys().next().value;
		if (oldestKey !== undefined) {
			traceShapeAvailabilityCache.delete(oldestKey);
		}
	}
	return availability;
}

function updateTraceShapeOptions(params: HeaterRouteParams): TraceShapeAvailability | undefined {
	let selectedAvailability: TraceShapeAvailability | undefined;
	if (resistancePriorityBlocksTraceShape(traceShapeModeValue())) {
		setTraceShapeMode('serpentine');
	}
	const selectedMode = traceShapeModeValue();
	for (const mode of TRACE_SHAPE_MODES) {
		const availability = cachedTraceShapeAvailability(params, mode);
		const inputElement = document.querySelector<HTMLInputElement>(`input[name="traceShapeMode"][value="${mode}"]`);
		const cardElement = inputElement?.closest<HTMLElement>('.shape-card');
		const subtitleElement = cardElement?.querySelector<HTMLElement>('.mode-subtitle');
		if (!inputElement || !cardElement || !subtitleElement) {
			continue;
		}
		const blockedByOptimizationMode = resistancePriorityBlocksTraceShape(mode);
		// Route availability is advisory only. Keep every shape selectable and
		// report an actual generation failure with a toast instead of trapping a
		// stale preflight result in a disabled card.
		inputElement.disabled = busy || blockedByOptimizationMode;
		cardElement.hidden = blockedByOptimizationMode;
		cardElement.classList.toggle('disabled', busy || blockedByOptimizationMode);
		cardElement.title = traceShapeAvailabilityText(availability);
		subtitleElement.textContent = traceShapeAvailabilityText(availability);
		if (mode === selectedMode) {
			selectedAvailability = availability;
		}
	}
	return selectedAvailability;
}

function numberValue(id: string, fallback = 0): number {
	const value = Number.parseFloat(input(id).value);
	return Number.isFinite(value) ? value : fallback;
}

function setNumber(id: string, value: number): void {
	input(id).value = Number.isFinite(value) ? String(round(value, 4)) : '';
}

function circleDiameterValue(fallbackArea = currentParams.area): number {
	const fallbackDiameter = Math.max(
		Math.abs(fallbackArea.x2 - fallbackArea.x1),
		Math.abs(fallbackArea.y2 - fallbackArea.y1),
	);
	return numberValue('circleRadiusMm', fallbackDiameter);
}

function _circleRadiusValue(fallbackArea = currentParams.area): number {
	return circleDiameterValue(fallbackArea) / 2;
}

function circleRing(center: Point, radiusMm: number, segments = CIRCLE_OUTLINE_SEGMENTS): Point[] {
	return Array.from({ length: segments }, (_, index) => {
		const angle = (Math.PI * 2 * index) / segments;
		return {
			x: center.x + Math.cos(angle) * radiusMm,
			y: center.y + Math.sin(angle) * radiusMm,
		};
	});
}

function circleAreaShape(center: Point, radiusMm: number): HeaterRouteParams['areaShape'] {
	return areaShapeFromRing(circleRing(center, radiusMm), 'selected');
}

function numberValueFromElement(element: HTMLInputElement, fallback = 0): number {
	const value = Number.parseFloat(element.value);
	return Number.isFinite(value) ? value : fallback;
}

function updateTargetResistancePreview(): void {
	const targetResistanceElement = document.getElementById('resultTargetResistance');
	if (!targetResistanceElement) {
		return;
	}
	const voltage = numberValueFromElement(input('voltageV'), currentParams.voltageV);
	const power = numberValueFromElement(input('targetPowerW'), currentParams.targetPowerW);
	if (voltage <= 0 || power <= 0) {
		targetResistanceElement.textContent = '--';
		return;
	}
	targetResistanceElement.textContent = `${formatNumber(resistanceFromPower(voltage, power), 2)} ohm`;
}

function translateStaticText(): void {
	document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
		const key = element.dataset.i18n;
		if (key) {
			element.textContent = t(key);
		}
	});
}

function populateMaterialOptions(): void {
	const materialSelect = select('materialPreset');
	materialSelect.innerHTML = '';
	const materials = Object.values(MATERIALS)
		.sort((first, second) => second.resistivity - first.resistivity);
	for (const material of materials) {
		const option = document.createElement('option');
		option.value = material.preset;
		option.textContent = t(material.labelKey);
		materialSelect.append(option);
	}
}

function mergeStoredParams(stored: HeaterRouteParams | undefined): HeaterRouteParams {
	if (!stored) {
		return structuredClone(DEFAULT_PARAMS);
	}
	const area = {
		...DEFAULT_PARAMS.area,
		...stored.area,
	};
	// Earlier versions stored thickness as part of the material identifier.
	const storedMaterialPreset = String(stored.materialPreset).replace(/-0\.(03|05|08)$/, '') as MaterialPreset;
	const materialPreset = storedMaterialPreset in MATERIALS ? storedMaterialPreset : DEFAULT_PARAMS.materialPreset;
	return {
		...DEFAULT_PARAMS,
		...stored,
		productType: DEFAULT_PARAMS.productType,
		lineWidthMode: stored.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode,
		optimizationMode: 'resistance',
		traceShapeMode: TRACE_SHAPE_MODES.includes(stored.traceShapeMode) ? stored.traceShapeMode : DEFAULT_PARAMS.traceShapeMode,
		materialPreset,
		materialThicknessMm: storedMaterialPreset in MATERIALS ? stored.materialThicknessMm : DEFAULT_PARAMS.materialThicknessMm,
		materialResistivity: storedMaterialPreset in MATERIALS ? stored.materialResistivity : DEFAULT_PARAMS.materialResistivity,
		area,
		areaShape: stored.areaShape ?? rectToAreaShape(area, 'manual'),
		startPoint: {
			...DEFAULT_PARAMS.startPoint,
			...stored.startPoint,
		},
		endPoint: {
			...DEFAULT_PARAMS.endPoint,
			...stored.endPoint,
		},
	};
}

function areaChanged(area: RectArea): boolean {
	const previous = currentParams.area;
	const sameCoordinate = (a: number, b: number) => Math.abs(a - b) < 0.001;
	return !sameCoordinate(previous.x1, area.x1)
		|| !sameCoordinate(previous.y1, area.y1)
		|| !sameCoordinate(previous.x2, area.x2)
		|| !sameCoordinate(previous.y2, area.y2);
}

function collectedPadAnchor(
	existing: PadAnchor | undefined,
	point: PadAnchor['point'],
	kind: 'start' | 'end',
	areaSource: HeaterRouteParams['areaShape']['source'],
): PadAnchor | undefined {
	if (existing) {
		return { ...existing, point: { ...existing.point } };
	}
	if (areaSource !== 'selected') {
		return undefined;
	}
	return manualPad(point, kind);
}

function applyParamsToForm(params: HeaterRouteParams): void {
	currentParams = structuredClone(params);
	setNumber('areaX1', params.area.x1);
	setNumber('areaY1', params.area.y1);
	setNumber('areaX2', params.area.x2);
	setNumber('areaY2', params.area.y2);
	setNumber('boardWidthMm', Math.abs(params.area.x2 - params.area.x1));
	setNumber('boardHeightMm', Math.abs(params.area.y2 - params.area.y1));
	setNumber('circleRadiusMm', Math.max(Math.abs(params.area.x2 - params.area.x1), Math.abs(params.area.y2 - params.area.y1)));
	setNumber('autoPadDiameterMm', params.startPad?.diameterMm ?? params.endPad?.diameterMm ?? autoBoardPadDiameterMm(params.lineWidthMm));
	setNumber('startX', params.startPoint.x);
	input('customPadPositions').checked = params.customPadPositions ?? false;
	input('ntcEnabled').checked = params.useNtcKeepouts ?? false;
	setNumber('startY', params.startPoint.y);
	setNumber('endX', params.endPoint.x);
	setNumber('endY', params.endPoint.y);
	setNumber('lineWidthMm', params.lineWidthMm);
	setNumber('manualSpacingMm', params.manualSpacingMm);
	setNumber('minSpacingMm', params.minSpacingMm);
	setNumber('marginMm', params.marginMm);
	setNumber('voltageV', params.voltageV);
	setNumber('targetPowerW', params.targetPowerW);
	setNumber('materialThicknessMm', params.materialThicknessMm);
	setNumber('materialResistivity', params.materialResistivity);
	setNumber('groupCount', params.groupCount);
	setNumber('ambientTemperatureC', params.ambientTemperatureC);
	select('cornerStyle').value = params.cornerStyle;
	input('autoMaterialRecommend').checked = !materialPresetManuallySelected;
	select('materialPreset').value = params.materialPreset in MATERIALS ? params.materialPreset : DEFAULT_PARAMS.materialPreset;
	select('lineWidthMode').value = params.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode;
	setGridCalcMode((params.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode) === 'fixed' ? 'fixWidth' : 'fixSpacing');
	setOptimizationMode(params.optimizationMode ?? DEFAULT_PARAMS.optimizationMode);
	setTraceShapeMode(params.traceShapeMode ?? DEFAULT_PARAMS.traceShapeMode);
	select('coolingScene').value = params.coolingScene;
	input('doubleLayer').checked = params.doubleLayer;
	const mode = document.querySelector<HTMLInputElement>(`input[name="spacingMode"][value="${params.spacingMode}"]`);
	if (mode) {
		mode.checked = true;
	}
	updateMaterialReadonly();
	updateOptimizationMode();
	updateLineWidthMode();
	updateSpacingMode();
	updateSetupModeControls();
}

function collectParams(): HeaterRouteParams {
	const selectedTraceShapeMode = traceShapeModeValue();
	const selectedGridCalcMode = gridCalcModeValue();
	const spacingMode = document.querySelector<HTMLInputElement>('input[name="spacingMode"]:checked')?.value as SpacingMode | undefined;
	const resolvedSpacingMode: SpacingMode = selectedTraceShapeMode === 'gridExpansion'
		? selectedGridCalcMode === 'fixSpacing' ? 'manual' : 'auto'
		: spacingMode ?? 'auto';
	const resolvedLineWidthMode: LineWidthMode = selectedTraceShapeMode === 'gridExpansion'
		? selectedGridCalcMode === 'fixWidth' ? 'fixed' : 'auto'
		: select('lineWidthMode').value as LineWidthMode;
	const manualArea = {
		x1: numberValue('areaX1', currentParams.area.x1),
		y1: numberValue('areaY1', currentParams.area.y1),
		x2: numberValue('areaX2', currentParams.area.x2),
		y2: numberValue('areaY2', currentParams.area.y2),
	};
	const boardWidthMm = numberValue('boardWidthMm', Math.abs(manualArea.x2 - manualArea.x1));
	const boardHeightMm = numberValue('boardHeightMm', Math.abs(manualArea.y2 - manualArea.y1));
	const area = setupModeValue() === 'auto' && traceShapeModeValue() !== 'circular'
		? {
				x1: manualArea.x1,
				y1: manualArea.y1,
				x2: manualArea.x1 + boardWidthMm,
				y2: manualArea.y1 + boardHeightMm,
			}
		: manualArea;
	const shape = areaChanged(area) ? rectToAreaShape(area, 'manual') : currentParams.areaShape;
	const startPoint = {
		x: numberValue('startX', currentParams.startPoint.x),
		y: numberValue('startY', currentParams.startPoint.y),
	};
	const endPoint = {
		x: numberValue('endX', currentParams.endPoint.x),
		y: numberValue('endY', currentParams.endPoint.y),
	};
	const voltageV = numberValue('voltageV', DEFAULT_PARAMS.voltageV);
	const selectedMaterialPreset = materialSelectValue();
	const autoMaterialRecommendation = isAutoMaterialRecommendationSelected();
	const materialPreset = selectedMaterialPreset in MATERIALS
		? selectedMaterialPreset as MaterialPreset
		: currentParams.materialPreset;
	return {
		...currentParams,
		area,
		areaShape: shape,
		customPadPositions: setupModeValue() === 'existing' && input('customPadPositions').checked,
		useNtcKeepouts: setupModeValue() === 'existing' && input('ntcEnabled').checked,
		ntcKeepouts: setupModeValue() === 'existing' && input('ntcEnabled').checked ? currentParams.ntcKeepouts : undefined,
		startPoint,
		endPoint,
		startPad: collectedPadAnchor(currentParams.startPad, startPoint, 'start', shape.source),
		endPad: collectedPadAnchor(currentParams.endPad, endPoint, 'end', shape.source),
		spacingMode: resolvedSpacingMode,
		lineWidthMode: resolvedLineWidthMode,
		optimizationMode: optimizationModeValue(),
		traceShapeMode: selectedTraceShapeMode,
		lineWidthMm: numberValue('lineWidthMm', DEFAULT_PARAMS.lineWidthMm),
		manualSpacingMm: numberValue('manualSpacingMm', DEFAULT_PARAMS.manualSpacingMm),
		minSpacingMm: numberValue('minSpacingMm', DEFAULT_PARAMS.minSpacingMm),
		marginMm: numberValue('marginMm', DEFAULT_PARAMS.marginMm),
		voltageV,
		targetPowerW: numberValue('targetPowerW', DEFAULT_PARAMS.targetPowerW),
		productType: DEFAULT_PARAMS.productType,
		materialPreset,
		materialThicknessMm: numberValue('materialThicknessMm', DEFAULT_PARAMS.materialThicknessMm),
		materialResistivity: autoMaterialRecommendation ? (MATERIALS[materialPreset]?.resistivity ?? DEFAULT_PARAMS.materialResistivity) : numberValue('materialResistivity', DEFAULT_PARAMS.materialResistivity),
		groupCount: Math.max(1, Math.round(numberValue('groupCount', DEFAULT_PARAMS.groupCount))),
		doubleLayer: input('doubleLayer').checked,
		cornerStyle: select('cornerStyle').value as HeaterRouteParams['cornerStyle'],
		ambientTemperatureC: numberValue('ambientTemperatureC', DEFAULT_PARAMS.ambientTemperatureC),
		coolingScene: select('coolingScene').value as HeaterRouteParams['coolingScene'],
		netName: netNameFromVoltage(voltageV),
	};
}

function issueText(issue: ValidationIssue): string {
	return issue.messageKey.startsWith('heater.')
		? t(issue.messageKey, ...(issue.args ?? []))
		: issue.messageKey;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message) {
		return error.message.startsWith('heater.') ? t(error.message) : error.message;
	}
	if (typeof error === 'string' && error.trim()) {
		return error.startsWith('heater.') ? t(error) : error;
	}
	if (error && typeof error === 'object') {
		const record = error as Record<string, unknown>;
		if (typeof record.message === 'string' && record.message.trim()) {
			return record.message.startsWith('heater.') ? t(record.message) : record.message;
		}
		if (typeof record.error === 'string' && record.error.trim()) {
			return record.error.startsWith('heater.') ? t(record.error) : record.error;
		}
		try {
			return JSON.stringify(record);
		}
		catch {
			return String(error);
		}
	}
	return t('heater.error.unknown');
}

function renderIssues(issues: ValidationIssue[]): void {
	const container = document.getElementById('issues');
	if (!container) {
		return;
	}
	container.innerHTML = '';
	for (const issue of issues) {
		const element = document.createElement('div');
		element.className = `issue ${issue.level}`;
		element.textContent = issueText(issue);
		container.append(element);
	}
}

function resetResults(): void {
	for (const id of [
		'resultSpacing',
		'resultCenterSpacing',
		'resultBranchResistances',
		'resultActualWidth',
		'resultTargetResistance',
		'resultTheoreticalLength',
		'resultOrientation',
		'resultPower',
		'resultPowerError',
		'resultLength',
		'resultResistance',
		'resultRouteMode',
		'resultMaterial',
		'resultMaterialThickness',
		'resultMaterialResistivity',
		'resultCurrent',
		'resultRows',
		'resultFill',
		'resultTemperature',
	]) {
		const element = document.getElementById(id);
		if (element) {
			element.textContent = '--';
		}
	}
}

function materialLabel(params: HeaterRouteParams, material?: MaterialDefinition): string {
	if (material) {
		return t(material.labelKey);
	}
	const preset = MATERIALS[params.materialPreset];
	if (preset) {
		return t(preset.labelKey);
	}
	return t(MATERIALS.custom.labelKey);
}

function renderMaterialResult(params: HeaterRouteParams, material?: MaterialDefinition): void {
	document.getElementById('resultMaterial')!.textContent = materialLabel(params, material);
	document.getElementById('resultMaterialThickness')!.textContent = `${formatNumber(params.materialThicknessMm, 4)} mm`;
	document.getElementById('resultMaterialResistivity')!.textContent = `${formatNumber(params.materialResistivity, 4)}`;
}

function resistanceErrorRatio(actualResistanceOhm: number, targetResistanceOhm: number): number {
	return (actualResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
}

function renderCalculation(calculation: CalculationResult | undefined): void {
	if (!calculation) {
		resetResults();
		return;
	}
	const { route, electrical, thermal } = calculation;
	renderMaterialResult(calculation.params);
	document.getElementById('resultRouteMode')!.textContent = t('heater.routeMode.single');
	document.getElementById('resultSpacing')!.textContent = `${formatNumber(route.metrics.wireSpacingMm, 3)} mm`;
	document.getElementById('resultCenterSpacing')!.textContent = `${formatNumber(route.metrics.centerLineSpacingMm, 3)} mm`;
	document.getElementById('resultBranchResistances')!.textContent = '--';
	document.getElementById('resultActualWidth')!.textContent = `${formatNumber(route.metrics.actualLineWidthMm, 3)} mm`;
	document.getElementById('resultTargetResistance')!.textContent = `${formatNumber(route.metrics.targetResistanceOhm, 2)} ohm`;
	document.getElementById('resultTheoreticalLength')!.textContent = `${formatNumber(route.metrics.theoreticalLengthMm, 1)} mm`;
	document.getElementById('resultOrientation')!.textContent = t(`heater.orientation.${route.metrics.orientation}`);
	document.getElementById('resultPower')!.textContent = `${formatNumber(electrical.powerW, 2)} W`;
	document.getElementById('resultPowerError')!.textContent = `${formatNumber(resistanceErrorRatio(
		electrical.equivalentResistanceOhm,
		route.metrics.targetResistanceOhm,
	) * 100, 1)}%`;
	document.getElementById('resultLength')!.textContent = `${formatNumber(route.metrics.totalLengthMm, 1)} mm`;
	document.getElementById('resultResistance')!.textContent = `${formatNumber(electrical.equivalentResistanceOhm, 2)} ohm`;
	document.getElementById('resultCurrent')!.textContent = `${formatNumber(electrical.totalCurrentA, 3)} A`;
	document.getElementById('resultRows')!.textContent = String(route.metrics.rowCount);
	document.getElementById('resultFill')!.textContent = `${formatNumber(route.metrics.fillRate * 100, 1)}%`;
	document.getElementById('resultTemperature')!.textContent = `${formatNumber(thermal.workingTemperatureC, 1)} C`;
}

function renderParallelLiteResult(result: ParallelLiteResult | undefined, params: HeaterRouteParams): void {
	if (!result) {
		resetResults();
		return;
	}
	const averageSpacingMm = result.recommendation.laneSpacingMm;
	const averageCenterSpacingMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.centerLineSpacingMm, 0) / result.branches.length;
	const averageWidthMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.actualLineWidthMm, 0) / result.branches.length;
	const totalLengthMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.totalLengthMm, 0);
	const totalRows = result.branches.reduce((sum, branch) => sum + branch.route.metrics.rowCount, 0);
	const totalAreaMm2 = result.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0);
	const weightedFill = result.branches.reduce((sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2, 0)
		/ Math.max(totalAreaMm2, 0.001);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const maxTemperatureC = Math.max(
		...result.branches.map(branch => calculateThermal(branch.params, branch.route, branch.powerW).workingTemperatureC),
		params.ambientTemperatureC,
	);
	renderMaterialResult({
		...params,
		materialPreset: result.recommendation.material.preset,
		materialThicknessMm: result.recommendation.material.thicknessMm,
		materialResistivity: result.recommendation.material.resistivity,
	}, result.recommendation.material);
	document.getElementById('resultRouteMode')!.textContent = t('heater.routeMode.parallel2');
	document.getElementById('resultSpacing')!.textContent = `${formatNumber(averageSpacingMm, 3)} mm`;
	document.getElementById('resultCenterSpacing')!.textContent = `${formatNumber(averageCenterSpacingMm, 3)} mm`;
	document.getElementById('resultBranchResistances')!.textContent = result.branches
		.map((branch, index) => `${index + 1}: ${formatNumber(branch.resistanceOhm, 2)} ohm`)
		.join(' / ');
	document.getElementById('resultActualWidth')!.textContent = `${formatNumber(result.recommendation.lineWidthMm || averageWidthMm, 3)} mm`;
	document.getElementById('resultTargetResistance')!.textContent = `${formatNumber(targetResistanceOhm, 2)} ohm`;
	document.getElementById('resultTheoreticalLength')!.textContent = `${formatNumber(totalLengthMm, 1)} mm`;
	document.getElementById('resultOrientation')!.textContent = `2 parallel / ${t(result.recommendation.material.labelKey)}`;
	document.getElementById('resultPower')!.textContent = `${formatNumber(result.totalPowerW, 2)} W`;
	document.getElementById('resultPowerError')!.textContent = `${formatNumber(resistanceErrorRatio(
		result.equivalentResistanceOhm,
		targetResistanceOhm,
	) * 100, 1)}%`;
	document.getElementById('resultLength')!.textContent = `${formatNumber(totalLengthMm, 1)} mm`;
	document.getElementById('resultResistance')!.textContent = `${formatNumber(result.equivalentResistanceOhm, 2)} ohm`;
	document.getElementById('resultCurrent')!.textContent = `${formatNumber(result.totalCurrentA, 3)} A`;
	document.getElementById('resultRows')!.textContent = String(totalRows);
	document.getElementById('resultFill')!.textContent = `${formatNumber(weightedFill * 100, 1)}%`;
	document.getElementById('resultTemperature')!.textContent = `${formatNumber(maxTemperatureC, 1)} C`;
}

function materialComparisonStatus(candidate: MaterialComparisonCandidate): string {
	if (candidate.errorMessage) {
		return candidate.errorMessage;
	}
	if (candidate.calculation && hasBlockingIssue(candidate.calculation.issues)) {
		const firstBlockingIssue = candidate.calculation.issues.find(issue => issue.level === 'error');
		return firstBlockingIssue ? issueText(firstBlockingIssue) : t('heater.error.noSpacingSolution');
	}
	if (candidate.selected) {
		return t('heater.compare.best');
	}
	return candidate.resistanceMatched ? t('heater.compare.matched') : t('heater.compare.notMatched');
}

function materialComparisonCandidateGeneratable(candidate: MaterialComparisonCandidate): boolean {
	if (!candidate.calculation || candidate.errorMessage || hasBlockingIssue(candidate.calculation.issues)) {
		return false;
	}
	if (candidate.routeMode === 'parallel2') {
		return Boolean(candidate.parallelResult);
	}
	return true;
}

function materialComparisonCells(candidate: MaterialComparisonCandidate): string[] {
	const hasRouteResult = Boolean(candidate.calculation || candidate.parallelResult);
	const resistance = candidate.parallelResult
		? `${formatNumber(candidate.parallelResult.equivalentResistanceOhm, 2)} ohm`
		: candidate.calculation
			? `${formatNumber(candidate.calculation.electrical.equivalentResistanceOhm, 2)} ohm`
			: '--';
	const power = candidate.parallelResult
		? `${formatNumber(candidate.parallelResult.totalPowerW, 2)} W`
		: candidate.calculation
			? `${formatNumber(candidate.calculation.electrical.powerW, 2)} W`
			: '--';
	return [
		t(candidate.material.labelKey),
		candidate.routeMode === 'parallel2' ? t('heater.routeMode.parallel2') : t('heater.routeMode.single'),
		candidate.lineWidthMm > 0 ? `${formatNumber(candidate.lineWidthMm, 1)} mm` : '--',
		resistance,
		candidate.calculation && hasBlockingIssue(candidate.calculation.issues)
			? '--'
			: Number.isFinite(candidate.resistanceErrorRatio) ? `${formatNumber(candidate.resistanceErrorRatio * 100, 1)}%` : '--',
		hasRouteResult ? `${formatNumber(candidate.coverage * 100, 1)}%` : '--',
		power,
		materialComparisonStatus(candidate),
	];
}

function materialComparisonViewPayload(): MaterialComparisonViewPayload {
	return {
		title: t('heater.compare.title'),
		columns: [
			t('heater.compare.material'),
			t('heater.compare.routeMode'),
			t('heater.compare.lineWidth'),
			t('heater.compare.resistance'),
			t('heater.compare.error'),
			t('heater.compare.coverage'),
			t('heater.compare.power'),
			t('heater.compare.status'),
			t('heater.compare.action'),
		],
		actionLabel: t('heater.compare.generateCandidate'),
		rows: lastMaterialComparison.map((candidate, index) => ({
			index,
			selected: Boolean(candidate.selected),
			generatable: materialComparisonCandidateGeneratable(candidate),
			cells: materialComparisonCells(candidate),
		})),
	};
}

function renderMaterialComparisonDialog(payload = materialComparisonViewPayload()): void {
	const body = document.getElementById('materialComparisonBody');
	if (!body) {
		return;
	}
	body.innerHTML = '';
	for (const candidate of payload.rows) {
		const row = document.createElement('tr');
		row.classList.toggle('best', candidate.selected);
		for (const cellText of candidate.cells) {
			const cell = document.createElement('td');
			cell.textContent = cellText;
			row.append(cell);
		}
		const actionCell = document.createElement('td');
		if (candidate.generatable) {
			const action = document.createElement('button');
			action.className = 'primary small comparison-generate';
			action.type = 'button';
			action.textContent = payload.actionLabel;
			action.addEventListener('click', () => void generateMaterialComparisonCandidate(candidate.index));
			actionCell.append(action);
		}
		else {
			actionCell.textContent = '--';
		}
		row.append(actionCell);
		body.append(row);
	}
}

function stopMaterialComparisonSelectionPolling(): void {
	if (materialComparisonSelectionPollTimer !== undefined) {
		window.clearInterval(materialComparisonSelectionPollTimer);
		materialComparisonSelectionPollTimer = undefined;
	}
}

function startMaterialComparisonSelectionPolling(): void {
	stopMaterialComparisonSelectionPolling();
	materialComparisonSelectionPollTimer = window.setInterval(() => {
		void (async () => {
			try {
				const selection = await eda.sys_Storage.getExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY);
				const index = typeof selection?.index === 'number' ? selection.index : undefined;
				if (index === undefined) {
					return;
				}
				await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY, {});
				await generateMaterialComparisonCandidate(index);
			}
			catch (error) {
				debugLog('materialComparison.selectionPollFailed', error);
			}
		})();
	}, 350);
}

async function showMaterialComparison(): Promise<void> {
	if (lastMaterialComparison.length === 0) {
		showInfo(t('heater.compare.noData'));
		return;
	}
	const payload = materialComparisonViewPayload();
	const visibleRows = Math.max(payload.rows.length, 1);
	const popupHeight = 122 + visibleRows * 42;
	try {
		await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_VIEW_KEY, payload);
		await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY, {});
		const opened = await eda.sys_IFrame.openIFrame('/iframe/material-comparison.html', 980, popupHeight, MATERIAL_COMPARISON_VIEW_ID, {
			title: payload.title,
			maximizeButton: true,
			minimizeButton: true,
			minimizeStyle: 'collapsed',
		});
		if (opened) {
			startMaterialComparisonSelectionPolling();
			return;
		}
	}
	catch (error) {
		debugLog('materialComparison.openOuterFailed', error);
	}
	renderMaterialComparisonDialog(payload);
	const dialog = document.getElementById('materialComparisonDialog') as HTMLDialogElement | null;
	if (!dialog) {
		return;
	}
	if (typeof dialog.showModal === 'function') {
		dialog.showModal();
	}
	else {
		dialog.setAttribute('open', '');
	}
}

function closeMaterialComparison(): void {
	const dialog = document.getElementById('materialComparisonDialog') as HTMLDialogElement | null;
	if (!dialog) {
		return;
	}
	if (typeof dialog.close === 'function') {
		dialog.close();
	}
	else {
		dialog.removeAttribute('open');
	}
}

function segmentsForPcbOutput(calculation: CalculationResult): Segment[] {
	return calculation.route.segments.map(segment => ({
		...segment,
		start: { ...segment.start },
		end: { ...segment.end },
	}));
}

function routeEndpoints(segments: Segment[]): { first: Segment['start']; last: Segment['end'] } {
	const first = segments[0];
	const last = segments[segments.length - 1];
	if (!first || !last) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return {
		first: { ...first.start },
		last: { ...last.end },
	};
}

function pointDistance(a: Segment['start'], b: Segment['start']): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointToSegmentDistanceForClearance(point: Segment['start'], start: Segment['start'], end: Segment['end']): number {
	const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
	if (lengthSquared <= 0.000001) {
		return pointDistance(point, start);
	}
	const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
	return pointDistance(point, {
		x: start.x + (end.x - start.x) * ratio,
		y: start.y + (end.y - start.y) * ratio,
	});
}

function padKeepoutRadiusMm(pad: PadAnchor, lineWidthMm: number): number {
	const padDiameterMm = Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: DEFAULT_PAD_DIAMETER_MM;
	return padDiameterMm / 2 + lineWidthMm / 2;
}

function padDiameterMm(pad: PadAnchor): number {
	return Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0
		? pad.diameterMm
		: DEFAULT_PAD_DIAMETER_MM;
}

function padRingLineWidthMm(pad: PadAnchor): number {
	return padDiameterMm(pad) < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
}

function padRingConnectionRadiusMm(pad: PadAnchor, currentDistanceMm: number): number {
	const padRadiusMm = padDiameterMm(pad) / 2;
	const ringLineWidthMm = padRingLineWidthMm(pad);
	const ringInnerRadiusMm = padRadiusMm;
	const ringOuterRadiusMm = padRadiusMm + ringLineWidthMm;
	const contactMinRadiusMm = ringInnerRadiusMm + Math.min(ringLineWidthMm * 0.75, 0.15);
	const contactMaxRadiusMm = ringOuterRadiusMm - Math.min(ringLineWidthMm * 0.25, 0.05);
	const preferredRadiusMm = Math.max(contactMinRadiusMm, Math.min(contactMaxRadiusMm, currentDistanceMm));
	return Math.max(ringInnerRadiusMm, Math.min(ringOuterRadiusMm, preferredRadiusMm));
}

function padRingContactPoint(pad: PadAnchor, toward: Segment['start']): Segment['start'] {
	const distanceMm = pointDistance(pad.point, toward);
	if (distanceMm <= 0.001) {
		return { ...pad.point };
	}
	const radiusMm = Math.min(padRingConnectionRadiusMm(pad, distanceMm), distanceMm);
	return {
		x: pad.point.x + (toward.x - pad.point.x) / distanceMm * radiusMm,
		y: pad.point.y + (toward.y - pad.point.y) / distanceMm * radiusMm,
	};
}

function trimPathStartToPadRing(path: Segment['start'][], pad: PadAnchor): Segment['start'][] {
	const toward = path.find(point => pointDistance(point, pad.point) > 0.001);
	if (!toward) {
		return path;
	}
	return [padRingContactPoint(pad, toward), ...path.slice(1)];
}

function padOutwardFanoutSign(pad: PadAnchor, otherPad: PadAnchor | undefined, verticalEntry: boolean): number {
	if (!otherPad) {
		return -1;
	}
	const delta = verticalEntry
		? pad.point.x - otherPad.point.x
		: pad.point.y - otherPad.point.y;
	if (Math.abs(delta) <= 0.001) {
		return -1;
	}
	return delta < 0 ? -1 : 1;
}

function padKeepoutsForParams(params: HeaterRouteParams, lineWidthMm: number): PadKeepout[] {
	return [params.startPad, params.endPad]
		.filter((pad): pad is PadAnchor => Boolean(pad))
		.map(pad => ({
			center: { ...pad.point },
			radiusMm: padKeepoutRadiusMm(pad, lineWidthMm),
		}));
}

function segmentIntersectsPadKeepout(segment: Segment, keepout: PadKeepout): boolean {
	return pointDistance(segment.start, keepout.center) < keepout.radiusMm
		|| pointDistance(segment.end, keepout.center) < keepout.radiusMm
		|| pointToSegmentDistanceForClearance(keepout.center, segment.start, segment.end) < keepout.radiusMm;
}

function validateHeaterSegmentsAvoidPadKeepouts(
	params: HeaterRouteParams,
	segments: Segment[],
	lineWidthMm: number,
): void {
	const keepouts = padKeepoutsForParams(params, lineWidthMm);
	if (keepouts.length === 0) {
		return;
	}
	if (segments.some(segment => segment.role !== 'lead' && keepouts.some(keepout => segmentIntersectsPadKeepout(segment, keepout)))) {
		throw new Error('heater.error.noSpacingSolution');
	}
}

function productLineWidthRange(params: HeaterRouteParams): { min: number; max: number } {
	if (params.productType === 'silicone') {
		return { min: 1.3, max: 6 };
	}
	if (params.productType === 'pi') {
		return { min: 0.25, max: 8 };
	}
	return { min: 0.1, max: 8 };
}

function preferredWireSpacingMm(params: HeaterRouteParams, lineWidthMm: number): number {
	return lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO;
}

function maybeShowLineWidthSpacingAdvice(route: HeaterRouteResult): void {
	if (route.metrics.actualLineWidthMm + 0.001 < route.metrics.wireSpacingMm) {
		showToast(t('heater.toast.lineWidthBelowSpacing'));
	}
}

function edgeBalancedPitchMm(lineWidthMm: number, crossLengthMm: number, targetPitchMm: number): number {
	const count = Math.max(2, Math.floor((crossLengthMm + lineWidthMm) / Math.max(targetPitchMm, 0.001)) - 1);
	return (crossLengthMm + lineWidthMm) / (count + 1);
}

function edgeBalancedCenterInsetMm(lineWidthMm: number, crossLengthMm: number, targetPitchMm: number): number {
	const pitchMm = edgeBalancedPitchMm(lineWidthMm, crossLengthMm, targetPitchMm);
	return Math.max(lineWidthMm / 2, pitchMm - lineWidthMm / 2);
}

function spacingPreferencePenalty(params: HeaterRouteParams, spacingMm: number, lineWidthMm: number): number {
	const preferredSpacing = preferredWireSpacingMm(params, lineWidthMm);
	const ratioPenalty = Math.abs(spacingMm - preferredSpacing) / Math.max(preferredSpacing, 0.001);
	const largerThanWidthPenalty = spacingMm >= lineWidthMm
		? (spacingMm - lineWidthMm) / Math.max(lineWidthMm, 0.001) + 2
		: 0;
	return ratioPenalty + largerThanWidthPenalty;
}

function parallelLineWidthCandidates(params: HeaterRouteParams): number[] {
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const totalCurrentA = params.voltageV / Math.max(targetResistanceOhm, 0.001);
	const branchCurrentA = totalCurrentA / PARALLEL_LITE_BRANCH_COUNT;
	const currentDensityLimitedWidth = branchCurrentA / Math.max(20 * params.materialThicknessMm, 0.001);
	const nearby = [
		params.lineWidthMm,
		params.lineWidthMm * 0.75,
		params.lineWidthMm * 1.25,
		currentDensityLimitedWidth,
		currentDensityLimitedWidth * 1.15,
	];
	const candidates = new Set([
		...nearby,
		1.5,
		2,
		3,
		4,
		5,
		6,
		range.max,
	]);
	return [...candidates]
		.map(width => round(width, 3))
		.filter(width => Number.isFinite(width) && width >= range.min && width <= range.max)
		.sort((a, b) => a - b);
}

function parallelLaneSpacingCandidates(params: HeaterRouteParams, lineWidthMm: number): number[] {
	const preferredSpacing = preferredWireSpacingMm(params, lineWidthMm);
	return [preferredSpacing, Math.min(0.5, preferredSpacing), 1, 2, PARALLEL_LITE_TARGET_SPACING_MM]
		.map(spacing => round(spacing, 3))
		.filter((spacing, index, values) => spacing > 0 && values.indexOf(spacing) === index)
		.sort((a, b) => spacingPreferencePenalty(params, a, lineWidthMm) - spacingPreferencePenalty(params, b, lineWidthMm));
}

function leadSegment(start: Segment['start'], end: Segment['end'], role: Segment['role'] = 'lead'): Segment | undefined {
	if (pointDistance(start, end) < 0.001) {
		return undefined;
	}
	return {
		start: { ...start },
		end: { ...end },
		layer: 'top',
		role,
	};
}

function feederPathLength(path: Segment['start'][]): number {
	return path.reduce((sum, point, index) => index === 0 ? sum : sum + pointDistance(path[index - 1], point), 0);
}

function feederOrientation(a: Segment['start'], b: Segment['start'], c: Segment['start']): number {
	const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
	if (Math.abs(value) <= 0.001) {
		return 0;
	}
	return value > 0 ? 1 : 2;
}

function feederPointOnSegment(a: Segment['start'], b: Segment['start'], c: Segment['start']): boolean {
	return b.x <= Math.max(a.x, c.x) + 0.001
		&& b.x + 0.001 >= Math.min(a.x, c.x)
		&& b.y <= Math.max(a.y, c.y) + 0.001
		&& b.y + 0.001 >= Math.min(a.y, c.y);
}

function feederSegmentsIntersect(
	aStart: Segment['start'],
	aEnd: Segment['end'],
	bStart: Segment['start'],
	bEnd: Segment['end'],
): boolean {
	const o1 = feederOrientation(aStart, aEnd, bStart);
	const o2 = feederOrientation(aStart, aEnd, bEnd);
	const o3 = feederOrientation(bStart, bEnd, aStart);
	const o4 = feederOrientation(bStart, bEnd, aEnd);
	if (o1 !== o2 && o3 !== o4) {
		return true;
	}
	return (o1 === 0 && feederPointOnSegment(aStart, bStart, aEnd))
		|| (o2 === 0 && feederPointOnSegment(aStart, bEnd, aEnd))
		|| (o3 === 0 && feederPointOnSegment(bStart, aStart, bEnd))
		|| (o4 === 0 && feederPointOnSegment(bStart, aEnd, bEnd));
}

function segmentDistanceForClearance(first: Segment, second: Segment): number {
	if (feederSegmentsIntersect(first.start, first.end, second.start, second.end)) {
		return 0;
	}
	return Math.min(
		pointToSegmentDistanceForClearance(first.start, second.start, second.end),
		pointToSegmentDistanceForClearance(first.end, second.start, second.end),
		pointToSegmentDistanceForClearance(second.start, first.start, first.end),
		pointToSegmentDistanceForClearance(second.end, first.start, first.end),
	);
}

function feederSegmentTouchesPoint(segment: Segment, point: Segment['start']): boolean {
	return pointDistance(segment.start, point) <= 0.001 || pointDistance(segment.end, point) <= 0.001;
}

function feederPathIntersections(paths: Segment['start'][][], sharedPoint: Segment['start']): number {
	let intersections = 0;
	const pathSegments = paths.map(path => segmentsFromPoints(path, 'lead'));
	for (let firstPathIndex = 0; firstPathIndex < pathSegments.length; firstPathIndex += 1) {
		for (let secondPathIndex = firstPathIndex + 1; secondPathIndex < pathSegments.length; secondPathIndex += 1) {
			for (const firstSegment of pathSegments[firstPathIndex]) {
				for (const secondSegment of pathSegments[secondPathIndex]) {
					const sharedPadOnly = feederSegmentTouchesPoint(firstSegment, sharedPoint)
						&& feederSegmentTouchesPoint(secondSegment, sharedPoint);
					if (!sharedPadOnly && feederSegmentsIntersect(firstSegment.start, firstSegment.end, secondSegment.start, secondSegment.end)) {
						intersections += 1;
					}
				}
			}
		}
	}
	return intersections;
}

function uniqueEndpointOrders(endpoints: Segment['start'][]): Array<Array<{ endpoint: Segment['start']; index: number }>> {
	const indexed = endpoints.map((endpoint, index) => ({ endpoint, index }));
	const candidates = [
		indexed,
		[...indexed].reverse(),
		[...indexed].sort((a, b) => a.endpoint.x - b.endpoint.x || a.endpoint.y - b.endpoint.y || a.index - b.index),
		[...indexed].sort((a, b) => b.endpoint.x - a.endpoint.x || b.endpoint.y - a.endpoint.y || a.index - b.index),
	];
	const seen = new Set<string>();
	return candidates.filter((candidate) => {
		const key = candidate.map(item => item.index).join(',');
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function orthogonalBusSegments(
	pad: PadAnchor,
	endpoints: Segment['start'][],
	laneIndex: number,
	params: HeaterRouteParams,
	recommendation: ParallelMaterialRecommendation,
	entrySide: PadSide,
): Segment[] {
	if (endpoints.length === 0) {
		return [];
	}
	const bounds = params.areaShape.bounds;
	const groupWidthMm = recommendation.lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + recommendation.laneSpacingMm;
	const edgeClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
	const fanoutPitchMm = Math.max(0.001, recommendation.lineWidthMm + recommendation.laneSpacingMm);
	const endpointOrders = uniqueEndpointOrders(endpoints);
	const verticalEntry = entrySide === 'top' || entrySide === 'bottom';
	const otherPad = laneIndex === 1 ? params.endPad : params.startPad;
	const outwardSign = padOutwardFanoutSign(pad, otherPad, verticalEntry);
	const trunkBaseY = entrySide === 'top'
		? bounds.top + edgeClearanceMm
		: bounds.bottom - edgeClearanceMm;
	const trunkBaseX = entrySide === 'left'
		? bounds.left + edgeClearanceMm
		: bounds.right - edgeClearanceMm;
	const buildPaths = (orderedEndpoints: Array<{ endpoint: Segment['start']; index: number }>) => orderedEndpoints.map((item, fanoutOrder) => {
		const laneOffsetMm = fanoutOrder * fanoutPitchMm;
		if (verticalEntry) {
			const fanoutX = pad.point.x + outwardSign * fanoutOrder * fanoutPitchMm;
			const laneY = entrySide === 'top'
				? trunkBaseY + laneOffsetMm
				: trunkBaseY - laneOffsetMm;
			return trimPathStartToPadRing([
				pad.point,
				{ x: fanoutX, y: pad.point.y },
				{ x: fanoutX, y: laneY },
				{ x: item.endpoint.x, y: laneY },
				item.endpoint,
			], pad);
		}
		const fanoutY = pad.point.y + outwardSign * fanoutOrder * fanoutPitchMm;
		const laneX = entrySide === 'left'
			? trunkBaseX + laneOffsetMm
			: trunkBaseX - laneOffsetMm;
		return trimPathStartToPadRing([
			pad.point,
			{ x: pad.point.x, y: fanoutY },
			{ x: laneX, y: fanoutY },
			{ x: laneX, y: item.endpoint.y },
			item.endpoint,
		], pad);
	});
	const bestCandidate = endpointOrders
		.map((orderedEndpoints) => {
			const paths = buildPaths(orderedEndpoints);
			return {
				paths,
				intersections: feederPathIntersections(paths, pad.point),
				lengthMm: paths.reduce((sum, path) => sum + feederPathLength(path), 0),
			};
		})
		.sort((a, b) => a.intersections - b.intersections || a.lengthMm - b.lengthMm)[0];
	const bestPaths = bestCandidate?.paths ?? buildPaths(endpointOrders[0]);
	const segments: Segment[] = [];
	for (const path of bestPaths) {
		segments.push(...segmentsFromPoints(path, 'lead'));
	}
	return segments;
}

function radialBusSegments(
	pad: PadAnchor,
	endpoints: Segment['start'][],
	params: HeaterRouteParams,
	recommendation: ParallelMaterialRecommendation,
): Segment[] {
	if (endpoints.length === 0) {
		return [];
	}
	const center = { x: params.areaShape.bounds.centerX, y: params.areaShape.bounds.centerY };
	const padRadius = Math.max(pointDistance(center, pad.point), 0.001);
	const radial = {
		x: (pad.point.x - center.x) / padRadius,
		y: (pad.point.y - center.y) / padRadius,
	};
	const branchOffsetMm = Math.max(
		recommendation.lineWidthMm + params.minSpacingMm,
		recommendation.laneSpacingMm,
	);
	const junctionInsetMm = Math.max(
		branchOffsetMm * 1.2,
		recommendation.lineWidthMm * 2,
		params.minSpacingMm * 2,
	);
	const junction = {
		x: pad.point.x - radial.x * junctionInsetMm,
		y: pad.point.y - radial.y * junctionInsetMm,
	};
	const trunkStart = padRingContactPoint(pad, junction);
	const sortedEndpoints = [...endpoints].sort((a, b) => {
		const da = pointDistance(a, pad.point);
		const db = pointDistance(b, pad.point);
		return da - db || a.x - b.x || a.y - b.y;
	});
	const segments: Segment[] = [];
	const trunk = leadSegment(trunkStart, junction, 'lead');
	if (trunk) {
		segments.push(trunk);
	}
	for (const endpoint of sortedEndpoints) {
		const branch = leadSegment(junction, endpoint, 'lead');
		if (branch) {
			segments.push(branch);
		}
	}
	return segments;
}

function recommendedParallelMaterial(
	params: HeaterRouteParams,
	route: ReturnType<typeof generateHeaterRoute>,
	lineWidthMm: number,
	laneSpacingMm: number,
	useSelectedMaterial = false,
): ParallelMaterialRecommendation {
	return recommendedParallelMaterialForLengths(
		params,
		[route.metrics.singleLayerLengthMm, route.metrics.singleLayerLengthMm],
		route.metrics.wireSpacingMm,
		lineWidthMm,
		laneSpacingMm,
		useSelectedMaterial,
	);
}

function recommendedParallelMaterialForLengths(
	params: HeaterRouteParams,
	branchLengthsMm: number[],
	branchSpacingMm: number,
	lineWidthMm: number,
	laneSpacingMm: number,
	useSelectedMaterial = false,
): ParallelMaterialRecommendation {
	const averageBranchLengthMm = branchLengthsMm.reduce((sum, lengthMm) => sum + lengthMm, 0) / Math.max(branchLengthsMm.length, 1);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const materials = useSelectedMaterial
		? [MATERIALS[params.materialPreset] ?? MATERIALS.custom]
		: Object.values(MATERIALS).filter(material => material.preset !== 'custom' && material.recommendedProducts.includes(params.productType));
	let best: ParallelMaterialRecommendation | undefined;
	for (const materialDefinition of materials) {
		const useCurrentMaterialValues = useSelectedMaterial && materialDefinition.preset === params.materialPreset;
		const material: MaterialDefinition = {
			...materialDefinition,
			thicknessMm: params.materialThicknessMm,
			resistivity: useCurrentMaterialValues ? params.materialResistivity : materialDefinition.resistivity,
		};
		const branchResistancesOhm = branchLengthsMm.map(lengthMm =>
			resistanceFromGeometry(
				lengthMm,
				lineWidthMm,
				material.thicknessMm,
				material.resistivity,
				params.groupCount,
			) / (params.doubleLayer ? 2 : 1),
		);
		const branchResistanceOhm = branchResistancesOhm.reduce((sum, resistanceOhm) => sum + resistanceOhm, 0) / Math.max(branchResistancesOhm.length, 1);
		const conductance = branchResistancesOhm.reduce((sum, resistanceOhm) => sum + 1 / Math.max(resistanceOhm, 0.001), 0);
		const equivalentResistanceOhm = 1 / Math.max(conductance, 0.001);
		const totalPowerW = (params.voltageV * params.voltageV) / Math.max(equivalentResistanceOhm, 0.001);
		const powerErrorRatio = (totalPowerW - params.targetPowerW) / params.targetPowerW;
		const spacingPenalty = spacingPreferencePenalty(params, branchSpacingMm, lineWidthMm);
		const resistancePenalty = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
		const currentDensity = Math.max(...branchResistancesOhm.map(resistanceOhm =>
			params.voltageV / Math.max(resistanceOhm, 0.001) / Math.max(lineWidthMm * material.thicknessMm, 0.001),
		));
		const currentDensityPenalty = Math.max(0, currentDensity - 20) / 20;
		const recommendation: ParallelMaterialRecommendation = {
			material,
			lineWidthMm,
			laneSpacingMm,
			virtualLineWidthMm: lineWidthMm,
			branchResistanceOhm,
			equivalentResistanceOhm,
			totalPowerW,
			powerErrorRatio,
			branchLengthMm: averageBranchLengthMm,
			branchSpacingMm,
			score: resistancePenalty * 10 + spacingPenalty + currentDensityPenalty,
		};
		if (!best || recommendation.score < best.score) {
			best = recommendation;
		}
	}
	if (!best) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return best;
}

function padEntrySide(params: HeaterRouteParams): PadSide {
	const bounds = params.areaShape.bounds;
	const points = [params.startPad?.point ?? params.startPoint, params.endPad?.point ?? params.endPoint];
	const sideScores: Record<PadSide, number> = {
		left: Math.max(...points.map(point => Math.abs(point.x - bounds.left))),
		right: Math.max(...points.map(point => Math.abs(point.x - bounds.right))),
		top: Math.max(...points.map(point => Math.abs(point.y - bounds.top))),
		bottom: Math.max(...points.map(point => Math.abs(point.y - bounds.bottom))),
	};
	return (Object.entries(sideScores) as Array<[PadSide, number]>)
		.sort((a, b) => a[1] - b[1])[0][0];
}

function padDepthFromEntrySide(bounds: HeaterRouteParams['areaShape']['bounds'], side: PadSide, point: Segment['start']): number {
	if (side === 'left') {
		return point.x - bounds.left;
	}
	if (side === 'right') {
		return bounds.right - point.x;
	}
	if (side === 'top') {
		return point.y - bounds.top;
	}
	return bounds.bottom - point.y;
}

function padReservedChannelMm(
	params: HeaterRouteParams,
	entrySide: PadSide,
	lineWidthMm: number,
	fallbackChannelMm: number,
): number {
	const pads = [params.startPad, params.endPad].filter((pad): pad is PadAnchor => Boolean(pad));
	if (pads.length === 0) {
		return fallbackChannelMm;
	}
	const padDepthMm = Math.max(...pads.map(pad => padDepthFromEntrySide(params.areaShape.bounds, entrySide, pad.point)));
	const padRadiusMm = Math.max(...pads.map(pad => padKeepoutRadiusMm(pad, lineWidthMm)));
	return Math.max(fallbackChannelMm, padDepthMm + padRadiusMm + Math.max(params.minSpacingMm, 0.5));
}

function parallelBusChannelFallbackMm(params: HeaterRouteParams, lineWidthMm: number, laneSpacingMm: number): number {
	const branchPitchMm = lineWidthMm + laneSpacingMm;
	return branchPitchMm * 2.5 + Math.max(params.minSpacingMm, laneSpacingMm, 0.8);
}

function roundedPolyline(points: Segment['start'][], radiusMm: number): Segment['start'][] {
	if (points.length <= 2 || radiusMm <= 0) {
		return points.map(point => ({ ...point }));
	}
	const rounded: Segment['start'][] = [{ ...points[0] }];
	for (let index = 1; index < points.length - 1; index += 1) {
		const prev = points[index - 1];
		const corner = points[index];
		const next = points[index + 1];
		const inLength = pointDistance(prev, corner);
		const outLength = pointDistance(corner, next);
		const radius = Math.min(radiusMm, inLength * 0.42, outLength * 0.42);
		if (radius <= 0.05) {
			rounded.push({ ...corner });
			continue;
		}
		const inDir = { x: (corner.x - prev.x) / inLength, y: (corner.y - prev.y) / inLength };
		const outDir = { x: (next.x - corner.x) / outLength, y: (next.y - corner.y) / outLength };
		const entry = { x: corner.x - inDir.x * radius, y: corner.y - inDir.y * radius };
		const exit = { x: corner.x + outDir.x * radius, y: corner.y + outDir.y * radius };
		if (pointDistance(rounded[rounded.length - 1], entry) > 0.001) {
			rounded.push(entry);
		}
		const center = { x: entry.x + outDir.x * radius, y: entry.y + outDir.y * radius };
		const startAngle = Math.atan2(entry.y - center.y, entry.x - center.x);
		const endAngle = Math.atan2(exit.y - center.y, exit.x - center.x);
		const cross = inDir.x * outDir.y - inDir.y * outDir.x;
		let delta = endAngle - startAngle;
		if (cross > 0 && delta < 0) {
			delta += Math.PI * 2;
		}
		if (cross < 0 && delta > 0) {
			delta -= Math.PI * 2;
		}
		const steps = Math.max(3, Math.ceil(Math.abs(delta) / (Math.PI / 10)));
		for (let step = 1; step < steps; step += 1) {
			const angle = startAngle + (delta * step) / steps;
			rounded.push({
				x: center.x + Math.cos(angle) * radius,
				y: center.y + Math.sin(angle) * radius,
			});
		}
		rounded.push(exit);
	}
	rounded.push({ ...points[points.length - 1] });
	return rounded;
}

function segmentsFromPoints(points: Segment['start'][], role: Segment['role'] = 'heater'): Segment[] {
	const segments: Segment[] = [];
	for (let index = 1; index < points.length; index += 1) {
		const segment = leadSegment(points[index - 1], points[index], role);
		if (segment) {
			segments.push(segment);
		}
	}
	return segments;
}

function addPathPoint(points: Segment['start'][], point: Segment['start']): void {
	const last = points[points.length - 1];
	if (!last || pointDistance(last, point) > 0.001) {
		points.push({ ...point });
	}
}

function polarPoint(center: Segment['start'], radiusMm: number, angleRad: number): Segment['start'] {
	return {
		x: center.x + Math.cos(angleRad) * radiusMm,
		y: center.y + Math.sin(angleRad) * radiusMm,
	};
}

function pointAngle(center: Segment['start'], point: Segment['start']): number {
	const angle = Math.atan2(point.y - center.y, point.x - center.x);
	return angle >= 0 ? angle : angle + Math.PI * 2;
}

function normalizeAngleRad(angleRad: number): number {
	return (angleRad % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
}

function clockwiseDeltaRad(from: number, to: number): number {
	return (to - from + Math.PI * 2) % (Math.PI * 2);
}

function counterClockwiseDeltaRad(from: number, to: number): number {
	return (from - to + Math.PI * 2) % (Math.PI * 2);
}

function halfAngleForChord(chordMm: number, radiusMm: number): number {
	return Math.asin(Math.min(0.95, chordMm / Math.max(radiusMm * 2, 0.001)));
}

function appendArcPoints(
	points: Segment['start'][],
	center: Segment['start'],
	radiusMm: number,
	startAngleRad: number,
	endAngleRad: number,
	clockwise: boolean,
): void {
	const delta = clockwise ? clockwiseDeltaRad(startAngleRad, endAngleRad) : counterClockwiseDeltaRad(startAngleRad, endAngleRad);
	const steps = Math.max(8, Math.ceil(delta / (Math.PI / 40)));
	for (let step = 1; step <= steps; step += 1) {
		const ratio = step / steps;
		const angle = clockwise
			? startAngleRad + delta * ratio
			: startAngleRad - delta * ratio;
		addPathPoint(points, polarPoint(center, radiusMm, angle));
	}
}

function appendChordSemicircleBridge(
	points: Segment['start'][],
	start: Segment['start'],
	end: Segment['start'],
	bulgeToward: Segment['start'],
): void {
	const chordLengthMm = pointDistance(start, end);
	if (chordLengthMm <= 0.001) {
		addPathPoint(points, end);
		return;
	}
	const bridgeCenter = {
		x: (start.x + end.x) / 2,
		y: (start.y + end.y) / 2,
	};
	const radiusMm = chordLengthMm / 2;
	const axis = {
		x: (end.x - start.x) / chordLengthMm,
		y: (end.y - start.y) / chordLengthMm,
	};
	let normal = { x: -axis.y, y: axis.x };
	if ((bulgeToward.x - bridgeCenter.x) * normal.x + (bulgeToward.y - bridgeCenter.y) * normal.y < 0) {
		normal = { x: -normal.x, y: -normal.y };
	}
	const steps = Math.max(8, Math.ceil(Math.PI / (Math.PI / 40)));
	for (let step = 1; step <= steps; step += 1) {
		const angle = Math.PI - Math.PI * (step / steps);
		addPathPoint(points, {
			x: bridgeCenter.x + radiusMm * (Math.cos(angle) * axis.x + Math.sin(angle) * normal.x),
			y: bridgeCenter.y + radiusMm * (Math.cos(angle) * axis.y + Math.sin(angle) * normal.y),
		});
	}
}

function _appendFoldbackSemicircleBridge(
	points: Segment['start'][],
	center: Segment['start'],
	radiusMm: number,
	startAngleRad: number,
	endAngleRad: number,
	foldbackDepthMm: number,
	chordMm: number,
): void {
	const turnRadiusMm = Math.max(0.001, radiusMm - foldbackDepthMm);
	const bridgeMidAngle = clockwiseDeltaRad(startAngleRad, endAngleRad) <= counterClockwiseDeltaRad(startAngleRad, endAngleRad)
		? normalizeAngleRad(startAngleRad + clockwiseDeltaRad(startAngleRad, endAngleRad) / 2)
		: normalizeAngleRad(startAngleRad - counterClockwiseDeltaRad(startAngleRad, endAngleRad) / 2);
	const signedStartOffset = (() => {
		const offset = normalizeAngleRad(startAngleRad - bridgeMidAngle);
		return offset > Math.PI ? offset - Math.PI * 2 : offset;
	})();
	const turnHalfAngle = halfAngleForChord(chordMm, turnRadiusMm);
	const startTurnAngle = normalizeAngleRad(bridgeMidAngle + Math.sign(signedStartOffset || 1) * turnHalfAngle);
	const endTurnAngle = normalizeAngleRad(bridgeMidAngle - Math.sign(signedStartOffset || 1) * turnHalfAngle);
	const start = polarPoint(center, radiusMm, startAngleRad);
	const startTurn = polarPoint(center, turnRadiusMm, startTurnAngle);
	const endTurn = polarPoint(center, turnRadiusMm, endTurnAngle);
	const end = polarPoint(center, radiusMm, endAngleRad);
	addPathPoint(points, start);
	addPathPoint(points, startTurn);
	appendChordSemicircleBridge(points, startTurn, endTurn, center);
	addPathPoint(points, end);
}

function buildCombCenterline(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
	columnCountOverride?: number,
): { points: Segment['start'][]; pitchMm: number; rowCount: number; entrySide: PadSide; cornerRadiusMm: number } {
	const bounds = params.areaShape.bounds;
	const entrySide = padEntrySide(params);
	const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
	const outerClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
	const busChannelMm = padReservedChannelMm(
		params,
		entrySide,
		lineWidthMm,
		parallelBusChannelFallbackMm(params, lineWidthMm, laneSpacingMm),
	);
	const left = bounds.left + outerClearanceMm;
	const right = bounds.right - outerClearanceMm;
	const top = bounds.top + outerClearanceMm + (entrySide === 'top' ? busChannelMm : 0);
	const bottom = bounds.bottom - outerClearanceMm - (entrySide === 'bottom' ? busChannelMm : 0);
	const routedLeft = left + (entrySide === 'left' ? busChannelMm : 0);
	const routedRight = right - (entrySide === 'right' ? busChannelMm : 0);
	const width = right - left;
	const height = bottom - top;
	const horizontalEntry = entrySide === 'left' || entrySide === 'right';
	const runWidth = routedRight - routedLeft;
	if ((horizontalEntry ? runWidth : width) <= groupWidthMm * 2 || height <= groupWidthMm * 2) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
	const crossSpan = horizontalEntry ? height : width;
	const maxColumns = Math.max(2, Math.floor(crossSpan / Math.max(pitchMm, 0.001)) + 1);
	const evenMaxColumns = Math.max(2, maxColumns % 2 === 0 ? maxColumns : maxColumns - 1);
	const requestedColumns = columnCountOverride ?? evenMaxColumns;
	const columnCount = Math.max(2, Math.min(evenMaxColumns, requestedColumns % 2 === 0 ? requestedColumns : requestedColumns - 1));
	const usedSpan = pitchMm * (columnCount - 1);
	const points: Segment['start'][] = [];
	if (horizontalEntry) {
		const centeredTop = top + Math.max(0, (height - usedSpan) / 2);
		const entryX = entrySide === 'left' ? routedLeft : routedRight;
		const farX = entrySide === 'left' ? routedRight : routedLeft;
		for (let index = 0; index < columnCount; index += 1) {
			const y = centeredTop + pitchMm * index;
			if (index === 0) {
				points.push({ x: entryX, y });
			}
			points.push({ x: index % 2 === 0 ? farX : entryX, y });
			if (index < columnCount - 1) {
				points.push({ x: index % 2 === 0 ? farX : entryX, y: centeredTop + pitchMm * (index + 1) });
			}
		}
	}
	else {
		const centeredLeft = left + Math.max(0, (width - usedSpan) / 2);
		const entryY = entrySide === 'top' ? top : bottom;
		const farY = entrySide === 'top' ? bottom : top;
		for (let index = 0; index < columnCount; index += 1) {
			const x = centeredLeft + pitchMm * index;
			if (index === 0) {
				points.push({ x, y: entryY });
			}
			points.push({ x, y: index % 2 === 0 ? farY : entryY });
			if (index < columnCount - 1) {
				points.push({ x: centeredLeft + pitchMm * (index + 1), y: index % 2 === 0 ? farY : entryY });
			}
		}
	}
	const cornerRadiusMm = Math.min(Math.max(groupWidthMm * 0.9, Math.min(pitchMm, runWidth, height) * 0.18), Math.min(pitchMm, runWidth, height) * 0.38);
	return {
		points,
		pitchMm,
		rowCount: columnCount,
		entrySide,
		cornerRadiusMm,
	};
}

function buildCombTemplateRoute(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
	columnCount?: number,
): ParallelCombRoute {
	const comb = buildCombCenterline(params, lineWidthMm, laneSpacingMm, columnCount);
	const roundedPoints = roundedPolyline(comb.points, comb.cornerRadiusMm);
	const segments = segmentsFromPoints(roundedPoints);
	const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
	const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const orientation = comb.entrySide === 'left' || comb.entrySide === 'right' ? 'horizontal' as const : 'vertical' as const;
	const metrics = {
		areaWidthMm: params.areaShape.bounds.width,
		areaHeightMm: params.areaShape.bounds.height,
		usableWidthMm: params.areaShape.bounds.width,
		usableHeightMm: params.areaShape.bounds.height,
		heatingAreaMm2: Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 0.001),
		rowCount: comb.rowCount,
		orientation,
		pitchMm: comb.pitchMm,
		spacingMm: Math.max(0, comb.pitchMm - groupWidthMm),
		centerLineSpacingMm: comb.pitchMm,
		wireSpacingMm: laneSpacingMm,
		safeMarginMm: params.marginMm,
		targetResistanceOhm,
		sopRatio: 0,
		theoreticalLengthMm: lengthMm,
		actualLineWidthMm: groupWidthMm,
		longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
		singleLayerHeaterLengthMm: lengthMm,
		singleLayerLeadLengthMm: 0,
		singleLayerLengthMm: lengthMm,
		totalLengthMm: lengthMm,
		fillRate: Math.min(1, (lengthMm * groupWidthMm) / Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 0.001)),
		targetLengthMm: lengthMm,
	};
	const spacingOption = {
		orientation,
		count: comb.rowCount,
		pitchMm: comb.pitchMm,
		spacingMm: metrics.spacingMm,
		targetLengthMm: lengthMm,
		estimatedLengthMm: lengthMm,
		estimatedResistanceOhm: targetResistanceOhm,
		estimatedPowerW: params.targetPowerW,
		powerErrorRatio: 0,
		leadLengthMm: 0,
		valid: metrics.spacingMm > 0,
		warnings: [] as string[],
	};
	return {
		segments,
		topLayerSegments: segments,
		bottomLayerSegments: [],
		metrics,
		spacingOption,
		warnings: [],
		centerlinePoints: comb.points,
		cornerRadiusMm: comb.cornerRadiusMm,
		entrySide: comb.entrySide,
	};
}

function combColumnCountCandidates(params: HeaterRouteParams, lineWidthMm: number, laneSpacingMm: number): number[] {
	const bounds = params.areaShape.bounds;
	const entrySide = padEntrySide(params);
	const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
	const outerClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
	const busChannelMm = padReservedChannelMm(
		params,
		entrySide,
		lineWidthMm,
		parallelBusChannelFallbackMm(params, lineWidthMm, laneSpacingMm),
	);
	const horizontalEntry = entrySide === 'left' || entrySide === 'right';
	const width = bounds.width - outerClearanceMm * 2 - (horizontalEntry ? busChannelMm : 0);
	const height = bounds.height - outerClearanceMm * 2 - (horizontalEntry ? 0 : busChannelMm);
	if (width <= groupWidthMm * 2 || height <= groupWidthMm * 2) {
		return [];
	}
	const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
	const crossSpan = horizontalEntry ? height : width;
	const maxColumns = Math.max(2, Math.floor(crossSpan / Math.max(pitchMm, 0.001)) + 1);
	const evenMaxColumns = Math.max(2, maxColumns % 2 === 0 ? maxColumns : maxColumns - 1);
	const candidates: number[] = [];
	for (let count = 2; count <= evenMaxColumns; count += 2) {
		candidates.push(count);
	}
	return candidates;
}

function circularTemplateOuterRadius(params: HeaterRouteParams, groupWidthMm: number): number {
	const bounds = params.areaShape.bounds;
	const center = { x: bounds.centerX, y: bounds.centerY };
	const clearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
	const distances = params.areaShape.rings
		.flat()
		.map(point => pointDistance(center, point))
		.filter(distanceMm => distanceMm > 0.001);
	const vertexLimitedRadius = distances.length > 0 ? Math.min(...distances) : Math.min(bounds.width, bounds.height) / 2;
	return Math.max(0, vertexLimitedRadius - clearanceMm);
}

function buildCircularCenterline(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
): { points: Segment['start'][]; pitchMm: number; rowCount: number; entrySide: PadSide; cornerRadiusMm: number } {
	const bounds = params.areaShape.bounds;
	const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
	const center = { x: bounds.centerX, y: bounds.centerY };
	const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
	const startPadRadius = pointDistance(center, params.startPad?.point ?? params.startPoint);
	const endPadRadius = pointDistance(center, params.endPad?.point ?? params.endPoint);
	const outerRadiusMm = Math.min(circularTemplateOuterRadius(params, groupWidthMm), Math.max(startPadRadius, endPadRadius));
	if (outerRadiusMm <= groupWidthMm * 2) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const startAngle = pointAngle(center, params.startPad?.point ?? params.startPoint);
	const endAngle = pointAngle(center, params.endPad?.point ?? params.endPoint);
	const clockwiseStartToEnd = clockwiseDeltaRad(startAngle, endAngle);
	const counterClockwiseStartToEnd = counterClockwiseDeltaRad(startAngle, endAngle);
	const shortGapIsClockwise = clockwiseStartToEnd <= counterClockwiseStartToEnd;
	const gapMidAngle = normalizeAngleRad(shortGapIsClockwise
		? startAngle + clockwiseStartToEnd / 2
		: startAngle - counterClockwiseStartToEnd / 2);
	const oppositeGapAngle = normalizeAngleRad(gapMidAngle + Math.PI);
	const shortestClockwise = (from: number, to: number) => clockwiseDeltaRad(from, to) <= counterClockwiseDeltaRad(from, to);
	const innerRadiusMm = Math.max(pitchMm, groupWidthMm + params.minSpacingMm);
	const rowCount = Math.max(3, Math.floor((outerRadiusMm - innerRadiusMm) / pitchMm) + 1);
	if (rowCount < 3) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const radii = Array.from({ length: rowCount }, (_, index) => outerRadiusMm - index * pitchMm);
	const innerRadius = radii[radii.length - 1];
	const channelCenterlineGapMm = Math.max(pitchMm, groupWidthMm + params.minSpacingMm);
	if (innerRadius <= 0) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const padEntryHalfAngle = Math.min(clockwiseStartToEnd, counterClockwiseStartToEnd) / 2;
	type AngleAtRadius = (radiusMm: number, index: number) => number;
	const entryHalfAngleAt = (radiusMm: number, index: number) => index === 0
		? Math.max(padEntryHalfAngle, halfAngleForChord(channelCenterlineGapMm, radiusMm))
		: halfAngleForChord(channelCenterlineGapMm, radiusMm);
	const channelHalfAngleAt = (radiusMm: number) => halfAngleForChord(channelCenterlineGapMm, radiusMm);
	const entryStartAngle: AngleAtRadius = (radiusMm, index) =>
		normalizeAngleRad(shortGapIsClockwise ? gapMidAngle - entryHalfAngleAt(radiusMm, index) : gapMidAngle + entryHalfAngleAt(radiusMm, index));
	const entryEndAngle: AngleAtRadius = (radiusMm, index) =>
		normalizeAngleRad(shortGapIsClockwise ? gapMidAngle + entryHalfAngleAt(radiusMm, index) : gapMidAngle - entryHalfAngleAt(radiusMm, index));
	const topStartAngle: AngleAtRadius = radiusMm =>
		normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle + channelHalfAngleAt(radiusMm) : oppositeGapAngle - channelHalfAngleAt(radiusMm));
	const topEndAngle: AngleAtRadius = radiusMm =>
		normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle - channelHalfAngleAt(radiusMm) : oppositeGapAngle + channelHalfAngleAt(radiusMm));
	const points: Segment['start'][] = [];
	const firstEntryStartAngle = entryStartAngle(radii[0], 0);
	const firstEntryEndAngle = entryEndAngle(radii[0], 0);
	addPathPoint(points, polarPoint(center, radii[0], startAngle));
	appendArcPoints(points, center, radii[0], startAngle, firstEntryStartAngle, shortestClockwise(startAngle, firstEntryStartAngle));
	let currentAngle = firstEntryStartAngle;
	let targetAngle = topStartAngle(radii[0], 0);
	let currentAngleAt: AngleAtRadius = entryStartAngle;
	let targetAngleAt: AngleAtRadius = topStartAngle;
	let currentClockwise = shortestClockwise(currentAngle, targetAngle);
	for (let index = 0; index < radii.length; index += 1) {
		appendArcPoints(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
		if (index < radii.length - 1) {
			const nextRadius = radii[index + 1];
			addPathPoint(points, polarPoint(center, nextRadius, targetAngleAt(nextRadius, index + 1)));
			[currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
			currentAngle = currentAngleAt(nextRadius, index + 1);
			targetAngle = targetAngleAt(nextRadius, index + 1);
			currentClockwise = !currentClockwise;
		}
	}
	const startBridgeAngle = topStartAngle(innerRadius, radii.length - 1);
	const endBridgeAngle = topEndAngle(innerRadius, radii.length - 1);
	appendArcPoints(points, center, innerRadius, targetAngle, startBridgeAngle, shortestClockwise(targetAngle, startBridgeAngle));
	appendArcPoints(points, center, innerRadius, startBridgeAngle, endBridgeAngle, !shortestClockwise(startBridgeAngle, endBridgeAngle));
	currentAngle = endBridgeAngle;
	targetAngle = entryEndAngle(innerRadius, radii.length - 1);
	currentAngleAt = topEndAngle;
	targetAngleAt = entryEndAngle;
	currentClockwise = shortestClockwise(currentAngle, targetAngle);
	for (let index = radii.length - 1; index >= 0; index -= 1) {
		appendArcPoints(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
		if (index > 0) {
			const nextRadius = radii[index - 1];
			addPathPoint(points, polarPoint(center, nextRadius, targetAngleAt(nextRadius, index - 1)));
			[currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
			currentAngle = currentAngleAt(nextRadius, index - 1);
			targetAngle = targetAngleAt(nextRadius, index - 1);
			currentClockwise = !currentClockwise;
		}
	}
	appendArcPoints(points, center, radii[0], firstEntryEndAngle, endAngle, shortestClockwise(firstEntryEndAngle, endAngle));
	const entrySide = ((params.startPad?.point.y ?? params.startPoint.y) + (params.endPad?.point.y ?? params.endPoint.y)) / 2 <= bounds.centerY
		? 'top'
		: 'bottom';
	return {
		points,
		pitchMm,
		rowCount,
		entrySide,
		cornerRadiusMm: Math.max(lineWidthMm, laneSpacingMm),
	};
}

function buildCircularTemplateRoute(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
): ParallelCombRoute {
	const circular = buildCircularCenterline(params, lineWidthMm, laneSpacingMm);
	const segments = segmentsFromPoints(circular.points);
	const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
	const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const metrics = {
		areaWidthMm: params.areaShape.bounds.width,
		areaHeightMm: params.areaShape.bounds.height,
		usableWidthMm: params.areaShape.bounds.width,
		usableHeightMm: params.areaShape.bounds.height,
		heatingAreaMm2: Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 0.001),
		rowCount: circular.rowCount,
		orientation: 'horizontal' as const,
		pitchMm: circular.pitchMm,
		spacingMm: Math.max(0, circular.pitchMm - groupWidthMm),
		centerLineSpacingMm: circular.pitchMm,
		wireSpacingMm: laneSpacingMm,
		safeMarginMm: params.marginMm,
		targetResistanceOhm,
		sopRatio: 0,
		theoreticalLengthMm: lengthMm,
		actualLineWidthMm: groupWidthMm,
		longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
		singleLayerHeaterLengthMm: lengthMm,
		singleLayerLeadLengthMm: 0,
		singleLayerLengthMm: lengthMm,
		totalLengthMm: lengthMm,
		fillRate: Math.min(1, (lengthMm * groupWidthMm) / Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 0.001)),
		targetLengthMm: lengthMm,
	};
	const spacingOption = {
		orientation: 'horizontal' as const,
		count: circular.rowCount,
		pitchMm: circular.pitchMm,
		spacingMm: metrics.spacingMm,
		targetLengthMm: lengthMm,
		estimatedLengthMm: lengthMm,
		estimatedResistanceOhm: targetResistanceOhm,
		estimatedPowerW: params.targetPowerW,
		powerErrorRatio: 0,
		leadLengthMm: 0,
		valid: metrics.spacingMm > 0,
		warnings: ['heater.warning.arcApproximation'] as string[],
	};
	return {
		segments,
		topLayerSegments: segments,
		bottomLayerSegments: [],
		metrics,
		spacingOption,
		warnings: ['heater.warning.arcApproximation'],
		centerlinePoints: circular.points,
		cornerRadiusMm: circular.cornerRadiusMm,
		entrySide: circular.entrySide,
	};
}

function chooseParallelLiteTemplate(
	params: HeaterRouteParams,
	useSelectedMaterial = false,
	fixedLineWidthMm?: number,
): CombTemplate {
	let best: CombTemplate | undefined;
	const lineWidthCandidates = fixedLineWidthMm && fixedLineWidthMm > 0
		? [round(fixedLineWidthMm, 3)]
		: parallelLineWidthCandidates(params);
	for (const lineWidthMm of lineWidthCandidates) {
		for (const laneSpacingMm of parallelLaneSpacingCandidates(params, lineWidthMm)) {
			const columnCounts = params.traceShapeMode === 'circular'
				? [undefined]
				: combColumnCountCandidates(params, lineWidthMm, laneSpacingMm);
			for (const columnCount of columnCounts) {
				try {
					const route = timedSync(
						`parallelLite.${params.traceShapeMode}.width${lineWidthMm}.spacing${laneSpacingMm}.columns${columnCount ?? 'auto'}.generate`,
						() => params.traceShapeMode === 'circular'
							? buildCircularTemplateRoute(params, lineWidthMm, laneSpacingMm)
							: buildCombTemplateRoute(params, lineWidthMm, laneSpacingMm, columnCount),
					);
					const recommendation = recommendedParallelMaterial(params, route, lineWidthMm, laneSpacingMm, useSelectedMaterial);
					const candidate = { route, recommendation };
					if (!best || compareParallelTemplates(params, candidate, best) < 0) {
						best = { route, recommendation };
					}
				}
				catch {
					// Try the next manufacturable line-width/spacing/length candidate.
				}
			}
		}
	}
	if (!best) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return best;
}

function materialPreferenceRank(material: MaterialDefinition, lineWidthMm: number): number {
	if (lineWidthMm <= 1) {
		return 0;
	}
	if (material.preset === 'sus304') {
		return 3;
	}
	if (material.preset === 'fecral') {
		return 2;
	}
	if (material.preset === 'brass') {
		return 1;
	}
	return 0;
}

function parallelTemplateResistanceError(params: HeaterRouteParams, template: CombTemplate): number {
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	return Math.abs(template.recommendation.equivalentResistanceOhm - targetResistanceOhm)
		/ Math.max(targetResistanceOhm, 0.001);
}

function compareParallelTemplates(params: HeaterRouteParams, first: CombTemplate, second: CombTemplate): number {
	const firstError = parallelTemplateResistanceError(params, first);
	const secondError = parallelTemplateResistanceError(params, second);
	const firstMatched = firstError <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO;
	const secondMatched = secondError <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO;
	if (firstMatched !== secondMatched) {
		return firstMatched ? -1 : 1;
	}
	if (firstMatched && Math.abs(first.route.metrics.fillRate - second.route.metrics.fillRate) > 0.002) {
		return second.route.metrics.fillRate - first.route.metrics.fillRate;
	}
	const closeResistance = Math.abs(firstError - secondError) <= MATERIAL_CLOSE_RESISTANCE_EPSILON;
	if (closeResistance) {
		const materialTie = materialPreferenceRank(second.recommendation.material, second.recommendation.lineWidthMm)
			- materialPreferenceRank(first.recommendation.material, first.recommendation.lineWidthMm);
		if (materialTie !== 0) {
			return materialTie;
		}
		if (Math.abs(first.recommendation.lineWidthMm - second.recommendation.lineWidthMm) > 0.001) {
			return second.recommendation.lineWidthMm - first.recommendation.lineWidthMm;
		}
	}
	if (Math.abs(firstError - secondError) > 0.0001) {
		return firstError - secondError;
	}
	if (Math.abs(first.route.metrics.fillRate - second.route.metrics.fillRate) > 0.0001) {
		return second.route.metrics.fillRate - first.route.metrics.fillRate;
	}
	return first.recommendation.score - second.recommendation.score;
}

function normalizeVector(vector: { x: number; y: number }): { x: number; y: number } {
	const length = Math.hypot(vector.x, vector.y);
	if (length <= 0.001) {
		return { x: 0, y: 0 };
	}
	return {
		x: vector.x / length,
		y: vector.y / length,
	};
}

function lineIntersection(
	firstStart: Segment['start'],
	firstEnd: Segment['start'],
	secondStart: Segment['start'],
	secondEnd: Segment['start'],
): Segment['start'] | undefined {
	const firstVector = { x: firstEnd.x - firstStart.x, y: firstEnd.y - firstStart.y };
	const secondVector = { x: secondEnd.x - secondStart.x, y: secondEnd.y - secondStart.y };
	const denominator = firstVector.x * secondVector.y - firstVector.y * secondVector.x;
	if (Math.abs(denominator) <= 0.000001) {
		return undefined;
	}
	const delta = { x: secondStart.x - firstStart.x, y: secondStart.y - firstStart.y };
	const ratio = (delta.x * secondVector.y - delta.y * secondVector.x) / denominator;
	return {
		x: firstStart.x + firstVector.x * ratio,
		y: firstStart.y + firstVector.y * ratio,
	};
}

function offsetSegmentEndpoints(start: Segment['start'], end: Segment['start'], offsetMm: number): {
	start: Segment['start'];
	end: Segment['start'];
} {
	const direction = normalizeVector({ x: end.x - start.x, y: end.y - start.y });
	const normal = { x: -direction.y, y: direction.x };
	return {
		start: {
			x: start.x + normal.x * offsetMm,
			y: start.y + normal.y * offsetMm,
		},
		end: {
			x: end.x + normal.x * offsetMm,
			y: end.y + normal.y * offsetMm,
		},
	};
}

function offsetPathByNormal(points: Segment['start'][], offsetMm: number): Segment['start'][] {
	const cleanPoints = points.filter((point, index) => index === 0 || pointDistance(points[index - 1], point) > 0.001);
	if (cleanPoints.length <= 1 || Math.abs(offsetMm) <= 0.001) {
		return cleanPoints.map(point => ({ ...point }));
	}
	const offsetSegments = [];
	for (let index = 1; index < cleanPoints.length; index += 1) {
		offsetSegments.push(offsetSegmentEndpoints(cleanPoints[index - 1], cleanPoints[index], offsetMm));
	}
	const offsetPoints: Segment['start'][] = [{ ...offsetSegments[0].start }];
	const miterLimitMm = Math.max(Math.abs(offsetMm) * 3, Math.abs(offsetMm) + 1);
	for (let index = 1; index < cleanPoints.length - 1; index += 1) {
		const previous = offsetSegments[index - 1];
		const next = offsetSegments[index];
		const intersection = lineIntersection(previous.start, previous.end, next.start, next.end);
		if (intersection && pointDistance(intersection, cleanPoints[index]) <= miterLimitMm) {
			addPathPoint(offsetPoints, intersection);
			continue;
		}
		addPathPoint(offsetPoints, previous.end);
		addPathPoint(offsetPoints, next.start);
	}
	addPathPoint(offsetPoints, offsetSegments[offsetSegments.length - 1].end);
	return offsetPoints;
}

function branchCornerRadiusForPath(
	points: Segment['start'][],
	requestedRadiusMm: number,
	lineWidthMm: number,
	laneSpacingMm: number,
): number {
	const segmentLengths = points
		.slice(1)
		.map((point, index) => pointDistance(points[index], point))
		.filter(length => length > 0.001);
	const shortestSegmentMm = Math.min(...segmentLengths);
	if (!Number.isFinite(shortestSegmentMm)) {
		return requestedRadiusMm;
	}
	const minStraightMm = Math.max(lineWidthMm, laneSpacingMm, 1);
	const radiusForVisibleStraight = (shortestSegmentMm - minStraightMm) / 2;
	return Math.max(0, Math.min(requestedRadiusMm, radiusForVisibleStraight));
}

function pairedBranchSegments(
	centerlinePoints: Segment['start'][],
	cornerRadiusMm: number,
	laneSign: -1 | 1,
	lineWidthMm: number,
	laneSpacingMm: number,
	startPoint?: Segment['start'],
	endPoint?: Segment['start'],
): Segment[] {
	const offsetMm = laneSign * (lineWidthMm + laneSpacingMm) / 2;
	const offsetPoints = offsetPathByNormal(centerlinePoints, offsetMm);
	if (startPoint && offsetPoints[0]) {
		offsetPoints[0] = { ...startPoint };
	}
	if (endPoint && offsetPoints[offsetPoints.length - 1]) {
		offsetPoints[offsetPoints.length - 1] = { ...endPoint };
	}
	const branchCornerRadiusMm = branchCornerRadiusForPath(
		offsetPoints,
		Math.min(cornerRadiusMm, Math.max(lineWidthMm, laneSpacingMm) * 1.2),
		lineWidthMm,
		laneSpacingMm,
	);
	return segmentsFromPoints(roundedPolyline(offsetPoints, branchCornerRadiusMm));
}

function temporaryParallelRecommendation(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
): ParallelMaterialRecommendation {
	return {
		material: autoBoardMaterial(params),
		lineWidthMm,
		laneSpacingMm,
		virtualLineWidthMm: lineWidthMm,
		branchResistanceOhm: 1,
		equivalentResistanceOhm: 1,
		totalPowerW: 1,
		powerErrorRatio: 0,
		branchLengthMm: 1,
		branchSpacingMm: laneSpacingMm,
		score: 0,
	};
}

function circularParallelCandidateFromBranches(
	params: HeaterRouteParams,
	branchSegments: Segment[][],
	rowCount: number,
	pitchMm: number,
	lineWidthMm: number,
	laneSpacingMm: number,
	useSelectedMaterial: boolean,
): CircularParallelCandidate {
	for (const segments of branchSegments) {
		validateHeaterSegmentsAvoidPadKeepouts(params, segments, lineWidthMm);
	}
	validateCircularParallelClearance(branchSegments, lineWidthMm, 0);
	const endpoints = branchSegments.map(segments => routeEndpoints(segments));
	const temporaryRecommendation = temporaryParallelRecommendation(params, lineWidthMm, laneSpacingMm);
	const positiveSegments = radialBusSegments(params.startPad!, endpoints.map(endpoint => endpoint.first), params, temporaryRecommendation);
	const negativeSegments = radialBusSegments(params.endPad!, endpoints.map(endpoint => endpoint.last), params, temporaryRecommendation);
	validateCircularParallelClearance([...branchSegments, positiveSegments, negativeSegments], lineWidthMm, 0);
	const branchLengthsMm = branchSegments.map(segments =>
		segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0),
	);
	const recommendation = recommendedParallelMaterialForLengths(
		params,
		branchLengthsMm,
		laneSpacingMm,
		lineWidthMm,
		laneSpacingMm,
		useSelectedMaterial,
	);
	return {
		branchSegments,
		positiveSegments,
		negativeSegments,
		rowCount,
		pitchMm,
		spacingMm: laneSpacingMm,
		branchLengthMm: branchLengthsMm.reduce((sum, lengthMm) => sum + lengthMm, 0) / branchLengthsMm.length,
		branchLengthsMm,
		recommendation,
	};
}

function buildCircularPairedParallelCandidate(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
	useSelectedMaterial = false,
): CircularParallelCandidate {
	const route = buildCircularTemplateRoute(params, lineWidthMm, laneSpacingMm);
	const startPoint = params.startPad?.point ?? params.startPoint;
	const endPoint = params.endPad?.point ?? params.endPoint;
	const branchSegments = [
		pairedBranchSegments(route.centerlinePoints, route.cornerRadiusMm, -1, lineWidthMm, laneSpacingMm, startPoint, endPoint),
		pairedBranchSegments(route.centerlinePoints, route.cornerRadiusMm, 1, lineWidthMm, laneSpacingMm, startPoint, endPoint),
	];
	return circularParallelCandidateFromBranches(
		params,
		branchSegments,
		route.metrics.rowCount * PARALLEL_LITE_BRANCH_COUNT,
		route.metrics.pitchMm,
		lineWidthMm,
		laneSpacingMm,
		useSelectedMaterial,
	);
}

function buildCircularParallelBranchPoints(
	params: HeaterRouteParams,
	branchIndex: number,
	lineWidthMm: number,
	laneSpacingMm: number,
	outerRadiusMm: number,
	rowCount: number,
	pitchMm: number,
): Segment['start'][] {
	const bounds = params.areaShape.bounds;
	const center = { x: bounds.centerX, y: bounds.centerY };
	const branchPitchMm = lineWidthMm + laneSpacingMm;
	if (rowCount < 3) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const radii = Array.from({ length: rowCount }, (_, index) => outerRadiusMm - index * pitchMm);
	const innerRadius = radii[radii.length - 1];
	const channelCenterlineGapMm = Math.max(branchPitchMm, lineWidthMm + params.minSpacingMm);
	if (innerRadius <= 0) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const baseStartAngle = pointAngle(center, params.startPad?.point ?? params.startPoint);
	const baseEndAngle = pointAngle(center, params.endPad?.point ?? params.endPoint);
	const fanoutAngle = Math.asin(Math.min(0.45, branchPitchMm / Math.max(outerRadiusMm * 2, 0.001)));
	const laneAngleSign = branchIndex === 0 ? -1 : 1;
	const startAngle = normalizeAngleRad(baseStartAngle + laneAngleSign * fanoutAngle);
	const endAngle = normalizeAngleRad(baseEndAngle + laneAngleSign * fanoutAngle);
	const clockwiseStartToEnd = clockwiseDeltaRad(startAngle, endAngle);
	const counterClockwiseStartToEnd = counterClockwiseDeltaRad(startAngle, endAngle);
	const shortGapIsClockwise = clockwiseStartToEnd <= counterClockwiseStartToEnd;
	const gapMidAngle = normalizeAngleRad(shortGapIsClockwise
		? startAngle + clockwiseStartToEnd / 2
		: startAngle - counterClockwiseStartToEnd / 2);
	const oppositeGapAngle = normalizeAngleRad(gapMidAngle + Math.PI);
	const shortestClockwise = (from: number, to: number) => clockwiseDeltaRad(from, to) <= counterClockwiseDeltaRad(from, to);
	type AngleAtRadius = (radiusMm: number, index: number) => number;
	const padEntryHalfAngle = Math.min(clockwiseStartToEnd, counterClockwiseStartToEnd) / 2;
	const entryHalfAngleAt = (radiusMm: number, index: number) => index === 0
		? Math.max(padEntryHalfAngle, halfAngleForChord(channelCenterlineGapMm, radiusMm))
		: halfAngleForChord(channelCenterlineGapMm, radiusMm);
	const channelHalfAngleAt = (radiusMm: number) => halfAngleForChord(channelCenterlineGapMm, radiusMm);
	const entryStartAngle: AngleAtRadius = (radiusMm, index) =>
		normalizeAngleRad(shortGapIsClockwise ? gapMidAngle - entryHalfAngleAt(radiusMm, index) : gapMidAngle + entryHalfAngleAt(radiusMm, index));
	const entryEndAngle: AngleAtRadius = (radiusMm, index) =>
		normalizeAngleRad(shortGapIsClockwise ? gapMidAngle + entryHalfAngleAt(radiusMm, index) : gapMidAngle - entryHalfAngleAt(radiusMm, index));
	const topStartAngle: AngleAtRadius = radiusMm =>
		normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle + channelHalfAngleAt(radiusMm) : oppositeGapAngle - channelHalfAngleAt(radiusMm));
	const topEndAngle: AngleAtRadius = radiusMm =>
		normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle - channelHalfAngleAt(radiusMm) : oppositeGapAngle + channelHalfAngleAt(radiusMm));
	const points: Segment['start'][] = [];
	const firstEntryStartAngle = entryStartAngle(radii[0], 0);
	const firstEntryEndAngle = entryEndAngle(radii[0], 0);
	addPathPoint(points, polarPoint(center, radii[0], startAngle));
	appendArcPoints(points, center, radii[0], startAngle, firstEntryStartAngle, shortestClockwise(startAngle, firstEntryStartAngle));
	let currentAngle = firstEntryStartAngle;
	let targetAngle = topStartAngle(radii[0], 0);
	let currentAngleAt: AngleAtRadius = entryStartAngle;
	let targetAngleAt: AngleAtRadius = topStartAngle;
	let currentClockwise = shortestClockwise(currentAngle, targetAngle);
	for (let index = 0; index < radii.length; index += 1) {
		appendArcPoints(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
		if (index < radii.length - 1) {
			const nextRadius = radii[index + 1];
			addPathPoint(points, polarPoint(center, nextRadius, targetAngleAt(nextRadius, index + 1)));
			[currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
			currentAngle = currentAngleAt(nextRadius, index + 1);
			targetAngle = targetAngleAt(nextRadius, index + 1);
			currentClockwise = !currentClockwise;
		}
	}
	const startBridgeAngle = topStartAngle(innerRadius, radii.length - 1);
	const endBridgeAngle = topEndAngle(innerRadius, radii.length - 1);
	appendArcPoints(points, center, innerRadius, targetAngle, startBridgeAngle, shortestClockwise(targetAngle, startBridgeAngle));
	appendArcPoints(points, center, innerRadius, startBridgeAngle, endBridgeAngle, !shortestClockwise(startBridgeAngle, endBridgeAngle));
	currentAngle = endBridgeAngle;
	targetAngle = entryEndAngle(innerRadius, radii.length - 1);
	currentAngleAt = topEndAngle;
	targetAngleAt = entryEndAngle;
	currentClockwise = shortestClockwise(currentAngle, targetAngle);
	for (let index = radii.length - 1; index >= 0; index -= 1) {
		appendArcPoints(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
		if (index > 0) {
			const nextRadius = radii[index - 1];
			addPathPoint(points, polarPoint(center, nextRadius, targetAngleAt(nextRadius, index - 1)));
			[currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
			currentAngle = currentAngleAt(nextRadius, index - 1);
			targetAngle = targetAngleAt(nextRadius, index - 1);
			currentClockwise = !currentClockwise;
		}
	}
	appendArcPoints(points, center, radii[0], firstEntryEndAngle, endAngle, shortestClockwise(firstEntryEndAngle, endAngle));
	return points;
}

function segmentsShareEndpoint(first: Segment, second: Segment): boolean {
	return pointDistance(first.start, second.start) <= 0.001
		|| pointDistance(first.start, second.end) <= 0.001
		|| pointDistance(first.end, second.start) <= 0.001
		|| pointDistance(first.end, second.end) <= 0.001;
}

function segmentsShareConnectionNode(first: Segment, second: Segment, nodeRadiusMm: number): boolean {
	if (first.role !== 'lead' && second.role !== 'lead') {
		return false;
	}
	return pointDistance(first.start, second.start) <= nodeRadiusMm
		|| pointDistance(first.start, second.end) <= nodeRadiusMm
		|| pointDistance(first.end, second.start) <= nodeRadiusMm
		|| pointDistance(first.end, second.end) <= nodeRadiusMm;
}

function validateCircularParallelClearance(branches: Segment[][], lineWidthMm: number, minSpacingMm: number): void {
	const minCenterlineDistance = lineWidthMm + minSpacingMm;
	const clearanceToleranceMm = Math.min(0.05, Math.max(0.005, minSpacingMm * 0.1));
	for (let firstIndex = 0; firstIndex < branches.length; firstIndex += 1) {
		for (let secondIndex = firstIndex + 1; secondIndex < branches.length; secondIndex += 1) {
			for (const first of branches[firstIndex]) {
				for (const second of branches[secondIndex]) {
					if (segmentsShareEndpoint(first, second)) {
						continue;
					}
					if (segmentsShareConnectionNode(first, second, minCenterlineDistance)) {
						continue;
					}
					if (segmentDistanceForClearance(first, second) + clearanceToleranceMm < minCenterlineDistance) {
						throw new Error('heater.error.noSpacingSolution');
					}
				}
			}
		}
	}
}

function validateRectangularParallelBusClearance(
	branchSegments: Segment[][],
	busSegments: Segment[][],
	lineWidthMm: number,
	minSpacingMm: number,
): void {
	const minCenterlineDistance = lineWidthMm + minSpacingMm;
	const clearanceToleranceMm = Math.min(0.05, Math.max(0.005, minSpacingMm * 0.1));
	for (const bus of busSegments) {
		for (const busSegment of bus) {
			for (const branch of branchSegments) {
				for (const branchSegment of branch) {
					if (segmentsShareConnectionNode(busSegment, branchSegment, minCenterlineDistance)) {
						continue;
					}
					if (segmentDistanceForClearance(busSegment, branchSegment) + clearanceToleranceMm < minCenterlineDistance) {
						throw new Error('heater.error.noSpacingSolution');
					}
				}
			}
		}
	}
	for (let firstIndex = 0; firstIndex < busSegments.length; firstIndex += 1) {
		for (let secondIndex = firstIndex + 1; secondIndex < busSegments.length; secondIndex += 1) {
			for (const first of busSegments[firstIndex]) {
				for (const second of busSegments[secondIndex]) {
					if (segmentsShareEndpoint(first, second) || segmentsShareConnectionNode(first, second, minCenterlineDistance)) {
						continue;
					}
					if (segmentDistanceForClearance(first, second) + clearanceToleranceMm < minCenterlineDistance) {
						throw new Error('heater.error.noSpacingSolution');
					}
				}
			}
		}
	}
}

function circularBranchRouteFromSegments(
	params: HeaterRouteParams,
	segments: Segment[],
	rowCount: number,
	pitchMm: number,
	lineWidthMm: number,
	laneSpacingMm: number,
): ReturnType<typeof generateHeaterRoute> {
	const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const areaMm2 = Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 0.001);
	const metrics = {
		areaWidthMm: params.areaShape.bounds.width,
		areaHeightMm: params.areaShape.bounds.height,
		usableWidthMm: params.areaShape.bounds.width,
		usableHeightMm: params.areaShape.bounds.height,
		heatingAreaMm2: areaMm2,
		rowCount,
		orientation: 'horizontal' as const,
		pitchMm,
		spacingMm: laneSpacingMm,
		centerLineSpacingMm: pitchMm,
		wireSpacingMm: laneSpacingMm,
		safeMarginMm: params.marginMm,
		targetResistanceOhm,
		sopRatio: 0,
		theoreticalLengthMm: lengthMm,
		actualLineWidthMm: lineWidthMm,
		longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
		singleLayerHeaterLengthMm: lengthMm,
		singleLayerLeadLengthMm: 0,
		singleLayerLengthMm: lengthMm,
		totalLengthMm: lengthMm,
		fillRate: Math.min(1, (lengthMm * lineWidthMm) / areaMm2),
		targetLengthMm: lengthMm,
	};
	const spacingOption = {
		orientation: 'horizontal' as const,
		count: rowCount,
		pitchMm,
		spacingMm: laneSpacingMm,
		targetLengthMm: lengthMm,
		estimatedLengthMm: lengthMm,
		estimatedResistanceOhm: targetResistanceOhm,
		estimatedPowerW: params.targetPowerW,
		powerErrorRatio: 0,
		leadLengthMm: 0,
		valid: laneSpacingMm > 0,
		warnings: ['heater.warning.arcApproximation'] as string[],
	};
	return {
		segments,
		topLayerSegments: segments,
		bottomLayerSegments: [],
		metrics,
		spacingOption,
		warnings: ['heater.warning.arcApproximation'],
	};
}

function buildCircularParallelCandidate(
	params: HeaterRouteParams,
	lineWidthMm: number,
	laneSpacingMm: number,
	useSelectedMaterial = false,
): CircularParallelCandidate {
	try {
		return buildCircularPairedParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial);
	}
	catch {
		// Fall back to the older split-band layout for compact circular cases.
	}
	const minCenterDistanceMm = lineWidthMm + params.minSpacingMm;
	const branchPitchMm = lineWidthMm + laneSpacingMm;
	const radialBandGapMm = Math.max(minCenterDistanceMm, laneSpacingMm, 0.8);
	const center = { x: params.areaShape.bounds.centerX, y: params.areaShape.bounds.centerY };
	const outerLimitMm = circularTemplateOuterRadius(params, lineWidthMm);
	const startPadRadius = pointDistance(center, params.startPad?.point ?? params.startPoint);
	const endPadRadius = pointDistance(center, params.endPad?.point ?? params.endPoint);
	const outerRadiusMm = Math.min(outerLimitMm, Math.max(startPadRadius, endPadRadius));
	if (outerRadiusMm <= branchPitchMm * 4) {
		throw new Error('heater.error.noSpacingSolution');
	}
	let best: CircularParallelCandidate | undefined;
	const minInnerRadiusMm = Math.max(branchPitchMm * 1.5, minCenterDistanceMm * 3);
	for (let outerRowCount = 5; outerRowCount <= 11; outerRowCount += 2) {
		for (let innerRowCount = 3; innerRowCount <= 9; innerRowCount += 2) {
			const outerBandDepthMm = (outerRowCount - 1) * branchPitchMm;
			const innerOuterRadiusMm = outerRadiusMm - outerBandDepthMm - radialBandGapMm;
			if (innerOuterRadiusMm <= branchPitchMm * 3) {
				continue;
			}
			const innerRadiusMm = innerOuterRadiusMm - (innerRowCount - 1) * branchPitchMm;
			if (innerRadiusMm < minInnerRadiusMm) {
				continue;
			}
			const branchPoints = [
				buildCircularParallelBranchPoints(params, 0, lineWidthMm, laneSpacingMm, outerRadiusMm, outerRowCount, branchPitchMm),
				buildCircularParallelBranchPoints(params, 1, lineWidthMm, laneSpacingMm, innerOuterRadiusMm, innerRowCount, branchPitchMm),
			];
			const branchSegments = branchPoints.map(points => segmentsFromPoints(points));
			const candidate = circularParallelCandidateFromBranches(
				params,
				branchSegments,
				outerRowCount + innerRowCount,
				branchPitchMm,
				lineWidthMm,
				laneSpacingMm,
				useSelectedMaterial,
			);
			if (!best || candidate.recommendation.score < best.recommendation.score) {
				best = candidate;
			}
		}
	}
	if (!best) {
		throw new Error('heater.error.noSpacingSolution');
	}
	return best;
}

function buildParallelLiteResult(
	params: HeaterRouteParams,
	netName: string,
	useSelectedMaterial = false,
	fixedLineWidthMm?: number,
): ParallelLiteResult {
	if (!params.startPad || !params.endPad) {
		throw new Error(t('heater.error.needTwoPads'));
	}
	if (params.traceShapeMode === 'circular') {
		let bestCandidate: CircularParallelCandidate | undefined;
		for (const lineWidthMm of parallelLineWidthCandidates(params)) {
			for (const laneSpacingMm of parallelLaneSpacingCandidates(params, lineWidthMm)) {
				try {
					const candidate = buildCircularParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial);
					if (!bestCandidate || candidate.recommendation.score < bestCandidate.recommendation.score) {
						bestCandidate = candidate;
					}
				}
				catch {
					// Try the next width/spacing pair; unsafe circular pairs are rejected here.
				}
			}
		}
		if (!bestCandidate) {
			throw new Error('heater.error.noSpacingSolution');
		}
		const recommendation = bestCandidate.recommendation;
		const recommendedParams: HeaterRouteParams = {
			...params,
			lineWidthMode: 'fixed',
			lineWidthMm: recommendation.lineWidthMm,
			spacingMode: 'manual',
			manualSpacingMm: recommendation.laneSpacingMm,
			materialPreset: recommendation.material.preset,
			materialThicknessMm: recommendation.material.thicknessMm,
			materialResistivity: recommendation.material.resistivity,
		};
		const groups: TrackGroup[] = [];
		const branches: ParallelLiteBranchResult[] = [];
		for (let index = 0; index < bestCandidate.branchSegments.length; index += 1) {
			const branchId = `parallel-lite-${index + 1}`;
			const branchSegments = bestCandidate.branchSegments[index];
			const branchLengthMm = bestCandidate.branchLengthsMm[index];
			const branchResistanceOhm = resistanceFromGeometry(
				branchLengthMm,
				recommendation.lineWidthMm,
				recommendation.material.thicknessMm,
				recommendation.material.resistivity,
				params.groupCount,
			) / (params.doubleLayer ? 2 : 1);
			const branchCurrentA = params.voltageV / Math.max(branchResistanceOhm, 0.001);
			const branchParams: HeaterRouteParams = {
				...recommendedParams,
				targetPowerW: params.targetPowerW / PARALLEL_LITE_BRANCH_COUNT,
			};
			const branchRoute = circularBranchRouteFromSegments(
				branchParams,
				branchSegments,
				Math.round(bestCandidate.rowCount / PARALLEL_LITE_BRANCH_COUNT),
				bestCandidate.pitchMm,
				recommendation.lineWidthMm,
				recommendation.laneSpacingMm,
			);
			groups.push({
				id: branchId,
				kind: 'branch-serpentine',
				branchId,
				netName,
				lineWidthMm: recommendation.lineWidthMm,
				segments: branchSegments,
			});
			branches.push({
				id: branchId,
				route: branchRoute,
				params: branchParams,
				resistanceOhm: branchResistanceOhm,
				currentA: branchCurrentA,
				powerW: params.voltageV * branchCurrentA,
			});
		}
		const positiveSegments = bestCandidate.positiveSegments;
		const negativeSegments = bestCandidate.negativeSegments;
		const allCircularSegments = [
			...bestCandidate.branchSegments,
			positiveSegments,
			negativeSegments,
		];
		validateCircularParallelClearance(allCircularSegments, recommendation.lineWidthMm, 0);
		groups.push(
			{
				id: 'parallel-lite-positive-busbar',
				kind: 'positive-busbar',
				netName,
				lineWidthMm: recommendation.lineWidthMm,
				segments: positiveSegments,
			},
			{
				id: 'parallel-lite-negative-busbar',
				kind: 'negative-busbar',
				netName,
				lineWidthMm: recommendation.lineWidthMm,
				segments: negativeSegments,
			},
		);
		const output = {
			groups,
			allSegments: groups.flatMap(group => group.segments),
			warnings: ['heater.warning.arcApproximation'],
		};
		const conductance = branches.reduce((sum, branch) => sum + 1 / Math.max(branch.resistanceOhm, 0.001), 0);
		const equivalentResistanceOhm = 1 / Math.max(conductance, 0.001);
		const totalCurrentA = params.voltageV / equivalentResistanceOhm;
		const totalPowerW = params.voltageV * totalCurrentA;
		return {
			output,
			branches,
			recommendation,
			equivalentResistanceOhm,
			totalCurrentA,
			totalPowerW,
			powerErrorRatio: (totalPowerW - params.targetPowerW) / params.targetPowerW,
		};
	}
	const template = chooseParallelLiteTemplate(params, useSelectedMaterial, fixedLineWidthMm);
	const recommendation = template.recommendation;
	const recommendedParams: HeaterRouteParams = {
		...params,
		lineWidthMode: 'fixed',
		lineWidthMm: recommendation.lineWidthMm,
		spacingMode: 'manual',
		manualSpacingMm: recommendation.laneSpacingMm,
		materialPreset: recommendation.material.preset,
		materialThicknessMm: recommendation.material.thicknessMm,
		materialResistivity: recommendation.material.resistivity,
	};
	const groups: TrackGroup[] = [];
	const branches: ParallelLiteBranchResult[] = [];
	const branchSegmentSets: Segment[][] = [];
	const positiveEndpoints: Segment['start'][] = [];
	const negativeEndpoints: Segment['start'][] = [];
	for (let index = 0; index < PARALLEL_LITE_BRANCH_COUNT; index += 1) {
		const branchId = `parallel-lite-${index + 1}`;
		const branchParams: HeaterRouteParams = {
			...recommendedParams,
			targetPowerW: params.targetPowerW / PARALLEL_LITE_BRANCH_COUNT,
		};
		const route = template.route;
		const laneSign = index === 0 ? -1 : 1;
		const branchSegments = pairedBranchSegments(
			route.centerlinePoints,
			route.cornerRadiusMm,
			laneSign,
			recommendation.lineWidthMm,
			recommendation.laneSpacingMm,
		);
		validateHeaterSegmentsAvoidPadKeepouts(params, branchSegments, recommendation.lineWidthMm);
		branchSegmentSets.push(branchSegments);
		const endpoints = routeEndpoints(branchSegments);
		positiveEndpoints.push(endpoints.first);
		negativeEndpoints.push(endpoints.last);
		const branchResistanceOhm = recommendation.branchResistanceOhm;
		const branchCurrentA = params.voltageV / Math.max(branchResistanceOhm, 0.001);
		groups.push({
			id: branchId,
			kind: 'branch-serpentine',
			branchId,
			netName,
			lineWidthMm: recommendation.lineWidthMm,
			segments: branchSegments,
		});
		branches.push({
			id: branchId,
			route,
			params: branchParams,
			resistanceOhm: branchResistanceOhm,
			currentA: branchCurrentA,
			powerW: params.voltageV * branchCurrentA,
		});
	}
	const positiveSegments = orthogonalBusSegments(params.startPad, positiveEndpoints, 1, params, recommendation, template.route.entrySide);
	const negativeSegments = orthogonalBusSegments(params.endPad, negativeEndpoints, 2, params, recommendation, template.route.entrySide);
	validateRectangularParallelBusClearance(
		branchSegmentSets,
		[positiveSegments, negativeSegments],
		recommendation.lineWidthMm,
		0,
	);
	groups.push(
		{
			id: 'parallel-lite-positive-busbar',
			kind: 'positive-busbar',
			netName,
			lineWidthMm: recommendation.lineWidthMm,
			segments: positiveSegments,
		},
		{
			id: 'parallel-lite-negative-busbar',
			kind: 'negative-busbar',
			netName,
			lineWidthMm: recommendation.lineWidthMm,
			segments: negativeSegments,
		},
	);
	const output = {
		groups,
		allSegments: groups.flatMap(group => group.segments),
		warnings: [],
	};
	const conductance = branches.reduce((sum, branch) => sum + 1 / Math.max(branch.resistanceOhm, 0.001), 0);
	const equivalentResistanceOhm = 1 / Math.max(conductance, 0.001);
	const totalCurrentA = params.voltageV / equivalentResistanceOhm;
	const totalPowerW = params.voltageV * totalCurrentA;
	return {
		output,
		branches,
		recommendation,
		equivalentResistanceOhm,
		totalCurrentA,
		totalPowerW,
		powerErrorRatio: (totalPowerW - params.targetPowerW) / params.targetPowerW,
	};
}

function _cachedParallelLiteResult(
	params: HeaterRouteParams,
	netName: string,
	useSelectedMaterial = false,
	fixedLineWidthMm?: number,
): ParallelLiteResult {
	const fixedWidthKey = fixedLineWidthMm && fixedLineWidthMm > 0 ? `:fixedWidth${round(fixedLineWidthMm, 3)}` : '';
	const key = `${useSelectedMaterial ? 'selected' : 'auto'}${fixedWidthKey}:${netName}:${paramsCacheKey(params)}`;
	const cached = parallelLiteResultCache.get(key);
	if (cached) {
		return cached;
	}
	const result = buildParallelLiteResult(params, netName, useSelectedMaterial, fixedLineWidthMm);
	parallelLiteResultCache.set(key, result);
	if (parallelLiteResultCache.size > RESULT_CACHE_LIMIT) {
		const oldestKey = parallelLiteResultCache.keys().next().value;
		if (oldestKey !== undefined) {
			parallelLiteResultCache.delete(oldestKey);
		}
	}
	return result;
}

function outputForNet(output: TrackOutput, netName: string): TrackOutput {
	const groups = output.groups.map(group => ({
		...group,
		netName,
		segments: group.segments.map(segment => ({
			...segment,
			start: { ...segment.start },
			end: { ...segment.end },
		})),
	}));
	return {
		...output,
		groups,
		allSegments: groups.flatMap(group => group.segments),
	};
}

function setStatus(issues: ValidationIssue[]): void {
	const pill = document.getElementById('statusPill');
	if (!pill) {
		return;
	}
	pill.className = 'status-pill';
	if (issues.some(issue => issue.level === 'error')) {
		pill.classList.add('error');
		pill.textContent = t('heater.status.error');
	}
	else if (issues.some(issue => issue.level === 'warning')) {
		pill.classList.add('warn');
		pill.textContent = t('heater.status.warning');
	}
	else {
		pill.classList.add('good');
		pill.textContent = t('heater.status.valid');
	}
}

function setStaleStatus(): void {
	const pill = document.getElementById('statusPill');
	if (!pill) {
		return;
	}
	pill.className = 'status-pill';
	pill.textContent = t('heater.status.stale');
}

function canCreateBoardSetup(params: HeaterRouteParams): boolean {
	const hasBoardSize = params.traceShapeMode === 'circular'
		? circleDiameterValue(params.area) > 0
		: numberValue('boardWidthMm', Math.abs(params.area.x2 - params.area.x1)) > 0
			&& numberValue('boardHeightMm', Math.abs(params.area.y2 - params.area.y1)) > 0;
	return params.voltageV > 0
		&& params.targetPowerW > 0
		&& params.lineWidthMm > 0
		&& hasBoardSize
		&& params.materialThicknessMm > 0
		&& params.materialResistivity > 0;
}

function updateAutoBoardSummary(params: HeaterRouteParams = currentParams): void {
	const summary = optionalElement('autoBoardSummary');
	if (!summary) {
		return;
	}
	const bounds = params.areaShape?.bounds;
	if (bounds && params.areaShape.source === 'selected' && params.startPad && params.endPad) {
		summary.textContent = t(
			'heater.autoBoard.summaryReady',
			formatNumber(bounds.width, 2),
			formatNumber(bounds.height, 2),
			formatNumber(params.startPad.diameterMm ?? autoBoardPadDiameterInputMm(params.lineWidthMm), 2),
		);
		return;
	}
	summary.textContent = t('heater.autoBoard.summaryIdle');
}

function markAutoBoardSummaryStale(): void {
	const summary = optionalElement('autoBoardSummary');
	if (summary) {
		summary.textContent = t('heater.autoBoard.summaryStale');
	}
}

function updateMaterialComparisonVisibility(): void {
	const buttonElement = optionalButton('compareMaterials');
	if (!buttonElement) {
		return;
	}
	const visible = traceShapeModeValue() !== 'gridExpansion' && isAutoMaterialRecommendationSelected();
	buttonElement.hidden = !visible;
	buttonElement.disabled = !visible || busy || calculationBusy || lastMaterialComparison.length === 0;
}

function updateButtons(): void {
	const isBusy = busy || calculationBusy;
	button('generateRoute').disabled = isBusy;
	button('clearGenerated').disabled = isBusy || generatedIds.length === 0;
	button('calculateResult').disabled = isBusy;
	updateMaterialComparisonVisibility();
	for (const id of ['calculateResult', 'generateRoute', 'clearGenerated']) {
		button(id).classList.toggle('loading', activeLoadingButtonId === id);
	}
	optionalButton('pickAreaA')?.toggleAttribute('disabled', isBusy);
	optionalButton('pickAreaB')?.toggleAttribute('disabled', isBusy);
	optionalButton('pickStart')?.toggleAttribute('disabled', isBusy);
	optionalButton('pickEnd')?.toggleAttribute('disabled', isBusy);
}

function updateSpacingMode(): void {
	if (traceShapeModeValue() === 'gridExpansion') {
		input('manualSpacingMm').readOnly = gridCalcModeValue() !== 'fixSpacing';
		return;
	}
	const mode = document.querySelector<HTMLInputElement>('input[name="spacingMode"]:checked')?.value as SpacingMode | undefined;
	const manual = mode === 'manual';
	input('manualSpacingMm').readOnly = !manual;
}

function _isResistancePrioritySelected(): boolean {
	const mode = optimizationModeValue();
	return mode === 'resistance' || mode === 'power';
}

function isResistancePriorityMode(params: HeaterRouteParams): boolean {
	return params.optimizationMode === 'resistance' || params.optimizationMode === 'power';
}

function _parallelResultImprovesResistance(singleLine: CalculationResult, parallel: ParallelLiteResult): boolean {
	const targetResistanceOhm = singleLine.electrical.targetResistanceOhm;
	const singleError = Math.abs(singleLine.electrical.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
	const parallelError = Math.abs(parallel.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
	const singlePowerError = Math.abs(singleLine.electrical.powerErrorRatio);
	const parallelPowerError = Math.abs(parallel.powerErrorRatio);
	return parallelError + PARALLEL_RESULT_IMPROVEMENT_EPSILON < singleError
		|| parallelPowerError + PARALLEL_RESULT_IMPROVEMENT_EPSILON < singlePowerError;
}

function tryParallelLiteFallback(calculation: CalculationResult): boolean {
	if (calculation.params.traceShapeMode === 'circular' || calculation.params.traceShapeMode === 'gridExpansion') {
		return false;
	}
	if (Math.abs(calculation.electrical.powerErrorRatio) <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
		return false;
	}
	try {
		const parallel = _cachedParallelLiteResult(
			calculation.params,
			calculation.params.netName,
			true,
		);
		if (!_parallelResultImprovesResistance(calculation, parallel)) {
			return false;
		}
		lastParallelLiteResult = parallel;
		return true;
	}
	catch (error) {
		debugError('refresh.areaParallelFallbackRejected', error);
		return false;
	}
}

function renderResolvedCalculation(calculation: CalculationResult | undefined): void {
	if (calculation && calculation.params.traceShapeMode !== 'gridExpansion' && lastParallelLiteResult) {
		renderParallelLiteResult(lastParallelLiteResult, calculation.params);
		return;
	}
	if (calculation && setupModeValue() !== 'auto' && tryParallelLiteFallback(calculation) && lastParallelLiteResult) {
		renderParallelLiteResult(lastParallelLiteResult, calculation.params);
		return;
	}
	renderCalculation(calculation);
}

function updateLineWidthMode(): void {
	if (traceShapeModeValue() === 'gridExpansion') {
		const fixedWidth = gridCalcModeValue() === 'fixWidth';
		select('lineWidthMode').value = fixedWidth ? 'fixed' : 'auto';
		input('lineWidthMm').readOnly = !fixedWidth;
		return;
	}
	const mode = select('lineWidthMode').value;
	if (mode !== 'fixed' && mode !== 'auto') {
		select('lineWidthMode').value = 'auto';
	}
	input('lineWidthMm').readOnly = true;
}

function updateOptimizationMode(): void {
	syncOptimizationModeAvailability();
	if (traceShapeModeValue() === 'gridExpansion') {
		input('autoMaterialRecommend').checked = false;
		input('autoMaterialRecommend').disabled = true;
	}
	else {
		input('autoMaterialRecommend').disabled = busy;
	}
	select('materialPreset').disabled = busy || isAutoMaterialRecommendationSelected();
	select('lineWidthMode').disabled = true;
}

function updateSetupModeControls(): void {
	const autoMode = setupModeValue() === 'auto';
	const circularMode = traceShapeModeValue() === 'circular';
	const gridExpansionMode = traceShapeModeValue() === 'gridExpansion';
	const existingMode = !autoMode;
	document.body.classList.toggle('grid-expansion-active', gridExpansionMode);
	if (gridExpansionMode && (select('terminalSide').value === 'diagonal' || select('terminalSide').value === 'sameSide')) {
		select('terminalSide').value = 'bottom';
	}
	const customPads = existingMode && input('customPadPositions').checked;
	document.querySelector<HTMLElement>('.placement-section')!.hidden = !existingMode;
	input('customPadPositions').disabled = busy || !existingMode;
	input('ntcEnabled').disabled = busy || !existingMode;
	select('terminalSide').disabled = busy || customPads;
	input('autoPadDiameterMm').disabled = busy || customPads;
	input('autoMaterialRecommend').closest<HTMLElement>('.auto-material-toggle')?.toggleAttribute('hidden', gridExpansionMode);
	for (const value of ['diagonal', 'sameSide']) {
		const option = select('terminalSide').querySelector<HTMLOptionElement>(`option[value="${value}"]`);
		if (option) {
			option.hidden = gridExpansionMode;
			option.disabled = gridExpansionMode;
		}
	}
	document.querySelectorAll<HTMLElement>('.grid-expansion-calc-block').forEach((element) => {
		element.hidden = !gridExpansionMode;
	});
	document.querySelectorAll<HTMLElement>('.spacing-mode-control').forEach((element) => {
		element.hidden = gridExpansionMode;
	});
	document.querySelectorAll<HTMLElement>('.line-width-field').forEach((element) => {
		element.hidden = !gridExpansionMode;
	});
	document.querySelectorAll<HTMLElement>('.circle-radius-field').forEach((element) => {
		element.hidden = !circularMode;
	});
	const boardWidthField = input('boardWidthMm').closest<HTMLElement>('.field');
	const boardHeightField = input('boardHeightMm').closest<HTMLElement>('.field');
	if (boardWidthField) {
		boardWidthField.hidden = existingMode || circularMode;
	}
	if (boardHeightField) {
		boardHeightField.hidden = existingMode || circularMode;
	}
	input('boardWidthMm').readOnly = existingMode;
	input('boardHeightMm').readOnly = existingMode;
	input('circleRadiusMm').readOnly = existingMode;
}

function updateMaterialReadonly(): void {
	const preset = select('materialPreset').value as MaterialPreset;
	const material = MATERIALS[preset];
	const readonly = isAutoMaterialRecommendationSelected() || (material?.readonly ?? false);
	input('materialThicknessMm').readOnly = false;
	input('materialResistivity').readOnly = readonly;
}

function applyMaterialPreset(): void {
	const preset = select('materialPreset').value as MaterialPreset;
	const material = MATERIALS[preset];
	if (!material || preset === 'custom') {
		updateMaterialReadonly();
		return;
	}
	setNumber('materialResistivity', material.resistivity);
	updateMaterialReadonly();
}

function setParameterInputsDisabled(disabled: boolean): void {
	document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select').forEach((element) => {
		element.disabled = disabled;
	});
}

function restoreParameterInputState(): void {
	setParameterInputsDisabled(false);
	updateSpacingMode();
	updateMaterialReadonly();
	updateOptimizationMode();
	updateLineWidthMode();
	updateSetupModeControls();
	currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
}

async function handleSetupModeChange(): Promise<void> {
	if (setupModeValue() !== 'existing' || existingBoardLoadInProgress) {
		return;
	}
	existingBoardLoadInProgress = true;
	try {
		await withBusy(async () => {
			if (setupModeValue() === 'existing') {
				await loadBoardAndPadsFromCanvas(true);
			}
		}, 'loadExistingBoard');
	}
	finally {
		existingBoardLoadInProgress = false;
	}
}

function handleParameterInputChange(element: Element): void {
	if (busy) {
		return;
	}
	cancelScheduledCalculationRefresh();
	lastRefreshCache = undefined;
	currentTraceShapeAvailability = undefined;
	lastMaterialComparison = [];
	if (element.id === 'materialPreset') {
		input('autoMaterialRecommend').checked = false;
		materialPresetManuallySelected = true;
		applyMaterialPreset();
	}
	if (element.id === 'autoMaterialRecommend') {
		materialPresetManuallySelected = !isAutoMaterialRecommendationSelected();
		if (!isAutoMaterialRecommendationSelected()) {
			applyMaterialPreset();
		}
		updateMaterialReadonly();
	}
	if (element.id === 'voltageV' || element.id === 'targetPowerW') {
		updateTargetResistancePreview();
	}
	if (
		['materialPreset', 'autoMaterialRecommend', 'voltageV', 'targetPowerW', 'terminalSide', 'autoPadDiameterMm', 'boardWidthMm', 'boardHeightMm', 'circleRadiusMm'].includes(element.id)
		|| ['customPadPositions', 'ntcEnabled'].includes(element.id)
		|| ['setupMode', 'traceShapeMode'].includes(element.getAttribute('name') ?? '')
	) {
		markAutoBoardSummaryStale();
	}
	if (element.getAttribute('name') === 'setupMode' || ['customPadPositions', 'ntcEnabled'].includes(element.id)) {
		void handleSetupModeChange();
	}
	updateSpacingMode();
	updateOptimizationMode();
	updateLineWidthMode();
	updateSetupModeControls();
	if (['boardWidthMm', 'boardHeightMm'].includes(element.id)) {
		traceShapeAvailabilityCache.clear();
		currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
	}
	setStaleStatus();
	updateButtons();
}

function calculateSingleLineResult(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	routeParams: HeaterRouteParams = params,
): CalculationResult {
	if (setupModeValue() === 'existing' && usesFreeEndpointPadMode()) {
		const planned = planExistingFreeEndpointPads(routeParams, routeParams.lineWidthMm);
		return calculateSingleLineResultFromRoute(planned.params, baseIssues, planned.route);
	}
	const route = timedSync('refresh.generateHeaterRoute', () => generateHeaterRoute(routeParams));
	return calculateSingleLineResultFromRoute(params, baseIssues, route);
}

function calculateSingleLineResultFromRoute(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	route: HeaterRouteResult,
): CalculationResult {
	const issues = [...baseIssues];
	debugLog('refresh.route', {
		segments: route.segments.length,
		totalLengthMm: round(route.metrics.totalLengthMm, 3),
		actualLineWidthMm: round(route.metrics.actualLineWidthMm, 3),
		powerErrorRatio: round(route.spacingOption.powerErrorRatio, 4),
	});
	for (const warningKey of route.warnings) {
		issues.push({ messageKey: warningKey, level: 'warning' });
	}
	if (route.metrics.longestSegmentMm > 150) {
		issues.push({
			messageKey: 'heater.warning.segmentTooLong',
			level: 'warning',
			args: [formatNumber(route.metrics.longestSegmentMm, 1)],
		});
	}
	if (params.productType === 'pi' && (route.metrics.actualLineWidthMm < 0.25 || route.metrics.actualLineWidthMm > 3)) {
		issues.push({ messageKey: 'heater.warning.piWidthRange', level: 'warning' });
	}
	if (params.productType === 'silicone' && (route.metrics.actualLineWidthMm < 1.3 || route.metrics.actualLineWidthMm > 3)) {
		issues.push({ messageKey: 'heater.warning.siliconeWidthRange', level: 'warning' });
	}
	const widthSpacingRatio = route.metrics.actualLineWidthMm / Math.max(route.metrics.wireSpacingMm, 0.001);
	if (widthSpacingRatio < 1.05 || widthSpacingRatio > 1.4) {
		issues.push({ messageKey: 'heater.warning.widthSpacingRatio', level: 'warning' });
	}
	const firstElectrical = timedSync('refresh.calculateElectrical.first', () => calculateElectrical(params, route, params.ambientTemperatureC));
	const thermal = timedSync('refresh.calculateThermal', () => calculateThermal(params, route, firstElectrical.powerW));
	const electrical = timedSync('refresh.calculateElectrical.thermal', () => calculateElectrical(params, route, thermal.workingTemperatureC));
	if (Math.abs(electrical.powerErrorRatio) > 0.1) {
		issues.push({
			messageKey: 'heater.warning.powerDeviation',
			level: 'warning',
			args: [formatNumber(electrical.powerErrorRatio * 100, 1)],
		});
	}
	if (thermal.temperatureWarning) {
		issues.push({ messageKey: 'heater.warning.temperatureHigh', level: 'warning' });
	}
	if (electrical.currentDensityAmm2 > 20) {
		issues.push({ messageKey: 'heater.warning.currentDensityHigh', level: 'warning' });
	}
	return { params, route, electrical, thermal, issues };
}

function _singleLineSatisfiesResistancePriority(calculation: CalculationResult): boolean {
	if (hasBlockingIssue(calculation.issues)) {
		return false;
	}
	const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
	const singleLineResistanceOhm = calculation.electrical.equivalentResistanceOhm;
	const resistanceErrorRatio = (singleLineResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
	if (resistanceErrorRatio > SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
		return false;
	}
	if (calculation.params.traceShapeMode === 'circular') {
		return true;
	}
	if (resistanceErrorRatio < -SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
		return true;
	}
	return calculation.route.metrics.fillRate >= SINGLE_LINE_MIN_FILL_RATE;
}

function resistanceCandidateRouteParams(params: HeaterRouteParams, lineWidthMm: number): HeaterRouteParams {
	const candidateParams: HeaterRouteParams = {
		...params,
		lineWidthMode: 'fixed',
		lineWidthMm,
		spacingMode: 'auto',
		optimizationMode: 'resistance',
	};
	if (candidateParams.customPadPositions || candidateParams.traceShapeMode !== 'circular') {
		return candidateParams;
	}
	const bounds = candidateParams.areaShape?.bounds ?? rectToAreaShape(candidateParams.area).bounds;
	const radiusMm = Math.min(bounds.width, bounds.height) / 2;
	const center = { x: bounds.centerX, y: bounds.centerY };
	const padDiameterMm = autoBoardPadDiameterInputMm(lineWidthMm);
	const routeMarginMm = autoBoardRouteMarginMm(candidateParams, candidateParams.area);
	const padCenterInsetMm = routeMarginMm + lineWidthMm / 2;
	const pitchMm = Math.max(lineWidthMm + preferredWireSpacingMm(candidateParams, lineWidthMm), 0.001);
	const padCenterGapMm = Math.max(
		padDiameterMm + pitchMm,
		padDiameterMm * 2,
		pitchMm,
	);
	if (radiusMm - padCenterInsetMm <= padCenterGapMm / 2) {
		return candidateParams;
	}
	const padCenters = circularPadCenters(
		select('terminalSide').value as AutoBoardTerminalSide,
		center,
		radiusMm,
		padCenterInsetMm,
		padCenterGapMm,
	);
	const startPad = autoPadAnchor(padCenters.start, '1', candidateParams.netName, padDiameterMm);
	const endPad = autoPadAnchor(padCenters.end, '2', candidateParams.netName, padDiameterMm);
	return {
		...candidateParams,
		startPoint: startPad.point,
		endPoint: endPad.point,
		startPad,
		endPad,
	};
}

function materialParams(params: HeaterRouteParams, material: MaterialDefinition): HeaterRouteParams {
	const useCurrentMaterialValues = material.preset === params.materialPreset;
	return {
		...params,
		materialPreset: material.preset,
		materialThicknessMm: params.materialThicknessMm,
		materialResistivity: useCurrentMaterialValues ? params.materialResistivity : material.resistivity,
	};
}

function materialCandidatePreferenceRank(material: MaterialDefinition): number {
	if (material.preset === 'sus304') {
		return 4;
	}
	if (material.preset === 'fecral') {
		return 3;
	}
	if (material.preset === 'brass') {
		return 2;
	}
	return 1;
}

function materialUnitResistanceRank(material: MaterialDefinition): number {
	return material.resistivity / Math.max(material.thicknessMm, 0.000001);
}

function materialCandidates(params: HeaterRouteParams, autoRecommend: boolean): MaterialDefinition[] {
	if (!autoRecommend) {
		return [{
			...(MATERIALS[params.materialPreset] ?? MATERIALS.custom),
			thicknessMm: params.materialThicknessMm,
			resistivity: params.materialResistivity,
		}];
	}
	const priorityPresets: MaterialPreset[] = ['sus304', 'fecral', 'constantan', 'brass'];
	const priorityMaterials = priorityPresets
		.map(preset => MATERIALS[preset])
		.filter((material): material is MaterialDefinition => Boolean(material) && material.recommendedProducts.includes(params.productType));
	const prioritySet = new Set(priorityMaterials.map(material => material.preset));
	const otherMaterials = Object.values(MATERIALS)
		.filter(material => material.preset !== 'custom' && material.recommendedProducts.includes(params.productType))
		.filter(material => !prioritySet.has(material.preset))
		.sort((first, second) =>
			materialCandidatePreferenceRank(second) - materialCandidatePreferenceRank(first)
			|| materialUnitResistanceRank(second) - materialUnitResistanceRank(first));
	return [...priorityMaterials, ...otherMaterials].map(material => ({
		...material,
		thicknessMm: params.materialThicknessMm,
	}));
}

function materialFamilyRank(material: MaterialDefinition): number {
	if (material.preset === 'sus304') {
		return 1;
	}
	if (material.preset === 'fecral') {
		return 2;
	}
	if (material.preset === 'brass') {
		return 3;
	}
	return 4;
}

function resistancePriorityLineWidthCandidates(params: HeaterRouteParams): number[] {
	const range = productLineWidthRange(params);
	return RESISTANCE_PRIORITY_LINE_WIDTHS_MM
		.filter(width => width >= range.min && width <= range.max);
}

function approximateFullRouteLengthMm(params: HeaterRouteParams, lineWidthMm: number): number {
	const bounds = params.areaShape?.bounds ?? rectToAreaShape(params.area).bounds;
	if (params.traceShapeMode === 'circular') {
		return approximateCircularRouteLengthMm(params, lineWidthMm);
	}
	const inset = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100) + lineWidthMm;
	const usableWidth = Math.max(0, bounds.width - inset * 2);
	const usableHeight = Math.max(0, bounds.height - inset * 2);
	const pitch = lineWidthMm + preferredWireSpacingMm(params, lineWidthMm);
	const horizontalRows = Math.max(2, Math.floor(usableHeight / Math.max(pitch, 0.001)) + 1);
	const verticalRows = Math.max(2, Math.floor(usableWidth / Math.max(pitch, 0.001)) + 1);
	return Math.max(horizontalRows * usableWidth, verticalRows * usableHeight);
}

type CircularSeedSide = 'left' | 'right' | 'top' | 'bottom';

interface CircularSeedPathEstimate {
	lengthMm: number;
	rowCount: number;
	spacingMm: number;
	outerRadiusMm: number;
}

function circularSeedRecommendedMarginMm(params: HeaterRouteParams): number {
	const bounds = params.areaShape?.bounds ?? rectToAreaShape(params.area).bounds;
	const base = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100);
	if (params.productType === 'silicone') {
		return Math.min(5, Math.max(2.5, base));
	}
	if (params.productType === 'pi') {
		return Math.min(5, Math.max(1, base));
	}
	return Math.max(0, base);
}

function autoBoardRouteMarginMm(params: HeaterRouteParams, area: RectArea): number {
	const widthMm = Math.abs(area.x2 - area.x1);
	const heightMm = Math.abs(area.y2 - area.y1);
	const base = Math.max(params.marginMm, Math.max(widthMm, heightMm) / 100);
	if (params.productType === 'silicone') {
		return Math.min(5, Math.max(2.5, base));
	}
	if (params.productType === 'pi') {
		return Math.min(5, Math.max(1, base));
	}
	return Math.max(0, base);
}

function circularSeedRadiusInsideShape(
	shape: NonNullable<HeaterRouteParams['areaShape']>,
	center: Point,
	angleRad: number,
	insetMm: number,
): number {
	const rayEnd = {
		x: center.x + Math.cos(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
		y: center.y + Math.sin(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
	};
	let nearest = Number.POSITIVE_INFINITY;
	for (const ring of shape.rings) {
		for (let index = 1; index < ring.length; index += 1) {
			const start = ring[index - 1];
			const end = ring[index];
			const dx = rayEnd.x - center.x;
			const dy = rayEnd.y - center.y;
			const ex = end.x - start.x;
			const ey = end.y - start.y;
			const denominator = dx * ey - dy * ex;
			if (Math.abs(denominator) <= 0.000001) {
				continue;
			}
			const qx = start.x - center.x;
			const qy = start.y - center.y;
			const t = (qx * ey - qy * ex) / denominator;
			const u = (qx * dy - qy * dx) / denominator;
			if (t > 0.000001 && u >= -0.000001 && u <= 1.000001) {
				nearest = Math.min(nearest, t * Math.hypot(dx, dy));
			}
		}
	}
	return Math.max(0, nearest - insetMm);
}

function circularSeedOuterRadius(shape: NonNullable<HeaterRouteParams['areaShape']>, center: Point, insetMm: number): number {
	let radius = Number.POSITIVE_INFINITY;
	const samples = 96;
	for (let index = 0; index < samples; index += 1) {
		radius = Math.min(radius, circularSeedRadiusInsideShape(shape, center, (Math.PI * 2 * index) / samples, insetMm));
	}
	return Number.isFinite(radius) ? radius : 0;
}

function circularSeedNearestSide(bounds: NonNullable<HeaterRouteParams['areaShape']>['bounds'], point: Point): CircularSeedSide {
	const distances = [
		{ side: 'left' as const, value: Math.abs(point.x - bounds.left) },
		{ side: 'right' as const, value: Math.abs(point.x - bounds.right) },
		{ side: 'top' as const, value: Math.abs(point.y - bounds.top) },
		{ side: 'bottom' as const, value: Math.abs(point.y - bounds.bottom) },
	];
	distances.sort((a, b) => a.value - b.value);
	return distances[0].side;
}

function circularSeedPairedPadEntrySide(params: HeaterRouteParams, bounds: NonNullable<HeaterRouteParams['areaShape']>['bounds']): CircularSeedSide {
	const points = [params.startPoint, params.endPoint];
	const sideScores = {
		left: Math.max(...points.map(point => Math.abs(point.x - bounds.left))),
		right: Math.max(...points.map(point => Math.abs(point.x - bounds.right))),
		top: Math.max(...points.map(point => Math.abs(point.y - bounds.top))),
		bottom: Math.max(...points.map(point => Math.abs(point.y - bounds.bottom))),
	} satisfies Record<CircularSeedSide, number>;
	const entries = Object.entries(sideScores) as Array<[CircularSeedSide, number]>;
	entries.sort((a, b) => a[1] - b[1]);
	return entries[0][0];
}

function circularSeedEntrySide(params: HeaterRouteParams, shape: NonNullable<HeaterRouteParams['areaShape']>): CircularSeedSide {
	const startSide = circularSeedNearestSide(shape.bounds, params.startPoint);
	const endSide = circularSeedNearestSide(shape.bounds, params.endPoint);
	return startSide === endSide ? startSide : circularSeedPairedPadEntrySide(params, shape.bounds);
}

function circularSeedLocalFrame(center: Point, entrySide: CircularSeedSide): {
	toLocal: (point: Point) => Point;
	fromLocal: (point: Point) => Point;
} {
	const toLocal = (point: Point): Point => {
		const dx = point.x - center.x;
		const dy = point.y - center.y;
		switch (entrySide) {
			case 'top':
				return { x: -dx, y: -dy };
			case 'left':
				return { x: dy, y: -dx };
			case 'right':
				return { x: -dy, y: dx };
			case 'bottom':
			default:
				return { x: dx, y: dy };
		}
	};
	const fromLocal = (point: Point): Point => {
		switch (entrySide) {
			case 'top':
				return { x: center.x - point.x, y: center.y - point.y };
			case 'left':
				return { x: center.x - point.y, y: center.y + point.x };
			case 'right':
				return { x: center.x + point.y, y: center.y - point.x };
			case 'bottom':
			default:
				return { x: center.x + point.x, y: center.y + point.y };
		}
	};
	return { toLocal, fromLocal };
}

function circularSeedLocalEndpointAtGap(sideSign: -1 | 1, vertical: 'top' | 'bottom', radiusMm: number, halfGapMm: number): Point {
	const safeHalfGapMm = Math.min(Math.max(0, halfGapMm), Math.max(0, radiusMm - 0.000001));
	const y = Math.sqrt(Math.max(0, radiusMm * radiusMm - safeHalfGapMm * safeHalfGapMm));
	return {
		x: sideSign * safeHalfGapMm,
		y: vertical === 'bottom' ? y : -y,
	};
}

function appendCircularSeedSideArc(
	points: Point[],
	radiusMm: number,
	sideSign: -1 | 1,
	fromVertical: 'top' | 'bottom',
	toVertical: 'top' | 'bottom',
	halfGapMm: number,
): void {
	const center = { x: 0, y: 0 };
	const start = circularSeedLocalEndpointAtGap(sideSign, fromVertical, radiusMm, halfGapMm);
	const end = circularSeedLocalEndpointAtGap(sideSign, toVertical, radiusMm, halfGapMm);
	addPathPoint(points, start);
	const clockwise = (sideSign < 0 && fromVertical === 'bottom') || (sideSign > 0 && fromVertical === 'top');
	appendArcPoints(points, center, radiusMm, pointAngle(center, start), pointAngle(center, end), clockwise);
}

function appendCircularSeedSideArcWithGaps(
	points: Point[],
	radiusMm: number,
	sideSign: -1 | 1,
	fromVertical: 'top' | 'bottom',
	toVertical: 'top' | 'bottom',
	fromHalfGapMm: number,
	toHalfGapMm: number,
): void {
	const center = { x: 0, y: 0 };
	const start = circularSeedLocalEndpointAtGap(sideSign, fromVertical, radiusMm, fromHalfGapMm);
	const end = circularSeedLocalEndpointAtGap(sideSign, toVertical, radiusMm, toHalfGapMm);
	addPathPoint(points, start);
	const clockwise = (sideSign < 0 && fromVertical === 'bottom') || (sideSign > 0 && fromVertical === 'top');
	appendArcPoints(points, center, radiusMm, pointAngle(center, start), pointAngle(center, end), clockwise);
}

function appendCircularSeedCenterTurn(points: Point[], sideSign: -1 | 1, vertical: 'top' | 'bottom', radiusMm: number): void {
	const start = { x: sideSign * radiusMm, y: 0 };
	const end = { x: -sideSign * radiusMm, y: 0 };
	const bulgeToward = { x: 0, y: vertical === 'top' ? radiusMm : -radiusMm };
	addPathPoint(points, start);
	appendChordSemicircleBridge(points, start, end, bulgeToward);
}

function pointPathLengthMm(points: Point[]): number {
	let lengthMm = 0;
	for (let index = 1; index < points.length; index += 1) {
		lengthMm += pointDistance(points[index - 1], points[index]);
	}
	return lengthMm;
}

function approximateCircularSeedPath(params: HeaterRouteParams, lineWidthMm: number): CircularSeedPathEstimate | undefined {
	const shape = params.areaShape ?? rectToAreaShape(params.area);
	const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
	const outerRadiusMm = circularSeedOuterRadius(shape, center, circularSeedRecommendedMarginMm(params) + lineWidthMm / 2);
	const pitchMm = Math.max(lineWidthMm + preferredWireSpacingMm(params, lineWidthMm), 0.001);
	const spacingMm = pitchMm - lineWidthMm;
	if (outerRadiusMm <= lineWidthMm || pitchMm <= lineWidthMm) {
		return undefined;
	}
	const centerlineGapMm = Math.max(pitchMm, lineWidthMm);
	const halfGapMm = centerlineGapMm / 2;
	const centerTurnRadiusMm = halfGapMm;
	const radiusCount = Math.floor((outerRadiusMm - centerTurnRadiusMm) / pitchMm);
	if (radiusCount < 2) {
		return undefined;
	}
	const radii = Array.from(
		{ length: radiusCount },
		(_, index) => centerTurnRadiusMm + pitchMm * (radiusCount - index),
	);
	const innerSideRadius = radii[radii.length - 1];
	if (innerSideRadius - centerTurnRadiusMm < pitchMm - 0.000001) {
		return undefined;
	}
	const frame = circularSeedLocalFrame(center, circularSeedEntrySide(params, shape));
	const localStart = frame.toLocal(params.startPoint);
	const localEnd = frame.toLocal(params.endPoint);
	const startSide: -1 | 1 = localStart.x <= localEnd.x ? -1 : 1;
	const outerStartHalfGapMm = Math.min(Math.abs(localStart.x), Math.max(0, radii[0] - 0.000001));
	const outerEndHalfGapMm = Math.min(Math.abs(localEnd.x), Math.max(0, radii[0] - 0.000001));
	const localPoints: Point[] = [];
	let side: -1 | 1 = startSide;
	let vertical: 'top' | 'bottom' = 'bottom';

	addPathPoint(localPoints, localStart);
	addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, 'bottom', radii[0], outerStartHalfGapMm));
	appendCircularSeedSideArcWithGaps(localPoints, radii[0], side, 'bottom', 'top', outerStartHalfGapMm, halfGapMm);
	vertical = 'top';
	if (radii.length > 1) {
		addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[1], halfGapMm));
	}
	for (let index = 1; index < radii.length; index += 1) {
		const radiusMm = radii[index];
		const nextVertical: 'top' | 'bottom' = vertical === 'bottom' ? 'top' : 'bottom';
		appendCircularSeedSideArc(localPoints, radiusMm, side, vertical, nextVertical, halfGapMm);
		vertical = nextVertical;
		if (index < radii.length - 1) {
			addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[index + 1], halfGapMm));
		}
	}
	side = -side as -1 | 1;
	appendCircularSeedCenterTurn(localPoints, -side as -1 | 1, vertical, centerTurnRadiusMm);
	addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, vertical, innerSideRadius, halfGapMm));
	for (let index = radii.length - 1; index >= 1; index -= 1) {
		const radiusMm = radii[index];
		const nextVertical: 'top' | 'bottom' = vertical === 'bottom' ? 'top' : 'bottom';
		appendCircularSeedSideArc(localPoints, radiusMm, side, vertical, nextVertical, halfGapMm);
		vertical = nextVertical;
		if (index > 1) {
			addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[index - 1], halfGapMm));
		}
	}
	addPathPoint(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[0], halfGapMm));
	appendCircularSeedSideArcWithGaps(localPoints, radii[0], side, vertical, 'bottom', halfGapMm, outerEndHalfGapMm);
	addPathPoint(localPoints, localEnd);

	const points = localPoints.map(point => frame.fromLocal(point));
	if (points.length < 4) {
		return undefined;
	}
	return {
		lengthMm: pointPathLengthMm(points),
		rowCount: radii.length,
		spacingMm,
		outerRadiusMm,
	};
}

function approximateCircularRouteLengthMm(params: HeaterRouteParams, lineWidthMm: number): number {
	return approximateCircularSeedPath(params, lineWidthMm)?.lengthMm ?? 0;
}

function approximateResistanceForLineWidth(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	lineWidthMm: number,
): number {
	const approximateLengthMm = approximateFullRouteLengthMm(params, lineWidthMm);
	const approximateResistanceOhm = resistanceFromGeometry(
		approximateLengthMm,
		lineWidthMm,
		material.thicknessMm,
		material.resistivity,
		params.groupCount,
	);
	return params.doubleLayer ? approximateResistanceOhm / 2 : approximateResistanceOhm;
}

function approximateLineWidthSeedDetail(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	lineWidthMm: number,
): {
	widthMm: number;
	estimatedLengthMm: number;
	estimatedResistanceOhm: number;
	estimatedErrorPct: number;
} {
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const estimatedLengthMm = approximateFullRouteLengthMm(params, lineWidthMm);
	const estimatedResistanceOhm = approximateResistanceForLineWidth(params, material, lineWidthMm);
	const estimatedErrorPct = Math.abs(estimatedResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001) * 100;
	return {
		widthMm: round(lineWidthMm, 3),
		estimatedLengthMm: round(estimatedLengthMm, 1),
		estimatedResistanceOhm: round(estimatedResistanceOhm, 2),
		estimatedErrorPct: round(estimatedErrorPct, 2),
	};
}

function approximateLineWidthSeeds(params: HeaterRouteParams, material: MaterialDefinition): number[] {
	if (params.traceShapeMode === 'circular') {
		return approximateCircularLineWidthSeeds(params, material);
	}
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const sampleCount = 32;
	const samples = new Set<number>([
		...resistancePriorityLineWidthCandidates(params),
		range.min,
		range.max,
	]);
	for (let index = 0; index <= sampleCount; index += 1) {
		const ratio = index / sampleCount;
		samples.add(round(range.min + (range.max - range.min) * ratio, 3));
	}
	const scored = [...samples]
		.filter(width => width >= range.min && width <= range.max)
		.map((width) => {
			const approximateResistanceOhm = approximateResistanceForLineWidth(params, material, width);
			const errorRatio = Math.abs(approximateResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
			return { width, approximateResistanceOhm, errorRatio };
		})
		.sort((first, second) => first.errorRatio - second.errorRatio);
	const top = scored.slice(0, 4).flatMap(candidate => [
		candidate.width,
		candidate.width * 0.9,
		candidate.width * 1.1,
	]);
	return uniqueLineWidths(top)
		.map(width => clampProductLineWidth(params, width))
		.filter(width => width >= range.min && width <= range.max);
}

function circularRingCountForLineWidth(params: HeaterRouteParams, lineWidthMm: number): number {
	return approximateCircularSeedPath(params, lineWidthMm)?.rowCount ?? 0;
}

function approximateCircularLineWidthSeeds(params: HeaterRouteParams, material: MaterialDefinition): number[] {
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const samples = new Set<number>([
		...circularSingleLineWidthCandidates(params),
		...resistancePriorityLineWidthCandidates(params),
		range.min,
		range.max,
	]);
	const sampleCount = 48;
	for (let index = 0; index <= sampleCount; index += 1) {
		const ratio = index / sampleCount;
		samples.add(round(range.min + (range.max - range.min) * ratio, 3));
	}
	const sortedSamples = [...samples]
		.map(width => clampProductLineWidth(params, width))
		.filter(width => width >= range.min && width <= range.max)
		.sort((a, b) => a - b);
	for (let index = 1; index < sortedSamples.length; index += 1) {
		const previous = sortedSamples[index - 1];
		const current = sortedSamples[index];
		if (circularRingCountForLineWidth(params, previous) !== circularRingCountForLineWidth(params, current)) {
			const midpoint = (previous + current) / 2;
			samples.add(midpoint);
			samples.add(midpoint * 0.97);
			samples.add(midpoint * 1.03);
		}
	}
	const scored = [...samples]
		.map(width => clampProductLineWidth(params, width))
		.filter(width => width >= range.min && width <= range.max)
		.map((width) => {
			const equivalentResistanceOhm = approximateResistanceForLineWidth(params, material, width);
			const errorRatio = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
			const ringCount = circularRingCountForLineWidth(params, width);
			const ringPenalty = ringCount < 2 ? 100 : 0;
			return { width, errorRatio: errorRatio + ringPenalty, ringCount };
		})
		.sort((first, second) =>
			first.errorRatio - second.errorRatio
			|| second.ringCount - first.ringCount);
	const top = scored.slice(0, 6).flatMap(candidate => [
		candidate.width,
		candidate.width * 0.94,
		candidate.width * 1.06,
	]);
	return uniqueLineWidths(top)
		.map(width => clampProductLineWidth(params, width))
		.filter(width => width >= range.min && width <= range.max);
}

function calibratedLineWidthFromApproximation(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	targetFastResistanceOhm: number,
): number {
	const range = productLineWidthRange(params);
	const sampleCount = 96;
	let best = range.min;
	let bestError = Number.POSITIVE_INFINITY;
	for (let index = 0; index <= sampleCount; index += 1) {
		const width = range.min + (range.max - range.min) * (index / sampleCount);
		const resistanceOhm = approximateResistanceForLineWidth(params, material, width);
		const error = Math.abs(resistanceOhm - targetFastResistanceOhm);
		if (error < bestError) {
			best = width;
			bestError = error;
		}
	}
	return clampProductLineWidth(params, best);
}

function prioritizedLineWidthCandidates(params: HeaterRouteParams, material: MaterialDefinition): number[] {
	const range = productLineWidthRange(params);
	const candidates = [...new Set([
		...approximateLineWidthSeeds(params, material),
		...resistancePriorityLineWidthCandidates(params),
		round(range.min, 3),
	])].sort((a, b) => a - b);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const scored = candidates.map((width) => {
		const equivalentResistanceOhm = approximateResistanceForLineWidth(params, material, width);
		const errorRatio = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 0.001);
		return { width, errorRatio };
	});
	return scored
		.sort((first, second) => first.errorRatio - second.errorRatio)
		.map(candidate => candidate.width);
}

function circularSingleLineWidthCandidates(params: HeaterRouteParams): number[] {
	const range = productLineWidthRange(params);
	return CIRCULAR_SINGLE_LINE_WIDTHS_MM
		.filter(width => width >= range.min && width <= range.max);
}

function materialCandidateFromCalculation(
	material: MaterialDefinition,
	calculation: CalculationResult,
	lineWidthMm: number,
): MaterialComparisonCandidate {
	const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
	const resistanceErrorRatio = Math.abs(calculation.electrical.equivalentResistanceOhm - targetResistanceOhm)
		/ Math.max(targetResistanceOhm, 0.001);
	return {
		material,
		lineWidthMm,
		calculation,
		routeMode: 'single',
		resistanceMatched: resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO,
		resistanceErrorRatio,
		coverage: calculation.route.metrics.fillRate,
		fillRate: calculation.route.metrics.fillRate,
		powerErrorRatio: Math.abs(calculation.electrical.powerErrorRatio),
		selected: false,
	};
}

function virtualRouteCacheKey(params: HeaterRouteParams): string {
	return paramsCacheKey(params);
}

function virtualSingleRouteParams(params: HeaterRouteParams, lineWidthMm: number): HeaterRouteParams {
	return resistanceCandidateRouteParams(params, lineWidthMm);
}

function getVirtualSingleRoute(
	cache: VirtualRouteCache | undefined,
	routeParams: HeaterRouteParams,
): { params: HeaterRouteParams; route?: HeaterRouteResult; error?: unknown } {
	if (!cache) {
		const startedAt = performance.now();
		profileLog('virtualRoute.generate:start', {
			material: routeParams.materialPreset,
			lineWidthMm: round(routeParams.lineWidthMm, 3),
			targetPowerW: round(routeParams.targetPowerW, 3),
		});
		try {
			const route = timedSync('virtual.single.generateHeaterRoute', () => generateHeaterRoute(routeParams));
			profileDone('virtualRoute.generate:done', startedAt, {
				material: routeParams.materialPreset,
				lineWidthMm: round(routeParams.lineWidthMm, 3),
				lengthMm: round(route.metrics.singleLayerLengthMm, 1),
				fillRate: round(route.metrics.fillRate, 4),
			});
			return { params: routeParams, route };
		}
		catch (error) {
			profileDone('virtualRoute.generate:error', startedAt, {
				material: routeParams.materialPreset,
				lineWidthMm: round(routeParams.lineWidthMm, 3),
				error: errorMessage(error),
			});
			return { params: routeParams, error };
		}
	}
	const key = virtualRouteCacheKey(routeParams);
	const cached = cache.singleRoutes.get(key);
	if (cached) {
		profileLog('virtualRoute.cache:hit', {
			material: routeParams.materialPreset,
			lineWidthMm: round(routeParams.lineWidthMm, 3),
		});
		return cached;
	}
	profileLog('virtualRoute.cache:miss', {
		material: routeParams.materialPreset,
		lineWidthMm: round(routeParams.lineWidthMm, 3),
	});
	const result = getVirtualSingleRoute(undefined, routeParams);
	cache.singleRoutes.set(key, result);
	return result;
}

function targetLineLengthForMaterial(params: HeaterRouteParams, targetResistanceOhm: number): number {
	const singleLayerTargetResistanceOhm = params.doubleLayer ? targetResistanceOhm * 2 : targetResistanceOhm;
	return singleLayerTargetResistanceOhm
		* 1000
		* Math.max(params.lineWidthMm, 0.001)
		* Math.max(params.materialThicknessMm, 0.000001)
		* Math.max(1, params.groupCount)
		/ Math.max(params.materialResistivity, 0.000001);
}

function routeForMaterial(route: HeaterRouteResult, params: HeaterRouteParams): HeaterRouteResult {
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const targetLengthMm = targetLineLengthForMaterial(params, targetResistanceOhm);
	const singleLayerResistanceOhm = resistanceFromGeometry(
		route.metrics.singleLayerLengthMm,
		route.metrics.actualLineWidthMm || params.lineWidthMm,
		params.materialThicknessMm,
		params.materialResistivity,
		params.groupCount,
	);
	const equivalentResistanceOhm = params.doubleLayer ? singleLayerResistanceOhm / 2 : singleLayerResistanceOhm;
	const estimatedPowerW = (params.voltageV * params.voltageV) / Math.max(equivalentResistanceOhm, 0.001);
	return {
		...route,
		metrics: {
			...route.metrics,
			targetResistanceOhm,
			theoreticalLengthMm: targetLengthMm,
			targetLengthMm,
		},
		spacingOption: {
			...route.spacingOption,
			targetLengthMm,
			estimatedResistanceOhm: equivalentResistanceOhm,
			estimatedPowerW,
			powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW,
		},
	};
}

function failedMaterialCandidate(
	material: MaterialDefinition,
	lineWidthMm: number,
	error: unknown,
	routeMode: MaterialComparisonCandidate['routeMode'] = 'single',
): MaterialComparisonCandidate {
	return {
		material,
		lineWidthMm,
		routeMode,
		resistanceMatched: false,
		resistanceErrorRatio: Number.POSITIVE_INFINITY,
		coverage: 0,
		fillRate: 0,
		powerErrorRatio: Number.POSITIVE_INFINITY,
		errorMessage: errorMessage(error),
		selected: false,
	};
}

function _materialCandidateWithParallelFallback(candidate: MaterialComparisonCandidate): MaterialComparisonCandidate {
	if (!candidate.calculation || candidate.calculation.params.traceShapeMode === 'circular') {
		return candidate;
	}
	if (Math.abs(candidate.calculation.electrical.powerErrorRatio) <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
		return candidate;
	}
	if (!singleLineCanBenefitFromParallel(candidate.calculation)) {
		return candidate;
	}
	try {
		const parallel = _cachedParallelLiteResult(
			candidate.calculation.params,
			candidate.calculation.params.netName,
			true,
		);
		const targetResistanceOhm = candidate.calculation.electrical.targetResistanceOhm;
		const resistanceErrorRatio = Math.abs(parallel.equivalentResistanceOhm - targetResistanceOhm)
			/ Math.max(targetResistanceOhm, 0.001);
		return {
			...candidate,
			parallelResult: parallel,
			routeMode: 'parallel2',
			lineWidthMm: parallel.recommendation.lineWidthMm,
			resistanceMatched: resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO,
			resistanceErrorRatio,
			powerErrorRatio: Math.abs(parallel.powerErrorRatio),
		};
	}
	catch (error) {
		debugError('material.parallelCandidateRejected', error);
		return failedMaterialCandidate(candidate.material, candidate.lineWidthMm, error);
	}
}

function materialCandidatesForLineWidth(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	lineWidthMm: number,
	virtualRoutes?: VirtualRouteCache,
): MaterialComparisonCandidate[] {
	const candidateParams = resistanceCandidateRouteParams(materialParams(params, material), lineWidthMm);
	try {
		const calculation = virtualRoutes
			? (() => {
					const virtual = getVirtualSingleRoute(virtualRoutes, virtualSingleRouteParams(candidateParams, lineWidthMm));
					if (!virtual.route) {
						throw virtual.error ?? new Error('heater.error.noSpacingSolution');
					}
					return calculateSingleLineResultFromRoute(candidateParams, baseIssues, routeForMaterial(virtual.route, candidateParams));
				})()
			: calculateSingleLineResult(candidateParams, baseIssues, candidateParams);
		return [materialCandidateFromCalculation(material, calculation, lineWidthMm)];
	}
	catch (error) {
		return [failedMaterialCandidate(material, lineWidthMm, error)];
	}
}

function clampProductLineWidth(params: HeaterRouteParams, lineWidthMm: number): number {
	const range = productLineWidthRange(params);
	return round(Math.min(Math.max(lineWidthMm, range.min), range.max), 3);
}

interface LineWidthEvaluation {
	widthMm: number;
	candidate: MaterialComparisonCandidate;
	deltaOhm?: number;
}

function uniqueLineWidths(widths: number[]): number[] {
	return [...new Set(widths.map(width => round(width, 3)))];
}

function lineWidthBracketFromEvaluations(evaluations: Iterable<LineWidthEvaluation>): { low: LineWidthEvaluation; high: LineWidthEvaluation } | undefined {
	const valid = [...evaluations]
		.filter(evaluation => evaluation.deltaOhm !== undefined)
		.sort((first, second) => first.widthMm - second.widthMm);
	for (let index = 1; index < valid.length; index++) {
		const previous = valid[index - 1];
		const current = valid[index];
		if (previous.deltaOhm === undefined || current.deltaOhm === undefined) {
			continue;
		}
		if (previous.deltaOhm * current.deltaOhm <= 0) {
			return previous.deltaOhm > 0
				? { low: previous, high: current }
				: { low: current, high: previous };
		}
	}
	return undefined;
}

function noRouteRecoveryLineWidth(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	evaluations: Iterable<LineWidthEvaluation>,
): number | undefined {
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const range = productLineWidthRange(params);
	const evaluated = [...evaluations];
	const attempted = new Set(evaluated.map(evaluation => evaluation.widthMm));
	const sorted = evaluated
		.filter(evaluation => !evaluation.candidate.calculation)
		.sort((first, second) => first.widthMm - second.widthMm);
	const intervalCandidates: Array<{ width: number; span: number; anchorError: number }> = [];
	for (const failed of sorted) {
		const lower = evaluated
			.filter(evaluation => evaluation.widthMm < failed.widthMm)
			.sort((first, second) => second.widthMm - first.widthMm)[0];
		const upper = evaluated
			.filter(evaluation => evaluation.widthMm > failed.widthMm)
			.sort((first, second) => first.widthMm - second.widthMm)[0];
		const lowerBound = lower?.widthMm ?? range.min;
		const upperBound = upper?.widthMm ?? range.max;
		for (const [left, right] of [[lowerBound, failed.widthMm], [failed.widthMm, upperBound]] as const) {
			if (right - left <= AUTO_LINE_WIDTH_MIN_INTERVAL_MM) {
				continue;
			}
			const width = clampProductLineWidth(params, (left + right) / 2);
			if (attempted.has(width)) {
				continue;
			}
			intervalCandidates.push({
				width,
				span: right - left,
				anchorError: Math.abs(approximateResistanceForLineWidth(params, material, width) - targetResistanceOhm),
			});
		}
	}
	if (intervalCandidates.length > 0) {
		intervalCandidates.sort((first, second) =>
			second.span - first.span
			|| first.anchorError - second.anchorError);
		return intervalCandidates[0].width;
	}
	const candidateWidths: number[] = [];
	candidateWidths.push(...prioritizedLineWidthCandidates(params, material));
	return uniqueLineWidths(candidateWidths)
		.map(width => clampProductLineWidth(params, width))
		.filter(width => !attempted.has(width))
		.sort((first, second) => {
			const firstError = Math.abs(approximateResistanceForLineWidth(params, material, first) - targetResistanceOhm);
			const secondError = Math.abs(approximateResistanceForLineWidth(params, material, second) - targetResistanceOhm);
			return firstError - secondError;
		})[0];
}

function unbracketedResistanceRefinementLineWidth(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	evaluations: Iterable<LineWidthEvaluation>,
): number | undefined {
	const evaluated = [...evaluations];
	const attempted = new Set(evaluated.map(evaluation => evaluation.widthMm));
	const valid = evaluated
		.filter(evaluation => evaluation.deltaOhm !== undefined)
		.sort((first, second) => first.widthMm - second.widthMm);
	if (valid.length === 0) {
		return undefined;
	}
	const allAboveTarget = valid.every(evaluation => (evaluation.deltaOhm ?? 0) > 0);
	const allBelowTarget = valid.every(evaluation => (evaluation.deltaOhm ?? 0) < 0);
	if (!allAboveTarget && !allBelowTarget) {
		return undefined;
	}
	const range = productLineWidthRange(params);
	const boundary = allBelowTarget
		? valid[0].widthMm
		: valid[valid.length - 1].widthMm;
	const searchMin = allBelowTarget ? range.min : boundary;
	const searchMax = allBelowTarget ? boundary : range.max;
	if (searchMax - searchMin <= AUTO_LINE_WIDTH_MIN_INTERVAL_MM) {
		return undefined;
	}
	const candidateWidths = uniqueLineWidths([
		(searchMin + searchMax) / 2,
		...(allBelowTarget
			? [boundary * 0.85, boundary * 0.7, boundary * 0.55]
			: [boundary * 1.15, boundary * 1.3, boundary * 1.5]),
	])
		.map(width => clampProductLineWidth(params, width))
		.filter(width => width >= searchMin && width <= searchMax)
		.filter(width => !attempted.has(width));
	return candidateWidths
		.sort((first, second) => {
			const firstError = Math.abs(approximateResistanceForLineWidth(params, material, first) - resistanceFromPower(params.voltageV, params.targetPowerW));
			const secondError = Math.abs(approximateResistanceForLineWidth(params, material, second) - resistanceFromPower(params.voltageV, params.targetPowerW));
			return firstError - secondError;
		})[0];
}

function solveLineWidthForResistanceCandidate(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	virtualRoutes?: VirtualRouteCache,
): MaterialComparisonCandidate {
	const startedAt = performance.now();
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	if ((params.customPadPositions || params.useNtcKeepouts) && params.traceShapeMode !== 'gridExpansion') {
		const candidateParams = materialParams(params, material);
		const initialWidth = prioritizedLineWidthCandidates(params, material)[0] ?? range.min;
		const fit = fitExistingPadPower(candidateParams, range.min, range.max, initialWidth);
		if (fit) {
			const calculation = calculateSingleLineResultFromRoute(fit.params, baseIssues, fit.route);
			return materialCandidateFromCalculation(material, calculation, fit.params.lineWidthMm);
		}
		return failedMaterialCandidate(material, initialWidth, new Error('heater.error.noSpacingSolution'));
	}
	const evaluations = new Map<number, LineWidthEvaluation>();
	let best: LineWidthEvaluation | undefined;
	const evaluate = (lineWidthMm: number): LineWidthEvaluation => {
		const width = clampProductLineWidth(params, lineWidthMm);
		const cached = evaluations.get(width);
		if (cached) {
			return cached;
		}
		const candidate = materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes)[0]
			?? failedMaterialCandidate(material, width, new Error('heater.error.noSpacingSolution'));
		const deltaOhm = candidate.calculation
			? candidate.calculation.electrical.equivalentResistanceOhm - targetResistanceOhm
			: undefined;
		const evaluation: LineWidthEvaluation = { widthMm: width, candidate, deltaOhm };
		evaluations.set(width, evaluation);
		if (candidate.calculation && (!best || candidate.resistanceErrorRatio < best.candidate.resistanceErrorRatio)) {
			best = evaluation;
		}
		profileLog('lineWidthSolver.evaluate', {
			material: material.preset,
			widthMm: width,
			resistanceOhm: candidate.calculation ? round(candidate.calculation.electrical.equivalentResistanceOhm, 2) : undefined,
			deltaOhm: deltaOhm === undefined ? undefined : round(deltaOhm, 2),
			errorPct: Number.isFinite(candidate.resistanceErrorRatio) ? round(candidate.resistanceErrorRatio * 100, 2) : undefined,
			hasCalculation: Boolean(candidate.calculation),
		});
		return evaluation;
	};
	profileLog('lineWidthSolver:start', {
		material: material.preset,
		range,
		targetResistanceOhm: round(targetResistanceOhm, 2),
	});
	const midpointWidth = (range.min + range.max) / 2;
	const seedWidths = uniqueLineWidths([
		...prioritizedLineWidthCandidates(params, material).filter(width => Math.abs(width - range.min) > 0.001),
		midpointWidth,
		range.max,
		range.min,
	]).filter(width => width >= range.min && width <= range.max);
	profileLog('lineWidthSolver:seeds', {
		material: material.preset,
		widthsMm: seedWidths.slice(0, LINE_WIDTH_SOLVER_MAX_EVALUATIONS).map(width => round(width, 3)),
		seedDetails: seedWidths.slice(0, LINE_WIDTH_SOLVER_MAX_EVALUATIONS)
			.map(width => approximateLineWidthSeedDetail(params, material, width)),
		source: params.traceShapeMode === 'circular' ? 'approx-circular-template' : 'approx-full-template',
		finalEvaluation: 'legacy-generateHeaterRoute',
	});
	const firstSeed = seedWidths[0] ?? range.min;
	const first = evaluate(firstSeed);
	if (
		first.candidate.calculation
		&& first.candidate.resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO
	) {
		profileDone('lineWidthSolver:done', startedAt, {
			material: material.preset,
			reason: 'seedMatched',
			evaluations: evaluations.size,
			widthMm: first.widthMm,
			errorPct: round(first.candidate.resistanceErrorRatio * 100, 2),
		});
		return first.candidate;
	}
	if (first.candidate.calculation && evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS) {
		const fastResistanceOhm = approximateResistanceForLineWidth(params, material, first.widthMm);
		const actualResistanceOhm = first.candidate.calculation.electrical.equivalentResistanceOhm;
		const calibrationRatio = actualResistanceOhm / Math.max(fastResistanceOhm, 0.001);
		const calibratedTargetFastResistanceOhm = targetResistanceOhm / Math.max(calibrationRatio, 0.001);
		const calibratedWidth = calibratedLineWidthFromApproximation(
			params,
			material,
			calibratedTargetFastResistanceOhm,
		);
		profileLog('lineWidthSolver:calibratedSeed', {
			material: material.preset,
			fromWidthMm: first.widthMm,
			actualResistanceOhm: round(actualResistanceOhm, 2),
			fastResistanceOhm: round(fastResistanceOhm, 2),
			calibrationRatio: round(calibrationRatio, 3),
			targetFastResistanceOhm: round(calibratedTargetFastResistanceOhm, 2),
			calibratedWidthMm: calibratedWidth,
		});
		if (!evaluations.has(calibratedWidth)) {
			const calibrated = evaluate(calibratedWidth);
			if (
				calibrated.candidate.calculation
				&& calibrated.candidate.resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO
			) {
				profileDone('lineWidthSolver:done', startedAt, {
					material: material.preset,
					reason: 'calibratedSeedMatched',
					evaluations: evaluations.size,
					widthMm: calibrated.widthMm,
					errorPct: round(calibrated.candidate.resistanceErrorRatio * 100, 2),
				});
				return calibrated.candidate;
			}
		}
	}
	for (const width of seedWidths.slice(1)) {
		if (evaluations.size >= Math.min(3, LINE_WIDTH_SOLVER_MAX_EVALUATIONS) || lineWidthBracketFromEvaluations(evaluations.values())) {
			break;
		}
		evaluate(width);
	}
	while (
		evaluations.size < LINE_WIDTH_SOLVER_NO_ROUTE_RECOVERY_MAX_EVALUATIONS
		// `evaluate` updates the closure-held best candidate.
		&& (!best || best.candidate.resistanceErrorRatio > SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) // eslint-disable-line no-unmodified-loop-condition
		&& !lineWidthBracketFromEvaluations(evaluations.values())
	) {
		const width = noRouteRecoveryLineWidth(params, material, evaluations.values());
		if (width === undefined || evaluations.has(width)) {
			break;
		}
		evaluate(width);
	}
	while (
		evaluations.size < LINE_WIDTH_SOLVER_UNBRACKETED_REFINEMENT_MAX_EVALUATIONS
		// `evaluate` updates the closure-held best candidate.
		&& best // eslint-disable-line no-unmodified-loop-condition
		&& best.candidate.resistanceErrorRatio > SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO
		&& !lineWidthBracketFromEvaluations(evaluations.values())
	) {
		const width = unbracketedResistanceRefinementLineWidth(params, material, evaluations.values());
		if (width === undefined || evaluations.has(width)) {
			break;
		}
		evaluate(width);
	}
	let bracket = lineWidthBracketFromEvaluations(evaluations.values());
	if (!bracket && evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS) {
		const valid = [...evaluations.values()]
			.filter(evaluation => evaluation.deltaOhm !== undefined)
			.sort((first, second) => first.widthMm - second.widthMm);
		const allAboveTarget = valid.length > 0 && valid.every(evaluation => (evaluation.deltaOhm ?? 0) > 0);
		const allBelowTarget = valid.length > 0 && valid.every(evaluation => (evaluation.deltaOhm ?? 0) < 0);
		if (allAboveTarget) {
			evaluate(range.max);
		}
		else if (allBelowTarget) {
			const narrowest = valid[0]?.widthMm ?? midpointWidth;
			evaluate((range.min + narrowest) / 2);
		}
		bracket = lineWidthBracketFromEvaluations(evaluations.values());
	}
	const minEvaluation = evaluations.get(round(range.min, 3));
	if (minEvaluation?.deltaOhm !== undefined && minEvaluation.deltaOhm <= 0) {
		profileDone('lineWidthSolver:done', startedAt, {
			material: material.preset,
			reason: 'minWidthBelowTarget',
			evaluations: evaluations.size,
			widthMm: minEvaluation.widthMm,
		});
		return minEvaluation.candidate;
	}
	const maxEvaluation = evaluations.get(round(range.max, 3));
	if (maxEvaluation?.deltaOhm !== undefined && maxEvaluation.deltaOhm >= 0) {
		profileDone('lineWidthSolver:done', startedAt, {
			material: material.preset,
			reason: 'maxWidthAboveTarget',
			evaluations: evaluations.size,
			widthMm: maxEvaluation.widthMm,
		});
		return maxEvaluation.candidate;
	}
	if (!bracket) {
		const fallback = best ?? [...evaluations.values()][0];
		profileDone('lineWidthSolver:done', startedAt, {
			material: material.preset,
			reason: fallback?.candidate.calculation ? 'bestWithoutBracket' : 'noRoute',
			evaluations: evaluations.size,
			widthMm: fallback?.widthMm,
			errorPct: fallback && Number.isFinite(fallback.candidate.resistanceErrorRatio)
				? round(fallback.candidate.resistanceErrorRatio * 100, 2)
				: undefined,
		});
		return fallback?.candidate ?? failedMaterialCandidate(material, range.min, new Error('heater.error.noSpacingSolution'));
	}
	let { low, high } = bracket;
	while (
		evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS
		&& Math.abs(high.widthMm - low.widthMm) > LINE_WIDTH_SOLVER_MIN_INTERVAL_MM
		// `evaluate` updates the closure-held best candidate.
		&& (!best || best.candidate.resistanceErrorRatio > LINE_WIDTH_SOLVER_TARGET_ERROR_RATIO) // eslint-disable-line no-unmodified-loop-condition
	) {
		if (low.deltaOhm === undefined || high.deltaOhm === undefined) {
			break;
		}
		const minWidth = Math.min(low.widthMm, high.widthMm);
		const maxWidth = Math.max(low.widthMm, high.widthMm);
		const secantWidth = low.widthMm - low.deltaOhm * (high.widthMm - low.widthMm) / (high.deltaOhm - low.deltaOhm);
		const midpoint = (low.widthMm + high.widthMm) / 2;
		const nextWidth = Number.isFinite(secantWidth) && secantWidth > minWidth && secantWidth < maxWidth
			? secantWidth
			: midpoint;
		const next = evaluate(nextWidth);
		if (next.deltaOhm === undefined) {
			break;
		}
		if (next.deltaOhm > 0) {
			low = next;
		}
		else {
			high = next;
		}
	}
	const result = best;
	profileDone('lineWidthSolver:done', startedAt, {
		material: material.preset,
		reason: 'bracketSolved',
		evaluations: evaluations.size,
		widthMm: result?.widthMm,
		errorPct: result ? round(result.candidate.resistanceErrorRatio * 100, 2) : undefined,
	});
	return result?.candidate ?? failedMaterialCandidate(material, range.min, new Error('heater.error.noSpacingSolution'));
}

function solveLineWidthMaterialCandidate(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	virtualRoutes?: VirtualRouteCache,
): MaterialComparisonCandidate[] {
	try {
		return [solveLineWidthForResistanceCandidate(params, baseIssues, material, virtualRoutes)];
	}
	catch (error) {
		const range = productLineWidthRange(params);
		profileLog('lineWidthSolver:error', {
			material: material.preset,
			lineWidthMm: range.min,
			error: errorMessage(error),
		});
		return [failedMaterialCandidate(material, range.min, error)];
	}
}

function materialCandidateFromParallelResult(
	material: MaterialDefinition,
	calculation: CalculationResult,
	parallel: ParallelLiteResult,
): MaterialComparisonCandidate {
	const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
	const resistanceErrorRatio = Math.abs(parallel.equivalentResistanceOhm - targetResistanceOhm)
		/ Math.max(targetResistanceOhm, 0.001);
	return {
		material,
		lineWidthMm: parallel.recommendation.lineWidthMm,
		calculation,
		parallelResult: parallel,
		routeMode: 'parallel2',
		resistanceMatched: resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO,
		resistanceErrorRatio,
		coverage: parallel.branches.reduce(
			(sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2,
			0,
		) / Math.max(parallel.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0), 0.001),
		fillRate: parallel.branches.reduce(
			(sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2,
			0,
		) / Math.max(parallel.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0), 0.001),
		powerErrorRatio: Math.abs(parallel.powerErrorRatio),
		selected: false,
	};
}

function calculationFromParallelResult(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	parallel: ParallelLiteResult,
): CalculationResult {
	const route = parallel.branches[0]?.route;
	if (!route) {
		throw new Error('heater.error.noSpacingSolution');
	}
	const electrical = calculateElectrical(params, route, params.ambientTemperatureC);
	const thermal = calculateThermal(params, route, parallel.totalPowerW);
	const issues = [...baseIssues];
	for (const warningKey of parallel.output.warnings) {
		issues.push({ messageKey: warningKey, level: 'warning' });
	}
	return { params, route, electrical, thermal, issues };
}

function compareParallelMaterialCandidate(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	lineWidthMm: number,
): MaterialComparisonCandidate {
	const candidateParams: HeaterRouteParams = {
		...materialParams(params, material),
		lineWidthMode: 'fixed',
		lineWidthMm,
		spacingMode: 'auto',
		optimizationMode: 'resistance',
		traceShapeMode: 'serpentine',
	};
	try {
		const parallel = _cachedParallelLiteResult(candidateParams, candidateParams.netName, true, candidateParams.lineWidthMm);
		const calculation = calculationFromParallelResult(candidateParams, baseIssues, parallel);
		return materialCandidateFromParallelResult(material, calculation, parallel);
	}
	catch (error) {
		return failedMaterialCandidate(material, candidateParams.lineWidthMm, error, 'parallel2');
	}
}

function preferredMaterialTieRank(candidate: MaterialComparisonCandidate): number {
	if (candidate.lineWidthMm <= 1) {
		return 0;
	}
	if (candidate.material.preset === 'sus304') {
		return 3;
	}
	if (candidate.material.preset === 'fecral') {
		return 2;
	}
	if (candidate.material.preset === 'brass') {
		return 1;
	}
	return 0;
}

function standardLineWidthRank(lineWidthMm: number): number {
	const index = RESISTANCE_PRIORITY_LINE_WIDTHS_MM.findIndex(width => Math.abs(width - lineWidthMm) <= 0.001);
	return index >= 0 ? RESISTANCE_PRIORITY_LINE_WIDTHS_MM.length - index : 0;
}

function chooseBestMaterialCandidate(candidates: MaterialComparisonCandidate[]): MaterialComparisonCandidate | undefined {
	const sorted = [...candidates].sort((a, b) => {
		const aValid = Boolean(a.calculation && !hasBlockingIssue(a.calculation.issues));
		const bValid = Boolean(b.calculation && !hasBlockingIssue(b.calculation.issues));
		if (aValid !== bValid) {
			return aValid ? -1 : 1;
		}
		if (aValid && bValid && a.resistanceMatched !== b.resistanceMatched) {
			return a.resistanceMatched ? -1 : 1;
		}
		const closeResistance = Math.abs(a.resistanceErrorRatio - b.resistanceErrorRatio) <= MATERIAL_CLOSE_RESISTANCE_EPSILON;
		if (closeResistance) {
			if (Math.abs(a.coverage - b.coverage) > 0.0001) {
				return b.coverage - a.coverage;
			}
			const materialTie = preferredMaterialTieRank(b) - preferredMaterialTieRank(a);
			if (materialTie !== 0) {
				return materialTie;
			}
		}
		if (Math.abs(a.resistanceErrorRatio - b.resistanceErrorRatio) > 0.0001) {
			return a.resistanceErrorRatio - b.resistanceErrorRatio;
		}
		if (Math.abs(a.coverage - b.coverage) > 0.0001) {
			return b.coverage - a.coverage;
		}
		const standardWidthTie = standardLineWidthRank(b.lineWidthMm) - standardLineWidthRank(a.lineWidthMm);
		if (standardWidthTie !== 0) {
			return standardWidthTie;
		}
		return a.powerErrorRatio - b.powerErrorRatio;
	});
	return sorted.find(candidate => candidate.calculation && !hasBlockingIssue(candidate.calculation.issues));
}

function singleLineCanBenefitFromParallel(calculation: CalculationResult): boolean {
	const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
	return calculation.electrical.equivalentResistanceOhm > targetResistanceOhm * (1 + SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO);
}

function candidateResistanceDelta(candidate: MaterialComparisonCandidate, targetResistanceOhm: number): number | undefined {
	if (!candidate.calculation) {
		return undefined;
	}
	return candidate.calculation.electrical.equivalentResistanceOhm - targetResistanceOhm;
}

function lineWidthBinarySearchBounds(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	standardCandidates: MaterialComparisonCandidate[],
): { low: number; high: number } | undefined {
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const candidates = standardCandidates
		.filter(candidate => candidate.calculation && candidate.material.preset === material.preset)
		.sort((a, b) => a.lineWidthMm - b.lineWidthMm);
	for (let index = 1; index < candidates.length; index += 1) {
		const previous = candidates[index - 1];
		const current = candidates[index];
		const previousDelta = candidateResistanceDelta(previous, targetResistanceOhm);
		const currentDelta = candidateResistanceDelta(current, targetResistanceOhm);
		if (previousDelta === undefined || currentDelta === undefined) {
			continue;
		}
		if (previousDelta === 0 || currentDelta === 0 || previousDelta * currentDelta < 0) {
			return {
				low: Math.min(previous.lineWidthMm, current.lineWidthMm),
				high: Math.max(previous.lineWidthMm, current.lineWidthMm),
			};
		}
	}
	const best = chooseBestMaterialCandidate(candidates);
	if (!best?.calculation) {
		return undefined;
	}
	const bestDelta = candidateResistanceDelta(best, targetResistanceOhm);
	if (bestDelta === undefined) {
		return undefined;
	}
	if (bestDelta < 0 && best.lineWidthMm > range.min) {
		return { low: range.min, high: best.lineWidthMm };
	}
	if (bestDelta > 0 && best.lineWidthMm < range.max) {
		return { low: best.lineWidthMm, high: range.max };
	}
	return undefined;
}

function binarySearchLineWidthCandidates(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	standardCandidates: MaterialComparisonCandidate[],
	virtualRoutes?: VirtualRouteCache,
): MaterialComparisonCandidate[] {
	const bounds = lineWidthBinarySearchBounds(params, material, standardCandidates);
	if (!bounds) {
		return [];
	}
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const evaluated: MaterialComparisonCandidate[] = [];
	const attempted = new Set<number>();
	let low = bounds.low;
	let high = bounds.high;
	for (let step = 0; step < AUTO_LINE_WIDTH_BINARY_SEARCH_STEPS && high - low >= AUTO_LINE_WIDTH_MIN_INTERVAL_MM; step += 1) {
		const width = round((low + high) / 2, 3);
		if (attempted.has(width)) {
			break;
		}
		attempted.add(width);
		const nextCandidates = materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes);
		evaluated.push(...nextCandidates);
		const nextBest = chooseBestMaterialCandidate(nextCandidates);
		if (!nextBest?.calculation) {
			break;
		}
		const delta = candidateResistanceDelta(nextBest, targetResistanceOhm);
		if (delta === undefined) {
			break;
		}
		if (delta > 0) {
			high = width;
		}
		else {
			low = width;
		}
	}
	return evaluated;
}

function rankedSingleCandidatesForParallel(candidates: MaterialComparisonCandidate[]): MaterialComparisonCandidate[] {
	const targetResistanceOhm = candidates.find(candidate => candidate.calculation)?.calculation?.electrical.targetResistanceOhm ?? 0;
	return candidates
		.filter(candidate => candidate.calculation && candidate.routeMode === 'single')
		.sort((a, b) => {
			const aParallelError = Math.abs(((a.calculation?.electrical.equivalentResistanceOhm ?? 0) / 2) - targetResistanceOhm)
				/ Math.max(targetResistanceOhm, 0.001);
			const bParallelError = Math.abs(((b.calculation?.electrical.equivalentResistanceOhm ?? 0) / 2) - targetResistanceOhm)
				/ Math.max(targetResistanceOhm, 0.001);
			if (Math.abs(aParallelError - bParallelError) > 0.0001) {
				return aParallelError - bParallelError;
			}
			const materialTie = materialCandidatePreferenceRank(b.material) - materialCandidatePreferenceRank(a.material);
			if (materialTie !== 0) {
				return materialTie;
			}
			return b.coverage - a.coverage;
		});
}

function bestParallelSeedByMaterialFamily(candidates: MaterialComparisonCandidate[]): MaterialComparisonCandidate[] {
	const ranked = rankedSingleCandidatesForParallel(candidates);
	const selected: MaterialComparisonCandidate[] = [];
	const seenFamilies = new Set<number>();
	for (const candidate of ranked) {
		const family = materialFamilyRank(candidate.material);
		if (seenFamilies.has(family)) {
			continue;
		}
		seenFamilies.add(family);
		selected.push(candidate);
		if (selected.length >= 3) {
			break;
		}
	}
	return selected;
}

function parallelSeedsByMaterial(candidates: MaterialComparisonCandidate[]): MaterialComparisonCandidate[] {
	return rankedSingleCandidatesForParallel(candidates);
}

function candidateEquivalentResistanceOhm(candidate: MaterialComparisonCandidate): number | undefined {
	if (candidate.parallelResult) {
		return candidate.parallelResult.equivalentResistanceOhm;
	}
	return candidate.calculation?.electrical.equivalentResistanceOhm;
}

function parallelLineWidthBinarySearchBounds(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	standardCandidates: MaterialComparisonCandidate[],
): { low: number; high: number } | undefined {
	const range = productLineWidthRange(params);
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const candidates = standardCandidates
		.filter(candidate => candidate.parallelResult && candidate.material.preset === material.preset)
		.sort((a, b) => a.lineWidthMm - b.lineWidthMm);
	for (let index = 1; index < candidates.length; index += 1) {
		const previous = candidates[index - 1];
		const current = candidates[index];
		const previousResistance = candidateEquivalentResistanceOhm(previous);
		const currentResistance = candidateEquivalentResistanceOhm(current);
		if (previousResistance === undefined || currentResistance === undefined) {
			continue;
		}
		const previousDelta = previousResistance - targetResistanceOhm;
		const currentDelta = currentResistance - targetResistanceOhm;
		if (previousDelta === 0 || currentDelta === 0 || previousDelta * currentDelta < 0) {
			return {
				low: Math.min(previous.lineWidthMm, current.lineWidthMm),
				high: Math.max(previous.lineWidthMm, current.lineWidthMm),
			};
		}
	}
	const viable = candidates.filter(candidate => candidate.parallelResult);
	if (viable.length === 0) {
		return undefined;
	}
	const best = chooseBestMaterialCandidate(viable);
	if (!best) {
		return undefined;
	}
	const bestResistance = candidateEquivalentResistanceOhm(best);
	if (bestResistance === undefined) {
		return undefined;
	}
	const bestDelta = bestResistance - targetResistanceOhm;
	if (bestDelta < 0 && best.lineWidthMm > range.min) {
		return { low: range.min, high: best.lineWidthMm };
	}
	if (bestDelta > 0 && best.lineWidthMm < range.max) {
		return { low: best.lineWidthMm, high: range.max };
	}
	return undefined;
}

function binarySearchParallelLineWidthCandidates(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	standardCandidates: MaterialComparisonCandidate[],
): MaterialComparisonCandidate[] {
	const bounds = parallelLineWidthBinarySearchBounds(params, material, standardCandidates);
	if (!bounds) {
		return [];
	}
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const evaluated: MaterialComparisonCandidate[] = [];
	const seenWidths = new Set(standardCandidates.map(candidate => round(candidate.lineWidthMm, 3)));
	let low = bounds.low;
	let high = bounds.high;
	for (let step = 0; step < AUTO_LINE_WIDTH_BINARY_SEARCH_STEPS && high - low >= AUTO_LINE_WIDTH_MIN_INTERVAL_MM; step += 1) {
		const width = round((low + high) / 2, 3);
		if (seenWidths.has(width)) {
			break;
		}
		seenWidths.add(width);
		const candidate = compareParallelMaterialCandidate(params, baseIssues, material, width);
		evaluated.push(candidate);
		if (candidate.resistanceMatched && candidate.parallelResult) {
			break;
		}
		const resistance = candidateEquivalentResistanceOhm(candidate);
		if (resistance === undefined) {
			break;
		}
		const delta = resistance - targetResistanceOhm;
		if (delta > 0) {
			high = width;
		}
		else {
			low = width;
		}
	}
	return evaluated;
}

function _compareParallelMaterialCandidates(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	singleCandidates: MaterialComparisonCandidate[],
): MaterialComparisonCandidate[] {
	if (params.traceShapeMode === 'circular') {
		return [];
	}
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const viableSingles = singleCandidates
		.filter(candidate => candidate.calculation && candidate.material.preset === material.preset && candidate.routeMode === 'single');
	const bestSingle = chooseBestMaterialCandidate(viableSingles);
	const bestSingleResistanceOhm = bestSingle?.calculation?.electrical.equivalentResistanceOhm;
	if (bestSingleResistanceOhm === undefined || bestSingleResistanceOhm < targetResistanceOhm * (1 + SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO)) {
		return [];
	}
	const standardCandidates = prioritizedLineWidthCandidates(params, material)
		.map(width => compareParallelMaterialCandidate(params, baseIssues, material, width));
	const matchedStandard = standardCandidates.some(candidate => candidate.resistanceMatched && candidate.parallelResult);
	return matchedStandard
		? standardCandidates
		: [
				...standardCandidates,
				...binarySearchParallelLineWidthCandidates(params, baseIssues, material, standardCandidates),
			];
}

function addPromisingParallelCandidates(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	candidates: MaterialComparisonCandidate[],
	exhaustiveByMaterial = false,
): void {
	if (params.ntcKeepouts?.length || params.useNtcKeepouts || params.customPadPositions || params.traceShapeMode === 'circular') {
		return;
	}
	const ranked = exhaustiveByMaterial
		? parallelSeedsByMaterial(candidates)
		: bestParallelSeedByMaterialFamily(candidates);
	const attempted = new Set<string>();
	for (const candidate of ranked) {
		const calculation = candidate.calculation;
		if (!calculation) {
			continue;
		}
		if (!singleLineCanBenefitFromParallel(calculation)) {
			continue;
		}
		const key = `${candidate.material.preset}:${round(calculation.params.lineWidthMm, 3)}:${round(calculation.route.metrics.wireSpacingMm, 3)}`;
		if (attempted.has(key)) {
			continue;
		}
		attempted.add(key);
		const parallelCandidate = compareParallelMaterialCandidate(params, baseIssues, candidate.material, calculation.params.lineWidthMm);
		candidates.push(parallelCandidate);
	}
}

function maybePruneLowerUnitResistanceMaterials(
	params: HeaterRouteParams,
	material: MaterialDefinition,
	candidates: MaterialComparisonCandidate[],
	remainingMaterials: MaterialDefinition[],
): boolean {
	const viable = candidates.filter(candidate => candidate.calculation && candidate.material.preset === material.preset);
	if (viable.length === 0) {
		return false;
	}
	const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
	const maxResistanceOhm = Math.max(...viable.map((candidate) => {
		if (candidate.parallelResult) {
			return candidate.parallelResult.equivalentResistanceOhm;
		}
		return candidate.calculation?.electrical.equivalentResistanceOhm ?? 0;
	}));
	const belowTarget = maxResistanceOhm < targetResistanceOhm * (1 - SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO);
	const currentUnitResistance = materialUnitResistanceRank(material);
	const remainingMaxUnitResistance = Math.max(0, ...remainingMaterials.map(materialUnitResistanceRank));
	return belowTarget && currentUnitResistance >= remainingMaxUnitResistance - 0.000001;
}

function compareMaterialCandidates(
	params: HeaterRouteParams,
	baseIssues: ValidationIssue[],
	material: MaterialDefinition,
	budget?: { remaining: number },
	virtualRoutes?: VirtualRouteCache,
	evaluateRemainingStandardWidths = true,
	refineWithBinarySearch = false,
): MaterialComparisonCandidate[] {
	const startedAt = performance.now();
	profileLog('materialCandidates:start', {
		material: material.preset,
		virtualRoutes: Boolean(virtualRoutes),
		evaluateRemainingStandardWidths,
		refineWithBinarySearch,
	});
	if (virtualRoutes || params.customPadPositions || (params.traceShapeMode !== 'gridExpansion' && params.useNtcKeepouts)) {
		const solvedCandidates = solveLineWidthMaterialCandidate(params, baseIssues, material, virtualRoutes);
		if (solvedCandidates.some(candidate => candidate.calculation)) {
			const best = chooseBestMaterialCandidate(solvedCandidates);
			profileDone('materialCandidates:lineWidthSolverDone', startedAt, {
				material: material.preset,
				count: solvedCandidates.length,
				bestResistanceOhm: best?.calculation ? round(best.calculation.electrical.equivalentResistanceOhm, 2) : undefined,
				bestErrorPct: best ? round(best.resistanceErrorRatio * 100, 2) : undefined,
			});
		}
		else {
			profileDone('materialCandidates:lineWidthSolverFailed', startedAt, {
				material: material.preset,
				count: solvedCandidates.length,
			});
		}
		return solvedCandidates;
	}
	const widthCandidates = prioritizedLineWidthCandidates(params, material);
	const evaluateWidth = (width: number): MaterialComparisonCandidate[] => {
		if (budget && budget.remaining <= 0) {
			return [];
		}
		if (budget) {
			budget.remaining -= 1;
		}
		return materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes);
	};
	const firstPassWidths = widthCandidates.slice(0, 1);
	const candidates = firstPassWidths.flatMap(width =>
		evaluateWidth(width));
	const matchedStandard = candidates.some(candidate => candidate.resistanceMatched && candidate.calculation);
	if (evaluateRemainingStandardWidths && (virtualRoutes || !matchedStandard)) {
		const remainingStandardWidths = widthCandidates.slice(1);
		for (const width of remainingStandardWidths) {
			candidates.push(...evaluateWidth(width));
			if (!virtualRoutes && candidates.some(candidate => candidate.resistanceMatched && candidate.calculation)) {
				break;
			}
			if (budget && budget.remaining <= 0) {
				break;
			}
		}
	}
	const matchedAfterStandards = candidates.some(candidate => candidate.resistanceMatched && candidate.calculation);
	if ((!matchedAfterStandards || refineWithBinarySearch) && (!budget || budget.remaining > 0)) {
		candidates.push(...binarySearchLineWidthCandidates(params, baseIssues, material, candidates, virtualRoutes));
	}
	const result = candidates.length > 0
		? candidates
		: [failedMaterialCandidate(material, widthCandidates[0] ?? 0, new Error('heater.error.noSpacingSolution'))];
	const best = chooseBestMaterialCandidate(result);
	profileDone('materialCandidates:done', startedAt, {
		material: material.preset,
		count: result.length,
		bestWidthMm: best?.lineWidthMm,
		bestResistanceOhm: best?.calculation ? round(best.calculation.electrical.equivalentResistanceOhm, 2) : undefined,
		bestErrorPct: best ? round(best.resistanceErrorRatio * 100, 2) : undefined,
	});
	return result;
}

function calculateResistancePriorityMaterialResult(
	params: HeaterRouteParams,
	issues: ValidationIssue[],
	autoRecommend: boolean,
): CalculationResult | undefined {
	const startedAt = performance.now();
	const candidates: MaterialComparisonCandidate[] = [];
	const materials = materialCandidates(params, autoRecommend);
	const useSerpentineVirtualRoutes = params.traceShapeMode === 'serpentine' && !params.ntcKeepouts?.length && !params.useNtcKeepouts && !params.customPadPositions;
	profileLog('calculation:start', {
		autoRecommend,
		setupMode: setupModeValue(),
		materials: materials.map(material => material.preset),
		useSerpentineVirtualRoutes,
		targetResistanceOhm: round(resistanceFromPower(params.voltageV, params.targetPowerW), 2),
		area: params.area,
	});
	const virtualRoutes: VirtualRouteCache | undefined = useSerpentineVirtualRoutes
		? { singleRoutes: new Map() }
		: undefined;
	const routeBudget = autoRecommend && !useSerpentineVirtualRoutes
		? { remaining: AUTO_RECOMMEND_ROUTE_EVALUATION_BUDGET }
		: undefined;
	let pruned = false;
	for (let index = 0; index < materials.length; index += 1) {
		const material = materials[index];
		const materialStartedAt = performance.now();
		profileLog('calculation.material:start', { material: material.preset, index });
		const materialCandidateSet = compareMaterialCandidates(
			params,
			issues,
			material,
			routeBudget,
			virtualRoutes,
			autoRecommend,
			!autoRecommend,
		);
		if (materialCandidateSet.length === 0) {
			break;
		}
		candidates.push(...materialCandidateSet);
		const materialBest = chooseBestMaterialCandidate(materialCandidateSet);
		profileDone('calculation.material:done', materialStartedAt, {
			material: material.preset,
			candidates: materialCandidateSet.length,
			bestMode: materialBest?.routeMode,
			bestWidthMm: materialBest?.lineWidthMm,
			bestResistanceOhm: materialBest?.calculation ? round(materialBest.calculation.electrical.equivalentResistanceOhm, 2) : undefined,
			bestErrorPct: materialBest ? round(materialBest.resistanceErrorRatio * 100, 2) : undefined,
		});
		if (autoRecommend && maybePruneLowerUnitResistanceMaterials(params, material, materialCandidateSet, materials.slice(index + 1))) {
			pruned = true;
			profileLog('calculation.material:pruned', { material: material.preset });
			break;
		}
		if (routeBudget && routeBudget.remaining <= 0) {
			break;
		}
	}
	const parallelStartedAt = performance.now();
	profileLog('calculation.parallel:start', { candidates: candidates.length });
	addPromisingParallelCandidates(params, issues, candidates, false);
	profileDone('calculation.parallel:done', parallelStartedAt, { candidates: candidates.length });
	const best = chooseBestMaterialCandidate(candidates);
	lastParallelLiteResult = best?.routeMode === 'parallel2' ? best.parallelResult : undefined;
	lastMaterialComparison = candidates.map(candidate => ({
		...candidate,
		selected: Boolean(best
			&& candidate.material.preset === best.material.preset
			&& candidate.routeMode === best.routeMode
			&& Math.abs(candidate.lineWidthMm - best.lineWidthMm) <= 0.001),
	}));
	debugLog('materialCandidates.summary', {
		materialsEvaluated: candidates.length,
		virtualSingleRoutes: virtualRoutes?.singleRoutes.size,
		pruned,
		best: best?.material.preset,
		routeMode: best?.routeMode,
		lineWidthMm: best?.lineWidthMm,
		elapsedMs: round(performance.now() - startedAt, 1),
	});
	profileDone('calculation:done', startedAt, {
		totalCandidates: candidates.length,
		virtualSingleRoutes: virtualRoutes?.singleRoutes.size,
		pruned,
		best: best?.material.preset,
		routeMode: best?.routeMode,
		lineWidthMm: best?.lineWidthMm,
		resistanceOhm: best?.calculation ? round(best.calculation.electrical.equivalentResistanceOhm, 2) : undefined,
		errorPct: best ? round(best.resistanceErrorRatio * 100, 2) : undefined,
	});
	return best?.calculation;
}

function paramsCacheKey(params: HeaterRouteParams): string {
	return JSON.stringify(params);
}

function currentPreparedParamsKey(): { inputKey: string; formKey: string } {
	const collectedParams = collectParams();
	const plannedParams = setupModeValue() === 'auto' ? plannedAutoSetupParams() : undefined;
	const params = prepareHeaterRouteParams(plannedParams ?? collectedParams);
	return {
		inputKey: paramsCacheKey(params),
		formKey: paramsCacheKey(collectedParams),
	};
}

function restoreRefreshCache(cache: RefreshCache): CalculationResult | undefined {
	lastParallelLiteResult = cache.parallelLiteResult;
	lastMaterialComparison = cache.materialComparison;
	currentTraceShapeAvailability = cache.traceShapeAvailability;
	renderIssues([...cache.issues]);
	setStatus(cache.issues);
	if (cache.parallelLiteResult && cache.calculation) {
		renderParallelLiteResult(cache.parallelLiteResult, cache.calculation.params);
	}
	else {
		renderCalculation(cache.calculation);
	}
	updateButtons();
	return cache.calculation;
}

async function runCalculationWithLoading<T>(
	action: () => T | Promise<T>,
	loadingButtonId?: string,
	queueWhenBusy = false,
): Promise<T> {
	if (calculationBusy) {
		calculationRefreshQueued = queueWhenBusy;
		return undefined as T;
	}
	calculationBusy = true;
	calculationRefreshQueued = false;
	if (loadingButtonLockDepth === 0) {
		activeLoadingButtonId = loadingButtonId;
	}
	updateButtons();
	await nextPaint();
	try {
		return await action();
	}
	finally {
		calculationBusy = false;
		if (loadingButtonLockDepth === 0) {
			activeLoadingButtonId = undefined;
		}
		updateButtons();
		if (calculationRefreshQueued && !busy) {
			calculationRefreshQueued = false;
			void runCalculationWithLoading(() => refreshCalculation(), undefined, true);
		}
	}
}

function cancelScheduledCalculationRefresh(): void {
	if (calculationRefreshTimer === undefined) {
		return;
	}
	window.clearTimeout(calculationRefreshTimer);
	calculationRefreshTimer = undefined;
}

async function waitForCalculationIdle(): Promise<void> {
	if (!calculationBusy) {
		return;
	}
	await nextPaint();
	return waitForCalculationIdle();
}

async function getCalculationForCurrentParams(loadingButtonId?: string, existingBoardPrepared = false): Promise<CalculationResult | undefined> {
	cancelScheduledCalculationRefresh();
	await waitForCalculationIdle();
	if (setupModeValue() !== 'auto' && !existingBoardPrepared) {
		const prepared = await prepareExistingBoardForGenerate();
		if (!prepared) {
			return undefined;
		}
	}
	const currentKey = currentPreparedParamsKey();
	if (
		lastRefreshCache?.inputKey === currentKey.inputKey
		&& lastRefreshCache.formKey === currentKey.formKey
		&& lastRefreshCache.calculation
	) {
		return restoreRefreshCache(lastRefreshCache);
	}
	lastRefreshCache = undefined;
	return runCalculationWithLoading(() => refreshCalculation(), loadingButtonId);
}

async function refreshCalculation(): Promise<CalculationResult | undefined> {
	const requestId = ++refreshRequestId;
	const collectedParams = collectParams();
	const plannedParams = setupModeValue() === 'auto' ? plannedAutoSetupParams() : undefined;
	const params = timedSync('refresh.prepareHeaterRouteParams', () => prepareHeaterRouteParams(plannedParams ?? collectedParams));
	const inputKey = paramsCacheKey(params);
	const currentFormKey = paramsCacheKey(collectParams());
	if (
		lastRefreshCache?.inputKey === inputKey
		&& lastRefreshCache.formKey === currentFormKey
		&& lastRefreshCache.calculation
	) {
		currentParams = structuredClone(params);
		return restoreRefreshCache(lastRefreshCache);
	}
	debugLog('refresh.params', {
		area: params.area,
		areaSource: params.areaShape.source,
		optimizationMode: params.optimizationMode,
		traceShapeMode: params.traceShapeMode,
		targetPowerW: params.targetPowerW,
		voltageV: params.voltageV,
		lineWidthMm: params.lineWidthMm,
	});
	currentParams = structuredClone(params);
	lastParallelLiteResult = undefined;
	lastMaterialComparison = [];
	await setStoredParams(params);
	if (requestId !== refreshRequestId) {
		return undefined;
	}
	if (params.optimizationMode === 'resistance' || params.optimizationMode === 'power') {
		if (materialPresetManuallySelected) {
			select('materialPreset').value = params.materialPreset;
		}
		setNumber('materialThicknessMm', params.materialThicknessMm);
		setNumber('materialResistivity', params.materialResistivity);
		updateMaterialReadonly();
		updateOptimizationMode();
		updateLineWidthMode();
		updateSetupModeControls();
		updateAutoBoardSummary(params);
	}
	const issues = timedSync('refresh.validateParams', () => validateParams(params));
	const selectedTraceShape = timedSync('refresh.updateTraceShapeOptions', () => updateTraceShapeOptions(params));
	currentTraceShapeAvailability = selectedTraceShape;
	let calculation: CalculationResult | undefined;

	if (isResistancePriorityMode(params)) {
		if (!hasBlockingIssue(issues)) {
			try {
				const autoRecommendMaterial = params.traceShapeMode !== 'gridExpansion'
					&& !materialPresetManuallySelected
					&& isAutoMaterialRecommendationSelected();
				calculation = params.traceShapeMode === 'gridExpansion'
					? timedSync('refresh.gridExpansionSingleLine', () => calculateSingleLineResult(params, issues))
					: timedSync('refresh.materialCandidates', () =>
							calculateResistancePriorityMaterialResult(params, issues, autoRecommendMaterial));
				if (!calculation) {
					throw new Error('heater.error.noSpacingSolution');
				}
				const selectedMaterial = MATERIALS[calculation.params.materialPreset] ?? MATERIALS.custom;
				if (autoRecommendMaterial) {
					setNumber('materialThicknessMm', calculation.params.materialThicknessMm);
					setNumber('materialResistivity', selectedMaterial.resistivity);
				}
				if (params.traceShapeMode === 'gridExpansion') {
					if (gridCalcModeValue() === 'fixSpacing') {
						setNumber('lineWidthMm', calculation.route.metrics.actualLineWidthMm);
					}
					else {
						setNumber('manualSpacingMm', calculation.route.metrics.wireSpacingMm);
					}
					calculation = {
						...calculation,
						params: {
							...calculation.params,
							lineWidthMm: calculation.route.metrics.actualLineWidthMm,
							manualSpacingMm: calculation.route.metrics.wireSpacingMm,
						},
					};
				}
				else {
					setNumber('manualSpacingMm', calculation.route.metrics.wireSpacingMm);
				}
				currentParams = structuredClone(calculation.params);
				await setStoredParams(calculation.params);
				updateMaterialReadonly();
				updateLineWidthMode();
				debugLog('refresh.materialSelected', {
					material: selectedMaterial.preset,
					resistanceOhm: round(calculation.electrical.equivalentResistanceOhm, 4),
					fillRate: round(calculation.route.metrics.fillRate, 4),
					powerErrorRatio: round(calculation.electrical.powerErrorRatio, 4),
				});
			}
			catch (error) {
				profileLog('refresh.materialCandidates:error', {
					error: errorMessage(error),
					material: params.materialPreset,
					autoRecommendMaterial: !materialPresetManuallySelected && isAutoMaterialRecommendationSelected(),
				});
				issues.push({
					messageKey: errorMessage(error),
					level: 'error',
				});
			}
		}
		if (requestId !== refreshRequestId) {
			return undefined;
		}
		renderResolvedCalculation(calculation);
		renderIssues(issues);
		setStatus(issues);
		updateButtons();
		const cacheKey = currentPreparedParamsKey();
		lastRefreshCache = {
			inputKey: cacheKey.inputKey,
			formKey: cacheKey.formKey,
			calculation,
			parallelLiteResult: lastParallelLiteResult,
			materialComparison: [...lastMaterialComparison],
			traceShapeAvailability: currentTraceShapeAvailability,
			issues: [...issues],
		};
		return calculation;
	}

	if (requestId !== refreshRequestId) {
		return undefined;
	}
	renderResolvedCalculation(calculation);
	renderIssues(issues);
	setStatus(issues);
	updateButtons();
	const cacheKey = currentPreparedParamsKey();
	lastRefreshCache = {
		inputKey: cacheKey.inputKey,
		formKey: cacheKey.formKey,
		calculation,
		parallelLiteResult: lastParallelLiteResult,
		materialComparison: [...lastMaterialComparison],
		traceShapeAvailability: currentTraceShapeAvailability,
		issues: [...issues],
	};
	return calculation;
}

async function withBusy(action: () => Promise<void>, loadingButtonId?: string): Promise<void> {
	if (busy) {
		return;
	}
	const startedAt = performance.now();
	profileLog('busy:start', { loadingButtonId });
	busy = true;
	cancelScheduledCalculationRefresh();
	loadingButtonLockDepth += 1;
	activeLoadingButtonId = loadingButtonId;
	setParameterInputsDisabled(true);
	updateButtons();
	await nextPaint();
	try {
		await action();
	}
	catch (error) {
		const message = errorMessage(error);
		profileDone('busy:error', startedAt, { loadingButtonId, error: message });
		if (error instanceof Error && error.message === 'heater.error.noSpacingSolution') {
			showToast(message);
		}
		else {
			showInfo(message);
		}
	}
	finally {
		busy = false;
		loadingButtonLockDepth = Math.max(0, loadingButtonLockDepth - 1);
		activeLoadingButtonId = undefined;
		restoreParameterInputState();
		updateButtons();
		profileDone('busy:done', startedAt, { loadingButtonId });
	}
}

async function bestEffortSdkCleanup(action: () => Promise<void>): Promise<void> {
	let timeoutId: number | undefined;
	await Promise.race([
		action(),
		new Promise<void>((resolve) => {
			timeoutId = window.setTimeout(resolve, 3000);
		}),
	]).finally(() => {
		if (timeoutId !== undefined) {
			window.clearTimeout(timeoutId);
		}
	});
}

async function clearGenerated(showMessage: boolean): Promise<void> {
	const startedAt = performance.now();
	const existingIds = new Set([
		...[currentParams.startPad, currentParams.endPad].filter(pad => pad?.isExisting).map(pad => pad!.primitiveId),
		...(currentParams.ntcKeepouts ?? []).map(region => region.primitiveId),
	]);
	const ids = (generatedIds.length > 0 ? generatedIds : getStoredIds('generated')).filter(id => !existingIds.has(id));
	profileLog('clearGenerated:start', { ids: ids.length, showMessage });
	await bestEffortSdkCleanup(async () => {
		await removePrimitives(ids);
		await removeTrackPrimitivesByNet([currentParams.netName || DEFAULT_PARAMS.netName, DEFAULT_PARAMS.netName]);
	});
	generatedIds = [];
	await setStoredIds('generated', []);
	if (showMessage) {
		showToast(t('heater.toast.generatedCleared'));
	}
	updateButtons();
	profileDone('clearGenerated:done', startedAt);
}

async function loadBoardAndPadsFromCanvas(showLoadedToast: boolean): Promise<HeaterRouteParams | undefined> {
	try {
		const base = collectParams();
		const setup = await readSelectedHeatingSetup(base.netName || DEFAULT_PARAMS.netName);
		const placement = await readBoardPlacement(setup.areaShape, base.customPadPositions ?? false, base.useNtcKeepouts ?? false);
		const bounds = setup.areaShape.bounds;
		const boardArea = {
			x1: bounds.left,
			y1: bounds.top,
			x2: bounds.right,
			y2: bounds.bottom,
		};
		const padDiameterMm = autoBoardPadDiameterInputMm(base.lineWidthMm);
		const boardEdgeClearanceMm = 2;
		const routeMarginMm = autoBoardRouteMarginMm({ ...base, area: boardArea, areaShape: setup.areaShape, marginMm: boardEdgeClearanceMm }, boardArea);
		const padCenterInsetMm = routeMarginMm + base.lineWidthMm / 2;
		const pitchMm = Math.max(base.lineWidthMm + preferredWireSpacingMm(base, base.lineWidthMm), 0.001);
		const padCenterGapMm = Math.max(padDiameterMm + pitchMm, padDiameterMm * 2, pitchMm);
		const padCenters = base.customPadPositions
			? { start: base.startPoint, end: base.endPoint }
			: setup.areaShape.kind === 'polygon' && base.traceShapeMode === 'circular'
				? circularPadCenters(
						select('terminalSide').value as AutoBoardTerminalSide,
						{ x: bounds.centerX, y: bounds.centerY },
						Math.min(bounds.width, bounds.height) / 2,
						padCenterInsetMm,
						padCenterGapMm,
					)
				: rectangularPadCentersForBounds(
						select('terminalSide').value as AutoBoardTerminalSide,
						bounds,
						padCenterInsetMm,
						padCenterGapMm,
					);
		const startPad = placement.startPad ?? autoPadAnchor(padCenters.start, '1', netNameFromVoltage(base.voltageV), padDiameterMm);
		const endPad = placement.endPad ?? autoPadAnchor(padCenters.end, '2', netNameFromVoltage(base.voltageV), padDiameterMm);
		const next: HeaterRouteParams = {
			...base,
			area: boardArea,
			areaShape: setup.areaShape,
			ntcKeepouts: placement.ntcKeepouts,
			startPoint: startPad.point,
			endPoint: endPad.point,
			startPad,
			endPad,
			netName: netNameFromVoltage(base.voltageV),
		};
		applyParamsToForm(next);
		if (paramsCacheKey(next) !== paramsCacheKey(base))
			lastRefreshCache = undefined;
		currentTraceShapeAvailability = updateTraceShapeOptions(next);
		renderIssues([]);
		setStaleStatus();
		updateButtons();
		await nextPaint();
		for (const warningKey of setup.warnings.filter(warningKey => !SUPPRESSED_SETUP_TOAST_WARNINGS.has(warningKey))) {
			showToast(t(warningKey));
		}
		if (showLoadedToast) {
			showToast(t('heater.toast.selectionLoaded'));
		}
		return next;
	}
	catch (error) {
		showToast(errorMessage(error));
		return undefined;
	}
}

async function prepareExistingBoardForGenerate(): Promise<HeaterRouteParams | undefined> {
	return loadBoardAndPadsFromCanvas(false);
}

async function commitExistingPadRings(params: HeaterRouteParams): Promise<string[]> {
	if (params.customPadPositions) {
		await assignExistingPadNets([params.startPad, params.endPad].filter((pad): pad is PadAnchor => Boolean(pad)), params.netName);
		return [];
	}
	const pads = [params.startPad, params.endPad].filter((pad): pad is PadAnchor => Boolean(pad));
	const padIds = await createRoundPads(pads, params.netName);
	pads.forEach((pad, index) => {
		if (padIds[index]) {
			pad.primitiveId = padIds[index];
		}
	});
	const ringIds = await createPadRings(pads, params.netName);
	return [...padIds, ...ringIds];
}

function usesFreeEndpointPadMode(): boolean {
	const usesBoardPlacement = setupModeValue() === 'existing' && (input('customPadPositions').checked || input('ntcEnabled').checked);
	if (usesBoardPlacement || traceShapeModeValue() === 'gridExpansion') {
		return false;
	}
	const side = select('terminalSide').value;
	return side === 'diagonal' || side === 'sameSide';
}

function planExistingFreeEndpointPads(
	params: HeaterRouteParams,
	lineWidthMm = params.lineWidthMm,
): {
	route: HeaterRouteResult;
	params: HeaterRouteParams;
} {
	const bounds = params.areaShape.bounds;
	const plan = planAutoBoardSetup(params, {
		lineWidthMm,
		boardWidthMm: bounds.width,
		boardHeightMm: bounds.height,
		fixedBoardSize: true,
		boardEdgeClearanceMm: 0,
		padDiameterMm: autoBoardPadDiameterInputMm(lineWidthMm),
		terminalSide: select('terminalSide').value as AutoBoardTerminalSide,
		origin: { x: bounds.left, y: bounds.top },
	});
	return {
		route: plan.route,
		params: {
			...plan.params,
			area: params.area,
			areaShape: params.areaShape,
			netName: params.netName,
		},
	};
}

async function commitExistingFreeEndpointPads(params: HeaterRouteParams): Promise<{
	ids: string[];
	route: HeaterRouteResult;
	params: HeaterRouteParams;
}> {
	const planned = planExistingFreeEndpointPads(params, params.lineWidthMm);
	const ids = await commitExistingPadRings(planned.params);
	return {
		ids,
		route: planned.route,
		params: planned.params,
	};
}

function autoBoardMaterial(params: HeaterRouteParams): MaterialDefinition {
	return {
		...(MATERIALS[params.materialPreset] ?? MATERIALS[AUTO_RECOMMENDED_MATERIAL_PRESET]),
		thicknessMm: params.materialThicknessMm,
		resistivity: params.materialResistivity,
	};
}

function autoPadAnchor(point: Point, padNumber: '1' | '2', netName: string, diameterMm: number): PadAnchor {
	return {
		point,
		primitiveId: `auto-${padNumber}`,
		padNumber,
		netName,
		diameterMm,
		isRound: true,
	};
}

function clampPadCenterToRectBoard(point: Point, area: RectArea, padDiameterMm: number): Point {
	const radiusMm = padOuterRadiusFromDiameterMm(padDiameterMm);
	const left = Math.min(area.x1, area.x2) + radiusMm;
	const right = Math.max(area.x1, area.x2) - radiusMm;
	const top = Math.min(area.y1, area.y2) + radiusMm;
	const bottom = Math.max(area.y1, area.y2) - radiusMm;
	if (left > right || top > bottom) {
		return point;
	}
	return {
		x: Math.min(Math.max(point.x, left), right),
		y: Math.min(Math.max(point.y, top), bottom),
	};
}

function padRingLineWidthFromDiameterMm(padDiameterMm: number): number {
	return padDiameterMm < NARROW_PAD_DIAMETER_THRESHOLD_MM
		? NARROW_PAD_RING_LINE_WIDTH_MM
		: PAD_RING_LINE_WIDTH_MM;
}

function padOuterRadiusFromDiameterMm(padDiameterMm: number): number {
	return Math.max(0, padDiameterMm / 2 + padRingLineWidthFromDiameterMm(padDiameterMm));
}

function circularPadCenters(
	side: AutoBoardTerminalSide,
	center: Point,
	radiusMm: number,
	padCenterInsetMm: number,
	padCenterGapMm: number,
): { start: Point; end: Point } {
	const halfGap = padCenterGapMm / 2;
	const innerRadius = Math.max(0, radiusMm - padCenterInsetMm);
	const axisOffset = Math.sqrt(Math.max(0, innerRadius * innerRadius - halfGap * halfGap));
	if (side === 'diagonal') {
		return {
			start: { x: center.x - axisOffset, y: center.y - halfGap },
			end: { x: center.x + axisOffset, y: center.y + halfGap },
		};
	}
	if (side === 'sameSide') {
		return {
			start: { x: center.x - axisOffset, y: center.y - halfGap },
			end: { x: center.x + axisOffset, y: center.y - halfGap },
		};
	}
	if (side === 'right') {
		return {
			start: { x: center.x + axisOffset, y: center.y - halfGap },
			end: { x: center.x + axisOffset, y: center.y + halfGap },
		};
	}
	if (side === 'top') {
		return {
			start: { x: center.x - halfGap, y: center.y + axisOffset },
			end: { x: center.x + halfGap, y: center.y + axisOffset },
		};
	}
	if (side === 'bottom') {
		return {
			start: { x: center.x - halfGap, y: center.y - axisOffset },
			end: { x: center.x + halfGap, y: center.y - axisOffset },
		};
	}
	return {
		start: { x: center.x - axisOffset, y: center.y - halfGap },
		end: { x: center.x - axisOffset, y: center.y + halfGap },
	};
}

function rectangularPadCentersForBounds(
	side: AutoBoardTerminalSide,
	bounds: NonNullable<HeaterRouteParams['areaShape']>['bounds'],
	padCenterInsetMm: number,
	padCenterGapMm: number,
): { start: Point; end: Point } {
	const halfGap = padCenterGapMm / 2;
	if (side === 'diagonal') {
		return {
			start: { x: bounds.left + padCenterInsetMm, y: bounds.top + padCenterInsetMm },
			end: { x: bounds.right - padCenterInsetMm, y: bounds.bottom - padCenterInsetMm },
		};
	}
	if (side === 'sameSide') {
		return {
			start: { x: bounds.left + padCenterInsetMm, y: bounds.top + padCenterInsetMm },
			end: { x: bounds.right - padCenterInsetMm, y: bounds.top + padCenterInsetMm },
		};
	}
	if (side === 'right') {
		return {
			start: { x: bounds.right - padCenterInsetMm, y: bounds.centerY - halfGap },
			end: { x: bounds.right - padCenterInsetMm, y: bounds.centerY + halfGap },
		};
	}
	if (side === 'top') {
		return {
			start: { x: bounds.centerX - halfGap, y: bounds.bottom - padCenterInsetMm },
			end: { x: bounds.centerX + halfGap, y: bounds.bottom - padCenterInsetMm },
		};
	}
	if (side === 'bottom') {
		return {
			start: { x: bounds.centerX - halfGap, y: bounds.top + padCenterInsetMm },
			end: { x: bounds.centerX + halfGap, y: bounds.top + padCenterInsetMm },
		};
	}
	return {
		start: { x: bounds.left + padCenterInsetMm, y: bounds.centerY - halfGap },
		end: { x: bounds.left + padCenterInsetMm, y: bounds.centerY + halfGap },
	};
}

function plannedAutoBoardParams(): HeaterRouteParams | undefined {
	const collectedParams = collectParams();
	if (!canCreateBoardSetup(collectedParams)) {
		showInfo(t('heater.error.noSpacingSolution'));
		return undefined;
	}
	const material = autoBoardMaterial(collectedParams);
	const boardWidthMm = numberValue('boardWidthMm', Math.abs(collectedParams.area.x2 - collectedParams.area.x1));
	const boardHeightMm = numberValue('boardHeightMm', Math.abs(collectedParams.area.y2 - collectedParams.area.y1));
	const boardArea: RectArea = {
		x1: 0,
		y1: 0,
		x2: boardWidthMm,
		y2: boardHeightMm,
	};
	const padDiameterMm = autoBoardPadDiameterInputMm(collectedParams.lineWidthMm);
	const boardEdgeClearanceMm = 2;
	const targetPitchMm = collectedParams.lineWidthMm + preferredWireSpacingMm(collectedParams, collectedParams.lineWidthMm);
	const terminalSide = select('terminalSide').value as AutoBoardTerminalSide;
	const terminalCrossLengthMm = terminalSide === 'top' || terminalSide === 'bottom'
		? boardWidthMm
		: boardHeightMm;
	const padCenterInsetMm = Math.max(
		edgeBalancedCenterInsetMm(collectedParams.lineWidthMm, terminalCrossLengthMm, targetPitchMm),
		padOuterRadiusFromDiameterMm(padDiameterMm) + collectedParams.lineWidthMm + boardEdgeClearanceMm,
	);
	const padCenterGapMm = Math.max(padDiameterMm + boardEdgeClearanceMm, padDiameterMm * 2);
	const centerX = boardWidthMm / 2;
	const centerY = boardHeightMm / 2;
	const halfGap = padCenterGapMm / 2;
	const padCenters = (() => {
		if (terminalSide === 'diagonal') {
			return {
				start: { x: padCenterInsetMm, y: padCenterInsetMm },
				end: { x: boardWidthMm - padCenterInsetMm, y: boardHeightMm - padCenterInsetMm },
			};
		}
		if (terminalSide === 'sameSide') {
			return {
				start: { x: padCenterInsetMm, y: padCenterInsetMm },
				end: { x: boardWidthMm - padCenterInsetMm, y: padCenterInsetMm },
			};
		}
		if (terminalSide === 'right') {
			return {
				start: { x: boardWidthMm - padCenterInsetMm, y: centerY - halfGap },
				end: { x: boardWidthMm - padCenterInsetMm, y: centerY + halfGap },
			};
		}
		if (terminalSide === 'top') {
			return {
				start: { x: centerX - halfGap, y: boardHeightMm - padCenterInsetMm },
				end: { x: centerX + halfGap, y: boardHeightMm - padCenterInsetMm },
			};
		}
		if (terminalSide === 'bottom') {
			return {
				start: { x: centerX - halfGap, y: padCenterInsetMm },
				end: { x: centerX + halfGap, y: padCenterInsetMm },
			};
		}
		return {
			start: { x: padCenterInsetMm, y: centerY - halfGap },
			end: { x: padCenterInsetMm, y: centerY + halfGap },
		};
	})();
	const safePadCenters = {
		start: clampPadCenterToRectBoard(padCenters.start, boardArea, padDiameterMm),
		end: clampPadCenterToRectBoard(padCenters.end, boardArea, padDiameterMm),
	};
	const startPad = autoPadAnchor(safePadCenters.start, '1', collectedParams.netName, padDiameterMm);
	const endPad = autoPadAnchor(safePadCenters.end, '2', collectedParams.netName, padDiameterMm);
	return {
		...collectedParams,
		area: boardArea,
		areaShape: rectToAreaShape(boardArea, 'selected'),
		startPoint: startPad.point,
		endPoint: endPad.point,
		startPad,
		endPad,
		optimizationMode: 'resistance',
		materialPreset: material.preset,
		materialThicknessMm: material.thicknessMm,
		materialResistivity: material.resistivity,
	};
}

function plannedCircularBoardParams(): HeaterRouteParams | undefined {
	const collectedParams = collectParams();
	if (!canCreateBoardSetup(collectedParams)) {
		showInfo(t('heater.error.noSpacingSolution'));
		return undefined;
	}
	const diameterMm = circleDiameterValue(collectedParams.area);
	if (!Number.isFinite(diameterMm) || diameterMm <= 0) {
		showInfo(t('heater.error.noSpacingSolution'));
		return undefined;
	}
	const radiusMm = diameterMm / 2;
	const material = autoBoardMaterial(collectedParams);
	const boardArea: RectArea = {
		x1: 0,
		y1: 0,
		x2: diameterMm,
		y2: diameterMm,
	};
	const padDiameterMm = autoBoardPadDiameterInputMm(collectedParams.lineWidthMm);
	const boardEdgeClearanceMm = 2;
	const routeMarginMm = autoBoardRouteMarginMm({ ...collectedParams, marginMm: boardEdgeClearanceMm }, boardArea);
	const padCenterInsetMm = routeMarginMm + collectedParams.lineWidthMm / 2;
	const pitchMm = Math.max(collectedParams.lineWidthMm + preferredWireSpacingMm(collectedParams, collectedParams.lineWidthMm), 0.001);
	const padCenterGapMm = Math.max(padDiameterMm + pitchMm, padDiameterMm * 2, pitchMm);
	if (radiusMm - padCenterInsetMm <= padCenterGapMm / 2) {
		showInfo(t('heater.error.noSpacingSolution'));
		return undefined;
	}
	const center = { x: radiusMm, y: radiusMm };
	const padCenters = circularPadCenters(
		select('terminalSide').value as AutoBoardTerminalSide,
		center,
		radiusMm,
		padCenterInsetMm,
		padCenterGapMm,
	);
	const startPad = autoPadAnchor(padCenters.start, '1', collectedParams.netName, padDiameterMm);
	const endPad = autoPadAnchor(padCenters.end, '2', collectedParams.netName, padDiameterMm);
	return {
		...collectedParams,
		area: boardArea,
		areaShape: circleAreaShape(center, radiusMm),
		startPoint: startPad.point,
		endPoint: endPad.point,
		startPad,
		endPad,
		optimizationMode: 'resistance',
		traceShapeMode: 'circular',
		materialPreset: material.preset,
		materialThicknessMm: material.thicknessMm,
		materialResistivity: material.resistivity,
	};
}

function plannedAutoSetupParams(): HeaterRouteParams | undefined {
	const collectedParams = collectParams();
	if (setupModeValue() !== 'auto') {
		return undefined;
	}
	return collectedParams.traceShapeMode === 'circular'
		? plannedCircularBoardParams()
		: plannedAutoBoardParams();
}

function _prepareAutoBoardForGenerate(): boolean {
	const next = plannedAutoSetupParams();
	if (!next) {
		return false;
	}
	applyParamsToForm(next);
	lastRefreshCache = undefined;
	currentTraceShapeAvailability = updateTraceShapeOptions(next);
	renderIssues([]);
	setStaleStatus();
	updateAutoBoardSummary(next);
	return true;
}

async function commitAutoBoardSetupForCalculation(calculation: CalculationResult): Promise<{
	ids: string[];
	route: HeaterRouteResult;
	params: HeaterRouteParams;
}> {
	const selectedLineWidthMm = lastParallelLiteResult?.recommendation.lineWidthMm
		|| calculation.route.metrics.actualLineWidthMm
		|| calculation.params.lineWidthMm;
	const created = await createAutoBoardSetup(calculation.params, {
		lineWidthMm: selectedLineWidthMm,
		boardWidthMm: Math.abs(calculation.params.area.x2 - calculation.params.area.x1),
		boardHeightMm: Math.abs(calculation.params.area.y2 - calculation.params.area.y1),
		fixedBoardSize: true,
		boardEdgeClearanceMm: 2,
		padDiameterMm: autoBoardPadDiameterInputMm(selectedLineWidthMm),
		terminalSide: select('terminalSide').value as AutoBoardTerminalSide,
	});
	return {
		ids: [...created.boardOutlineIds, ...created.padIds, ...created.padRingIds],
		route: created.plan.route,
		params: created.plan.params,
	};
}

async function commitAutoBoardSetupForCandidate(candidate: MaterialComparisonCandidate): Promise<{
	ids: string[];
	params: HeaterRouteParams;
	route: HeaterRouteResult;
} | undefined> {
	const calculation = candidate.calculation;
	if (!calculation) {
		return undefined;
	}
	const selectedLineWidthMm = candidate.parallelResult?.recommendation.lineWidthMm
		|| calculation.route.metrics.actualLineWidthMm
		|| candidate.lineWidthMm
		|| calculation.params.lineWidthMm;
	const created = await createAutoBoardSetup(calculation.params, {
		lineWidthMm: selectedLineWidthMm,
		boardWidthMm: Math.abs(calculation.params.area.x2 - calculation.params.area.x1),
		boardHeightMm: Math.abs(calculation.params.area.y2 - calculation.params.area.y1),
		fixedBoardSize: true,
		boardEdgeClearanceMm: 2,
		padDiameterMm: autoBoardPadDiameterInputMm(selectedLineWidthMm),
		terminalSide: select('terminalSide').value as AutoBoardTerminalSide,
	});
	return { ids: [...created.boardOutlineIds, ...created.padIds, ...created.padRingIds], params: created.plan.params, route: created.plan.route };
}

async function generateMaterialComparisonCandidate(candidateIndex: number): Promise<void> {
	const candidate = lastMaterialComparison[candidateIndex];
	if (!candidate || !materialComparisonCandidateGeneratable(candidate) || !candidate.calculation) {
		showInfo(t('heater.error.noSpacingSolution'));
		return;
	}
	let calculation = candidate.calculation;
	await withBusy(async () => {
		const setupIds: string[] = [];
		const autoSetupMode = setupModeValue() === 'auto';
		if (autoSetupMode) {
			await clearGenerated(false);
			const setup = await commitAutoBoardSetupForCandidate(candidate);
			if (!setup)
				throw new Error('heater.error.noSpacingSolution');
			setupIds.push(...setup.ids);
			if (!candidate.parallelResult && (setup.params.traceShapeMode === 'serpentine' || setup.params.traceShapeMode === 'auto')) {
				calculation = calculateSingleLineResultFromRoute(setup.params, [], setup.route);
				candidate.calculation = calculation;
			}
			if (setupIds.length === 0) {
				throw new Error('heater.error.noSpacingSolution');
			}
		}
		else if (!await prepareExistingBoardForGenerate()) {
			return;
		}
		else {
			const latest = collectParams();
			if (!candidate.parallelResult) {
				const params: HeaterRouteParams = {
					...calculation.params,
					area: latest.area,
					areaShape: latest.areaShape,
					customPadPositions: latest.customPadPositions,
					useNtcKeepouts: latest.useNtcKeepouts,
					ntcKeepouts: latest.ntcKeepouts,
					startPoint: latest.startPoint,
					endPoint: latest.endPoint,
					startPad: latest.startPad,
					endPad: latest.endPad,
				};
				calculation = calculateSingleLineResult(params, []);
				candidate.calculation = calculation;
			}
			else if (latest.ntcKeepouts?.length || latest.customPadPositions) {
				throw new Error('heater.error.placementChanged');
			}
			await clearGenerated(false);
			if (usesFreeEndpointPadMode()) {
				const existingSetup = await commitExistingFreeEndpointPads(calculation.params);
				setupIds.push(...existingSetup.ids);
				candidate.calculation = {
					...calculation,
					params: existingSetup.params,
					route: existingSetup.route,
				};
				calculation = candidate.calculation;
			}
			else {
				setupIds.push(...await commitExistingPadRings(collectParams()));
			}
		}
		let ids: string[];
		assertNtcClearance(collectParams(), calculation.route);
		assertSerpentinePadClearance(calculation.params, calculation.route);
		assertRouteClearance(calculation.route.segments, calculation.route.metrics.actualLineWidthMm, calculation.route.metrics.wireSpacingMm);
		if (candidate.parallelResult) {
			const output = outputForNet(candidate.parallelResult.output, calculation.params.netName);
			ids = await createTrackGroups(output.groups);
		}
		else {
			const segments = segmentsForPcbOutput(calculation);
			ids = await createTrackSegments(
				segments,
				calculation.route.metrics.actualLineWidthMm,
				calculation.params.netName,
			);
		}
		if (ids.length === 0) {
			throw new Error('heater.error.noSpacingSolution');
		}
		ids = [...setupIds, ...ids];
		generatedIds = ids;
		await setStoredIds('generated', ids);
		lastParallelLiteResult = candidate.parallelResult;
		lastMaterialComparison = lastMaterialComparison.map((item, index) => ({
			...item,
			selected: index === candidateIndex,
		}));
		renderMaterialComparisonDialog();
		if (candidate.parallelResult) {
			renderParallelLiteResult(candidate.parallelResult, calculation.params);
		}
		else {
			renderCalculation(calculation);
		}
		updateButtons();
		showToast(t('heater.toast.generateDone'));
		maybeShowLineWidthSpacingAdvice(calculation.route);
	}, 'generateRoute');
}

async function handleGenerate(): Promise<void> {
	await withBusy(async () => {
		const startedAt = performance.now();
		profileLog('handleGenerate:start', {
			setupMode: setupModeValue(),
			autoRecommend: isAutoMaterialRecommendationSelected(),
		});
		const setupIds: string[] = [];
		const autoSetupMode = setupModeValue() === 'auto';
		const existingPreparedParams = autoSetupMode ? undefined : await prepareExistingBoardForGenerate();
		if (!autoSetupMode && !existingPreparedParams) {
			profileDone('handleGenerate:existingPrepareSkipped', startedAt);
			return;
		}
		profileLog('handleGenerate:getCalculation:start');
		const calculation = await getCalculationForCurrentParams('generateRoute', Boolean(existingPreparedParams));
		profileLog('handleGenerate:getCalculation:done', {
			hasCalculation: Boolean(calculation),
			resistanceOhm: calculation ? round(calculation.electrical.equivalentResistanceOhm, 2) : undefined,
		});
		if (!calculation || hasBlockingIssue(calculation.issues)) {
			if (calculation) {
				renderIssues(calculation.issues);
				const firstBlockingIssue = calculation.issues.find(issue => issue.level === 'error');
				const message = firstBlockingIssue ? issueText(firstBlockingIssue) : t('heater.error.noSpacingSolution');
				traceShapeModeValue() === 'gridExpansion' ? showToast(message) : showInfo(message);
			}
			else {
				traceShapeModeValue() === 'gridExpansion' ? showToast(t('heater.error.noSpacingSolution')) : showInfo(t('heater.error.noSpacingSolution'));
			}
			profileDone('handleGenerate:noCalculation', startedAt);
			return;
		}
		profileLog('handleGenerate:clear:start');
		await clearGenerated(false);
		profileLog('handleGenerate:clear:done');
		let outputRoute = calculation.route;
		let outputParams = calculation.params;
		if (autoSetupMode) {
			profileLog('handleGenerate:commitAutoBoard:start');
			try {
				const autoBoardSetup = await commitAutoBoardSetupForCalculation(calculation);
				setupIds.push(...autoBoardSetup.ids);
				outputRoute = autoBoardSetup.route;
				outputParams = autoBoardSetup.params;
			}
			catch (error) {
				profileLog('handleGenerate:commitAutoBoard:error', { error: errorMessage(error) });
				throw error;
			}
			profileLog('handleGenerate:commitAutoBoard:done', { ids: setupIds.length });
			if (setupIds.length === 0) {
				throw new Error('heater.error.noSpacingSolution');
			}
		}
		else {
			profileLog('handleGenerate:commitExistingPadRings:start');
			if (usesFreeEndpointPadMode()) {
				const existingSetup = await commitExistingFreeEndpointPads(calculation.params);
				setupIds.push(...existingSetup.ids);
				outputRoute = existingSetup.route;
				outputParams = existingSetup.params;
			}
			else {
				setupIds.push(...await commitExistingPadRings(calculation.params));
			}
			profileLog('handleGenerate:commitExistingPadRings:done', { ids: setupIds.length });
		}
		let ids: string[];
		assertNtcClearance(outputParams, outputRoute);
		assertSerpentinePadClearance(outputParams, outputRoute);
		assertGridPlacementInvariants(outputParams, outputRoute);
		assertRouteClearance(outputRoute.segments, outputRoute.metrics.actualLineWidthMm, outputRoute.metrics.wireSpacingMm);
		if (
			calculation.params.traceShapeMode !== 'gridExpansion'
			&& !outputParams.ntcKeepouts?.length
			&& !outputParams.customPadPositions
			&& lastParallelLiteResult
			&& _parallelResultImprovesResistance(calculation, lastParallelLiteResult)
		) {
			profileLog('handleGenerate:createTrackGroups:start', { groups: lastParallelLiteResult.output.groups.length });
			const output = outputForNet(lastParallelLiteResult.output, calculation.params.netName);
			ids = await createTrackGroups(output.groups);
		}
		else {
			const segments = outputRoute.segments;
			const lineWidthMm = outputRoute.metrics.actualLineWidthMm;
			profileLog('handleGenerate:createTrackSegments:start', { segments: segments.length });
			ids = await createTrackSegments(
				segments,
				lineWidthMm,
				outputParams.netName,
			);
		}
		profileLog('handleGenerate:createTracks:done', { ids: ids.length });
		if (ids.length === 0) {
			throw new Error('heater.error.noSpacingSolution');
		}
		ids = [...setupIds, ...ids];
		if (ids.length === 0) {
			throw new Error('heater.error.noSpacingSolution');
		}
		generatedIds = ids;
		await setStoredIds('generated', ids);
		if (outputRoute !== calculation.route || outputParams !== calculation.params) {
			const outputCalculation = calculateSingleLineResultFromRoute(outputParams, validateParams(outputParams), outputRoute);
			renderCalculation(outputCalculation);
		}
		updateButtons();
		await nextPaint();
		showToast(t('heater.toast.generateDone'));
		maybeShowLineWidthSpacingAdvice(outputRoute);
		profileDone('handleGenerate:done', startedAt, { ids: ids.length });
	}, 'generateRoute');
}

function manualPad(point: { x: number; y: number }, kind: 'start' | 'end'): PadAnchor {
	return {
		point,
		primitiveId: `manual-${kind}`,
		padNumber: kind === 'start' ? 'Manual Start' : 'Manual End',
		netName: netNameFromVoltage(numberValue('voltageV', currentParams.voltageV)),
	};
}

async function handlePick(target: 'areaA' | 'areaB' | 'start' | 'end'): Promise<void> {
	await withBusy(async () => {
		const position = await getMousePositionMm();
		if (!position) {
			showInfo(t('heater.error.mouseOutside'));
			return;
		}
		if (target === 'areaA') {
			setNumber('areaX1', position.x);
			setNumber('areaY1', position.y);
		}
		if (target === 'areaB') {
			setNumber('areaX2', position.x);
			setNumber('areaY2', position.y);
		}
		if (target === 'start') {
			setNumber('startX', position.x);
			setNumber('startY', position.y);
			currentParams.startPad = manualPad(position, 'start');
		}
		if (target === 'end') {
			setNumber('endX', position.x);
			setNumber('endY', position.y);
			currentParams.endPad = manualPad(position, 'end');
		}
		cancelScheduledCalculationRefresh();
		lastRefreshCache = undefined;
		currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
		renderIssues([]);
		setStaleStatus();
		updateButtons();
	});
}

async function handleCalculateResult(): Promise<void> {
	await getCalculationForCurrentParams('calculateResult');
}

async function handleClearGenerated(): Promise<void> {
	const confirmed = await confirmDialog(t('heater.confirm.clearGenerated'));
	if (!confirmed) {
		return;
	}
	await withBusy(async () => {
		await clearGenerated(true);
	}, 'clearGenerated');
}

function bindEvents(): void {
	document.querySelectorAll('input, select').forEach((element) => {
		element.addEventListener('input', () => {
			handleParameterInputChange(element);
		});
		element.addEventListener('change', () => {
			handleParameterInputChange(element);
		});
	});
	button('calculateResult').addEventListener('click', () => void handleCalculateResult());
	optionalButton('compareMaterials')?.addEventListener('click', () => void showMaterialComparison());
	optionalButton('closeMaterialComparison')?.addEventListener('click', () => closeMaterialComparison());
	button('generateRoute').addEventListener('click', () => void handleGenerate());
	button('clearGenerated').addEventListener('click', () => void handleClearGenerated());
	optionalButton('pickAreaA')?.addEventListener('click', () => void handlePick('areaA'));
	optionalButton('pickAreaB')?.addEventListener('click', () => void handlePick('areaB'));
	optionalButton('pickStart')?.addEventListener('click', () => void handlePick('start'));
	optionalButton('pickEnd')?.addEventListener('click', () => void handlePick('end'));
}

async function init(): Promise<void> {
	translateStaticText();
	populateMaterialOptions();
	generatedIds = getStoredIds('generated');
	const stored = getStoredParams<HeaterRouteParams>();
	applyParamsToForm(mergeStoredParams(stored));
	updateAutoBoardSummary(currentParams);
	bindEvents();
	currentTraceShapeAvailability = updateTraceShapeOptions(currentParams);
	lastParallelLiteResult = undefined;
	lastMaterialComparison = [];
	lastRefreshCache = undefined;
	renderIssues([]);
	resetResults();
	setStaleStatus();
	updateButtons();
}

void init();
