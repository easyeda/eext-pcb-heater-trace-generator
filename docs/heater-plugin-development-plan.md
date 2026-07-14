# PCB 双层发热片生成插件开发方案

## 1. 当前工程理解

当前仓库是嘉立创 EDA 专业版扩展插件 SDK 模板，核心文件如下：

- `extension.json`：扩展插件元信息、入口、菜单配置、图标配置。
- `src/index.ts`：插件 TypeScript 入口文件。
- `iframe/index.html`：内嵌 UI 页面示例。
- `locales/zh-Hans.json`：简体中文翻译。
- `locales/en.json`：英文翻译。
- `config/esbuild.common.ts`：构建入口配置。
- `build/packaged.ts`：打包 `.eext`。

开发时主要修改 `src`、`iframe`、`locales`、`extension.json`、`README` 和 `images`。

## 2. 技术路线

第一版采用轻量原生方案：

- TypeScript 编写业务逻辑。
- 原生 HTML/CSS 编写参数面板。
- 使用 EDA 扩展 API 创建 PCB 原生导线。
- 不引入重型前端框架。
- 本地运行，不访问网络。

核心流程：

```text
用户输入参数
  -> 参数校验
  -> 蛇形几何路径生成
  -> 电气/热学估算
  -> PCB 导线预览或正式生成
```

## 3. 推荐目录结构

```text
src/
  index.ts
  types.ts
  i18n.ts
  geometry.ts
  electrical.ts
  thermal.ts
  validator.ts
  pcb.ts
  state.ts

iframe/
  index.html
  style.css
  panel.ts

locales/
  zh-Hans.json
  en.json

docs/
  heater-plugin-requirements.md
  heater-plugin-development-plan.md
```

## 4. 文件职责

`src/index.ts`

- 插件入口。
- 注册菜单函数。
- 打开 iframe 面板。
- 暴露给 UI 调用的命令。

`src/types.ts`

- 定义坐标、矩形、线段、参数、计算结果、错误类型。

`src/geometry.ts`

- 生成蛇形主线路。
- 根据起点终点选择入口出口。
- 生成引线连接段。
- 支持单层和双层段落输出。

`src/electrical.ts`

- 根据线长、线宽、铜厚、电压计算电阻、电流、功率、电流密度。

`src/thermal.ts`

- 根据功率、面积、散热场景估算温升。

`src/validator.ts`

- 校验输入参数。
- 校验矩形尺寸。
- 校验起点终点。
- 后续接入 DRC 规则。

`src/pcb.ts`

- 封装 EDA API。
- 创建 PCB Track/Line。
- 删除预览对象。
- 检查当前是否为 PCB 环境。

`src/state.ts`

- 保存当前参数。
- 保存预览对象 ID。
- 保存正式生成对象 ID。

## 5. 数据结构设计

```ts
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

export interface Segment {
  start: Point;
  end: Point;
  layer: BoardLayer;
  role: 'heater' | 'lead';
}

export type BoardLayer = 'top' | 'bottom';
export type CopperWeight = '0.5oz' | '1oz' | '2oz';
export type CornerStyle = 'right-angle' | 'chamfer-45' | 'arc';
export type CoolingScene = 'sealed' | 'natural' | 'forced-air';

export interface HeaterRouteParams {
  area: RectArea;
  startPoint: Point;
  endPoint: Point;
  lineWidth: number;
  spacing: number;
  margin: number;
  copperWeight: CopperWeight;
  voltage: number;
  ambientTemperature: number;
  coolingScene: CoolingScene;
  cornerStyle: CornerStyle;
  doubleLayer: boolean;
}

export interface HeaterRouteResult {
  segments: Segment[];
  singleLayerLength: number;
  totalLength: number;
  rowCount: number;
  areaWidth: number;
  areaHeight: number;
  heatingArea: number;
  fillRate: number;
}
```

## 6. 蛇形算法设计

发热片主路径的目标是均匀铺满区域，而 A* 的目标是寻找两点之间的最短或低成本路径。两者目标不同。

因此第一版主路径使用扫描线蛇形算法，A* 作为后续引线避障或异形区域避障能力。

主路径生成流程：

```text
1. 标准化矩形坐标，得到 left/right/top/bottom。
2. 按 margin 内缩，得到有效发热区域。
3. 计算 pitch = lineWidth + spacing。
4. 根据有效高度计算可生成行数。
5. 根据起点终点所在边，决定蛇形方向。
6. 根据同侧/异侧关系微调行数奇偶。
7. 逐行生成水平线段。
8. 相邻行之间生成竖向连接段。
9. 生成起点到入口、出口到终点的引线段。
10. 如果启用双层，复制并镜像到底层。
```

起点终点策略：

- 起点和终点在左右两侧：优先横向蛇形。
- 起点和终点在上下两侧：优先纵向蛇形。
- 起点终点同侧：优先让行数为偶数，使入口出口落在同一侧。
- 起点终点异侧：优先让行数为奇数，使入口出口落在相对侧。

第一版可以先实现横向蛇形，纵向蛇形通过坐标变换或第二步补充。

## 7. 电气计算设计

铜厚换算：

```text
0.5oz = 17.5um
1oz   = 35um
2oz   = 70um
```

基础公式：

```text
R = rho * L / A
I = V / R
P = V * I
P = V² / R
```

其中：

- `rho`：铜电阻率，约 `1.724e-8 Ω·m`。
- `L`：线路长度，单位 m。
- `A`：截面积，单位 m²。

双层并联：

```text
R_total = R_single / 2
```

温度补偿：

```text
R_hot = R_25 * (1 + alpha * (T - 25))
```

铜电阻温度系数 `alpha` 约为 `0.00393 / °C`。

## 8. 热学估算设计

第一版采用简化换热模型：

```text
deltaT = P / (h * A)
```

建议初始换热系数：

```text
密闭：5 W/(m²·K)
自然通风：10 W/(m²·K)
风冷：25 W/(m²·K)
```

结果只作为估算提示，UI 中应标注“估算值”。

## 9. PCB API 封装方案

创建导线：

```ts
export async function createTrackSegments(
  segments: Segment[],
  lineWidth: number,
  netName?: string,
): Promise<string[]>
```

删除预览：

```ts
export async function removePrimitives(ids: string[]): Promise<void>
```

插件状态：

```ts
interface PluginState {
  previewPrimitiveIds: string[];
  generatedPrimitiveIds: string[];
  lastParams?: HeaterRouteParams;
}
```

## 10. UI 设计方案

发热区域：

- X1
- Y1
- X2
- Y2
- 拾取区域按钮，第二版实现。

供电点位：

- 起点 X/Y
- 终点 X/Y
- 拾取起点按钮，第二版实现。
- 拾取终点按钮，第二版实现。

工艺参数：

- 线宽
- 线距
- 铜厚
- 拐角样式
- 安全内缩

电气和环境：

- 电压
- 环境温度
- 散热场景
- 双层模式

操作按钮：

- 预览走线
- 生成发热线路
- 清空预览
- 重置参数

结果展示：

- 单层线长。
- 总线长。
- 支路数量。
- 等效电阻。
- 工作电流。
- 发热功率。
- 估算温升。
- 风险提示。

## 11. 国际化方案

所有 UI 文案使用 key，不在代码中写死中英文。

```json
{
  "heater.title": "电热膜线路生成器",
  "heater.preview": "预览走线",
  "heater.generate": "生成发热线路",
  "heater.clearPreview": "清空预览"
}
```

英文：

```json
{
  "heater.title": "Heater Trace Generator",
  "heater.preview": "Preview",
  "heater.generate": "Generate",
  "heater.clearPreview": "Clear Preview"
}
```

## 12. 开发里程碑

### 里程碑 1：插件骨架

- 修改 `extension.json` 插件信息。
- 注册 PCB 菜单入口。
- 打开 UI 面板。
- 补充中英文翻译 key。

### 里程碑 2：算法和计算

- 实现 `geometry.ts`。
- 实现 `electrical.ts`。
- 实现 `thermal.ts`。
- 实现 `validator.ts`。
- 用纯 TS 单独验证算法输出。

### 里程碑 3：PCB 生成闭环

- 实现 `pcb.ts`。
- 预览生成导线。
- 清空预览。
- 正式生成。
- 异常提示。

### 里程碑 4：体验增强

- 拾取当前鼠标坐标。
- 框选读取区域。
- 双层镜像模式完善。
- 拐角样式完善。

### 里程碑 5：上架准备

- README 中英文说明。
- 图标素材。
- 功能截图。
- 打包 `.eext`。
- 插件异常和边界场景自测。

## 13. 测试计划

算法测试：

- 正常矩形区域。
- 极小矩形区域。
- 起点终点同侧。
- 起点终点异侧。
- 双层模式。
- 不同线宽和线距。

EDA 集成测试：

- 空 PCB。
- 单层板。
- 双层板。
- 多层板。
- 无选中对象。
- 重复预览。
- 预览后生成。
- 清空预览。

国际化测试：

- 简体中文界面。
- 英文界面。
- 错误提示翻译。
- 按钮和结果字段无遗漏 key。

## 14. 主要风险

1. 侧边栏 API 不确定  
   第一版用菜单打开 iframe 面板规避，后续确认 API 后再改侧边栏。

2. 圆弧导线 API 不确定  
   第一版圆弧可降级为 45° 折线。

3. DRC 规则读取 API 不确定  
   第一版先做内置校验，第二版再接 DRC。

4. 异形区域复杂度高  
   第一版只支持矩形，后续用多边形扫描线或网格算法扩展。

5. A* 不适合作为主填充算法  
   第一版只将 A* 作为后续引线避障模块，主路径保持蛇形扫描线。

## 15. 下一步建议

建议下一步直接进入里程碑 1 和里程碑 2：

1. 改造插件元信息和菜单入口。
2. 建立 `types.ts`、`geometry.ts`、`electrical.ts`、`validator.ts`。
3. 先在不调用 EDA API 的情况下验证蛇形线路生成和计算结果。
4. 再接入 PCB 创建导线 API，完成预览和清空。

## 16. EasyEDA API Skill 使用要点

本项目已安装 `easyeda-api-skill`，安装位置：

```text
C:\Users\pangguohao\.codex\skills\easyeda-api-skill
```

该 skill 不打进插件包，仅作为 AI 编程和 API 查阅资料使用。开发时优先查阅：

- `references/_index.md`：API 总索引。
- `references/_quick-reference.md`：快速查找方法签名。
- `references/classes/PCB_PrimitiveLine.md`：PCB 直线/导线创建、删除、查询、修改。
- `references/enums/EPCB_LayerId.md`：PCB 层枚举。
- `references/classes/SYS_IFrame.md`：打开插件 iframe 面板。
- `references/classes/SYS_I18n.md`：多语言文本。
- `references/classes/PCB_Drc.md`：DRC 检查和规则读取。
- `guide/inline-frame.md`：iframe 面板开发。
- `guide/i18n.md`：国际化开发。
- `guide/extension-json.md`：扩展配置。

### 16.1 PCB 坐标单位

PCB API 坐标单位是 `1mil`，不是 `mm`。

换算关系：

```text
1 mm = 39.37007874 mil
1 mil = 0.0254 mm
```

插件内部算法建议统一使用 `mm`，只有调用 EDA API 前再转换成 `mil`：

```ts
export function mmToPcbUnit(mm: number): number {
  return mm / 0.0254;
}

export function pcbUnitToMm(unit: number): number {
  return unit * 0.0254;
}
```

所有从 UI 输入的坐标、线宽、线距、边距默认按 `mm` 处理。创建 PCB 导线前统一转换：

```text
startXMm -> startXMil
startYMm -> startYMil
endXMm   -> endXMil
endYMm   -> endYMil
lineWidthMm -> lineWidthMil
```

### 16.2 创建 PCB 导线

使用 `eda.pcb_PrimitiveLine.create()` 创建直线导线。

签名：

```ts
create(
  net: string,
  layer: TPCB_LayersOfLine,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  lineWidth?: number,
  primitiveLock?: boolean,
): Promise<IPCB_PrimitiveLine | undefined>
```

开发约束：

- 必须 `await`。
- `layer` 必须使用枚举，不要直接写数字。
- 顶层使用 `EPCB_LayerId.TOP`。
- 底层使用 `EPCB_LayerId.BOTTOM`。
- 坐标和线宽传入前必须从 `mm` 转为 `mil`。
- 返回 `undefined` 时视为创建失败，需要回滚本次已创建对象。

示例：

```ts
const primitive = await eda.pcb_PrimitiveLine.create(
  netName,
  EPCB_LayerId.TOP,
  mmToPcbUnit(segment.start.x),
  mmToPcbUnit(segment.start.y),
  mmToPcbUnit(segment.end.x),
  mmToPcbUnit(segment.end.y),
  mmToPcbUnit(lineWidthMm),
  false,
);
```

### 16.3 删除预览对象

预览走线必须记录创建出来的图元 ID，便于清空预览和重新生成。

使用：

```ts
await eda.pcb_PrimitiveLine.delete(primitiveIds);
```

开发约束：

- `delete` 是 beta API，调用失败时不要让插件崩溃。
- 清空预览时忽略已经不存在的对象。
- 重复预览前先清空旧预览。
- 正式生成失败时，应删除本次已经创建成功的导线。

状态结构：

```ts
interface PluginState {
  previewPrimitiveIds: string[];
  generatedPrimitiveIds: string[];
  lastParams?: HeaterRouteParams;
}
```

### 16.4 图层选择

双层模式需要使用 PCB 铜层：

```text
Top Layer    -> EPCB_LayerId.TOP
Bottom Layer -> EPCB_LayerId.BOTTOM
```

不要直接使用数字 `1`、`2`，虽然枚举值当前是：

```text
EPCB_LayerId.TOP = 1
EPCB_LayerId.BOTTOM = 2
```

代码中必须引用枚举，避免未来 API 变化或可读性问题。

### 16.5 打开插件面板

第一版使用 `eda.sys_IFrame.openIFrame()` 打开插件 UI。

签名：

```ts
openIFrame(
  htmlFileName: string,
  width?: number,
  height?: number,
  id?: string,
  props?: {
    maximizeButton?: boolean;
    minimizeButton?: boolean;
    minimizeStyle?: 'collapsed' | 'constricted';
    buttonCallbackFn?: (button: 'close' | 'minimize' | 'maximize') => void | Promise<void>;
    onBeforeCloseCallFn?: () => boolean | undefined | Promise<boolean | undefined>;
    grayscaleMask?: boolean;
    title?: string;
  },
): Promise<boolean>
```

建议：

```ts
await eda.sys_IFrame.openIFrame(
  '/iframe/index.html',
  420,
  720,
  'heater-route-panel',
  {
    title: eda.sys_I18n.text('heater.title'),
    maximizeButton: true,
    minimizeButton: true,
  },
);
```

注意：

- `htmlFileName` 从扩展根目录开始，例如 `/iframe/index.html`。
- iframe 内可以直接访问 `eda`。
- iframe 内不要使用 `window.parent.eda`。
- 插件主进程不要直接操作宿主 DOM，自定义 UI 放在 iframe 中。

### 16.6 主进程与 iframe 数据传递

主进程和 iframe 是隔离上下文。推荐用 `eda.sys_Storage` 做桥接：

```ts
await eda.sys_Storage.setExtensionUserConfig('heater.lastParams', JSON.stringify(params));
const raw = await eda.sys_Storage.getExtensionUserConfig('heater.lastParams');
```

第一版也可以让 iframe 直接调用 `eda.pcb_*` API，但建议核心生成逻辑放在 `src` 中，iframe 只负责 UI。若后续发现 iframe 无法直接复用打包后的 TS 模块，再改为 iframe 内独立脚本调用同样的 API。

### 16.7 国际化

使用 `eda.sys_I18n.text(key)` 获取翻译文本。

示例：

```ts
eda.sys_I18n.text('heater.generate');
eda.sys_I18n.text('heater.error.invalidArea');
```

开发约束：

- 所有 UI 文案、提示、错误信息必须放入 `locales/zh-Hans.json` 和 `locales/en.json`。
- 文案 key 建议统一以 `heater.` 开头。
- 需要参数替换时使用 `${1}`、`${2}` 形式。

### 16.8 消息与弹窗

主进程不要使用 `alert()`、`confirm()`。

推荐：

```ts
eda.sys_Message.showToastMessage(message);
await eda.sys_Dialog.showInformationMessage(message, title);
await eda.sys_Dialog.showConfirmationMessage(message, title);
```

使用场景：

- 预览完成：toast。
- 生成完成：toast。
- 参数错误：信息弹窗或 UI 内提示。
- 清空确认：确认弹窗。
- 创建导线失败：错误弹窗。

### 16.9 DRC 检查

第一版先使用插件内置规则校验线宽、线距、区域尺寸。后续可接入 DRC。

可用 API：

```ts
const passed = await eda.pcb_Drc.check(true, true, false);
const details = await eda.pcb_Drc.check(true, true, true);
const ruleConfig = await eda.pcb_Drc.getCurrentRuleConfiguration();
const netRules = await eda.pcb_Drc.getNetRules();
const regionRules = await eda.pcb_Drc.getRegionRules();
```

开发策略：

- MVP：使用 `minManufacturingSpacing` 和 `minLineWidth` 默认值校验。
- 第二版：读取当前 DRC 规则并提取最小线宽、最小间距。
- 生成后：可调用 `eda.pcb_Drc.check(true, true, false)` 给用户整体 DRC 结果。
- 不要在第一版修改 DRC 规则，避免影响用户工程。

### 16.10 当前文档状态校验

执行 PCB API 前需要确认当前是 PCB 文档。

建议在 `src/pcb.ts` 中封装：

```ts
export async function assertPcbDocument(): Promise<void> {
  const project = await eda.dmt_Project.getCurrentProjectInfo();
  if (!project) {
    throw new Error(eda.sys_I18n.text('heater.error.noProject'));
  }

  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (!doc || doc.documentType !== EDMT_EditorDocumentType.PCB) {
    throw new Error(eda.sys_I18n.text('heater.error.noPcbDocument'));
  }
}
```

实现时需要查阅 `EDMT_EditorDocumentType` 的具体枚举名称和值，不要猜。

### 16.11 调试桥接

`easyeda-api-skill` 提供桥接调试能力，可以把代码发送到运行中的嘉立创 EDA 客户端执行。

用途：

- 验证 `pcb_PrimitiveLine.create()` 是否能正确画线。
- 验证坐标单位换算是否正确。
- 验证 `sys_IFrame.openIFrame()` 的窗口尺寸和路径。
- 验证 `pcb_Drc.check()` 的返回格式。

使用前提：

- 安装并打开 `run-api-gateway.eext` 扩展。
- 启动 bridge server。
- 嘉立创 EDA 客户端保持打开。

调试不是插件运行时依赖，不进入 `.eext` 包。

### 16.12 与本插件最相关的代码模块

`src/pcb.ts` 应主要封装以下能力：

```ts
export function mmToPcbUnit(mm: number): number;
export function pcbUnitToMm(unit: number): number;
export async function openHeaterPanel(): Promise<void>;
export async function createTrackSegments(segments: Segment[], lineWidthMm: number): Promise<string[]>;
export async function removePreviewSegments(ids: string[]): Promise<void>;
export async function runDrcCheck(): Promise<boolean>;
```

`src/index.ts` 应只保留入口和菜单函数：

```ts
export function activate(status?: 'onStartupFinished', arg?: string): void {}

export async function openHeaterGenerator(): Promise<void> {
  await openHeaterPanel();
}
```

`extension.json` 中 PCB 菜单入口应指向：

```json
{
  "id": "openHeaterGenerator",
  "title": "Heater Trace Generator",
  "registerFn": "openHeaterGenerator"
}
```

标题后续应通过 `locales/extensionJson` 做扩展元信息国际化。

## 17. UI 视觉与交互质量要求

本插件虽然是工程工具，但 UI 不能只是简单堆输入框。界面需要看起来像一个专业的 EDA 内嵌工具，做到清晰、克制、易扫读、实时反馈明确。

### 17.1 设计定位

UI 风格应符合 PCB/EDA 工具属性：

- 专业、干净、稳定。
- 信息密度适中，适合反复调参。
- 不做营销页、欢迎页或大面积装饰图。
- 第一屏直接进入可用工具界面。
- 避免花哨渐变、大卡片堆叠、过度装饰。
- 强调参数、计算结果、风险提示和操作按钮。

### 17.2 推荐布局

界面建议采用固定宽度工具面板布局，宽度约 `420px`，高度约 `720px`，后续可支持最大化。

建议结构：

```text
标题栏：电热膜线路生成器

区域 1：发热区域
  - X1 / Y1 / X2 / Y2
  - 拾取区域按钮
  - 显示区域长宽和面积

区域 2：电气目标
  - 生成模式：自动 / 手动
  - 供电电压
  - 目标功率
  - 目标电阻，高级项

区域 3：工艺参数
  - 线宽
  - 自动推荐线距 / 手动线距
  - 材料厚度 / 铜厚
  - 电阻率
  - 安全边距
  - 双层模式

区域 4：计算结果
  - 推荐线距
  - 实际功率
  - 功率偏差
  - 总线长
  - 电阻
  - 电流

区域 5：操作按钮
  - 预览走线
  - 生成发热线路
  - 清空预览
  - 重置参数
```

### 17.3 视觉规范

- 背景使用浅色或跟随 EDA 当前主题，避免大面积高饱和色。
- 主要按钮使用一个明确主色，危险操作使用红色或橙色提示。
- 输入框、选择框、按钮高度保持一致，建议 `32px` 到 `36px`。
- 卡片圆角不超过 `8px`。
- 不做卡片套卡片。
- 章节之间使用细分割线或标题分组，不使用重阴影。
- 数字结果使用等宽数字或右对齐，方便比较。
- 单位必须紧贴字段展示，例如 `mm`、`V`、`W`、`Ω`。
- 告警颜色分级：普通提示灰色，警告橙色，错误红色。

### 17.4 表单交互

- 自动模式下，线距字段显示为“推荐线距”，默认只读。
- 手动模式下，线距字段可编辑。
- 用户修改任一关键参数后，应立即重新计算结果。
- 参数非法时，不允许生成，并在对应字段附近显示错误。
- 高级参数默认折叠，包括材料电阻率、发热丝组数、温度补偿等。
- 双层模式使用开关控件，不使用普通文本按钮。
- 生成模式使用分段控件：`自动` / `手动`。

### 17.5 结果展示

计算结果要突出“用户最关心的结论”：

- 推荐线距。
- 实际功率。
- 功率偏差。
- 是否满足最小线距/线宽。

次要结果可以用紧凑列表展示：

- 总线长。
- 单层线长。
- 等效电阻。
- 工作电流。
- 支路数量。
- 填充率。

当结果存在风险时，要给出明确文案，例如：

```text
目标功率过高，当前区域无法在最小线距内实现。
建议增大发热区域、提高电压、加宽线宽或启用双层模式。
```

### 17.6 按钮状态

按钮必须有明确状态：

- 参数合法时，`预览走线` 可点击。
- 未生成预览时，`清空预览` 禁用。
- 正在生成时，按钮进入 loading 状态，避免重复点击。
- 生成失败时，保留输入参数，显示错误原因。
- 重置参数前，如已有预览或生成对象，应二次确认。

### 17.7 响应式与可读性

- 插件面板在 `420px` 宽度下不能出现文字重叠。
- 中英文文案都要检查按钮宽度。
- 长字段名允许换行，但输入框不能被挤压到不可用。
- 数值输入应保留合理小数位，避免显示过长。
- 所有字段必须有单位或提示。

### 17.8 第一版 UI 验收标准

MVP UI 至少满足：

- 打开后第一屏就是可操作面板。
- 主要参数不超过两屏可完成配置。
- 推荐线距、功率、电阻、电流实时显示。
- 错误提示能直接指向问题字段。
- 中英文切换后无明显溢出。
- 预览、生成、清空、重置按钮状态正确。
- 整体视觉干净，不像临时测试页面。
