# 嘉立创电热膜发热片设计布线计算公式总结

本文基于 `docs/嘉立创电热膜发热片设计布线计算公式.xlsx` 整理，用于指导电热膜线路生成插件的参数计算、自动间距推荐和后续代码实现。

表格包含两个有效工作表：

- `线路计算`：根据目标电阻、材料电阻率、材料厚度、线宽、发热区域尺寸，计算所需线长、可布线数量、中心线间距和发热丝间距。
- `电阻率计算`：根据实测电阻、宽度、厚度、长度反推材料电阻率，并对多组测量数据取平均。

## 1. 线路计算表

### 1.1 输入参数

| 参数 | 表格单元格 | 示例值 | 单位 | 含义 |
| --- | --- | ---: | --- | --- |
| `R` | `C2` | `15` | `Ω` | 目标回路电阻 |
| `rho` | `C3` | `0.72` | 表格标注为 `Ω·m` | 材料电阻率，插件中建议作为可配置材料参数 |
| `d` | `C4` | `0.03` | `mm` | 发热材料厚度 |
| `areaLength` | `F2` | `80` | `mm` | 发热区长 |
| `areaWidth` | `F3` | `40` | `mm` | 发热区宽 |
| `groupCount` | `F4` | `1` | `组` | 发热丝组数 |
| `lineWidth` | `F5` | `1.5` | `mm` | 假设线宽 |

### 1.2 长宽比计算

表格公式：

```text
L/W = R * d / rho * 1000
```

对应单元格：

```text
C5 = C2 * C4 / C3 * 1000
```

示例：

```text
15 * 0.03 / 0.72 * 1000 = 625
```

含义：

- `L/W` 表示达到目标电阻时，线路长度与线宽之间的比例关系。
- 在表格单位体系下，结果用于继续计算所需线长。
- 插件实现时应统一内部单位，建议统一使用 `mm`，并将电阻率参数明确命名为 `materialResistivity`，避免与铜电阻率混淆。

### 1.3 目标线长计算

表格公式：

```text
targetLength = groupCount * groupCount * (L/W) * lineWidth
```

对应单元格：

```text
F6 = F4 * F4 * C5 * F5
```

示例：

```text
1 * 1 * 625 * 1.5 = 937.5 mm
```

为什么是 `groupCount²`：

- 若有多组发热丝并联，为了保持总电阻不变，每组支路自身电阻需要提高。
- 并联组数越多，总线长需求会按组数平方增加。
- MVP 阶段可以先固定 `groupCount = 1`，后续再开放多组并联。

### 1.4 横向布线数量

表格公式：

```text
horizontalCount = EVEN(targetLength / areaLength)
```

对应单元格：

```text
B9 = EVEN(F6 / F2)
```

示例：

```text
EVEN(937.5 / 80) = 12
```

含义：

- 横向布线时，每一条主要发热线段沿发热区长度方向铺设。
- `targetLength / areaLength` 估算需要多少根横向线段。
- 使用 `EVEN` 取偶数，可以让蛇形线路入口和出口更容易落在同一侧，方便供电连接。

插件实现建议：

- 自动计算时不必只用 `EVEN`，应根据起点和终点同侧/异侧决定取偶数或奇数。
- 起点终点同侧：优先偶数行。
- 起点终点异侧：优先奇数行。

### 1.5 横向中心线间距

表格公式：

```text
horizontalPitch = areaWidth / (horizontalCount - 1)
```

对应单元格：

```text
B10 = F3 / (B9 - 1)
```

示例：

```text
40 / (12 - 1) = 3.636 mm
```

含义：

- `horizontalPitch` 是相邻两根发热线中心线之间的距离。
- 不是净线距。

### 1.6 横向发热丝间距

表格公式：

```text
horizontalSpacing = horizontalPitch - lineWidth
```

对应单元格：

```text
B11 = B10 - F5
```

示例：

```text
3.636 - 1.5 = 2.136 mm
```

含义：

- 这是两根发热丝边到边的净间距。
- 插件中 UI 展示的“线距”建议使用这个值。

### 1.7 横向边缘偏移

表格公式：

```text
horizontalHalfPitch = horizontalPitch / 2
```

对应单元格：

```text
B12 = B10 / 2
```

含义：

- 可作为首根/末根发热丝与边界之间的推荐中心线偏移。
- 插件中还需要叠加安全边距和半线宽，避免线路压到边界。

### 1.8 竖向布线计算

竖向布线与横向布线对称，只是长宽互换。

竖向可布线数：

```text
verticalCount = EVEN(targetLength / areaWidth)
```

对应单元格：

```text
E9 = EVEN(F6 / F3)
```

竖向中心线间距：

```text
verticalPitch = areaLength / (verticalCount - 1)
```

对应单元格：

```text
E10 = F2 / (E9 - 1)
```

竖向净线距：

```text
verticalSpacing = verticalPitch - lineWidth
```

对应单元格：

```text
E11 = E10 - F5
```

插件实现建议：

- 横向蛇形：主线段沿 `areaLength`，行数跨 `areaWidth`。
- 竖向蛇形：主线段沿 `areaWidth`，列数跨 `areaLength`。
- 自动模式可以同时计算横向和竖向方案，选择功率误差更小、净线距更合理、起终点连接更短的方案。

### 1.9 根据实际线长反推线宽

表格公式：

```text
lineWidth = rho * actualLength / (1000 * R * d * groupCount)
```

对应单元格：

```text
B16 = C3 * B15 / (1000 * C2 * C4 * F4)
```

示例输入：

```text
actualLength = 37106 mm
```

用途：

- 当用户已经画出实际线路长度后，可根据目标电阻反推需要的线宽。
- 对插件第二版很有价值：生成蛇形后，用实际线长反推推荐线宽，或提示当前线宽导致功率偏差。

注意：

- 表格示例中 `groupCount = 1`，多组并联时需要进一步核对公式是否应使用 `groupCount` 或 `groupCount²`。
- MVP 可以先不开放多组并联，避免公式歧义。

## 2. 电阻率计算表

### 2.1 单次电阻率反推

输入参数：

| 参数 | 表格单元格 | 示例值 | 单位 | 含义 |
| --- | --- | ---: | --- | --- |
| `R` | `B1` | `0.242` | `Ω` | 实测电阻 |
| `W` | `B2` | `10.2` | `mm` | 平均宽度 |
| `D` | `B3` | `0.05` | `mm` | 厚度 |
| `L` | `B4` | `0.408` | `m` | 长度 |

宽度取平均：

```text
W = (bigEndWidth + smallEndWidth) / 2
```

对应单元格：

```text
B2 = (D2 + F2) / 2
```

电阻率计算：

```text
rho = R * W * D / L
```

对应单元格：

```text
B5 = B1 * B2 * B3 / B4
```

示例：

```text
0.242 * 10.2 * 0.05 / 0.408 = 0.3025
```

### 2.2 多组测量反推电阻率

表格中 `A10:A35` 为多次实测电阻，`B10` 为长度，`C10` 为宽度，`D10` 为厚度。

单条数据电阻率：

```text
rho = R * 1000 * W * D / L
```

对应单元格：

```text
E10 = A10 * 1000 * $C$10 * $D$10 / $B$10
```

平均电阻率：

```text
averageRho = AVERAGE(E10:E35)
```

对应单元格：

```text
F10 = AVERAGE(E10:E35)
```

表格示例平均值：

```text
averageRho = 0.75389032020611
```

插件实现建议：

- 默认材料电阻率可以采用表格中线路计算示例值 `0.72`。
- 如果用户提供实测样条数据，后续可以增加“材料电阻率计算器”，用实测电阻、长度、宽度、厚度反推 `rho`。
- 若插件仅用于铜箔发热，需要另设铜电阻率模型；若用于电热膜材料，应保留材料电阻率输入。

## 3. 自动间距计算方案

根据表格公式，自动间距的核心链路为：

```text
目标电阻 R
  -> L/W 比值
  -> 目标总线长
  -> 可布线数量
  -> 中心线间距
  -> 净线距
```

### 3.1 以目标电阻为输入

```text
ratio = targetResistance * thickness / materialResistivity * 1000
targetLength = groupCount * groupCount * ratio * lineWidth
```

横向方案：

```text
count = chooseParity(targetLength / usableLength, startPoint, endPoint)
pitch = usableWidth / (count - 1)
spacing = pitch - lineWidth
```

竖向方案：

```text
count = chooseParity(targetLength / usableWidth, startPoint, endPoint)
pitch = usableLength / (count - 1)
spacing = pitch - lineWidth
```

### 3.2 以目标功率为输入

用户更常输入目标功率，因此插件需要先从功率反推目标电阻：

```text
targetResistance = voltage * voltage / targetPower
```

然后继续使用上面的目标电阻链路。

双层并联模式下：

```text
totalResistance = voltage * voltage / targetPower
singleLayerResistance = totalResistance * 2
```

原因：

- 两层相同线路并联时，总电阻约为单层电阻的一半。
- 为达到同一个目标总功率，单层线路应按 `2 * totalResistance` 设计。

### 3.3 线距兜底策略

自动计算可能失败，例如目标功率过高、区域太小、线距小于工艺最小值。

建议兜底：

```text
defaultSpacing = max(lineWidth, minManufacturingSpacing)
```

当自动计算出的净线距小于最小工艺间距时，应提示：

```text
目标功率过高，当前区域无法在安全间距内实现。建议增大区域、提高电压、加宽走线、增加材料厚度或启用双层模式。
```

## 4. 插件算法推荐

### 4.1 MVP 推荐算法

1. 用户输入发热区域、供电电压、目标功率、线宽、材料厚度、电阻率。
2. 根据目标功率计算目标总电阻。
3. 若双层模式开启，计算单层目标电阻。
4. 根据表格公式计算目标线长。
5. 分别计算横向和竖向蛇形方案。
6. 根据起点终点位置、线距合法性、实际功率偏差选择推荐方案。
7. 生成蛇形线路。
8. 用实际生成线长反算实际电阻和实际功率。
9. 在 UI 中展示推荐线距、实际功率、功率偏差和风险提示。

### 4.2 方向选择建议

优先级：

1. 起点终点位于左右两侧时，优先横向蛇形。
2. 起点终点位于上下两侧时，优先竖向蛇形。
3. 若某方向计算出的净线距小于最小工艺间距，则选择另一个方向。
4. 若两个方向都合法，选择实际功率更接近目标功率的方案。
5. 若两个方向都不合法，提示用户调整参数。

### 4.3 行数奇偶建议

表格默认使用 `EVEN`，但插件应结合起点终点：

```text
起点终点同侧：优先偶数行
起点终点异侧：优先奇数行
```

如果优先奇偶导致线距不合规，可以允许切换到另一个相邻行数，并在结果中提示。

## 5. 需要写入代码的核心函数

建议在 `src/electrical.ts` 中实现：

```ts
export function resistanceFromPower(voltage: number, power: number): number;

export function lineLengthRatio(
  resistance: number,
  thicknessMm: number,
  materialResistivity: number,
): number;

export function targetLineLength(
  ratio: number,
  lineWidthMm: number,
  groupCount: number,
): number;

export function resistanceFromGeometry(
  lengthMm: number,
  lineWidthMm: number,
  thicknessMm: number,
  materialResistivity: number,
  groupCount: number,
): number;
```

建议在 `src/geometry.ts` 中实现：

```ts
export function estimateSpacingOptions(params: HeaterRouteParams): SpacingOption[];

export function chooseBestSpacingOption(options: SpacingOption[]): SpacingOption;

export function generateSerpentineFromSpacing(option: SpacingOption): HeaterRouteResult;
```

`SpacingOption` 建议包含：

```ts
interface SpacingOption {
  orientation: 'horizontal' | 'vertical';
  count: number;
  pitchMm: number;
  spacingMm: number;
  targetLengthMm: number;
  estimatedLengthMm: number;
  estimatedResistanceOhm: number;
  estimatedPowerW: number;
  powerErrorRatio: number;
  warnings: string[];
}
```

## 6. 对现有需求文档的调整建议

建议将“线距”从必填主参数改为自动推荐参数：

- 默认模式：按目标功率自动计算线距。
- 高级模式：允许用户手动输入线距。
- 自动模式需要用户输入目标功率、供电电压、线宽、材料厚度、电阻率和最小工艺线距。
- UI 中展示推荐线距和实际功率偏差。

推荐默认值：

```text
目标功率：20 W
供电电压：12 V
线宽：1.5 mm
材料厚度：0.03 mm
材料电阻率：0.72
发热丝组数：1
最小工艺线距：0.3 mm
安全边距：1.0 mm
```

## 7. 注意事项

1. 表格中的电阻率单位标注为 `Ω·m`，但公式中同时出现 `mm` 和 `m` 的换算系数。插件实现时必须统一单位，并在 UI 中明确材料电阻率的单位来源。
2. 表格公式适合电热膜材料，不应直接等同于普通 PCB 铜箔电阻率。
3. `EVEN` 适合让蛇形入口出口同侧，但插件有起点终点，因此应动态选择奇偶。
4. 实际生成线路包含竖向连接段和引线，实际线长会比估算线长略长，生成后必须反算实际功率。
5. 多组并联公式在表格中存在 `groupCount²`，MVP 建议先固定为 `1`，后续再开放。
