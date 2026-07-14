# 自动矩形板框重构交接文档

日期：2026-07-06

## 当前目标

这次重构只聚焦自动矩形生成流程，读取已有板框流程必须保持隔离。

自动矩形流程期望是：

1. 用户输入板宽、板高、电压、目标功率，并选择焊盘位置。
2. 程序直接使用用户输入的宽高生成一个虚拟矩形板框和两个虚拟焊盘。
3. 在这个固定板框内，遍历材料、线宽、单线/并联布线方案。
4. 所有候选先用本地虚拟布线计算，不立即调用 EasyEDA SDK 画到真实画布。
5. 排序以“电阻最接近目标电阻”为第一优先级；如果误差接近，再比较覆盖率。
6. 如果没有方案能进入 5% 电阻误差，也必须返回最接近的方案，而不是直接失败。
7. 用户点击生成，或在方案对比弹窗中点击某一行生成时，才调用 SDK 创建板框、焊盘、焊盘环和线路。

读取已有板框模式必须继续使用画布上真实存在的板框和焊盘，不应该被自动矩形的虚拟板框逻辑影响。

## 当前是否还在真实画布遍历

自动矩形模式下，候选遍历当前仍然是虚拟计算，不是直接在真实画布上遍历绘制。

计算阶段：

- `iframe/panel.ts` 中的 `calculateResistancePriorityMaterialResult()` 负责构造候选。
- 自动矩形 + 蛇形路线时，会使用本地虚拟路线缓存。
- `VirtualRouteCache` 按板框、焊盘、线宽等参数缓存本地几何路线。
- `getVirtualSingleRoute()` 调用 `src/geometry.ts` 的 `generateHeaterRoute()` 生成虚拟路线。
- 材料不会影响布线几何。相同线宽下，几何路线只生成一次；不同材料只复用这条路线重新计算电阻、功率等电气结果。

真实 SDK 调用只应该发生在最终生成阶段：

- `commitAutoBoardSetupForCalculation()` / `commitAutoBoardSetupForCandidate()` 调用 `createAutoBoardSetup()` 创建自动板框、焊盘和焊盘环。
- `handleGenerate()` 和 `generateMaterialComparisonCandidate()` 调用：
  - `createTrackSegments()`：生成单线候选线路。
  - `createTrackGroups()`：生成并联候选线路。

因此，如果现在等待时间变长，主要原因应该是本地候选计算和路线生成变多，而不是每个候选都调用 SDK 绘制。

## 已完成的主要改动

- 自动矩形不再用默认 `1.5mm` 线宽规划板框。
- 已移除 `AUTO_BOARD_GENERATION_LINE_WIDTH_MM`。
- 已移除 `autoBoardGenerationLock`。
- 已从 `iframe/panel.ts` 移除 `planAutoBoardSetup()` 调用。
- 自动矩形现在通过 `plannedAutoBoardParams()` 直接根据用户输入的板宽、板高、焊盘位置生成虚拟板框和虚拟焊盘。
- `TraceShapeMode` 当前只保留：
  - `auto`
  - `serpentine`
  - `circular`
- 已从 `src/geometry.ts` 移除矩形短路径相关逻辑：
  - `sameSidePowerPath`
  - `_buildPowerPriorityRoute`
  - `short` / `rectangular` 走线分支
- 矩形自动生成应主要走蛇形路线，用蛇形增加长度和电阻，不允许再推荐很短的直连/短路径方案。
- 候选排序现在以电阻误差为第一优先级，覆盖率为第二优先级。
- 标准线宽遍历会包含代码中的枚举线宽，也会额外包含产品允许的最小线宽，例如 PI 的 `0.25mm`。
- 如果标准线宽没有命中 5% 误差，会用二分法继续搜索更合适的线宽。
- 方案对比弹窗已新增“生成”操作列。
- 点击弹窗某一行的“生成”，会通过 `iframe/material-comparison.html` 的 storage bridge 生成对应候选。

## 读取已有板框隔离要求

已有板框模式仍然应该走原逻辑：

- `prepareExistingBoardForGenerate()`
- `loadBoardAndPadsFromCanvas()`
- `readSelectedHeatingSetup()`

自动矩形的虚拟板框、虚拟焊盘、候选遍历和最终 SDK 创建逻辑，只能影响自动准备方式，不能影响读取已有板框方式。

后续修改时要特别小心：不要把自动矩形的 `plannedAutoBoardParams()` 或自动创建板框流程接到已有板框模式里。

## 当前候选计算逻辑

主入口：

- `refreshCalculation()`
  - 如果当前是自动矩形 + 蛇形，会先调用 `plannedAutoBoardParams()` 得到虚拟板框参数。
  - 然后调用 `calculateResistancePriorityMaterialResult()` 计算材料、线宽、单线和并联候选。

材料优先级：

1. 不锈钢 SUS304 0.03
2. 不锈钢 SUS304 0.05
3. 铁铬铝 0.03
4. 黄铜 0.03
5. 其他推荐材料

线宽遍历：

- `prioritizedLineWidthCandidates()` 从标准线宽开始，例如 `[1, 1.5, 2, 2.5, 3]`。
- 同时加入当前产品允许的最小线宽，例如 PI 的 `0.25`。
- 候选线宽会按粗略电阻误差排序，优先尝试更可能接近目标电阻的线宽。

二分线宽：

- 如果标准线宽没有进入 5% 误差，`binarySearchLineWidthCandidates()` 会在合理线宽区间内二分尝试。
- 线宽越大，电阻越小；线宽越小，电阻越大。
- 目标是减少连续暴力扫描小数线宽，同时尽量找到接近目标电阻的线宽。

并联候选：

- 并联只适合“单线电阻高于目标，需要降低等效电阻”的情况。
- 如果单线电阻已经低于目标，高阻目标下继续并联只会进一步降低电阻，因此不应该优先计算或推荐。
- 用户希望方案对比能看到完整候选，不要只用单线最优的一个候选跑并联；后续还需要继续确认当前实现是否真的全量覆盖了需要比较的并联候选。

最佳候选排序：

1. 必须有计算结果，且没有 blocking issue。
2. 电阻误差最小优先。
3. 电阻误差接近时，覆盖率更高优先。
4. 再用材料优先级、标准线宽等规则做 tie-break。

## 为什么现在可能又变慢

当前变慢大概率来自本地 CPU 计算，而不是 SDK 真实绘图。

主要原因：

- 自动矩形现在评估的候选更多：
  - 更多材料；
  - 标准线宽；
  - 产品最小线宽；
  - 二分搜索线宽；
  - 单线和并联候选；
- 每个未缓存线宽仍会调用一次本地 `generateHeaterRoute()`。
- 并联虽然不调用 SDK 画线，但模板生成、间距校验、覆盖率计算仍然消耗 CPU。
- 二分线宽会产生更多唯一线宽，导致路线缓存 key 增多。

建议下一步做性能优化时，先统计一次计算中实际调用了多少次 `generateHeaterRoute()`，再决定是否继续减少候选或抽出纯计算模块做 profiling。

## 已知风险

- 最近改动比较密集，需要继续在 EasyEDA 内验证真实生成效果。
- 自动矩形候选规划目前仍主要写在 `iframe/panel.ts` 中，耦合 DOM 和 EDA 全局对象，不利于测试和性能分析。
- 方案对比弹窗能生成指定候选，但还需要确认生成时使用的就是该行候选的 `calculation` / `parallelResult`，没有被默认线宽或当前 UI 状态重新覆盖。
- 矩形短路径逻辑虽然已删除，但还需要继续验证是否有其他分支仍会产生短路径。
- 当前工作区有不少修改，不能直接 `git restore` 全部文件。

## 重点验证场景

1. 自动矩形 `80 x 40`，`12V / 20W`，焊盘在下侧。
   - 应生成蛇形路线。
   - 不应失败。
   - 不应因为自动板框逻辑使用默认 `1.5mm` 线宽。

2. 自动矩形 `30 x 50`，`240V / 240W`，焊盘在下侧。
   - 目标电阻是 `240Ω`。
   - 应尝试更小线宽和更高电阻材料。
   - 如果无法进入 5%，也应推荐最接近目标电阻的方案。
   - 不应推荐低电阻短路径。

3. 用户提到的期望示例：
   - `30 x 50`
   - `240V / 240W`
   - 密集蛇形
   - 约 `242.34Ω`
   - 线宽约 `0.285mm`
   - 功率约 `237.69W`
   - 误差约 `1%`

4. 已有板框模式。
   - 读取画布上的板框和焊盘仍然可用。
   - 自动矩形改动不影响该流程。

5. 方案对比弹窗。
   - 每一行显示真实候选结果，不应出现无意义的 `0`。
   - 点击某一行“生成”，应生成该行对应的单线或并联路线。

## 当前构建状态

最近一次构建命令：

```powershell
npm run build
```

构建通过。

输出包：

```text
build/dist/pcb-heater-trace-generator_v1.0.0.eext
```

## 当前工作区状态

写本文档时，工作区存在多处修改。主要涉及：

- `iframe/panel.ts`
- `iframe/panel.js`
- `iframe/index.html`
- `iframe/material-comparison.html`
- `iframe/style.css`
- `locales/en.json`
- `locales/zh-Hans.json`
- `src/geometry.ts`
- `src/types.ts`
- 多个 PCB helper 文件
- `src/pcb/padRings.ts`

不要直接恢复全部文件；里面很多是本次自动矩形重构需要保留的改动。

## 建议下一步

1. 先在 EasyEDA 中验证两个核心自动矩形场景：
   - `80x40, 12V, 20W`
   - `30x50, 240V, 240W`

2. 如果仍然慢，增加确定性的本地调试入口。
   - 不依赖 EasyEDA SDK。
   - 直接跑自动矩形候选计算。
   - 输出候选数量、路线生成次数、耗时、最佳候选。

3. 把候选规划从 `iframe/panel.ts` 抽成纯模块。
   - 建议新模块：`src/autoRectangleCandidates.ts`
   - 输入：板宽、板高、电压、功率、焊盘位置、产品类型、材料列表。
   - 输出：候选表、最佳候选、性能统计。

4. 继续优化路线生成次数。
   - 单线保持“一个线宽生成一次路线”。
   - 所有材料复用同一个几何路线，只重新计算电阻和功率。
   - 高阻目标下跳过无意义并联。
   - 低阻目标下，只在单线电阻高于目标时评估并联。

5. 补回归用例。
   - `80x40, 12V, 20W`
   - `30x50, 240V, 240W`
   - 如果可行，再补一个已有板框读取模式 fixture。

## 关键代码位置

自动矩形虚拟板框参数：

- `iframe/panel.ts` -> `plannedAutoBoardParams()`

候选计算：

- `iframe/panel.ts` -> `calculateResistancePriorityMaterialResult()`
- `compareMaterialCandidates()`
- `compareParallelMaterialCandidates()`
- `chooseBestMaterialCandidate()`

单线路线缓存：

- `VirtualRouteCache`
- `getVirtualSingleRoute()`
- `virtualRouteCacheKey()`

最终生成：

- `handleGenerate()`
- `generateMaterialComparisonCandidate()`
- `commitAutoBoardSetupForCalculation()`
- `commitAutoBoardSetupForCandidate()`

几何路线：

- `src/geometry.ts` -> `generateHeaterRoute()`
- `buildResistancePriorityRoute()`
- `estimateFillSpacingOptions()`
- `buildRouteForPlan()`
