export interface Point {
	x: number;
	y: number;
}

export interface RectArea {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

export interface Bounds {
	left: number;
	right: number;
	top: number;
	bottom: number;
	width: number;
	height: number;
	centerX: number;
	centerY: number;
}

export type BoardLayer = 'top' | 'bottom';
export type SegmentRole = 'heater' | 'lead';
export type SpacingMode = 'auto' | 'manual';
export type LineWidthMode = 'auto' | 'fixed';
export type OptimizationMode = 'resistance' | 'area' | 'power';
export type TraceShapeMode = 'auto' | 'serpentine' | 'circular' | 'gridExpansion';
export type Orientation = 'horizontal' | 'vertical';
export type CornerStyle = 'right-angle' | 'chamfer-45' | 'arc';
export type CoolingScene = 'sealed' | 'natural' | 'forced-air';
export type ProductType = 'pi' | 'silicone' | 'custom';
export type MaterialPreset = 'cu' | 'sus304' | 'fecral' | 'brass' | 'constantan' | 'custom';
export type AreaSource = 'default' | 'selected' | 'manual';

export interface HeatingAreaShape {
	kind: 'polygon';
	rings: Point[][];
	bounds: Bounds;
	source: AreaSource;
}

export interface PadAnchor {
	point: Point;
	primitiveId: string;
	padNumber: string;
	netName?: string;
	layer?: string | number;
	diameterMm?: number;
	keepoutDiameterMm?: number;
	isExisting?: boolean;
	isRound?: boolean;
}

export interface SelectedHeatingSetup {
	areaShape: HeatingAreaShape;
	startPad?: PadAnchor;
	endPad?: PadAnchor;
	netName: string;
	warnings: string[];
}

export interface Segment {
	start: Point;
	end: Point;
	layer: BoardLayer;
	role: SegmentRole;
	allowArcInPolyline?: boolean;
}

export interface HeaterRouteParams {
	customPadPositions?: boolean;
	useNtcKeepouts?: boolean;
	ntcKeepouts?: Array<{
		primitiveId: string;
		center: Point;
		widthMm: number;
		heightMm: number;
		clearanceMm: number;
	}>;
	area: RectArea;
	areaShape: HeatingAreaShape;
	startPoint: Point;
	endPoint: Point;
	startPad?: PadAnchor;
	endPad?: PadAnchor;
	spacingMode: SpacingMode;
	lineWidthMode: LineWidthMode;
	optimizationMode: OptimizationMode;
	traceShapeMode: TraceShapeMode;
	lineWidthMm: number;
	manualSpacingMm: number;
	minSpacingMm: number;
	marginMm: number;
	voltageV: number;
	targetPowerW: number;
	productType: ProductType;
	materialPreset: MaterialPreset;
	materialThicknessMm: number;
	materialResistivity: number;
	groupCount: number;
	doubleLayer: boolean;
	cornerStyle: CornerStyle;
	ambientTemperatureC: number;
	coolingScene: CoolingScene;
	netName: string;
	ignorePadLeadChannel?: boolean;
	freeRouteEndpoints?: boolean;
	forcedOrientation?: Orientation;
}

export interface SpacingOption {
	orientation: Orientation;
	count: number;
	pitchMm: number;
	spacingMm: number;
	targetLengthMm: number;
	estimatedLengthMm: number;
	estimatedResistanceOhm: number;
	estimatedPowerW: number;
	powerErrorRatio: number;
	leadLengthMm: number;
	valid: boolean;
	warnings: string[];
}

export interface RouteMetrics {
	areaWidthMm: number;
	areaHeightMm: number;
	usableWidthMm: number;
	usableHeightMm: number;
	heatingAreaMm2: number;
	rowCount: number;
	orientation: Orientation;
	pitchMm: number;
	spacingMm: number;
	centerLineSpacingMm: number;
	wireSpacingMm: number;
	safeMarginMm: number;
	targetResistanceOhm: number;
	sopRatio: number;
	theoreticalLengthMm: number;
	actualLineWidthMm: number;
	longestSegmentMm: number;
	singleLayerHeaterLengthMm: number;
	singleLayerLeadLengthMm: number;
	singleLayerLengthMm: number;
	totalLengthMm: number;
	fillRate: number;
	targetLengthMm: number;
}

export interface HeaterRouteResult {
	segments: Segment[];
	topLayerSegments: Segment[];
	bottomLayerSegments: Segment[];
	metrics: RouteMetrics;
	spacingOption: SpacingOption;
	warnings: string[];
}

export interface TrackGroup {
	id: string;
	kind: 'branch-serpentine' | 'positive-busbar' | 'negative-busbar';
	branchId?: string;
	netName: string;
	lineWidthMm: number;
	segments: Segment[];
}

export interface TrackOutput {
	groups: TrackGroup[];
	allSegments: Segment[];
	warnings: string[];
}

export interface ElectricalResult {
	targetResistanceOhm: number;
	singleLayerResistanceOhm: number;
	equivalentResistanceOhm: number;
	temperatureCompensatedResistanceOhm: number;
	totalCurrentA: number;
	layerCurrentA: number;
	powerW: number;
	voltageDropV: number;
	currentDensityAmm2: number;
	powerErrorRatio: number;
}

export interface ThermalResult {
	heatTransferCoefficient: number;
	deltaTemperatureC: number;
	workingTemperatureC: number;
	temperatureWarning: boolean;
}

export interface ValidationIssue {
	field?: string;
	messageKey: string;
	level: 'error' | 'warning';
	args?: Array<string | number>;
}

export interface TraceShapeAvailability {
	mode: TraceShapeMode;
	available: boolean;
	reasonKey?: string;
	args?: Array<string | number>;
	estimatedPowerW?: number;
	powerErrorRatio?: number;
}

export interface CalculationResult {
	params: HeaterRouteParams;
	route: HeaterRouteResult;
	electrical: ElectricalResult;
	thermal: ThermalResult;
	issues: ValidationIssue[];
}

export interface AutoBoardSetupOptions {
	lineWidthMm?: number;
	boardWidthMm?: number;
	boardHeightMm?: number;
	fixedBoardSize?: boolean;
	boardEdgeClearanceMm?: number;
	padDiameterMm?: number;
	padDrillMm?: number;
	padToPadMinGapMm?: number;
	terminalSide?: AutoBoardTerminalSide;
	aspectRatios?: number[];
	origin?: Point;
}

export type AutoBoardTerminalSide = 'left' | 'right' | 'top' | 'bottom' | 'diagonal' | 'sameSide';
export type AutoBoardShape = 'rectangular' | 'circular';

export interface PlannedPad {
	anchor: PadAnchor;
	diameterMm: number;
	drillMm: number;
}

export interface AutoBoardSetupPlan {
	params: HeaterRouteParams;
	boardArea: RectArea;
	heatingArea: RectArea;
	boardShape: AutoBoardShape;
	boardOutlineShape: HeatingAreaShape;
	startPad: PlannedPad;
	endPad: PlannedPad;
	targetResistanceOhm: number;
	targetLineLengthMm: number;
	actualLineLengthMm: number;
	estimatedPowerW: number;
	powerErrorRatio: number;
	boardEdgeClearanceMm: number;
	route: HeaterRouteResult;
	warnings: string[];
}
