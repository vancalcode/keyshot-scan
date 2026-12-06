# 代码审计记录

审计日期：2026-12-06
审计对象：`vancalcode/keyshot-scan`（流动性扫描台，Next.js 15 / React 19 / TypeScript）
审计方式：逐文件精读全部 `src/` 源码 + 实测 `npm test` / `npm run lint` / `npm run build`
配套改动：见本文「修复状态」一节；提交说明见 git log。

---

## 1. 项目概况

黄总自用的 PA + ICT 流动性扫描工作台：按固定观察池拉公开 K 线（OKX REST + 新浪期货 + 新浪 A 股），识别等高/等低、流动性清扫与收盘信号 K，分五栏展示（硬信号 / 候选 / 待观察 / 暂无格局 / 缺数据）。服务端在请求内完成扫描，无常驻进程；不下单，不构成交易建议。

分层结构：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| 算法 | `src/lib/engine/` | 结构识别、等点聚类、清扫判定、方向过滤；纯函数 |
| 数据 | `src/lib/market/`、`src/lib/ashare.ts` | OKX / 新浪期货 / 新浪 A 股行情拉取、解析、代码规则、扫描编排 |
| 数据定义 | `src/lib/snapshot.ts`、`documented.ts` | 历史快照与人工标注位 |
| 表现 | `src/components/`、`src/app/` | 五栏看板、K 线页、定时刷新、名单编辑 |
| 接口 | `src/app/api/` | scan / instrument / validate / cron |

实测基线（审计时，改动前）：`npm test` 26/26 通过，`npm run lint` 零告警，`npm run build` 成功，首屏 JS 117 KB。

---

## 2. 优点

1. **架构分层干净**：`lib/engine` 是无 IO 的纯函数，配置通过 `ScanConfig` 注入，`analyzeInstrument()` 可用落盘 fixture 直接驱动测试。算法层与行情源完全解耦。
2. **数据诚实纪律**：未来时间戳检测、未收盘 K 不能升硬信号、拉取失败标 `NO_DATA` 而不是沿用旧价、降级合约显式标注、快照与实时分栏分开写。对交易工具这是正确性底线，落实得很彻底。
3. **规则可审计**：`config.ts` 区分「硬规则（不可关）/ 首轮启发式 / 未采纳规则」并带决策日期；README 同步说明，参数调整可追溯依据。
4. **降级链完整**：主力合约 → 连续合约、报价失败 → 最近 K 线、超时 → `NO_DATA`，每层都有兜底且不编造数据。
5. **输入校验严**：拒绝 A 股代码与纳指/日经代理合约；OKX 标的先查公开合约表确认 `live` 才允许加入；无 `dangerouslySetInnerHTML`。
6. **交易时段建模细**：分品种夜盘时间（23:00 / 01:00 / 无）、上海时区、美股现金时段区分、报价陈旧检测、收盘后不重复请求。

---

## 3. 发现的问题

按严重程度分级。`位置` 为审计时的行号，修复后可能已偏移。

### P0 · 数据正确性

| # | 位置 | 问题 |
| --- | --- | --- |
| 1 | `market/parse.ts:88` | `sinaToBars()` 对所有新浪 K 线写死 `confirm: true`，包含未收盘的 5m/15m/60m 当前 K。OKX 侧用 `row[8] === "1"` 正确处理，新浪没有。这直接破坏「信号只用已收盘 K」的核心纪律。 |

### P1 · 安全与技术债

| # | 位置 | 问题 |
| --- | --- | --- |
| 2 | `app/api/scan/route.ts` | POST 无认证、无节流，一次调用触发全池几十次外部请求；Vercel 上可被滥用打爆配额。cron 有 `CRON_SECRET`，scan 裸奔。 |
| 3 | `market/present.ts:286-292` | SS2701 特例硬编码进通用加载流程（`/api/...`、`2026-12-04 22:00`、low 13740、close 13790），单品种历史快照污染通用代码。 |
| 4 | `config.ts:51-52` | `xtfEqMinSepBars` / `xtfEqMinSpanBars` 是死配置，全仓零引用，会误导后来者以为跨周期等点有独立阈值。 |
| 5 | `engine/analyze.ts:53`、`config.ts`、`market/present.ts:105` | 权重分散三处：`WEIGHT`、`usTechMaxHard`、其余阈值，不在同一处维护。 |

### P2 · 性能与健壮性

| # | 位置 | 问题 |
| --- | --- | --- |
| 6 | `components/workbench.tsx:246` | 每秒 `setNow()` 导致 28 KB 组件整棵重渲染。 |
| 7 | `engine/structure.ts:159` | `bars.indexOf(signal)` 做 O(n) 线性查找，循环里已有索引可用。 |
| 8 | `engine/analyze.ts:241/242/246/273` | 反复 `filter` 同一批 bars，可预计算一次。 |
| 9 | `watchlist-edit.ts:219`、`workbench.tsx:139` | `storage.setItem` 无 try/catch，隐私模式或配额满会打断 UI 操作。 |
| 10 | `market/present.ts:414` | `[...notes, contractNote].join("")` 让两个中文句子粘在一起。 |
| 11 | `app/api/instrument/route.ts:34` | `request.json()` 无 try/catch，畸形 JSON 返回 Next 默认 500 HTML 而非 JSON。 |
| 12 | `engine/structure.ts:153` | 深度超限直接 `return trueBreak`，一次早期假突破会屏蔽该等点后续所有机会直到过期。 |
| 13 | `engine/structure.ts:42-44` | 等点聚类只跟组均值比，存在链式漂移（A≈B、B≈C 但 A≫C）。 |
| 14 | 测试与 CI | 测试集中在引擎（10 个），`feed.ts` / `present.ts` / API routes 零覆盖；仓库没有 CI workflow。 |

---

## 4. 改进建议与修复状态

| 优先级 | 建议 | 状态 |
| --- | --- | --- |
| P0 | 修新浪 `confirm`：按时区推断 K 线是否收盘 | ✅ 已修复，新增 2 个回归测试 |
| P1 | `/api/scan` 防滥用：按 IP 限流（12 次/分钟）+ body 上限 200 KB | ✅ 已修复，新增 2 个测试 |
| P1 | SS2701 特例外置为 `src/lib/documented.ts` 数据条目 | ✅ 已修复 |
| P1 | 清死配置 + 权重归一到 `config.ts` 的 `LAYER_WEIGHT` | ✅ 已修复 |
| P2 | 前端倒计时降到 15 秒 + storage 写入保护 | ✅ 已修复 |
| P2 | `indexOf` → 循环索引、重复 filter → 预计算、join 空格、JSON 解析保护 | ✅ 已修复 |
| P2 | 深度超限改 `continue` | ⚠️ 保留原语义，仅补注释说明是刻意设计；改算法需独立验证 |
| P2 | 等点聚类链式漂移 | ⚠️ 保留；属启发式调参，改动会影响全部历史信号 |
| P2 | 给 `feed.ts` / `present.ts` / API 补测试 | ⚠️ 部分完成（新增 parse + rate-limit 测试），其余待补 |
| P2 | 加 GitHub Actions（test / lint / build） | ❌ 按黄总要求本次不做 |

### 已知限制

- `/api/scan` 的限流是**进程内**实现，Serverless 各实例不共享计数，作用是抬高滥用成本，不构成安全边界。若需强防护，应换 Vercel WAF / Rate Limit 或带共享存储的中心化限流。
- 新浪日线的「当日未收盘」判定采用保守策略：当天日线一律不确认，次日起才参与信号。对夜盘品种宁可漏一个信号，也不会误报。
- `CRON_SECRET` 用普通字符串比较，理论上有 timing attack 面；个人项目实际风险极低，本次未改。
- build 时需清空 WorkBuddy 注入的 `NODE_OPTIONS`（见 README「已知构建问题」）。

---

## 5. 验证结果（修复后）

- `npm test`：5 个测试文件，**38/38 通过**（原 26 个 + 加固 4 个 + A 股 8 个）
- `npm run lint`：零告警
- `npx tsc --noEmit`：零错误
- `npm run build`：成功，路由产物与原版一致（首屏 JS 118 KB，UI 改版后）

---

## 6. A 股接入记录（2026-12-06）

- **新增类型**：`Instrument.kind = "a_share"`，`MarketGroup = "a_share"`，`Venue` 增加 `SSE/SZSE/BSE`。默认 `WATCHLIST` 不预置 A 股，避免“编代码”；只能通过「添加标的 → A 股」手动加入。
- **代码规则**（`src/lib/ashare.ts`）：裸 6 位按首位推断 `6→sh`、`0/3→sz`、`8/4→bj`；显式前缀与号段冲突直接报错。创业板 `300/301`、科创板 `688/689` 显式识别。纳指 / 日经的拒绝逻辑保留。
- **数据源**：报价 `hq.sinajs.cn`（GBK + `Referer`），K 线 `CN_MarketData.getKLineData`（`scale=240/60/15/5`）。和期货的 `InnerFuturesNewService` 不混用。空报价或 `last<=0`（北交所实测全 0）标 `NO_DATA`，不显示 0 价。日线 `day` 带 `00:00:00` 时截成日期，复用 `sinaToBars()` 的“当日日线不确认”纪律。
- **硬规则零改动**：A 股复用 `1d/60m/15m/5m` 与既有 layer。只在 tags、`nextAction`、详情页 `caution` 加提示：主板涨跌停 10%（ST 5%）、创业板 / 科创板 20%、北交所 30%，T+1 当日不能平，涨跌停可能让止损失效。**提示不参与分栏**。
- **时段**：工作日 09:30–11:30、13:00–15:00，无夜盘。看板刷新、chip 状态、详情页休市提示都按这个 gate；休市不重复请求。
- **风险边界**：公开接口可能延迟或缺失；A 股涨跌停会让“止损”在实盘无法成交，本工具不模拟这一点。
