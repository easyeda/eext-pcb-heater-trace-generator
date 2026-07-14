/**
 * PCB 适配层的共享常量。
 *
 * 这里集中 EasyEDA 图层、面板和插件存储 key，避免各模块各自硬编码。
 */
export const PANEL_ID = 'heater-route-panel';
export const PREVIEW_IDS_KEY = 'heater.previewPrimitiveIds';
export const GENERATED_IDS_KEY = 'heater.generatedPrimitiveIds';
export const PARAMS_KEY = 'heater.lastParams';
export const BOARD_OUTLINE_LINE_LAYER = EPCB_LayerId.BOARD_OUTLINE;
export const BOARD_OUTLINE_REGION_LAYER = EPCB_LayerId.BOARD_OUTLINE as unknown as TPCB_LayersOfRegion;
export const SELECTION_READ_TIMEOUT_MS = 5000;
