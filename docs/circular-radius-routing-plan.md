# 圆形半径布线开发方�?
日期�?026-07-06

## 目标

用户选择“圆形回形”走线形态时，界面改为以半径为核心输入。插件根据用户输入的圆形板框半径、电压、目标功率和材料策略，先在本地虚拟计算中倒推合适线宽，再使用已有圆形布线算法生成圆形回形走线�?
这条流程要复用蛇形自动矩形流程中已经成熟的材料候选、线宽求解、结果排序和最终生成机制，但几何输入和路线生成要走圆形专用逻辑�?
## 当前状�?
已完成：

- `iframe/index.html` 中已有蛇形和圆形两个走线形�?radio�?- `src/geometry.ts` 中已有圆形布线分支，`generateHeaterRoute()` 会在 `traceShapeMode === 'circular'` 时调用圆形路线生成�?- `src/pcb/autoBoard.ts` 已支持创建圆形板框，圆形板框通过 `pcb_MathPolygon.createPolygon(['CIRCLE', ...])` �?`pcb_PrimitivePolyline.create(...)` 生成�?- `src/pcb/outline.ts` 已支持读�?`CIRCLE` polygon source，已有板框模式能解析圆形整体对象�?- 已修�?`TRACE_SHAPE_MODES` 只包�?`serpentine` 导致圆形参数被兜底成蛇形的问题�?- 已修复电阻优先模式下圆形卡片�?`resistancePriorityBlocksTraceShape()` 隐藏的问题�?
未完成：

- UI 还没有圆形半径输入�?- 圆形模式�?`collectParams()` 仍主要围绕板宽、板高组织参数�?- `plannedAutoBoardParams()` 目前只按矩形宽高构造虚拟板框和虚拟焊盘�?- 圆形模式尚未明确复用蛇形的线宽求解器并以半径固定板框�?- 生成圆形自动板框时还需要确认固定半径不�?`planAutoBoardSetup()` 的尺寸估算覆盖�?
## 交互设计

### 自动生成新板�?
蛇形模式�?
- 继续显示“板宽”和“板高”�?- 按现有自动矩形流程生成虚拟矩形板框、焊盘和蛇形候选路线�?
圆形模式�?
- 隐藏或弱化“板宽”和“板高”�?- 显示“半�?(mm)”输入�?- 半径必须大于 0�?- 圆形板框直径�?`radiusMm * 2`�?- 圆心建议放在 `{ x: radiusMm, y: radiusMm }`，使自动生成区域�?`(0, 0)` �?`(2R, 2R)`�?- 焊盘位置继续使用现有“焊盘位置”选择：左侧、右侧、上侧、下侧�?
### 使用已有板框

已有板框模式不引入半径输入�?
原因�?
- 真实板框已经存在于画布上，应�?`readBoardOutlineAreaShape()` 读到的形状为准�?- 如果已有板框是圆形，半径可以�?bounds 推导，但不应该要求用户再次输入�?- 不要把自动圆形的虚拟板框流程接入已有板框模式�?
## 参数模型

建议优先不改 `HeaterRouteParams` 主结构，减少影响面�?
短期实现�?
- UI 增加 `circleRadiusMm` 输入�?- 自动圆形模式下在 `plannedAutoBoardParams()` 或新函数里，把半径转换成�?  - `area = { x1: 0, y1: 0, x2: radiusMm * 2, y2: radiusMm * 2 }`
  - `areaShape = circleAreaShape({ x: radiusMm, y: radiusMm }, radiusMm, 'selected')`
- `HeaterRouteParams.traceShapeMode = 'circular'`
- `lineWidthMode` 仍由现有线宽求解逻辑控制，最终候选使�?`lineWidthMode: 'fixed'` 和求解出�?`lineWidthMm`�?
后续如需要持久化更清晰，可以再把半径加入独立 UI 状态或扩展 `AutoBoardSetupOptions`，但不要为了第一版扩大数据结构改动�?
## 圆形虚拟板框规划

建议新增一个小函数，避免继续扩�?`plannedAutoBoardParams()`�?
```ts
function plannedCircularBoardParams(): HeaterRouteParams | undefined
```

职责�?
1. 从表单读�?`circleRadiusMm`�?2. 校验半径、材料、电压、目标功率等必要参数�?3. 创建圆形 `areaShape`�?4. 根据焊盘位置计算两个虚拟焊盘�?5. 返回可直接传�?`prepareHeaterRouteParams()` �?`generateHeaterRoute()` �?`HeaterRouteParams`�?
焊盘放置建议�?
- 复用 `src/autoBoard.ts` 里的圆形焊盘放置思路�?- 焊盘中心距离圆边要考虑�?  - 板边余量
  - 焊盘半径
  - 线宽一�?- 在倒推线宽前可先用当前表单线宽或默认线宽估算焊�?inset；最终生成板框时再用实际线宽重新创建真实焊盘�?
需要注意：

- 如果半径过小，两个焊盘可能放不下，要返回明确错误�?- 焊盘不能落到圆外�?- 起点、终点要匹配圆形布线算法预期的入口侧�?
## 线宽倒推复用方案

现有蛇形流程中，线宽倒推主要在这些函数里�?
- `calculateResistancePriorityMaterialResult()`
- `solveLineWidthForResistanceCandidate()`
- `materialCandidatesForLineWidth()`
- `generateHeaterRoute()`

圆形模式应复用这条候选链路：

1. `refreshCalculation()` 判断当前是自动模式�?2. 如果是蛇形，继续使用矩形 `plannedAutoBoardParams()`�?3. 如果是圆形，使用新的 `plannedCircularBoardParams()`�?4. 候选材料和候选线宽仍�?`calculateResistancePriorityMaterialResult()` 生成�?5. 每个候选线宽最终调�?`generateHeaterRoute()`�?6. 因为 `params.traceShapeMode === 'circular'`，会自然进入圆形布线算法�?
这样做的好处�?
- 不新增一套线宽求解器�?- 材料推荐、误差排序、计算结果卡片、方案对比弹窗可以继续复用�?- 圆形和蛇形的差异集中在几何参数准备和路线生成上�?
## 最终生成流�?
生成按钮和方案对比弹窗生成行应保持一致：

1. 用户点击生成�?2. 使用当前计算结果里的 `calculation.params` �?`calculation.route`�?3. 自动模式下先创建板框、焊盘、焊盘环�?4. 圆形模式下创建圆形板框�?5. 再调�?`createTrackSegments()` �?`createTrackGroups()` 生成走线�?
需要检查：

- `commitAutoBoardSetupForCalculation()` 当前传入 `boardWidthMm` / `boardHeightMm`。圆形模式下应确保这两个值来�?`2R`，且 `createAutoBoardSetup()` 不再自行扩大或重估半径�?- 如果 `createAutoBoardSetup()` 对圆形会按目标长度重新估算尺寸，应增加固定圆形尺寸入口，避免用户输入半径被覆盖�?- 方案对比弹窗中点击某一行生成时，也必须使用该候选自己的 `calculation.params`，不能回读当�?UI 后重新计算覆盖线宽或半径�?
## 风险和疏漏补�?
### 半径和线宽之间存在相互影�?
线宽会影响：

- 圆形内可用半径�?- 焊盘 inset�?- 安全间距�?- 圆形回形能放下的圈数�?
因此第一版可以用默认线宽放置虚拟焊盘，再用求解线宽生成真实板框。但要验证线宽变化后焊盘位置仍合理。如果误差明显，后续可以在候选线宽评估时按候选线宽重新计算圆形焊盘位置�?
### 圆形半径过小的失败提�?
需要补充校验：

- 半径小于焊盘直径、板边余量、线宽、安全间距的组合要求时，应提示“半径过小，无法放置焊盘或完成圆形走线”�?- 不应静默回退成矩形或蛇形�?
### 圆形候选计算性能

圆形路线生成可能比矩形蛇形更重。接入线宽二分后，候选数量会增加�?
建议在实现后统计一次：

- 一次计算中调用 `generateHeaterRoute()` 的次数�?- 圆形候选平均耗时�?- 是否需要减少圆形模式下的候选线宽数量或调整二分次数�?
### 并联候�?
当前 `iframe/panel.ts` 中已有圆形并联相关函数，�?`buildCircularTemplateRoute()`、`buildCircularParallelCandidate()`�?
第一版建议：

- 先保证单线圆�?+ 倒推线宽稳定�?- 并联候选继续走现有分支，验证后再优化�?- 如果并联圆形结果不稳定，可以临时只在候选结果里降低优先级，但不要隐藏单线圆形�?
### 已有板框模式隔离

不要把半径输入影响已有板框�?
已有板框模式应继续：

- 读取画布真实板框�?- 读取画布真实焊盘�?- 使用读到�?`areaShape` 判断是否可圆形布线�?
### 打包约束

后续涉及打包必须先和用户确认�?
开发过程中可以运行�?
- `npm run compile`
- 代码搜索和静态检�?
但不要直接运�?`npm run build` 打包，除非用户明确同意�?
## 实施清单

- [x] 恢复圆形走线形态白名单：`TRACE_SHAPE_MODES = ['serpentine', 'circular']`�?- [x] 取消电阻优先模式下隐藏圆形卡片的旧限制�?- [x] �?UI 中增加圆形半径输入，并按走线形态切换显示�?- [x] 增加半径输入的文案和本地化字段�?- [x] 增加 `plannedCircularBoardParams()`，从半径生成圆形虚拟板框、虚拟焊盘和参数�?- [x] �?`refreshCalculation()` / `currentPreparedParamsKey()` 中按形态选择矩形或圆形虚拟参数�?- [ ] 确认 `calculateResistancePriorityMaterialResult()` 圆形模式下能复用线宽求解器�?- [ ] 调整最终生成，确保圆形自动板框使用用户半径，不被尺寸估算覆盖�?- [ ] 验证方案对比弹窗中圆形候选生成不回读 UI 覆盖候选参数�?- [ ] 增加半径过小、无解、焊盘放不下的错误提示�?- [ ] 运行 `npm run compile`�?- [ ] 用户确认后再打包�?
## 验收场景

1. 自动生成新板�?+ 圆形回形
   - 半径�?0 mm
   - 电压�?2 V
   - 目标功率�?0 W
   - 焊盘位置：下�?   - 期望：显示圆形卡片，可计算，可生成圆形板框和圆形回形走线�?
2. 自动生成新板�?+ 圆形回形 + 自动推荐材料
   - 半径�?5 mm
   - 电压�?0 V
   - 目标功率�?0 W
   - 期望：自动推荐材料参与线宽求解，结果卡片显示实际线宽、等效电阻和实际功率�?
3. 半径过小
   - 半径�? mm
   - 期望：不生成错误图形，提示半径过小或无可行布线�?
4. 蛇形模式回归
   - 板宽�?0 mm
   - 板高�?0 mm
   - 电压�?0 V
   - 目标功率�?0 W
   - 期望：仍走矩形蛇形流程，不受圆形半径输入影响�?
5. 使用已有板框
   - 画布上已有圆形板框和两个焊盘�?   - 选择使用已有板框�?   - 期望：不读取半径输入，使用真实板框和真实焊盘布线�?
## 文档维护规则

后续每完成一个实现步骤，需要同步更新本文档�?
- 把实施清单中的对应项改为 `[x]`�?- 如果实际实现和方案不同，在对应章节补充“实际实现”说明�?- 如果发现新的风险或限制，追加到“风险和疏漏补充”�?- 如果验证了新的参数组合，追加到“验收场景”或单独记录验证结果�?
## 2026-07-07 ���ȸ���

- [x] `plannedCircularBoardParams()` �ѽ����Զ�Բ�μ��㣬�뾶��ת��Ϊ `2R x 2R` ������Բ�ΰ�����⺸�̺�Բ�� `areaShape`��
- [x] `refreshCalculation()` / `currentPreparedParamsKey()` �Ѱ���̬ѡ����������������߾��� planner��Բ����Բ�� planner��
- [x] ������������Ѵ���̶����ߴ��ǣ�`planAutoBoardSetup()` ��Բ��ģʽ�»����ؼ������е� `2R x 2R`�����ٰ�Ŀ�곤�����¹���뾶��
- [x] �����Աȵ������ɺ�ѡʱ���ú�ѡ�Լ��� `calculation.params`����ͬ������̶����ߴ��ǡ�
- [ ] ���貹�����ȷ�İ뾶��С/���̷Ų��´�����ʾ�İ���
- [ ] ������ EasyEDA ������ʵ�������գ����ǰ������ȷ�ϡ�

## 2026-07-07 Բ���߿�������

- [x] ����Բ��ר���߿���ѡ���ӣ���ͬ��Բ���Ƴ��ȹ�����裬���ȳ��Ը��ӽ�Ŀ�������߿���
- [x] Բ�κ�ѡ������עȦ������߽磬�ڱ߽總�������߿��㣬������ͨ���ִ����պö�һȦ/��һȦ�Ŀ��н⡣
- [x] ���պ�ѡ�Ե������� `generateHeaterRoute()` ��ʵ����Բ��·�ߣ��ٰ���ʵ����/�����������û���滻����Բ�β����㷨��
- [ ] ������ EasyEDA ����ʵ�ʰ뾶����ѹ�����������֤�߿����Ч����

## 2026-07-07 Բ��ר���߿��������

- [x] `approximateCircularRouteLengthMm()` �Ѹ�ΪԲ��ר��·�����㣬���ٰ�����ͬ��Բ�����ۼƳ��ȡ�
- [x] ������̶�������Բ�β��ߺ��ļ��Σ���Բ�� `areaShape` ������뾶�������Ƽ��߾���߿��뾶ƫ�ƣ�������ڲࡢ��Ȧȱ�ڡ����Ұ�Ȧ����Ȧ��Բ��ת�����������Ρ�
- [x] `circularRingCountForLineWidth()` ���ڸ���ͬһ��Բ�ι���������ѡ�߿���Χ����ʵ����һȦ/��һȦ���ı߽粹�㡣
- [x] ���պ�ѡ�����Ե��� `generateHeaterRoute()`����ʵ����������ʹ������Բ�β����㷨������ֻ��ǿ���߿��ĺ�ѡ�����������ڡ�
- [x] ������ `npm run compile`����ͬ�� `dist/panel.js` �� `iframe/panel.js`��
- [ ] ������ EasyEDA ����ʵ�ʰ뾶����ѹ�����ʲ�����֤����Ч����
