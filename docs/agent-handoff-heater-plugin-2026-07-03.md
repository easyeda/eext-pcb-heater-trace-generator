# 电热膜线路生成器交接文档

## 项目位置

`D:\jlc\pro-api-sdk-master\pro-api-sdk-master`

## 项目说明

这是一个 EasyEDA / 嘉立创EDA 插件，用于根据板框、焊盘、电压、目标功率、材料参数自动生成电热膜走线。

主要入口：

- UI 面板：`iframe/panel.ts`
- 核心逻辑：`src/`
- PCB 读写封装：`src/pcb/`
- 构建产物：`dist/panel.js`
- 插件包：`build/dist/*.eext`

构建时，`npm run build` 会先生成 `dist/panel.js`，再复制到 `iframe/panel.js`，并把脚本内联进插件包。

## 常用命令

```bash
npm run compile
npm run build
```

最新验证过的插件包：

`D:\jlc\pro-api-sdk-master\pro-api-sdk-master\build\dist\pcb-heater-trace-generator_v1.0.0.eext`

## 已完成改动

### 1. 网络名自动生成

已去掉网络名输入。

生成线路时自动根据电压赋值网络名，例如：

- 电压 `12V` -> 网络名 `12V`
- 电压 `24V` -> 网络名 `24V`

### 2. 去掉重置和预览

已去掉：

- 重置按钮
- 预览按钮

保留：

- 生成线路
- 清空生成

用户修改参数后，直接重新生成即可。

### 3. 去掉面积优先 / 电阻优先卡片

用户认为当前两个模式本质上都需要满足目标电阻，差异不明显，所以 UI 上去掉这两个选项。

内部默认走自动推荐/面积铺满逻辑。

### 4. 线宽自动选择

面积铺满逻辑不再让用户手动输入线宽。

标准线宽候选：

```ts
[1, 1.5, 2, 2.5, 3]
```

当前策略：

1. 先用标准线宽逐个尝试单线蛇形铺满。
2. 选择最接近目标电阻的单线方案。
3. 如果误差超过 10%，再尝试现有 2 路并联方案。
4. 必须保证还能走蛇形。

### 5. 自动推荐材料

当材料预设为“自动推荐”时，插件应该遍历材料候选。

材料选择需要纳入：

- 材料类型
- 厚度
- 电阻率
- 线宽
- 当前板框
- 当前目标电阻

计算结果区域已新增材料卡片，用于告诉用户当前实际使用的材料。

### 6. 圆形走线自动生成圆形板框

用户选择圆形回形走线时，自动生成圆形板框。

矩形蛇形走线对应矩形板框。

圆形回形走线对应圆形板框。

自动推荐材料逻辑和自选材料逻辑与矩形保持一致。

### 7. 圆形板框生成方式

最初圆形板框是很多线段拼出来的，用户反馈希望整合成一个整体对象。

检查 SDK 后确认：

- 没有直接的 `PCB_PrimitiveCircle`
- 可以通过 `pcb_MathPolygon.createPolygon(['CIRCLE', ...])`
- 再用 `pcb_PrimitivePolyline.create(...)`
- 在 `BOARD_OUTLINE` 图层生成一个整体 `POLY CIRCLE`

示意：

```ts
const polygon = eda.pcb_MathPolygon.createPolygon([
  'CIRCLE',
  centerX,
  centerY,
  radius,
  1,
]);

await eda.pcb_PrimitivePolyline.create(
  '',
  EPCB_LayerId.BOARD_OUTLINE,
  polygon,
  lineWidth,
  false,
);
```

### 8. 矩形板框生成方式

用户发现插件生成矩形板框时，右侧属性里的图层显示为空，不像手动画出来的“板框/轮廓对象”。

之前实现：

- 4 根 `LINE`

当前实现：

- 一个闭合 `POLY`
- 图层为 `BOARD_OUTLINE`

相关文件：

`src/pcb/autoBoard.ts`

关键函数：

- `createPolylineBoardOutline(...)`
- `boardOutlinePolygonSource(...)`
- `createBoardOutline(...)`
- `createCircularBoardOutline(...)`

## 已有板框检测逻辑

用户要求：

无论用户已有板框是分开的线段，还是一个整体对象，都要能检测到。

检测入口：

`src/pcb/outline.ts`

关键函数：

```ts
readBoardOutlineAreaShape()
```

当前检测来源：

- `eda.pcb_PrimitiveLine.getAll(undefined, BOARD_OUTLINE_LINE_LAYER)`
- `eda.pcb_PrimitiveArc.getAll(undefined, BOARD_OUTLINE_LINE_LAYER)`
- `eda.pcb_PrimitivePolyline.getAll(undefined, BOARD_OUTLINE_LINE_LAYER)`
- `eda.pcb_PrimitiveRegion.getAll(BOARD_OUTLINE_REGION_LAYER)`

当前检测策略：

1. 读取 `BOARD_OUTLINE` 层上的 `LINE / ARC`。
2. 如果分段线能闭合，作为一个候选板框。
3. 读取 `POLYLINE` 整体对象。
4. 读取 `REGION` 区域对象。
5. 解析 polygon source，支持 `R / CIRCLE / L / ARC / CARC / C`。
6. 所有候选读完后，选择面积最大的作为板框。
7. 如果没有任何闭合/整体候选，才用散线端点包围盒兜底。

本轮修复的关键问题：

以前代码在读到 `LINE / ARC` 后，如果能算出一个区域，会提前 `return`，这会导致整体板框对象被跳过。

现在改成：

- `closedLineSegmentsToArea(...)` 只处理闭合线框。
- `lineSegmentsBoundsToArea(...)` 只作为最后兜底。
- `readBoardOutlineAreaShape()` 会把分段闭合线框、整体 `POLYLINE`、`REGION` 都放进候选池，最后统一选最大。

相关函数：

- `closedLineSegmentsToArea(...)`
- `lineSegmentsBoundsToArea(...)`
- `parsePolygonSource(...)`
- `largestAreaShape(...)`
- `readBoardOutlineAreaShape()`

## 需要注意的边界

### 1. 圆弧分段板框

当前 `ARC` 读取主要按起点/终点参与闭合判断。

如果用户用多段圆弧手动画圆形板框，可能只是近似成端点多边形。

SDK 中 `IPCB_PrimitiveArc` 有：

```ts
getState_ArcAngle(): number
```

后续如果要精确支持“多段圆弧组成的板框”，可以进一步基于 `start / end / arcAngle` 采样圆弧点，而不是只用端点。

### 2. iframe/panel.js 是构建产物

不要只改 `iframe/panel.js`。

正确流程：

1. 改 `src/` 或 `iframe/panel.ts`
2. 跑 `npm run compile`
3. 跑 `npm run build`
4. 确认 `iframe/panel.js` 和插件包同步

### 3. 工作区已有很多改动

当前 git 工作区有大量已有改动。

不要随意 revert。

如果要继续改，先看相关文件当前状态，再做小范围 patch。

## 最近一次验证

已运行：

```bash
npm run compile
npm run build
```

结果：

- compile 通过
- build 通过
- `src/pcb/outline.ts`
- `dist/panel.js`
- `iframe/panel.js`

均已包含新的板框检测逻辑。

