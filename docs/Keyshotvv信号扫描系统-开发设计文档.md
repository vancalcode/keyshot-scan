# Keyshotvv 信号扫描系统 — 开发设计文档

| 项 | 内容 |
|---|---|
| 文档版本 | 1.1（2026-12-05 19:45 增补「推文采纳两条」；变更记录见附录 J） |
| 编写日期 | 2026-12-05（Asia/Shanghai） |
| 依据 | 黄总 2026-12-05 已核对规则；黄总 2026-12-05 19:38 采纳的两条推文规则（8.10、8.11）；第一轮扫描实测（`/workspace/keyshotvv-source/scans/2026-12-05/`）；策略备份 `strategy-analysis.md`；观察池备份 `watchlist-recommendation.md` |
| 读者 | 二次开发实现采集、识别、分栏、工作台的工程师 |
| 关联产物 | 工作台 Page `ccba90e4-02e9-4b9d-be6d-d90243c40612`（交互参考，非本系统实现）；策略定稿 Page `1ed58f3f-252c-4eb6-aa44-7f0d8ecd3e25`（业务规则来源之一，**不要在本仓库改这两页**） |
| 同目录附录 | `appendix-data-models.json`（字段枚举与示例） |

**规则来源标注约定（全文统一）**

- 【视频/已核对】：Keyshotvv 视频文稿中明确，且黄总已核对写入系统的硬规则  
- 【黄总确认】：黄总口头/消息确认的扫描方法、观察池、分栏与通知策略  
- 【第一轮启发式】：2026-12-05 第一轮扫描脚本/人工复核采用的可配置启发式，**不是视频官方阈值**  
- 【推文/黄总采纳】：Keyshotvv 在 X 推文里的原话，经黄总 2026-12-05 19:38 核对后**明确采纳**的规则（仅 8.10、8.11 两条）；推文里没给精确定义的部分，仍另标【第一轮启发式/待定】，**不得写成他的原话**  
- 【推文/待核对·未采纳】：推文里出现但黄总**未采纳**的发现；只出现在 8.12 和附录 J，**不进算法、不进配置默认值**  
- 【待定】：文档要求留口子，二次开发需验证后再定默认值  

---

## 目录

1. [文档信息与范围](#1-文档信息与范围)  
2. [术语表](#2-术语表)  
3. [总体架构](#3-总体架构)  
4. [运行与时间](#4-运行与时间)  
5. [观察池与合约映射](#5-观察池与合约映射)  
6. [数据源与接口（可调用规格）](#6-数据源与接口可调用规格)  
7. [数据模型](#7-数据模型)  
8. [结构识别与信号判定算法](#8-结构识别与信号判定算法)  
9. [分栏状态机与通知](#9-分栏状态机与通知)  
10. [工作台信息架构](#10-工作台信息架构)  
11. [扫描编排与作业](#11-扫描编排与作业)  
12. [配置项清单](#12-配置项清单)  
13. [第一轮实现实录与回归用例](#13-第一轮实现实录与回归用例)  
14. [质量、测试与日志](#14-质量测试与日志)  
15. [安全与边界](#15-安全与边界)  
16. [二次开发建议目录与接口草案](#16-二次开发建议目录与接口草案)  
17. [已知限制与缺口](#17-已知限制与缺口)  
18. [待定项清单](#18-待定项清单)  
19. [二次开发落地记录（2026-12-06/07）](#19-二次开发落地记录2026-12-0607)  
附录 A–J（J 为变更记录）  

---

## 1. 文档信息与范围

### 1.1 背景

黄总按 Keyshotvv（PA+ICT 流动性）模型做国内期货 + OKX（加密、贵金属、美股永续）的人工交易辅助。2026-12-05 已完成：规则核对、观察池确认、第一轮多周期扫描、分栏工作台。需要一份**可二次开发落地**的规格说明，把规则、接口、算法、分栏、回归用例写到最小颗粒度。

### 1.2 目标

实现一个**信号扫描系统**，能够：

1. 按观察池拉取真实 OHLC（禁止编造价格）。  
2. 按【视频/已核对】硬规则识别：≥2 等高/等低、清扫、收盘信号 K；通道内不反做。  
3. 按【黄总确认】多周期三层并行扫描并合并结果。  
4. 输出分栏状态：硬信号 / 候选 / 待观察 / 暂无格局 / 缺数据，并支持工作台展示与通知（**不只硬信号才提示**）。  
5. 按【推文/黄总采纳】两条补充规则：跨周期找等高/等低（8.10）、日线 EMA20 与均线排列方向过滤（8.11）。  
6. 可复现第一轮 SS2701 做多判定，并对「不该报」的品种做负例；SS2701 在日线 EMA20 下的复核见 13.2.1。

### 1.3 非目标（明确不做）

| 非目标 | 说明 |
|---|---|
| 自动下单 / 交易执行 | 系统只扫描与提醒，不下单 |
| 把博主习惯当硬拒绝 | 「两次失败停手」「1:2 推保本」「约 1% 仓位」【视频】但黄总确认「不用强限制」「两次失败停手，不用做硬过滤」→ **仅记录为习惯字段，不参与过滤** |
| 山寨币映射纳指/日经 | 黄总当前可交易市场不覆盖；禁止硬凑 |
| 生产级交易所直连终端 | 第一轮用公开行情；文档如实写免责 |
| 假装东方财富 K 线已可用 | 第一轮 SSL 失败，仅作备选设计 |

### 1.4 自检标准

未参加过前期聊天的开发者，只凭本文档应能：实现采集 → 识别 → 分栏 → 工作台 API；并用附录数据复现 SS2701；缺数据时显式标记而非猜价。

---

## 2. 术语表

| 术语 | 定义 | 来源 |
|---|---|---|
| EQ / 等点 | 等高点（Equal High）或等低点（Equal Low）；至少两个摆动高/低在容差内对齐 | 【视频/已核对】 |
| 清扫（Sweep） | 价格刺破等点外侧（拿走流动性）后，价格收回等点内侧 | 【视频/已核对】 |
| 信号 K | 清扫后收出的确认 K 线；通常等**收盘**确认，不按影线或未收盘 K 宣布 | 【视频/已核对】 |
| FVG | Fair Value Gap；**不作为入场依据**，仅表示力量/现象 | 【视频/已核对】 |
| 主形态 | 「趋势的中继形态假突破的反转」：顺势背景下假突破等点后反转中继 | 【视频/已核对】 |
| 通道过滤 | 若等点本身处在通道内，**不用本假突破模型反做通道** | 【视频/已核对】 |
| 主层 | 1H 或 60m 定结构 + 15m 等清扫与信号 K（权重最高） | 【黄总确认】 |
| 快层 | 15m 定结构 + 5m 进场；必须与更大级别方向一致 | 【黄总确认】 |
| 期货例行层 | 交易日 15:00 后日线+60m；夜盘 15m/5m 择时 | 【黄总确认】+【视频】选标流程 |
| 硬信号 | 三硬条件齐全且未触发通道反做过滤；可执行级别提醒 | 【黄总确认】分栏 |
| 候选 | 结构接近完整，只缺一环（如已有双等点，待清扫或待信号 K） | 【黄总确认】 |
| 待观察 | 有苗头/价格未到位/旧结构已走完需重标 | 【黄总确认】 |
| 暂无格局 | 近端无清晰双等点，或真破位/结构失效/否决 | 【黄总确认】 |
| 缺数据 | 当次拉不到可用 OHLC，禁止猜价 | 【黄总确认】+工程约束 |
| 主力合约 | 同品种当前成交量（或持仓）最大的具体交割月 | 市场惯例；第一轮用成交量确认 |
| 连续合约 | 新浪 `XX0`（如 `SR0`）合成序列；非可交易月码 | 第一轮郑商所月码失败时的降级 |
| R | 风险单位；盈亏比讨论用。本系统不做仓位硬过滤 | 【视频】习惯 |
| 结构周期 S / 等点周期 E | 跨周期找等点时：S 为较大周期结构背景，E 为在其中找等高/等低的较小周期。映射 1H→5m、4H→15m、日线→1H | 【推文/黄总采纳】 |
| 跨周期等点（xtf） | 在 S 的结构背景里，用 E 周期找到的等高/等低；Setup 里 `eq_discovery=xtf_map` | 【推文/黄总采纳】 |
| 方向偏向（DirectionBias） | 用最近已收盘日线的 EMA20 与均线排列算出的 `bull/bear/neutral/unknown`；决定只允许做多回调还是只允许做空反弹 | 【推文/黄总采纳】；具体判定【第一轮启发式/待定】 |

---

## 3. 总体架构

### 3.1 模块划分

```
┌─────────────┐   ┌──────────────┐   ┌────────────────┐
│ Watchlist   │──▶│ ContractMap  │──▶│ MarketData     │
│ (观察池配置) │   │ (主力月解析)  │   │ (OKX/Sina/备选) │
└─────────────┘   └──────────────┘   └───────┬────────┘
                                              │ Bars
                                              ▼
                                     ┌────────────────┐
                                     │ StructureEngine│
                                     │ 摆动/EQ/清扫/   │
                                     │ 信号K/通道     │
                                     └───────┬────────┘
                                              │ Setups
                    ┌─────────────────────────┼─────────────────────────┐
                    ▼                         ▼                         ▼
           ┌────────────────┐      ┌────────────────┐        ┌────────────────┐
           │ MultiTF Merge  │      │ ColumnState    │        │ Notify         │
           │ 同品种合成/冲突 │      │ 硬信号/候选/…  │        │ 分栏更新可提示  │
           └────────────────┘      └───────┬────────┘        └────────────────┘
                                            ▼
                                   ┌────────────────┐
                                   │ Workbench API  │
                                   │ / ScanStore    │
                                   └────────────────┘
```

| 模块 | 职责 |
|---|---|
| `Watchlist` | 品种清单、启用开关、相关组（科技美股、焦煤/焦炭等） |
| `ContractMap` | 品种 → 交易所/代码 → 当前主力月；郑商所月码解析 |
| `MarketData` | 拉 K 线/行情、限频、重试、落盘、缺数标记 |
| `StructureEngine` | 摆动、EQ 聚类、清扫、信号 K、通道过滤；跨周期等点（8.10，`xtf`） |
| `BiasFilter` | 用已收盘日线算 `DirectionBias`，对 Setup 过滤或封顶（8.11） |
| `MultiTF Merge` | 主层/快层/期货层对齐；同向合并；冲突听大级别 |
| `ColumnState` | 分栏进入/退出；作废条件 |
| `Notify` | 扫描结束推送摘要（各栏变化，不只硬信号） |
| `Workbench` | 查询/筛选分栏；二次开发前端按字段渲染 |
| `ScanOrchestrator` | 定时与手动扫描生命周期、幂等 run_id |
| `Config` | 全部可变参数 |

### 3.2 一次扫描生命周期

1. 创建 `ScanRun`（`run_id`, `started_at` Asia/Shanghai，模式：`realtime`|`static_weekend`）。  
2. 加载 `Watchlist` + `Config`。  
3. 对每个品种：`resolve_contract` → `fetch_bars`（多周期；v1.1 起含**日线**，OKX 另含 4H，见 6.1.2）→ 失败则 `ColumnStatus=缺数据`。  
4. 先对合约用最近已收盘日线算 `DirectionBias`（8.11）；再各周期跑 `StructureEngine`（含跨周期等点 8.10），Setup 产出后过 `BiasFilter`。  
5. `MultiTF Merge` 得到品种级 `Setup[]` 与缺失原因。  
6. `ColumnState.assign`。  
7. 相关组去重建议（不自动删栏，可降权备注）。  
8. 落盘 raw + analysis；更新工作台快照；发通知。  
9. `ScanRun` 结束：`finished_at`、计数、错误列表。

### 3.3 数据流（简）

`Instrument` → `Contract` → `Bar[]` → `SwingPoint[]` → `EqualLevel[]` → `Sweep?` → `SignalCandle?` → `Setup` → `ColumnStatus` → Workbench/Notify。  
**v1.1 并行支路**：`Bar[1d,已收盘]` → `DirectionBias` →（过滤/封顶）`Setup`；`EqualLevel` 可由 8.10 的 (S,E) 周期对产生。

---

## 4. 运行与时间

### 4.1 时区

- 系统内统一 **Asia/Shanghai（UTC+8）**。【黄总确认】用户时区  
- OKX 返回毫秒 Unix epoch（UTC）；入库时转上海时间字符串 `YYYY-MM-DD HH:mm:ss`。  
- 新浪期货字段 `d` 已是北京时间风格字符串（日线 `YYYY-MM-DD`，分钟 `YYYY-MM-DD HH:mm:ss`）。

### 4.2 国内期货时段（实现需可配置日历）

【待定：精确小节假日表】二次开发应接入交易日历。第一轮经验：

- **日盘**：品种依赖（商品大致上午+下午，15:00 前后收盘）。黄总/视频强调 **15:00 收盘后做功课**。【视频】+【黄总确认】  
- **夜盘**：部分品种 21:00 起；周五夜盘可进入周六凌晨；**周六白天休市**。  
- **静态扫描（周末）**：用最近交易日（第一轮为 2026-12-04 周五）日线 + 60m；若有清晰结构，标注「等周日夜盘再用 15m/5m 跟踪」。【黄总确认】

### 4.3 OKX

- **BTC/ETH/XAU/XAG**：近乎 7×24，周末可实时扫。【第一轮实测】  
- **美股永续（NVDA 等）**：周末仍可能有薄量合成报价；**不得冒充正规美股盘中**。第一轮截到周五美股收盘前约上海时间 **05:30**。【黄总确认】+【第一轮启发式】

### 4.4 扫描模式

| 模式 | 何时 | 行为 |
|---|---|---|
| `futures_post_close` | 交易日 ≥15:00 | 全池期货日线+60m 结构；近端进候选/观察 |
| `futures_night` | 夜盘时段 | 对硬信号+候选用 15m/5m 择时 |
| `okx_realtime` | 任意（加密/贵金属） | 主层 1H+15m；快层 15m+5m |
| `us_static` | 美股休市 | 用截断到上一日正规时段的 K 线 |
| `weekend_static` | 周六日 | 期货/美股静态；加密贵金属可 realtime |

---

## 5. 观察池与合约映射

### 5.1 最终观察池【黄总确认】

**国内期货（优先）**  
鸡蛋、焦煤（焦炭可不看）、铁矿、豆一、豆粕（菜粕不看）、生猪、白糖、天然橡胶、棕榈油、沪锡、沪镍、欧线集运、尿素、不锈钢（有清晰 EQ 才看重）。  

**有条件**  
碳酸锂、甲醇（偏日内）、沪铜。  

**不要扫**  
沪金、沪银（金银走 OKX 的 XAU、XAG）。  

**OKX**  
XAU、XAG、BTC、ETH；美股：NVDA、MSFT、AAPL、META、ORCL。  

**明确缺口**  
纳指、日经：视频常讲，黄总当前做不了 → 系统列为 `unsupported`，禁止山寨币映射。【视频】+【黄总确认】  

**XAG 特例**  
Keyshotvv 原话白银不看；黄总要求扫 XAG → 按同一硬规则扫，配置标记 `source_scope=user_override`。【视频】vs【黄总确认】

### 5.2 第一轮 OKX 合约代码【第一轮实测】

| 品种 | instId | instType |
|---|---|---|
| BTC | `BTC-USDT-SWAP` | SWAP |
| ETH | `ETH-USDT-SWAP` | SWAP |
| XAU | `XAU-USDT-SWAP` | SWAP |
| XAG | `XAG-USDT-SWAP` | SWAP |
| NVDA | `NVDA-USDT-SWAP` | SWAP |
| MSFT | `MSFT-USDT-SWAP` | SWAP |
| AAPL | `AAPL-USDT-SWAP` | SWAP |
| META | `META-USDT-SWAP` | SWAP |
| ORCL | `ORCL-USDT-SWAP` | SWAP |

核对方式：`GET https://www.okx.com/api/v5/public/instruments?instType=SWAP`，过滤 `instId`。

### 5.3 第一轮期货主力月（2026-12-05 当时）【第一轮实测】

| 品种 | 主力月 | 确认依据 |
|---|---|---|
| 鸡蛋 | JD2701 | hq 成交量最大 |
| 焦煤 | JM2701 | 同上 |
| 铁矿 | I2705 | 同上 |
| 豆一 | A2701 | 同上 |
| 豆粕 | M2701 | 同上 |
| 生猪 | LH2703 | 同上 |
| 天然橡胶 | RU2705 | 同上 |
| 棕榈油 | P2705 | 同上 |
| 沪锡 | SN2701 | 同上 |
| 沪镍 | NI2701 | 同上 |
| 欧线集运 | EC2701 | 同上 |
| 不锈钢 | SS2701 | 同上 |
| 碳酸锂 | LC2705 | 同上 |
| 沪铜 | CU2701 | 同上 |
| 白糖 | **SR0 连续（降级）** | 具体月码解析失败 |
| 尿素 | **UR0 连续（降级）** | 同上 |
| 甲醇 | **MA0 连续（降级）** | 同上 |

### 5.4 主力合约发现算法（二次开发必须自动化）

**输入**：品种根码（如 `JM`、`SR`）、候选月列表、行情接口。  
**输出**：`contract_code`、`discovery_method`、`as_of`。

**步骤（第一轮做法泛化）**：

1. 根据当前年月生成候选月：DCE/SHFE/INE/GFEX 用 `YYMM`（如 2701）；**CZCE（郑商所）常用三位** `YMM`（如 705 表示 2027-05）——第一轮对 `SR701/SR705` 请求 hq 返回空串，导致失败。【第一轮实测】  
2. 批量请求：`https://hq.sinajs.cn/list=nf_JD2701,nf_JM2701,...`  
   - Header：**必须** `Referer: https://finance.sina.com.cn`  
   - 编码：响应 `gbk`  
3. 解析 `var hq_str_nf_XXX="字段逗号分隔"`；成交量取第 14 个字段（0-based index **13**），持仓 index **14**，最新价 index **6**，日期 index **17**（第一轮解析约定）。  
4. 同品种根码下按 `volume` 降序取第一为 `MAIN`；volume=0 时用 `oi` 兜底。【第一轮启发式】  
5. 若候选全空（郑商所常见）：  
   - 降级拉 `nf_SR0` 等连续行情 + `InnerFuturesNewService` 的 `SR0` K 线；  
   - `ColumnStatus` 备注 `contract_fallback=continuous`；  
   - 日志告警，进入「待修复月码表」队列。  
6. **禁止**沿用过期月码；每次扫描重新发现或缓存 TTL≤1 交易日。【待定 TTL 精确值，建议 1 交易日】

**相关品种去重组【视频】+【黄总确认】**：

- `{焦煤}`（焦炭默认不看）  
- `{豆粕}`（菜粕不看）  
- `{NVDA,MSFT,AAPL,META,ORCL}` 科技美股：同向硬信号最多保留结构最优 1 只，其余降为待观察并注明相关  
- 油脂内优先棕榈油（池内已只留棕榈油为主）  

---

## 6. 数据源与接口（可调用规格）

### 6.1 OKX 公开 REST

**鉴权**：公开行情无需 API Key。【第一轮实测】  

**限频**：官方有公共限频；建议保守：同 IP ≤10 次/秒，批次间 sleep 50–200ms。【待定/建议】

#### 6.1.1 合约列表

```
GET https://www.okx.com/api/v5/public/instruments?instType=SWAP
```

响应：`{ "code":"0", "data":[ { "instId","state","settleCcy",... } ] }`

#### 6.1.2 K 线

```
GET https://www.okx.com/api/v5/market/candles
  ?instId=BTC-USDT-SWAP
  &bar=1H          # 第一轮：1H | 15m | 5m；v1.1 增：4H | 1D（见下）
  &limit=300
```

**返回 `data[]` 单根（字符串数组，新→旧）**【第一轮实测】：

| Index | 字段 | 类型 | 含义 |
|---|---|---|---|
| 0 | ts | string(ms) | 开盘时间 Unix ms UTC |
| 1 | o | string | 开 |
| 2 | h | string | 高 |
| 3 | l | string | 低 |
| 4 | c | string | 收 |
| 5 | vol | string | 成交量（张/币，按合约） |
| 6 | volCcy | string | 计价币成交量 |
| 7 | volCcyQuote | string | 报价币成交量 |
| 8 | confirm | "0"\|"1" | **0=未完结K，1=已完结** |

**处理规则**：

1. 反转为时间升序。  
2. 信号判定**只用 `confirm=1`**；最新未完结 K 可显示但不宣布信号。【视频/已核对】+【第一轮】  
3. 入库示例：`ts=1796461200000` → 上海 `2026-12-05 17:00:00`。  
4. **v1.1 新增取数**：`bar=1D`（方向偏向，8.11 只用 `confirm=1` 的日线）、`bar=4H`（跨周期 4H→15m，8.10）。字段同上表。【待实测】OKX 文档所述 `1D` 与 `1Dutc` 的日线切分时点（UTC+8 对齐 vs UTC 对齐）第一轮**没有实测**；二次开发须先拉一次核对日线开盘时间再定 `okx_daily_bar_param`。美股永续日线只用截断到上一正规收盘的已完结 K（与 4.3 一致）。  

#### 6.1.3 Tickers（可选）

```
GET https://www.okx.com/api/v5/market/tickers?instType=SWAP
```

过滤观察池；第一轮落盘 `tickers.tsv`：`instId, last, volCcy24h, ts`。

#### 6.1.4 curl 示例

```bash
curl -sS "https://www.okx.com/api/v5/market/candles?instId=SS2701&bar=1H&limit=3"
# 正确示例：
curl -sS "https://www.okx.com/api/v5/market/candles?instId=XAU-USDT-SWAP&bar=15m&limit=3"
```

### 6.2 新浪期货

#### 6.2.1 实时/主力发现

```
GET https://hq.sinajs.cn/list=nf_SS2701,nf_JM2701
Header: Referer: https://finance.sina.com.cn
```

响应示例形态：`var hq_str_nf_SS2701="不锈钢2701,...";`  
无合约：`var hq_str_nf_SR705="";`

#### 6.2.2 日线 K（JSONP）【第一轮成功】

```
GET https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_=/InnerFuturesNewService.getDailyKLine
  ?symbol=SS2701
  &type=2026_12_05
```

- 剥 JSONP：取 `=(` 与 `);` 之间 JSON。  
- 元素为对象：`{ d,o,h,l,c,v,p,s? }`  
  - `d` 日期；`o/h/l/c` 价格字符串；`v` 成交量；`p` 持仓；`s` 结算（日线常见）  

#### 6.2.3 分钟 K【第一轮成功】

```
GET https://stock2.finance.sina.com.cn/futures/api/jsonp.php/=/InnerFuturesNewService.getFewMinLine
  ?symbol=SS2701
  &type=60        # 60 | 15 | 5 等
```

对象字段：`{ d,o,h,l,c,v,p }`，`d` 含时间。

**注意**：旧接口 `IndexService.getInnerFuturesDailyKLine` 对连续合约曾返回过期数据；**以 NewService 为准**。【第一轮实测】

#### 6.2.4 异常 bar

第一轮 SS2701 60m 出现 `2026-12-07 00:00:00`（扫描日为 12-05）薄量 bar。  
**规则【第一轮启发式】**：丢弃 `bar_time > now + 6h` 的 bar；或标记 `anomaly=true` 不参与摆动。

### 6.3 东方财富（备选，第一轮失败）

- 主连代码表：`https://futsse-static.eastmoney.com/redis?msgid=gnweb` 及分市场 msgid —— **第一轮可拉到**（如沪铜主连 `113.cum`）。  
- K 线：`https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=114.jmm&klt=101&...`  
  - **第一轮现象**：`OpenSSL SSL_read ... unexpected eof` / 连接被远端断开 → **未采用**。  
- 二次开发备选：换节点（`90.push2his...`）、浏览器 UA、或券商/交易所官方源；成功前不得写入生产路径。

### 6.4 失败、重试、降级

| 条件 | 动作 |
|---|---|
| HTTP/SSL 失败 | 最多 3 次指数退避；仍失败 → 该周期 `缺数据` |
| JSON 空 / code≠0 | 记错误；品种 `缺数据` 或合约降级 |
| 仅连续合约可用 | 可扫结构，但 `contract_quality=degraded` |
| 禁止 | 用过期缓存价格冒充当次扫描收盘价超过 TTL |

### 6.5 本地落盘约定【第一轮结构】

```
/workspace/keyshotvv-source/scans/YYYY-MM-DD/
  raw/okx/{INST}_{bar}.json
  raw/okx/tickers.tsv
  raw/futures/sina_{CODE}_{daily|60m|15m|5m}.json   # 5m 为 v1.1 跨周期等点所需，第一轮未拉
  raw/futures/sina_month_mains.json
  raw/futures/em_mains.json          # 可选对照
  analysis/final_curated.json
  analysis/workbench_columns.json
  analysis/scan_results*.json        # 算法中间结果，非生产契约
```

第一轮扫描逻辑在会话中一次性 Python 执行，**没有**提交生产脚本；中间结果仅供对照。二次开发应新建正式包（见第 16 章）。

---

## 7. 数据模型

下列为逻辑模型；JSON 示例见 `appendix-data-models.json`。

### 7.1 Instrument

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | Y | 稳定 ID，如 `fut.SS` / `okx.BTC` |
| name | string | Y | 不锈钢 / BTC |
| venue | enum | Y | `DCE\|SHFE\|CZCE\|INE\|GFEX\|OKX` |
| kind | enum | Y | `futures\|okx_swap` |
| root_symbol | string | Y | `SS` / `BTC` |
| priority | enum | Y | `core\|conditional\|user_override` |
| related_group | string? | N | 如 `us_tech` |
| notes | string? | N | 如「不锈钢要有清晰 EQ」 |

### 7.2 Contract

| 字段 | 类型 | 说明 |
|---|---|---|
| instrument_id | string | |
| code | string | `SS2701` / `BTC-USDT-SWAP` |
| continuous_code | string? | `SS0` |
| discovery_method | enum | `volume_hq\|continuous_fallback\|manual` |
| as_of | date | 发现日期 |
| volume | number? | |
| oi | number? | |

### 7.3 Bar

| 字段 | 类型 | 说明 |
|---|---|---|
| contract | string | |
| timeframe | enum | `1d\|60m\|15m\|5m\|1H`（1H 与 60m 语义对齐） |
| time | string | Asia/Shanghai |
| open,high,low,close | number | |
| volume | number | |
| oi | number? | 期货 |
| confirm | bool | OKX；期货日线/历史分钟视为 true |
| anomaly | bool | 未来时间戳等 |

### 7.4 EqualLevel（等点）

| 字段 | 类型 | 说明 |
|---|---|---|
| side | enum | `high\|low` |
| price | number | 成员均价或中位【第一轮用均价】 |
| members | SwingPoint[] | ≥2 |
| tolerance_used | number | |
| quality | enum | `clear\|messy` |
| eq_tf | enum | v1.1：等点所在周期 E（`1H\|60m\|15m\|5m`）【推文/黄总采纳】 |
| structure_tf | enum? | v1.1：该等点所依附的结构周期 S；原生等点为 null |
| discovery | enum | v1.1：`native\|xtf_map`；默认 `native` |

### 7.5 Sweep / SignalCandle / Setup

见附录 JSON。关键约束：

- `Sweep.extreme`：刺破侧最高高 / 最低低  
- `SignalCandle.time >= Sweep` 过程内或紧随；`confirm=true`  
- `Setup.invalidate`：收盘再度越过 `Sweep.extreme`  
- `Setup.layer`：`main_1h\|main_60m\|fast_15m\|futures_daily\|futures_60m`；v1.1 增 `xtf`（仅当该 Setup 只由跨周期等点命中、没有原生层同向命中时）
- v1.1 新增 Setup 字段：`eq_tf`、`structure_tf`、`eq_discovery(native\|xtf_map)`、`xtf_confirmed(bool)`、`bias(bull\|bear\|neutral\|unknown\|off)`、`bias_state_note`、`cap_column(ColumnStatus?)`；`filtered` 枚举增 `bias_counter`  

### 7.6 ColumnStatus 枚举

`HARD_SIGNAL | CANDIDATE | WATCH | NO_STRUCTURE | NO_DATA`

### 7.7 ScanRun

`run_id, mode, started_at, finished_at, counts{}, errors[], config_snapshot`

### 7.8 DirectionBias（v1.1，【推文/黄总采纳】）

| 字段 | 类型 | 说明 |
|---|---|---|
| contract | string | |
| tf | enum | 固定 `1d`（`bias_tf`） |
| as_of_bar | string | 参与计算的**最后一根已收盘**日线的日期 |
| direction | enum | `bull\|bear\|neutral\|unknown\|off` |
| ema_period | int | 默认 20 |
| ema_last | number | |
| close_last | number | |
| ema_slope | number | `ema[-1] - ema[-1-bias_slope_lookback]`（价格单位） |
| atr_daily | number | |
| flat_eps | number | `bias_flat_slope_atr_k * atr_daily` |
| mode | enum | `ema20_slope\|ema_stack` |
| reason | string | `unknown` 时写原因，如 `insufficient_daily_bars` |

---

## 8. 结构识别与信号判定算法

> 下列默认参数均标【第一轮启发式】，必须进 Config，**禁止写进代码当「视频规定」**。

### 8.1 硬条件（不可配置关闭）【视频/已核对】

1. ≥2 个较清晰等高或等低  
2. 流动性清扫（刺破后收回）  
3. 信号 K **收盘**确认  
4. 等点在通道内 → **不反做**  

> v1.1 说明：8.10（跨周期找等点）与 8.11（方向过滤）是 2026-12-05 黄总**另行采纳**的两条规则，**不属于**上述四条视频硬条件；8.11 带总开关 `bias_filter_enabled`，8.10 带 `xtf_enabled`。四条硬条件本身未改。

### 8.2 摆动高/低

对序列 `bars[i]`（已过滤 anomaly / 未收盘按策略）：

```
left = config.swing_left          # 第一轮严格版常用 4
right = config.swing_right         # 4
若 high[i] >= 左侧 left 根 high 且 > 右侧 right 根 high → 摆动高
若 low[i]  <= 左侧 left 根 low  且 < 右侧 right 根 low  → 摆动低
```

边界：序列两端 `left/right` 不足的不做摆动。

### 8.3 等高/等低聚类

```
tol = clamp(ATR(n=14)*k_atr, price*k_min, ATR*k_max)
# 第一轮严格版约：k_atr=0.15, k_min=0.0005, k_max=0.28【第一轮启发式】

同 side 摆动价排序后贪心聚类：|p - level| <= tol 归入同一簇
簇内再稀疏：相邻成员 index 间隔 >= min_sep_bars（第一轮约 5）
成员数 >= 2 且首尾跨度 >= min_span_bars（第一轮约 10）
maxdev 过大或相对价差过大 → quality=messy 丢弃
「黄总：你看着办」→ 这些阈值全部可配，UI 可调
```

**v1.1**：上述聚类在「等点周期」上执行，ATR 用该周期自己的 ATR。原生层等点周期 = 该层信号周期；跨周期等点（8.10）等点周期 = E。

### 8.4 清扫

对 EQ high 做空场景：

- 在最后一枚 EQ 成员之后的窗口内，出现 `high > level + pierce_eps`（`pierce_eps≈0.2*tol`【第一轮启发式】）  
- 跟踪极值 `extreme_high`  
- **深度**：`extreme - level`  
  - `< min_sweep_depth`（浅刺破噪声）→ 否决【第一轮人工否决 XAG 类】  
  - `> max_sweep_depth`（约 1.3*ATR）→ 倾向真破位，不报硬信号【第一轮启发式】  
- 在 `pierce_max_bars`（约 3）内收盘回到 level 下方  

EQ low 做多对称。

### 8.5 信号 K【视频/已核对】+【第一轮启发式】

在收回发生的那根（或紧后允许的下一根，Config）上：

**做多**：`close > eq_level`，且（下影线 ≥ 0.3~0.4 * range，或强阳实体收回）  
**做空**：`close < eq_level`，且上影/阴线对称  

**必须** `confirm=true`（或期货已收盘 bar）。

### 8.6 通道过滤【视频/已核对】算法【第一轮启发式】

第一轮用线性回归收盘价 + 残差触及次数粗判通道（**不是精确几何通道**）：

```
lookback≈60；对 close 做 OLS 得 slope, intercept
std = residual std；atr = ATR
若 |slope| 太小 → 非通道
若上/下轨触及次数均 ≥6 且 std < 2.2*atr → channel=true, direction=up/down
若 channel up 且 setup.side=short → 过滤
若 channel down 且 setup.side=long → 过滤
```

文档要求：二次开发可替换为更严谨的平行通道，但须保留同一过滤语义，并回归测试。

### 8.7 多周期对齐【黄总确认】

| 层 | 结构 TF | 信号 TF | 约束 |
|---|---|---|---|
| 主层 | 1H 或 60m | 15m | 权重最高 |
| 快层 | 15m | 5m | 不得与更大级别方向相反单独开反向 |
| 期货例行 | 日线+60m | 夜盘 15m/5m | 15:00 后先结构 |

合并：

1. 同品种同向：合成一条，保留最高权重层，附注其他层共振。  
2. 同品种反向：听大级别（日线/1H > 15m > 5m）。  
3. 快层若大级别 channel/偏差相反 → 丢弃快层反向单。

**v1.1 增补（不改上面三条、不删任何层）**：跨周期等点（8.10）作为「找等点的周期对照」叠加在三层之上；方向偏向（8.11）对所有层统一生效。衔接细节见 8.10.2。

### 8.8 时间顺序不变量

`EQ形成 → Sweep刺破 → 收回+Signal收盘 → 入选硬信号`  
禁止信号时间早于 EQ 最后成员；禁止用未收盘 K 升硬信号。

v1.1 增补：`DirectionBias` 只能用「信号时间之前已收盘」的日线计算（防未来函数）；跨周期等点的 S 周期结构、E 周期等点与信号 K 同样遵守上面的时间顺序。

### 8.9 「已走完」降级【第一轮启发式】

价格已远离进场区多个 ATR，或目标侧流动性已大幅兑现 → 不得留在硬信号；进待观察「重标结构」（如甲醇、META、XAU 旧多）。

### 8.10 跨周期找等高/等低【推文/黄总采纳 2026-12-05】

**来源（原话，一字未改）**：「一般来说1H出现5M等高是值得尝试的，4H出现15分钟，日线出现1H」，前一句是「等高或等低每个人的定义不同，他是一个主观的定义。需要根据自己交易的级别来确定」。出处 https://x.com/Keyshotvv/status/2115435113014346129（推文配图里的私信截图，已转录；他同时明确说这是主观定义）。

#### 8.10.1 规则

在较大周期的结构背景 S 里，用较小周期 E 去找等高/等低；找到后照常走 8.4 清扫、8.5 信号 K（收盘确认）。映射表（`xtf_pairs`，可配）：

| 结构周期 S | 等点周期 E | 默认 | 备注 |
|---|---|---|---|
| 1H（期货写 60m） | 5m | 开 | 期货 5m 需新拉（6.2.3 `type=5`），第一轮未拉 |
| 4H | 15m | OKX 开；期货关 | OKX 有 `4H` 线；期货需由 60m 聚合并处理日盘/夜盘分段，**【待定】**，默认关 |
| 日线 | 1H（期货写 60m） | 开 | 期货上等同现有「日线+60m」例行层，无新增行为 |

#### 8.10.2 与现有三层如何衔接（**原有三层全部保留**）

| 现有层 | 保留方式 | 与映射的关系 |
|---|---|---|
| 主层：1H/60m 结构 + 15m 等清扫与信号 K | 原样保留 | 映射 1H→**5m**；主层现有写法是 1H→**15m**。两者**有出入**：按「这条作为找等点的周期对照，原有三层保留」处理，即 5m 等点是**额外追加**的扫描，不替换 15m；是否最终以 5m 取代 15m 列入待定（18 章） |
| 快层：15m 结构 + 5m 进场 | 原样保留 | 映射 4H→15m 的 E=15m 与快层的 15m 等点周期重合；同一等点被两个来源命中时合并去重（见 8.10.3 第 8 步） |
| 期货例行层：日线 + 60m（15:00 后） | 原样保留 | 映射 日线→1H（60m）与它一致，不新增 |

不引入「5M/1M 不看」之类的删层说法——该说法在推文里出现过，但黄总**未采纳**（见 8.12）。

#### 8.10.3 算法步骤

对每个启用的 (S,E) 且 S、E 两个周期的已收盘 K 线都齐备：

1. 在 S 周期做摆动识别，得到 `key_levels_S` = S 周期的摆动高/低 ∪ S 周期等点均价。  
2. 在 E 周期按 8.2–8.3 找摆动与等点聚类（`tol` 用 E 周期自己的 ATR）。  
3. **上下文检查**：E 等点价与最近的 `key_level_S` 距离 ≤ `xtf_context_near_atr_k × ATR_S`（默认 1.0）。推文只说「1H 出现 5M 等高」，**没有给距离阈值**，此默认值是【第一轮启发式/待定】。不通过的等点不算跨周期等点（仍可能作为原生等点参与原生层判定）。  
4. 对通过检查的等点跑 8.4 清扫与 8.5 信号 K，清扫与信号 K 都在 E 周期上，`confirm=true`。  
5. 通道过滤（8.6）：S、E 两个周期各跑一次，任一周期命中「通道内反做」即过滤（保守处理，**【工程决定/待定】**，原因：等点所在的大结构若是通道，反做同样违反已核对规则）。  
6. 方向偏向过滤（8.11）：和其他层一视同仁。  
7. 同品种反向冲突按 8.7 规则 2 听大级别；S 周期有反向硬信号时丢弃本 xtf Setup。  
8. 合并：若同方向、同一等点价（差 ≤ `tol`）也被原生层命中 → 合并为一条，保留原生层 layer，写 `xtf_confirmed=true`；只被跨周期命中 → `layer=xtf`，权重低于主层、高于快层【待定，可调】。  
9. 输出 Setup：`eq_tf=E`、`structure_tf=S`、`eq_discovery=xtf_map`。

**能否升硬信号**：`xtf_allow_hard`（默认 true）。xtf Setup 若满足三条视频硬条件（≥2 等点 + 清扫 + 收盘信号 K）且通过通道与方向过滤，可进硬信号；设为 false 时封顶候选。推文原话只说「值得尝试」，该默认【待定】，建议第一轮回归看 5m 噪声量后再定。

**周期参数提醒**：`eq_min_sep_bars=5`、`eq_min_span_bars=10` 在 5m 上只代表 25 分钟 / 50 分钟，可能偏噪；可按 E 周期单独配 `xtf_eq_min_sep_bars`、`xtf_eq_min_span_bars`（默认沿用原值，【待实测】）。

### 8.11 方向过滤：日线 EMA20 与均线排列【推文/黄总采纳 2026-12-05】

**来源（原话，一字未改）**：
- 「很重要的一点是顺大势，日线多头排列回调低多，空头排列反弹高空，这样就不会左右脑互博」 https://x.com/Keyshotvv/status/2127311772185247973
- 「3，只看ema20」（答「均线 MA/EMA 混用吗？看哪几根？」） https://x.com/Keyshotvv/status/2121480256712515876（该推文里的「2，不到2一般不做」**未采纳**）
- 「均线20ema，级别通用」 https://x.com/Keyshotvv/status/2121414139331650008

#### 8.11.1 规则

- 日线**多头排列**：只做**回调做多**（即 EQ 低点被清扫后的做多）；做空 Setup 一律过滤。  
- 日线**空头排列**：只做**反弹做空**（EQ 高点被清扫后的做空）；做多 Setup 一律过滤。  
- 方向均线只用 **EMA20**。「级别通用」是他的说法，但黄总采纳的用法是**日线定方向**；其他周期不启用（`bias_tf` 固定 `1d`，扩展列入待定）。  
- 总开关 `bias_filter_enabled`（默认 true）；关闭即回到 v1.0 行为（= 第一轮扫描的行为）。

#### 8.11.2 「多头/空头排列」怎么判（**推文没给精确定义**，下面全是【第一轮启发式/待定】，可配置，不得当作他的原话）

默认 `bias_mode = ema20_slope`：

```
ema  = EMA(close_daily_closed, n=ema_period=20)   # k=2/(n+1)，种子=首根收盘价，递推到最后一根已收盘日线
slope = ema[-1] - ema[-1 - bias_slope_lookback]   # 默认 5 根
flat_eps = bias_flat_slope_atr_k * ATR_daily      # 默认 0.1
band = bias_close_band_atr_k * ATR_daily          # 默认 0（关闭）
bull    若 close[-1] > ema[-1] + band 且 slope >  flat_eps
bear    若 close[-1] < ema[-1] - band 且 slope < -flat_eps
neutral 其余（走平/混沌/收盘价与 EMA20 打架）
unknown 若已收盘日线根数 < bias_min_daily_bars（默认 60）
```

可选 `bias_mode = ema_stack`（默认关）：EMA(10)>EMA(20)>EMA(60) 且 close>EMA20 为 bull，镜像为 bear，其余 neutral；周期取 `bias_ema_stack_periods=[10,20,60]`。同样是启发式，不是原话。

**ATR 口径**：与 8.3 的 ATR 同口径（简单平均 TR 或 Wilder 平滑，第一轮未定死【待定】）；SS2701 复核两种口径结论一致（13.2.1）。

#### 8.11.3 对 Setup 的作用（在 8.6 通道过滤之后、MultiTF 合并之前，对所有层与 xtf 一视同仁）

| 方向偏向 | Setup 方向 | 结果 |
|---|---|---|
| bull | long | 通过 |
| bull | short | `filtered=bias_counter`：不进硬信号；若等点仍清晰，品种进**待观察**并打标 `bias_counter` |
| bear | short | 通过 |
| bear | long | `filtered=bias_counter`，同上 |
| neutral | 任意 | **不报硬信号**：`cap_column=bias_neutral_policy`（默认 `watch`，即待观察；可配 `candidate`）。保守处理，【待定】 |
| unknown | 任意 | 同 neutral，并打标 `bias_unknown` |
| off | 任意 | 通过（开关关闭） |

候选（缺一环、还没有 Setup）的方向由已有等点推出：等低→long，等高→short；与 bias 相反的，降为待观察并打标。

#### 8.11.4 数据与时点

- 只用**已收盘**日线：OKX 用 `confirm=1` 的 `1D`；期货用交易日日盘收盘（15:00 之后，品种另有例外【待定】）的日线；夜盘 bar 归下一交易日，**不进入**已收盘日线。  
- 复现/回测时用「signal_time 之前最后一根已收盘日线」。  
- 美股永续按 4.3 只用截到上一正规收盘的日线；周末静态扫描沿用最近交易日。

#### 8.11.5 与既有规则的关系

通道过滤（8.6）与方向偏向（8.11）**同时**生效、互不替代。两次失败停手、1:2 保本、1% 仓位仍只是习惯字段，不参与过滤（未改动）。

### 8.12 推文里出现、但黄总未采纳的发现（只登记，不进算法）【推文/待核对·未采纳】

2026-12-05 19:38 黄总决定**只采纳** 8.10、8.11；以下发现保持「待核对、未采纳」，二次开发**不得**写进规则或配置默认值，来源见策略 Page「推文补充」视图与 `tweets/tweet-insights.md`：

- 风险回报不到 2 不做（「2，不到2一般不做」）  
- 信号 K：清扫后留下长影线、收在中间不算、必须在关键点位、清扫反应必须剧烈  
- 去掉 5 分钟进场层 / 最小周期（外盘 1H 起步、内盘 15M 起步）的说法  
- 保本做法演变（1:2 → 第一个摆动点 → 一般不设保本）、部分止盈演变  
- 单笔风险 1–2%、交易时段偏好、BTC/加密态度的演变  
- 同一条推文里的其他条目（如「均线之上做多、之下做空」「流动性告诉你…均线告诉你方向…」）：只在 8.11 作为佐证引用，不另立规则  

---

## 9. 分栏状态机与通知

### 9.1 进入条件

| 栏 | 进入条件 |
|---|---|
| 硬信号 | 硬三条件+未通道过滤+未作废+未「已走完」+**方向偏向通过**（8.11；开关关闭则免）+（xtf Setup 须 `xtf_allow_hard=true`） |
| 候选 | 存在 clear 的 ≥2 EQ，且只缺清扫或只缺信号 K（或清扫真假未定待收盘确认）；方向偏向相反者不入此栏（降待观察）；`bias_neutral_policy=candidate` 时，已完整但方向 neutral 的 Setup 封顶于此 |
| 待观察 | 单等点/结构杂乱/价格未靠近 EQ/旧结构失效需重标/相关降权；v1.1：方向偏向 neutral/unknown 封顶（默认）、方向偏向相反但等点仍清晰（打标 `bias_counter`） |
| 暂无格局 | 近端无双等点；或判定真破位；或人工/规则否决 |
| 缺数据 | 当次必要周期 OHLC 拉取失败 |

### 9.2 迁移

```
NO_DATA --数据恢复--> WATCH/CANDIDATE/...
WATCH --双等点清晰--> CANDIDATE
CANDIDATE --清扫+收盘信号K+过滤通过--> HARD_SIGNAL
HARD_SIGNAL --收盘破极值/结构破坏--> WATCH 或 NO_STRUCTURE
任一 --真破位/远离--> NO_STRUCTURE
HARD/CANDIDATE --周末静态仍成立--> 保留并标记 next_action=夜盘跟踪
HARD_SIGNAL --新收盘日线使 bias 翻为反向--> WATCH（tag=bias_flip）   # v1.1
HARD_SIGNAL --新收盘日线使 bias 变 neutral/unknown--> 按 bias_neutral_policy 降栏   # v1.1
WATCH(bias_counter/neutral) --bias 转为与 Setup 同向--> 重新评估入栏   # v1.1
```

### 9.3 通知【黄总确认】

- **不要**只在硬信号时通知。  
- 每次扫描推送：各栏计数变化、新进硬信号、新进候选、缺数据列表；v1.1 增：日线 bias 发生翻转或进出 neutral 的品种。  
- 级别建议：`HARD` 高；`CANDIDATE` 中；`WATCH/NO_STRUCTURE` 低（可汇总）。  

### 9.4 下次扫描顺序【黄总确认】意图

1. 复核硬信号作废条件  
2. 候选优先  
3. 待观察  
4. 全池补漏  

---

## 10. 工作台信息架构

### 10.1 现有 Canvas 工作台（参考实现）

- URL：见文档头；canvas_id `ccba90e4-...`  
- 能力：页顶时点/截止/周末限制/计数；Segmented 筛选四栏；表列：品种、合约、层级、方向、等点、缺环/信号、作废、下次；折叠硬规则与数据源。  
- **不是**交易软件；无密码采集。

### 10.2 二次开发 Web 工作台字段契约

表行 = `WorkbenchRow`：

```
symbol, contract, column, layer, side, eq_text,
missing_or_signal, invalidate, next_action, last_price, last_time,
run_id, tags[],
bias, eq_tf, structure_tf, eq_discovery      # v1.1
```

筛选：`column`、`venue`、`related_group`。  
更新：仅服务端扫描写库；前端只读（与现 Canvas「状态由扫描更新」一致）。

---

## 11. 扫描编排与作业

| 作业 | 触发 | 输入 | 输出 | 幂等 |
|---|---|---|---|---|
| `scan_futures_post_close` | 交易日 15:05 | 期货池 | 日线/60m 分栏 | `run_id=date+job` |
| `scan_futures_night` | 夜盘每 N 分钟【待定 N，建议 15】 | 硬信号+候选 | 15m/5m 更新 | 覆盖同 contract 当日快照 |
| `scan_okx_crypto` | 每 M 分钟【待定，建议 15】 | BTC/ETH/XAU/XAG | 主层+快层 | 同上 |
| `scan_okx_us` | 美股盘中/收盘后 | 5 美股 | 静态或实时 | 休市强制 static |
| `scan_weekend` | 周六日手动/定时 | 全池 | 静态+加密实时 | |

**v1.1**：每个扫描作业开始前，先用最新已收盘日线重算 `DirectionBias`（日线只在收盘后才变，盘中重复计算结果不变，可缓存到下一根日线收盘）；需要 5m/4H 的作业按 `xtf_pairs` 追加取数。  
**日志**：每品种 `instrument, contract, tf, bars_n, eq_n, setups_n, column, error`；v1.1 增 `bias, bias_slope, xtf_n`。  
**幂等**：同一 `run_id` 重跑覆盖 analysis，保留 raw 带时间戳副本。

---

## 12. 配置项清单

| 键 | 默认（第一轮） | 来源 |
|---|---|---|
| `swing_left/right` | 4 | 【第一轮启发式】 |
| `atr_period` | 14 | 【第一轮启发式】 |
| `eq_tol_atr_k` | 0.15 | 【第一轮启发式】（黄总：你看着办） |
| `eq_min_sep_bars` | 5 | 【第一轮启发式】 |
| `eq_min_span_bars` | 10 | 【第一轮启发式】 |
| `pierce_eps_tol_k` | 0.2 | 【第一轮启发式】 |
| `pierce_max_bars` | 3 | 【第一轮启发式】 |
| `min_sweep_depth_tol_k` | 0.15 | 【第一轮启发式】浅刺破 |
| `max_sweep_depth_atr_k` | 1.3 | 【第一轮启发式】深破 |
| `signal_wick_ratio` | 0.3–0.4 | 【第一轮启发式】 |
| `channel_lookback` | 60 | 【第一轮启发式】 |
| `require_closed_bar` | true | 【视频/已核对】 |
| `two_loss_stop` | 记录不调 | 【黄总确认】非硬过滤 |
| `be_at_rr` | 1:2 记录不调 | 【黄总确认】非硬过滤 |
| `risk_pct` | 1% 记录不调 | 【黄总确认】非硬过滤 |
| `us_tech_max_hard` | 1 | 【黄总确认】相关 |
| `okx_bars_limit` | 300 | 【第一轮实测】 |
| `anomaly_future_hours` | 6 | 【第一轮启发式】 |
| `xtf_enabled` | true | 【推文/黄总采纳】总开关（8.10） |
| `xtf_pairs` | `[{S:1H,E:5m,on:true},{S:4H,E:15m,on:okx_only},{S:1d,E:1H,on:true}]`（期货 1H 写 60m） | 【推文/黄总采纳】映射本身；各项默认开关为工程取值【待定】 |
| `xtf_context_near_atr_k` | 1.0 | 【第一轮启发式/待定】推文无距离阈值 |
| `xtf_allow_hard` | true | 【待定】true=满足硬条件可升硬信号；false=封顶候选 |
| `xtf_eq_min_sep_bars` / `xtf_eq_min_span_bars` | 沿用 5 / 10 | 【待实测】5m 上偏噪 |
| `bias_filter_enabled` | true | 【推文/黄总采纳】总开关（8.11） |
| `ema_period` | 20 | 【推文/黄总采纳】原话「只看ema20」 |
| `bias_tf` | `1d` | 【推文/黄总采纳】日线；其他周期不启用 |
| `bias_mode` | `ema20_slope` | 【第一轮启发式/待定】可选 `ema_stack` |
| `bias_slope_lookback` | 5 | 【第一轮启发式/待定】 |
| `bias_flat_slope_atr_k` | 0.1 | 【第一轮启发式/待定】斜率小于该倍数日线 ATR 视为走平 |
| `bias_close_band_atr_k` | 0（关闭） | 【第一轮启发式/待定】收盘价与 EMA20 须相距多少 ATR 才算偏向；SS2701 对该值敏感，见 13.2.1 |
| `bias_ema_stack_periods` | `[10,20,60]` | 【第一轮启发式/待定】仅 `ema_stack` 模式用 |
| `bias_min_daily_bars` | 60 | 【第一轮启发式/待定】不足则 `unknown` |
| `bias_neutral_policy` | `watch` | 【待定】neutral/unknown 的封顶栏：`watch`\|`candidate` |
| `okx_daily_bar_param` | 待实测（`1D` 或 `1Dutc`） | 【待定】 |

---

## 13. 第一轮实现实录与回归用例

### 13.1 扫描元数据

- 时间：2026-12-05 约 17:37 上海，周六  
- 模式：周末静态 + OKX 实时（美股截断）  
- 池：26；硬信号 1；候选 7；待观察 8；暂无格局 10；缺数据 0  

### 13.2 正例：SS2701 做多（硬信号）

**数据**：`sina_SS2701_60m.json` / `sina_SS2701_daily.json`

| 步骤 | 事实 |
|---|---|
| EQ low 1 | 2026-11-30 10:00 low **13770** |
| EQ low 2 | 2026-12-01 10:00 low **13765** |
| 等点 | ≈13767（双等低，清晰）【符合不锈钢「有清晰 EQ 才看重」】 |
| 清扫 | 2026-12-04 22:00 low **13740**（刺破等低） |
| 信号 K | 同根 60m：O13795 H13840 L13740 **C13790**（收盘回到等低上方） |
| 日线背景 | 2026-12-04 收 **13830** |
| 作废 | 60m 收盘再破 **13740** |
| 异常 | 存在 `2026-12-07 00:00` bar → 忽略 |
| 分栏 | 硬信号；下次：周日夜盘 15m/5m 跟踪 |

#### 13.2.1 SS2701 在日线 EMA20 方向过滤下的复核（v1.1 补算）

第一轮扫描时**还没有** EMA20 方向过滤，所以上面 13.2 的硬信号结论没经过 8.11。下面用第一轮已落盘的原始日线补算，**没有重新拉行情**：

- 数据来源：`/workspace/keyshotvv-source/scans/2026-12-05/raw/futures/sina_SS2701_daily.json`（新浪日线，214 根，2026-01-16 至 2026-12-04；其中成交量 ≥5000 的只有 39 根，早期是新合约的薄量期，EMA20 的影响已随递推衰减）。  
- 最后一根已收盘日线：2026-12-04，收 13830。信号 K（2026-12-04 22:00 夜盘 60m）归下一交易日，不进已收盘日线，符合 8.11.4。  
- EMA20（k=2/21，种子=首根收盘）= **13822.42**；用前 20 根均值作种子，最后 6 根日线数值完全一致（到 0.01）。  
- 收盘价 − EMA20 = **+7.58**；EMA20 五根斜率（11-27 的 13773.72 → 12-04 的 13822.42）= **+48.71**。  
- 日线 ATR14：简单平均 205.0；Wilder 193.38。斜率/ATR = 0.238；收盘偏离/ATR = 0.037。  
- 默认 `ema20_slope`（`flat_eps` = 0.1×ATR ≈ 20.5，`band`=0）：收盘在 EMA20 上方且斜率为正 → **bull**，SS2701 做多 = 顺势回调做多 → **通过**，仍是硬信号。  
- **但边缘，对定义敏感**：  
  - 若 `bias_close_band_atr_k ≥ 0.04`（收盘须离 EMA20 至少 0.04 个 ATR），收盘偏离 0.037 ATR 不够 → neutral → 封顶待观察，不再是硬信号。  
  - 若用 `ema_stack`（EMA10/20/60，种子为前 n 根均值）：EMA10 = 13846.59，EMA20 = 13822.42，EMA60 = 13850.81，不满足 10>20>60 → neutral → 封顶待观察。  
  - SMA 口径：SMA5/10/20/60 = 13896.00 / 13780.00 / 13861.50 / 13718.17，同样不是整齐的多头排列（SMA10 < SMA20）。  
- 结论：默认定义下 SS2701 **仍通过**；换成更严的「排列」定义就会掉到待观察。这是 8.11.2 的定义没被推文钉死造成的，已列入待定项并需黄总核对。二次开发复现时，**回归期望值写成「默认配置：硬信号；`bias_close_band_atr_k=0.04` 或 `ema_stack`：待观察」**，两种都要测。

### 13.3 负例（不应硬信号）摘要

| 品种 | 原因 |
|---|---|
| XAG | 浅刺破噪声 |
| 焦煤 | 无稳定双等高；其后再冲高 |
| 白糖 | 单高 + 大阴偏真破 |
| 尿素 | 等高远离 |
| 甲醇 | 长边已走完 |
| 沪镍 | 急跌偏真破 |
| BTC/ETH | 仅单低 |
| NVDA/MSFT/ORCL | 无清晰双等点 |

### 13.4 分栏样例锚点

> v1.1 注：该快照产生于**没有** 8.10/8.11 的第一轮，除 SS2701 外其余品种**没有**在日线 EMA20 下重算，新规则上线后其他品种可能换栏，需在回归时单独核对，不得直接当新规则下的期望值。

以 `analysis/workbench_columns.json` 为黄金快照做快照测试（允许文案微调，不允许 SS2701 掉出硬信号或候选/观察大规模串栏无理由）。

---

## 14. 质量、测试与日志

1. **契约测试**：OKX/Sina 响应 schema fixture。  
2. **回归**：SS2701 正例；XAG/焦煤/白糖负例。  
3. **属性**：无 `confirm=0` 升硬信号；无未来 anomaly bar 进摆动。  
4. **缺数据**：断网模拟 → 栏=缺数据，无假价格。  
5. **日志级别**：INFO 扫描摘要；WARN 降级连续合约；ERROR 全源失败。  
6. **v1.1 方向过滤**：构造日线 bull/bear/neutral/unknown 四个 fixture，对 long/short Setup 各验证表 8.11.3；`bias_filter_enabled=false` 必须与 v1.0 结果逐条相同；日线最后一根未收盘时 bias 不得使用它。  
7. **v1.1 跨周期等点**：`xtf_enabled=false` 必须与 v1.0 结果逐条相同；`xtf_pairs` 每个映射至少一个 fixture；上下文检查通过/不通过各一例；原生与 xtf 命中同一等点时合并为一条且 `xtf_confirmed=true`。  
8. **SS2701 双期望**：默认配置硬信号；`bias_close_band_atr_k=0.04` 与 `ema_stack` 下待观察（13.2.1）。  

---

## 15. 安全与边界

- 不做自动下单、不保存交易所下单密钥（行情公开）。  
- 页面/API 不采集密码、验证码、资金。  
- 免责：公开行情可能延迟/缺失；以用户交易终端为准。  
- 习惯项（两次停手、1:2 保本、1% 仓）可展示为「笔记」，**不阻断扫描**。【黄总确认】  

---

## 16. 二次开发建议目录与接口草案

> 以下为建议，不是已存在的生产代码。

```
keyshotvv-scanner/
  cmd/scanner/main.go|py
  internal/config/
  internal/watchlist/
  internal/contract/
  internal/market/okx.py
  internal/market/sina.py
  internal/market/eastmoney.py  # optional
  internal/engine/structure.py
  internal/engine/multitf.py
  internal/columns/
  internal/notify/
  internal/store/
  api/openapi.yaml
  tests/regression/ss2701/
  configs/default.yaml
```

**建议 API**：

- `POST /scans` → 创建 ScanRun  
- `GET /scans/{id}`  
- `GET /workbench?column=CANDIDATE`  
- `GET /instruments`  
- `GET /bars?contract=SS2701&tf=60m`  

技术选型建议：Python 3.11+ 或 Go；任务队列可用 cron；前端任意；**先复现回归再优化通道算法**。

---

## 17. 已知限制与缺口

1. 郑商所月码（SR/UR/MA）第一轮解析失败 → 连续合约降级。  
2. 东财 K 线 SSL 失败。  
3. 纳指/日经不可交易。  
4. 等点间距/信号实体无视频硬数字。  
5. 通道算法仅为启发式。  
6. 新浪分钟未来时间戳异常 bar。  
7. 第一轮无持久化生产服务，仅有落盘与 Canvas 工作台。  
8. 周五夜盘→周六凌晨会话边界需交易日历加固。【待定】  
9. （v1.1）日线「多头/空头排列」没有推文给出的精确判定，8.11.2 全是启发式。  
10. （v1.1）第一轮没拉 5m（期货）与 4H（OKX/期货）与 OKX 日线，xtf 与 bias 在新数据上**没有任何实测**；除 SS2701 的 EMA20 补算外，其他品种未重算。  
11. （v1.1）SS2701 作为新合约，日线早期成交稀薄，EMA20 的种子期数据质量一般（13.2.1）。  

---

## 18. 待定项清单

| 项 | 如何验证 |
|---|---|
| 精确期货小节与假日日历 | 对照上期所/大商所/郑商所日历 |
| 东财或其他备用源稳定性 | 连续 5 交易日拉取对比新浪 |
| CZCE 月码规则表 | 用 hq 扫全月码直到非空 |
| 扫描间隔 N/M | 按限频与业务容忍度 |
| 通道算法升级 | 与手工标通道对比 |
| 通知通道（邮件/IM） | 黄总偏好 |
| 【v1.1】跨周期映射 1H→5m 与原主层 1H→15m 的出入：5m 追加还是最终取代 15m | 用第一轮之后的真实扫描对比两者噪声与命中；黄总确认前按「追加，原三层保留」 |
| 【v1.1】4H→15m 在期货上如何聚合 4H（日盘/夜盘分段） | 对照交易日历设计聚合规则；之前默认关 |
| 【v1.1】`xtf_context_near_atr_k`（1.0）与 `xtf_allow_hard`（true） | 推文无此数值；回归看 5m 噪声量后定 |
| 【v1.1】「日线多头/空头排列」的判定：`ema20_slope` 还是 `ema_stack`，`bias_close_band_atr_k`、`bias_flat_slope_atr_k`、`bias_slope_lookback` | 黄总给手工标注样例，对比各定义的命中；SS2701 对该定义敏感（13.2.1） |
| 【v1.1】neutral/unknown 时的处理（默认封顶待观察） | 黄总确认偏好 |
| 【v1.1】EMA20「级别通用」是否扩展到 1H/15m 方向过滤 | 黄总确认；目前只日线 |
| 【v1.1】OKX `1D` 的日线切分时点（`1D` vs `1Dutc`） | 拉一次对照开盘时间 |
| 【v1.1】日线 ATR 口径（简单 vs Wilder） | 全系统统一后写死 |
| 【v1.1】SS2701 在日线 EMA20 下的结论为边缘（13.2.1） | 黄总核对 |

---

## 附录 A — SS2701 关键 K 线摘录（回归）

```
2026-11-30 10:00  O13815 H13840 L13770 C13815
2026-12-01 10:00  O13780 H13815 L13765 C13805
2026-12-04 22:00  O13795 H13840 L13740 C13790   ← 清扫+信号K
2026-12-04 日线   O13940 H13995 L13810 C13830
```

## 附录 B — 第一轮数据源声明（须显示在工作台）

- OKX 公开 REST `/api/v5/market/candles` 与 tickers；永续 1H/15m/5m；加密贵金属约 2026-12-05 17:00–17:20 上海；美股永续截到周五美股收盘前约 05:30。  
- 国内期货：新浪 InnerFuturesNewService 日线/60m/15m；主力月 hq.sinajs.cn 成交量确认。  
- 白糖/尿素/甲醇：SR0/UR0/MA0 连续。  
- 东财主连对照参考；K 线 SSL 失败未采用。  
- 公开行情，非券商/交易所官方终端。  

## 附录 C — curl 速查

```bash
# OKX
curl -sS "https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1H&limit=3"

# 新浪日线 JSONP
curl -sS -H "Referer: https://finance.sina.com.cn" \
  "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_=/InnerFuturesNewService.getDailyKLine?symbol=SS2701&type=2026_12_05"

# 新浪 60m
curl -sS -H "Referer: https://finance.sina.com.cn" \
  "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/=/InnerFuturesNewService.getFewMinLine?symbol=SS2701&type=60"

# 主力候选
curl -sS -H "Referer: https://finance.sina.com.cn" \
  "https://hq.sinajs.cn/list=nf_SS2701,nf_SS2702,nf_SS2703,nf_SS2704,nf_SS2705"
```

## 附录 D — 同目录文件

- `appendix-data-models.json`：枚举与示例对象  
- 第一轮黄金数据：`../scans/2026-12-05/analysis/workbench_columns.json`  

---

*文档结束。实现时以【视频/已核对】、【黄总确认】与【推文/黄总采纳】覆盖启发式冲突；启发式仅作默认参数。*


---

## 附录 E — 新浪 `hq.sinajs.cn` 字段下标（第一轮解析约定）

响应一行示例（GBK）：

`var hq_str_nf_SS2701="不锈钢2701,<f1>,<open>,<high>,<low>,...,<last>,...";`

第一轮 Python 解析约定（0-based，逗号分割 `payload`）：

| Index | 用途（第一轮） | 备注 |
|---|---|---|
| 0 | 名称 | 如 `不锈钢2701` / `焦煤连续` |
| 2 | open | |
| 3 | high | |
| 4 | low | |
| 6 | last | 最新价 |
| 13 | volume | **主力排序主依据** |
| 14 | open interest | volume 全 0 时兜底 |
| 17 | trade date | `YYYY-MM-DD` |

> 【待定】完整官方字段表未在第一轮逐项核对；二次开发应用多样本断言 index 13/14/6/17，若新浪改版需适配器版本号。

连续合约代码：`nf_JD0`、`nf_SR0`、`nf_UR0`、`nf_MA0` 等。

---

## 附录 F — 结构引擎伪代码（可直接改写成函数）

```python
def scan_timeframe(bars, cfg, label):
    bars = [b for b in bars if not b.anomaly and (b.confirm or cfg.allow_unconfirmed_display)]
    closed = [b for b in bars if b.confirm]
    atr = ATR(closed, cfg.atr_period)
    tol = clamp(atr * cfg.eq_tol_atr_k, closed[-1].close * cfg.eq_tol_min_price_k, atr * cfg.eq_tol_atr_cap_k)
    swings = find_swings(closed, cfg.swing_left, cfg.swing_right)
    eq_highs = cluster_eq(swings, "high", tol, cfg)
    eq_lows  = cluster_eq(swings, "low",  tol, cfg)
    ch = detect_channel(closed, cfg)  # may be None

    setups = []
    for eq in eq_highs:
        s = try_sweep_and_signal(closed, eq, side="short", tol=tol, atr=atr, cfg=cfg)
        if s: setups.append(s)
    for eq in eq_lows:
        s = try_sweep_and_signal(closed, eq, side="long", tol=tol, atr=atr, cfg=cfg)
        if s: setups.append(s)

    kept = []
    for s in setups:
        if ch and ch.active:
            if ch.direction == "up" and s.side == "short":
                s.filtered = "channel_no_fade"; continue
            if ch.direction == "down" and s.side == "long":
                s.filtered = "channel_no_fade"; continue
        kept.append(s)
    return FrameResult(label=label, eqs=eq_highs+eq_lows, setups=kept, channel=ch, atr=atr, tol=tol)


def assign_column(instrument, merged_setups, eqs_near, data_ok, cfg):
    if not data_ok:
        return "NO_DATA"
    hard = [s for s in merged_setups if s.complete and not s.filtered and not s.exhausted
            and s.cap_column is None]          # v1.1：bias neutral/unknown 或 xtf_allow_hard=false 会写 cap_column
    if hard:
        return "HARD_SIGNAL"
    capped = [s for s in merged_setups if s.complete and not s.filtered and not s.exhausted and s.cap_column]
    if capped:                                 # v1.1
        return best_of(s.cap_column for s in capped)   # "CANDIDATE" 优于 "WATCH"
    if any(s.filtered == "bias_counter" for s in merged_setups) and any(eq.quality == "clear" for eq in eqs_near):
        return "WATCH"                         # v1.1：方向相反但等点仍清晰，打标 bias_counter
    if any(eq.quality == "clear" and eq.n >= 2 for eq in eqs_near) and missing_only_sweep_or_signal(...):
        return "CANDIDATE"
    if eqs_near or forming_single_swing(...):
        return "WATCH"
    return "NO_STRUCTURE"
```

`try_sweep_and_signal` 必须实现第 8.4–8.5 节全部阈值检查（浅刺破、深破、收盘确认、时间窗）。

### F.2 v1.1 增补伪代码（8.10、8.11）

```python
def compute_daily_bias(daily, cfg, signal_time=None):
    """只用已收盘日线；signal_time 给定时只用其之前已收盘的日线（回归/回测）。"""
    if not cfg.bias_filter_enabled:
        return Bias(direction="off")
    closed = [b for b in daily if b.confirm and (signal_time is None or b.close_time <= signal_time)]
    if len(closed) < cfg.bias_min_daily_bars:
        return Bias(direction="unknown", reason="insufficient_daily_bars")
    closes = [b.close for b in closed]
    ema = EMA(closes, cfg.ema_period)              # k=2/(n+1)，种子=首根收盘
    atr = ATR(closed, cfg.atr_period)              # 口径与 8.3 一致
    last = closes[-1]
    if cfg.bias_mode == "ema20_slope":
        slope = ema[-1] - ema[-1 - cfg.bias_slope_lookback]
        eps = cfg.bias_flat_slope_atr_k * atr
        band = cfg.bias_close_band_atr_k * atr
        if last > ema[-1] + band and slope > eps:  d = "bull"
        elif last < ema[-1] - band and slope < -eps: d = "bear"
        else: d = "neutral"
    else:  # ema_stack
        fast, mid, slow = [EMA(closes, p)[-1] for p in cfg.bias_ema_stack_periods]
        if fast > mid > slow and last > mid: d = "bull"
        elif fast < mid < slow and last < mid: d = "bear"
        else: d = "neutral"
    return Bias(direction=d, ema_last=ema[-1], close_last=last, atr_daily=atr, as_of_bar=closed[-1].date)


def apply_bias(setup, bias, cfg):
    setup.bias = bias.direction
    if bias.direction == "off":
        return setup
    if bias.direction in ("neutral", "unknown"):
        setup.cap_column = cfg.bias_neutral_policy.upper()   # WATCH 或 CANDIDATE
        setup.bias_state_note = "bias_unknown" if bias.direction == "unknown" else "bias_neutral"
        return setup
    if (bias.direction == "bull" and setup.side == "short") or (bias.direction == "bear" and setup.side == "long"):
        setup.filtered = "bias_counter"
    return setup


def scan_xtf(contract, bars_by_tf, cfg):
    out = []
    if not cfg.xtf_enabled:
        return out
    for pair in cfg.xtf_pairs:                      # {S:'1H', E:'5m', on:True}
        if not pair.enabled_for(contract) or pair.S not in bars_by_tf or pair.E not in bars_by_tf:
            continue
        key_levels_S = swings(bars_by_tf[pair.S]) + eq_means(bars_by_tf[pair.S])
        atr_S = ATR(bars_by_tf[pair.S])
        frame = scan_timeframe(bars_by_tf[pair.E], cfg, label=pair.E)      # 8.2–8.6 在 E 周期
        for s in frame.setups:
            if not near_key_level(s.eq_price, key_levels_S, cfg.xtf_context_near_atr_k * atr_S):
                continue                            # 上下文检查未过
            if channel_counter(bars_by_tf[pair.S], s.side, cfg):            # S 周期通道也要查
                s.filtered = "channel_no_fade"; continue
            s.eq_tf, s.structure_tf, s.eq_discovery = pair.E, pair.S, "xtf_map"
            if not cfg.xtf_allow_hard:
                s.cap_column = "CANDIDATE"
            out.append(s)
    return out
```

调用顺序：`bias = compute_daily_bias(...)` → 各层 `scan_timeframe` + `scan_xtf` → 每个 Setup 先过通道再 `apply_bias` → `multitf_merge`（xtf 与原生同点合并，`xtf_confirmed=True`）→ `assign_column`。

---

## 附录 G — 2026-12-05 二十六品种分栏对照表（回归快照）

> v1.1 注：快照产生于没有 8.10/8.11 的第一轮；除 SS2701（13.2.1）外未在日线 EMA20 下重算。

| 品种 | 合约 | 分栏 | 一句话依据 |
|---|---|---|---|
| 不锈钢 | SS2701 | 硬信号 | 双等低 13765/13770 + 清扫 13740 + 收 13790 |
| 铁矿 | I2705 | 候选 | 近端高点雏形，缺清扫+信号K |
| 豆一 | A2701 | 候选 | 近端等高雏形，缺清扫+信号K |
| 豆粕 | M2701 | 候选 | 同上 |
| 棕榈油 | P2705 | 候选 | 近端等低，缺清扫+信号K |
| 生猪 | LH2703 | 候选 | 等低在，价格未扫到 |
| 沪铜 | CU2701 | 候选 | 等高≈93400，真假破未定 |
| AAPL | AAPL-USDT-SWAP | 候选 | 等低≈344.6–345.6，缺清扫+信号K |
| XAU | XAU-USDT-SWAP | 待观察 | 旧等多已走完；盯新等高≈3812 |
| BTC | BTC-USDT-SWAP | 待观察 | 仅单低≈41540 |
| ETH | ETH-USDT-SWAP | 待观察 | 仅单低≈1322 |
| XAG | XAG-USDT-SWAP | 待观察 | 结构杂乱/浅刺破 |
| 天然橡胶 | RU2705 | 待观察 | 近端不完整 |
| 欧线集运 | EC2701 | 待观察 | 旧等高离开，需重标 |
| 碳酸锂 | LC2705 | 待观察 | 旧等低失效 |
| META | META-USDT-SWAP | 待观察 | 已走完；科技相关不叠仓 |
| NVDA | NVDA-USDT-SWAP | 暂无格局 | 无清晰双等点 |
| MSFT | MSFT-USDT-SWAP | 暂无格局 | 同上 |
| ORCL | ORCL-USDT-SWAP | 暂无格局 | 同上 |
| 鸡蛋 | JD2701 | 暂无格局 | 近端无双等点 |
| 沪锡 | SN2701 | 暂无格局 | 周五长阴后无双等点 |
| 焦煤 | JM2701 | 暂无格局 | 无稳定双等高；旧空作废 |
| 白糖 | SR0 | 暂无格局 | 单高+偏真破 |
| 尿素 | UR0 | 暂无格局 | 等高远离 |
| 甲醇 | MA0 | 暂无格局 | 长边已走完 |
| 沪镍 | NI2701 | 暂无格局 | 偏真破位 |

---

## 附录 H — MultiTF 合并规则表

| 情况 | 动作 |
|---|---|
| 主层硬信号 | 输出硬信号；快层同向仅附注 |
| 仅快层有信号且与 1H/日线方向一致 | 可报硬信号但 `layer=fast`，权重低于主层；工作台标注 |
| 快层与大级别反向 | **丢弃**快层 |
| 主层候选 + 快层噪声 | 保持候选 |
| 日线硬信号 + 60m 反向 | 听日线；60m 反向不单独开 |
| 同相关组多个硬信号 | 只保留 1 个最优，其余降待观察并写 `correlated_with` |

| （v1.1）xtf 与原生层命中同一等点、同向 | 合并为一条，保留原生层，`xtf_confirmed=true` |
| （v1.1）仅 xtf 命中 | `layer=xtf`，权重低于主层、高于快层【待定】 |
| （v1.1）日线 bias 与 Setup 方向相反 | 过滤 `bias_counter`（在合并之前，对所有层生效） |
| （v1.1）日线 bias 为 neutral/unknown | 封顶 `bias_neutral_policy`（默认待观察） |

「最优」建议打分【第一轮启发式/待定可调】：`主层优先 > EQ成员数 > 信号新鲜度(age_bars 小) > 清扫深度适中`。

---

## 附录 I — 开发任务拆分（建议 Sprint）

1. **Sprint 0**：Config + 落盘目录 + OKX/Sina 客户端 + fixture 回放 SS2701 bars  
2. **Sprint 1**：摆动/EQ/清扫/信号K + 通道过滤 + SS2701/XAG 正负例测试；v1.1：`compute_daily_bias`/`apply_bias` + 四个 bias fixture + SS2701 双期望（13.2.1）  
3. **Sprint 2**：MultiTF + 分栏状态机 + 26 品种快照测试；v1.1：`scan_xtf` + xtf 合并/封顶 + 5m/4H/日线取数，之后在新规则下**重算 26 品种**并重建黄金快照  
4. **Sprint 3**：ContractMap 自动主力（含 CZCE）+ 缺数据路径  
5. **Sprint 4**：Workbench API + 通知 + 定时编排  
6. **Sprint 5**：东财或其他备源（可选）  

每 Sprint 完成标准：对应章节的测试全绿；禁止无测试合并识别引擎。

---

## 附录 J — 变更记录

| 版本 | 时间（上海） | 变更 |
|---|---|---|
| 1.0 | 2026-12-05 | 首版：规则、接口、算法、分栏、回归用例 |
| 1.1 | 2026-12-05 19:45 | 黄总 19:38 核对推文补充后，**只**采纳两条并写入：① 跨周期找等高/等低（1H→5m、4H→15m、日线→1H）；② 方向过滤（日线 EMA20 与均线排列，多头排列只做回调做多、空头排列只做反弹做空）。 |
| 1.2 | 2026-12-07 03:00 | 二次开发落地：等点破位拆分/判死、单点池+影线、止损打穿作废、目标不看未来、打分 v2、信号日志与复盘页、后台 5 分钟扫描与邮件。详见第 19 章。 |

**1.1 改动的章节**：文档头与来源标注约定；目录；1.2；2（术语）；3.1/3.2/3.3；6.1.2（OKX 4H、1D）、6.5（5m 落盘）；7.4/7.5/7.8；8.1/8.3/8.7/8.8 的说明句；**新增 8.10、8.11、8.12**；9.1/9.2/9.3；10.2；11；12（配置项）；13.2.1（SS2701 日线 EMA20 复核，新增）与 13.4 注；14（测试 6–8）；17（限制 9–11）；18（待定项）；附录 F（`assign_column` 与新增 F.2）、附录 G 注、附录 H、附录 I、附录 J；`appendix-data-models.json`（枚举、配置、示例）。

**1.1 没改的**：四条视频硬条件（8.1）、等点聚类/清扫/信号 K 的第一轮阈值（8.2–8.5）、通道算法（8.6）、原多周期三层（8.7）、观察池与合约映射（5）、两次停手/1:2 保本/1% 仓位的「只记录、不过滤」立场（1.3、15）、工作台 Page 与策略 Page 无关内容。

**未采纳、保持待核对**：见 8.12。

**1.1 的数字来源**：13.2.1 的 EMA20 等数字由第一轮落盘 `sina_SS2701_daily.json` 补算，没有重新拉行情、没有重新扫描。

---

## 19. 二次开发落地记录（2026-12-06/07）

> 本章记录二次开发（Web 工作台 + 后台扫描）相对 v1.1 的实际落地内容。**四条视频硬条件、通道算法、多周期三层没有改动**；本章新增的都是「等点/清扫/信号 K 之后」的补充，以及展示与复盘层。

### 19.1 算法改动

1. **等点被获取（ICT）**：等点成员之间，如果价格越过等点超过 `max_sweep_depth_atr_k × ATR`（默认 1.3 ATR），中间这次破位已经取走旧池，成员按破位拆段，只保留最近一段（`splitEqualsAtBreaks`）。
2. **深破位判死**：清扫阶段第一次出现同样深度的破位，立即判 `true_break`，不再跳过把后面的回抽当成新清扫（`invalidationReason` 之前的 `evaluateEq` 分支）。
3. **新极值锚定**：真破后观察位改为破位之后的新低/新高（例如生猪 11-18 破 9280 → 新低 9100），summary 写明「旧等低已被获取」。
4. **单点极值也是池**：一个 4/4 摆动极值本身就是一个流动性池，不要求第二个触点（黄总 2026-12-06）。清扫 + 收盘收回 → 候选；清扫那根极值 K 的影线 ≥ `extreme_wick_ratio`（默认 0.3）才升硬信号，否则封顶候选（`Setup.wickOk`）。日线不生成单点池。
5. **止损被打穿即作废**：文档 7.5 只规定「收盘越过清扫极值」；实盘 ETH 出现「盘中打穿止损、收盘仍在极值内」仍报信号，因此额外把「盘中触及止损」计入作废（`Setup.stopHit`）。
6. **目标不看未来**：`buildTargets` 只使用信号 K 之前已经存在的摆动/等点；信号之后才形成的摆动不得成为目标。
7. **目标兑现降级**：入场时的对侧流动性后来被价格穿过 → `target_realized`，按 8.9 降为待观察。
8. **等点跨度**：最小 8 根（13.2 的 SS 等低对只隔 8 根），最大 `eq_max_span_bars = 240` 根。

### 19.2 配置新增/变更

| 键 | 默认 | 说明 |
|---|---|---|
| `eq_min_span_bars` | **8**（原 10） | 13.2 的 SS 等低对只隔 8 根，10 会判掉它 |
| `eq_max_span_bars` | 240 | 等点最老触点相对最新触点的上限 |
| `extreme_wick_ratio` | 0.3 | 单点池升硬信号所需的极值 K 影线比例 |
| `max_sweep_depth_atr_k` | 1.3 | 沿用；同时作为「成员之间破位拆段」的阈值 |
| `bias_filter_enabled` | false | 黄总 2026-12-06 决定先不判断排列（文档 8.11.1 原默认 true） |
| `eq_max_age_bars` | 80 | 沿用；限制最新触点的年龄 |

### 19.3 打分 v2（0–100）

`src/lib/engine/score.ts` 的 `scoreSetup()`，七项相加后四舍五入：

| 分项 | 上限 | 依据 |
|---|---|---|
| 层级 | 35 | `LAYER_WEIGHT / 40 × 35`（日线 > 1H/60m > xtf > 15m > 5m） |
| 等点 | 15 | 触点数量（2→2，3→11，4+→15）+ 紧凑度（偏离/容差）；单点池按影线给 3/5/12 |
| 清扫 | 15 | 清扫深度 / (0.8×ATR)，封顶 15 |
| 信号 K | 10 | 影线 60% + 实体 40% |
| 跨周期 | 10 | `xtf_confirmed` 10，`xtf_map` 6，原生 0 |
| 新鲜度 | 10 | `1 - age_bars / eq_max_age_bars` |
| 盈亏比 | 5 | 到第一个目标的 R，3R 封顶 |

分数只用于排序与展示，**不参与任何硬过滤**；卡片上显示总分，hover 可看分项。

### 19.4 信号日志与复盘

- `ks:journal`（Redis hash，field = signal key）记录每个硬信号：进场/止损/目标/信号 K/分数/开仓时间，结束时写 `outcome`（`stopped` / `invalidated` / `target` / `broken` / `demoted`）、结束时间和当时的 summary。
- 状态由后台 scan 维护：新硬信号写 `active`；仍在硬信号刷新 `lastSeen`；掉出硬信号列写 `closed`。
- 复盘入口：`/journal`（分「进行中」「已结束」），API `GET /api/journal`。
- 结束通知：一封「信号结束」邮件，汇总本轮结束的信号与结果。

### 19.5 后台扫描与通知（实现层，不属于算法）

- Cloudflare Worker cron `*/5 * * * *` → `GET /api/cron/tick`（Bearer `CRON_SECRET`）。
- 只扫开市组：A 股 09:30–11:30 / 13:00–15:00（上海）、美股永续 09:30–16:00（纽约）、OKX 加密/贵金属 24×7、期货日盘+夜盘。
- Redis（Upstash）存看板、品种页缓存、名单、邮件去重、信号日志。
- 邮件只发**新硬信号**和**信号结束**（黄总选择；文档 9.3 原意是全栏推送）。

### 19.6 与 v1.1 的有意偏差

| 项 | v1.1 | 落地 |
|---|---|---|
| 方向过滤默认 | `bias_filter_enabled=true` | false（黄总决定） |
| 通知范围 | 9.3 全栏推送 | 只发新硬信号 + 结束 |
| 等点最小跨度 | 约 10 | 8（对齐 13.2） |
| 入场/止损/目标 | 未定义 | 实现补充：入场=信号 K 收盘，止损=清扫极值外侧，目标=信号时刻已知的对侧流动性（无则 2R 计划位） |

### 19.7 验证

- `npm test` 88/88（含 SS2701 回归、等点拆分/判死、单点池影线、止损打穿、目标不看未来、打分分项、信号日志生命周期）。
- `npx tsc --noEmit`、`npx eslint .`、`npm run build` 全绿。

### 19.8 跟随确认与入场栏（2026-12-07，黄总定规则）

- 信号K只触发关注，**不标止盈止损**；硬信号栏只标等高/等低。
- 只看信号K之后**已收盘**K判跟随（遵守 8.8）：A 强（突破信号K高点/低点，12分）→ 升【入场】栏并标入场/止损/目标；C 弱（回踩守住，5分）；flat 震荡不破（2分，太墨迹）；none（0分，标「等跟随·暂无入场」）。
- 新增分栏：【入场】（跟随确认）、【归档】（全止盈/全止损的冻结快照，纯复盘，行情变化不影响）。
- `ScoreParts.follow` 为第 8 项，其他七项乘 0.88，总分仍 0-100。

### 19.9 单点前低/前高与顺大逆小入场（2026-12-07，黄总定规则）

- 信号不要求双等点：任何周期的单个摆动前低/前高被刺破后收盘收回即为信号，日线同样适用。
- 破池：成员之间收盘价越过等点水平即拆 era；影线刺破不算。
- 跟随：信号所在周期下一根判 A/C/flat/none，A 升级。
- 入场（顺大趋势逆小趋势）：跟随确认后跳小周期，C（再清扫+收回，12分）> B（回踩信号K区间守住，8分）> A（直接突破，4分），取最高分入场价；无入场点则留硬信号栏。
- `Setup.entryKind/entryTf`、`SignalSnapshot` 同步；`ScoreParts.follow` 并入入场评分（上限 12）。
