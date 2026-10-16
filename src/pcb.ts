/**
 * PCB 适配层的稳定入口。
 *
 * 其它插件代码仍然从 `src/pcb` 导入；具体实现按职责拆到 `src/pcb/` 子模块中。
 */
export { createAutoBoardSetup } from './pcb/autoBoard';
export { assertPcbDocument, getMousePositionMm, runDrcCheck } from './pcb/document';
export { readBoardOutlineAreaShape } from './pcb/outline';
export { createPadRings } from './pcb/padRings';
export { assignExistingPadNets, createRoundPads } from './pcb/pads';
export { readBoardPlacement } from './pcb/placement';
export { readSelectedHeatingSetup } from './pcb/selection';
export { getStoredIds, getStoredParams, setStoredIds, setStoredParams } from './pcb/storage';
export { createTrackGroups, createTrackSegments, removePrimitives, removeTrackPrimitivesByNet } from './pcb/tracks';
export { confirmDialog, openHeaterPanel, showInfo, showToast } from './pcb/ui';
