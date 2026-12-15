# 代码审计记录

审计日期：2026-12-06
审计对象：`vancalcode/keyshot-scan`（流动性扫描台，Next.js 15 / React 19 / TypeScript）
审计方式：逐文件精读全部 `src/` 源码 + 实测 `npm test` / `npm run lint` / `npm run build`
配套改动：见本文「修复状态」一节；提交说明见 git log。

---

## 1. 项目概况

黄总自用的 PA + ICT 流动性扫描工作台：按固定观察池拉公开 K 线（OKX REST + 新浪期货 + 新浪 A 股 + Yahoo 外汇/指数/原油），识别等高/等低、流动性清扫与收盘信号 K，分栏展示（硬信号 / 入场 / 候选 / 待观察 / 暂无格局 / 缺数据）。服务端在请求内完成扫描，无常驻进程；不下单，不构成交易建议。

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

---

## 7. 后台扫描、邮件通知与 K 线缓存（2026-12-06）

### 7.1 改动

| 主题 | 文件 | 说明 |
|---|---|---|
| Redis 存储 | `src/lib/server/store.ts` | Upstash 实现 + 内存兜底（本地/测试）；看板、品种页、名单、信号去重、每日发信计数、tick 锁 |
| 品种页缓存 | `src/lib/server/pages.ts` | 15 分钟 TTL、60 秒后标记 stale；读写失败不影响页面 |
| 后台一轮 | `src/lib/server/tick.ts` | 只扫开市组 → 合并看板 → 写缓存 → 新硬信号发信 → 记去重键 → 写 tick 状态 |
| 时段 | `src/lib/sessions.ts` | `tickGroupIds` / `openGroups` / `groupIsOpenAt`：A 股、美股现金时段、OKX 24×7、期货夜盘 |
| 邮件 | `src/lib/server/mail.ts` | nodemailer + 163 SMTP（465/SSL）；一封信汇总本轮所有新信号；HTML 转义 |
| 入口 | `src/app/api/cron/tick/route.ts`、`src/app/api/notify/test/route.ts` | Bearer + `timingSafeEqual`；`maxDuration=300` |
| 名单上云 | `src/app/api/watchlist/route.ts` | 浏览器把 `WatchlistPatch` PUT 到服务端，后台扫描才能看到手动加的标的 |
| 页面组装 | `src/lib/market/present.ts` | 抽出 `materializeInstrument()`，同一次扫描同时产出看板行和页面缓存；`runScanDetailed()` 返回 pages |
| 取数 | `src/lib/market/feed.ts` | `fetchQuoteBundle()`（单品种报价）与 `fetchOkxTicker()`（单合约 ticker，不再下全市场列表）；报价与 K 线并行 |
| 前端 | `workbench.tsx`、`instrument-screen.tsx`、`app/page.tsx`、`app/instruments/[id]/page.tsx` | 首页直接读后台看板；5 分钟内跳过开机扫描；缓存页先画再后台刷新；后台停摆提示 |

### 7.2 规则边界

- `src/lib/engine/**` 零改动；硬规则、阈值、分栏逻辑不变。
- 只有 `HARD_SIGNAL` 且 `primary.signalTime` 存在（已收盘信号 K）才发信；`NO_DATA`、候选、作废都不发。
- 同一信号 K 的去重键含合约：换月换合约算新信号，属预期。
- 美股永续只在现金时段扫（`tickGroupIds("us")` 用 `usCashOpen`），和详情页既有提示一致。

### 7.3 已知限制

- 没有交易所节假日日历：节假日照扫，但没有新 K 线，同一根信号 K 不重复发信。
- Redis 不可用时退回进程内存储：页面可用，但缓存/去重只在单进程内。
- `/api/watchlist` 的 PUT 没有鉴权（个人工具，公网可写）；写入前用 `sanitizeInstrument()` 逐条校验、上限 80，最坏是名单被改成合法标的。
- 单轮预算：每组 45 秒、总计 240 秒；Vercel Hobby 需开 Fluid Compute 才有 300 秒上限，若仍是 60 秒，慢的那几组会留到下一轮。
- 163 授权码只存在 `.env.local`（已被 `.gitignore` 忽略）和 Vercel 加密环境变量里，不进仓库。

### 7.4 本地验证结果

- `npm test`：**63/63 通过**（原 38 + 新增 25：时段分组、信号键、存储、页面缓存、邮件、tick 去重/重试/锁）
- `npx tsc --noEmit`：零错误；`npx eslint .`：零告警
- `npm run build`：成功，新增 `/api/cron/tick`、`/api/notify/test`、`/api/watchlist`；首屏 JS 120 KB
- 实跑：`?at=2026-12-07T10:00:00+08:00` 一轮扫 21 个品种 6.4 秒；同参数再跑一次 `newSignals=0`（去重生效）
- 缓存：品种页命中 `x-keyshot-cache: hit`，本地 10ms；未命中 0.7s 量级（回源 5 个周期 + 报价）

---

## 8. 与设计文档的偏差 + ICT 等点修正（2026-12-06）

对照 `docs/Keyshotvv信号扫描系统-开发设计文档.md`（1290 行）逐节核对 `src/lib/engine/**`。

### 8.1 偏差对照

| 主题 | 文档 | 实现 | 判定 |
|---|---|---|---|
| 四条硬条件 / 摆动 / 聚类 / 清扫 / 信号 K / 通道 / 作废 | 8.1–8.6、7.5 | 一致 | ✅ |
| 等点是否被「取走」 | 8.4 只对清扫深度判真破；8.8 只要求时间顺序 | 聚类不看成员之间的路径；`evaluateEq` 对「深破位但 3 根内没收回」跳过继续找 | ❌ 已修 |
| 入场点 | 未定义 | 信号 K 收盘 | ⚠️ 实现补充 |
| 止损 | 未定义 | 清扫极值 ∓ `max(tol*0.15, ATR*0.05)` | ⚠️ 实现补充 |
| 止盈目标 | 未定义；8.9 要求「目标流动性兑现 → 降级」 | 对侧流动性 / 2R；用过信号之后才形成的摆动；没判兑现 | ❌ 已修 |
| 方向过滤默认 | 8.11.1 默认 true | false（2026-12-06 黄总决定） | ⚠️ 有意 |
| 通知范围 | 9.3 全栏推送 | 只发新硬信号（用户选择） | ⚠️ 有意 |
| 扫描顺序 | 9.4 硬信号 → 候选 → 待观察 → 补漏 | 按 12-05 静态快照排序 | ❌ 已修 |
| bias 时点 | 8.11.4 用信号时刻之前的日线 | 用最新日线 | ⚠️ 已知缺口（默认关闭时无影响） |
| `xtf_eq_min_sep/span`、`run_id`、`main_60m` | 文档有 | 代码没有 | ⚠️ 记录，暂不做 |

### 8.2 等点修正（ICT）

**问题（生猪 LH2703，60 分钟）**：等点成员 10-27 低 9285、11-11 低 9280，均价 9282.5。但两者之间 11-03～11-05 跌到 **9000**（比等低深 282 点，真破阈值 100.8）。11-18 又跌到 **9110**，把 11-11 的卖侧流动性也取走。旧实现把 11-18 的深破位跳过，把 11-20 的 9210 回抽当清扫、11-23 的 9355 当信号 K，误报硬信号。

**修复**：
1. `splitEqualsAtBreaks()`：成员之间越过等点超过 `max_sweep_depth_atr_k × ATR` 就拆段，只保留最近一段；单触点段只用于报告「池被取走」。
2. `evaluateEq()`：深度超限的刺破**先判真破**，不再跳过重试。
3. 真破后锚定破位之后的新极值，summary 写成「旧等低 9280 被刺到 9110（11-18 15:00）；之后新低 9100（11-19 14:15）一带，等第二个触点或清扫」；分栏按 9.1 进「暂无格局」。
4. 多个真破时按「周期权重优先、同级取更深」选主结构。

**SS2701 同步**：旧成员 11-19 / 11-30 / 12-01 中，11-19 与 11-30 之间跌到 13530（深破 237 > 72），被拆掉。成员变成文档 13.2 的 **11-30 / 12-01**，均价 13767.5，清扫 13740，信号 12-04 22:00，仍是硬信号。

**参数**：`eqMinSpanBars` 10 → **8**（文档 13.2 的等低对只隔 8 根，10 会判掉它；SS 日线/60m 实测没有 6–15 根跨度的其他等点）；新增 `eqMaxSpanBars = 240`（慢漂移兜底）。

### 8.3 目标与展示

- `buildTargets` 只用 `signalIndex` 之前的摆动/等点；入场时的对侧流动性后来被穿过 → `targetRealized`，按 8.9 降为待观察。
- 非信号周期只画等点/观察线，入场/止损/目标只在 `levels.sourceTf` 画（`src/lib/chart-filter.ts`）；OKX 的 `1H` 等同 `60m` 标签。
- 后台 tick 的扫描顺序改用上次看板的分栏（`orderForScan`），硬信号先复核。

### 8.4 保留的有意偏差 / 已知缺口

- `bias_filter_enabled=false`（2026-12-06 黄总决定）；打开后仍是文档 8.11 的 `ema20_slope` 语义。
- 邮件只发新硬信号（用户选择），不是文档 9.3 的全栏推送。
- bias 仍用最新日线而非信号时刻日线（8.11.4 缺口；默认关闭时无影响）。
- 18–19 的底部区间严格 4/4 摆动只有 11-19 14:15 的 9100 一个，其余相隔 2–4 根，不满足 `eqMinSepBars=5` / `eqMinSpanBars=8`，所以只作为单摆动观察位，不构成双等低；把 9100–9120 当「流动性区间」需要 touch-based 模型，未做。

### 8.5 验证

- `npm test`：**77/77**（新增等点拆段、深破位判死、目标不看未来、SS 成员、图表过滤、扫描顺序）
- `npx tsc --noEmit` 零错误；`npx eslint .` 零告警；`npm run build` 成功
- 实盘复算：LH2703 → 暂无格局 + 新低 9100；SS2701 → 硬信号、成员 11-30/12-01、目标 13995/14130

### 8.6 单点极值也是池（2026-12-06，黄总确认）

- 规则：一个 4/4 摆动极值就是流动性池，不要求第二个触点。清扫 + 收盘收回 → 候选；清扫那根极值 K 的影线 ≥ `extreme_wick_ratio`（默认 0.3）才升硬信号，否则 `capColumn=CANDIDATE`。
- 实现：`scanTimeframe` 在等点之外，把没被等点覆盖的每个摆动（60m/15m/5m/1H）做成单成员池；`extremeHasWick()` 检查极值 K 的方向影线；`Setup.wickOk` 落库，`summaryFor` 给出「极值 K 没有明显上影线/下影线，先放候选」。
- 日线不生成单点池：日线层权重最高，会让一个远处的单点日线池压过盘中正在看的池。日线的等点（SS2701 那类）不受影响。
- 实测（LH2703）：60 分钟 9100 单点池进入候选（未清扫）；15 分钟 9200/9205 单点池清扫+收回且影线达标，可走硬信号逻辑；15 分钟 9275 未清扫，按最近池成为当前候选。等点仍是最高优先（SS2701 硬信号不变）。
- 测试：新增单点池三例（有影线可硬、无影线封顶候选、日线不建单点池），`npm test` **80/80**。

### 8.7 止损被打穿即作废（2026-12-06）

- 设计文档 7.5 只规定「收盘越过清扫极值」。实盘 ETH：12-06 21:00 的空单信号，止损 1454.8；12-07 00:00 最高 **1463.94** 打穿止损，但收盘 1451.28 仍在清扫极值 1453.5 下方，旧逻辑判为仍然有效——用户看到图上价格已经越过止损线，信号却还在。
- 修复：`invalidationReason()` 同时检查「收盘越过清扫极值」和「盘中触及止损」；止损命中标记 `Setup.stopHit`，summary 写「已经打到止损 …，信号作废」，分栏降到待观察/暂无格局。
- 回归：SS2701 信号后最低 13770 > 止损 13737，仍是硬信号；新增单测（止损盘中打穿、收盘仍在极值内 → invalidated + stopHit）。
- 另：日线不再保留拆段后的单成员 era（日线只做 ≥2 触点的等点），避免一个远处的日线单点靠日线 ATR 混进候选。

### 8.8 信号打分、复盘日志与结束通知（2026-12-07）

- **打分**：`analysis.score`（= 层级权重×100 + 等点触点×10 − 新旧）落到 `WorkbenchRow.score`；看板、tick 合并、客户端 `mergeRows` 三处排序都在「同栏内分数降序」，卡片显示「分 N」。
- **信号日志**：`TickStore` 增加 `ks:journal`（hash，field=signalKey）。tick 每轮：新硬信号写 `status=active` 记录（含进场/止损/目标/信号 K/分数/开仓时间）；仍在硬信号则刷新 `lastSeenAtMs`；上一轮还在硬信号、这一轮掉出硬信号列的，写 `status=closed` + `outcome`（stopped/invalidated/target/broken/demoted）+ 结束时间 + 当前 summary 作为说明。
- **结束识别**：`WorkbenchRow.outcome` 由 `analysisToRow` 从 primary 推断——`invalidated && stopHit → stopped`、`invalidated → invalidated`、`targetRealized → target`、`trueBreak → broken`、其余非硬 → `demoted`。
- **结束通知**：tick 对每个刚结束的信号调 `sendSignalClosedMail`，一封邮件汇总本轮结束的信号及结局（打到止损/收盘作废/到达目标/真破位/降级）。
- **复盘页**：`GET /api/journal` + `/journal` 页面，分「进行中」「已结束」两张表。信号日志只在后台 tick 写（符合文档 10.2「仅服务端扫描写库」）。
- 测试：新增「开仓→结束」生命周期用例；`npm test` 82/82。

### 8.9 打分 v2（2026-12-07）

- `src/lib/engine/score.ts`：`scoreSetup()` 把七项归一化后相加成 **0–100**——层级 35、等点 15、清扫 15、信号 K 10、跨周期 10、新鲜度 10、盈亏比 5；`scoreParts()` 返回分项，卡片 hover 显示。
- `analysis.score` 从原来的 `rank()`（层级×100 + 成员×10 − age）改为 `scoreSetup()`；看板排序、tick 合并、客户端 `mergeRows` 都按「同栏内分数降序」。
- `rank()` 仍保留给引擎内部 `best()` / `kept` 排序，避免改变既有选主逻辑；分数只用于展示与排序，不参与硬过滤。
- 实测：ETH 73（层级18/等点12/清扫15/信号10/跨周期6/新鲜8/盈亏比5）、不锈钢 69、BTC 58、XAU 候选 38。
- `score.test.ts` 覆盖分项、层级、跨周期、新鲜度、影线、盈亏比和 0–100 边界；`npm test` **88/88**。

### 8.10 跟随确认、入场栏与归档（2026-12-07，黄总定规则）

- **跟随判定**（`src/lib/engine/follow.ts`，只看信号K之后**已收盘**K，遵守 8.8）：
  - A：后续任一收盘突破信号K高点（空：低点）→ 强跟随，12 分
  - C：下一根回踩信号K区间但收盘守住清扫极值 → 弱跟随，5 分
  - flat：多根震荡不破信号K高点 → 太墨迹，2 分
  - none：还没有后续已收盘K → 0 分，标「等跟随·暂无入场」
- **分栏**：跟随=A 的 setup 从硬信号升到新增的【入场】栏；其余留在硬信号栏按跟随分排序。
- **止盈止损**：硬信号栏**只标等高/等低**；入场栏才标入场/止损/目标。
- **评分**：follow 作为第 8 项（0-12），其余七项乘 0.88 压回 0-100 总分。
- **归档**：信号结束且 outcome 为 `stopped`/`target` 时写 `ks:archive` 快照（`hsetnx` 只写一次，行情变化不覆盖），`/api/archive` 供复盘读取。
- 验证：`npm test` 96/96、lint / tsc / build 全绿；实拉全池 5 进【入场】，白糖无跟随落候选，甲醇入场线完整。

### 8.11 单点前低/前高、顺大逆小入场（2026-12-07，黄总定规则）

- **信号层改为单点**：不要求双等点，任何周期（含日线）的单个摆动前低/前高被刺破后收回即为信号；放开日线单点池限制。
- **破池判定**：等点成员之间，任意已收盘 K 的收盘价越过等点水平即拆 era（旧规则 1.3×ATR 太宽，日线 220 点破位未被识别）。影线刺破但收回不算破池。
- **跟随层**（不变）：A 强 / C 弱 / flat 墨迹 / none；A 升级到【入场】栏。
- **入场层（顺大趋势，逆小趋势）**：跟随确认后跳到小一级周期（1d→60m→15m→5m）找入场，A/B/C 打分 C(12) > B(8) > A(4)：
  - C：小周期重新完成前低/前高清扫+收回，逆小趋势最充分
  - B：回踩大周期信号 K 区间并守住前低
  - A：小周期第一根收盘突破信号 K 高点（追，最低分）
  - 三者按最高分取入场价；小周期没给入场点时留在硬信号栏标「等小周期入场」。
- 验证：102/102 测试、lint/tsc/build 全绿；实拉不锈钢旧破等低消失、改标 11-26 前低 13530；入场栏甲醇 A / 尿素 B / 鸡蛋 C。

### 8.12 确认简化、止损改锚信号 K、入场只做优化（2026-12-07，黄总定规则）

**规则修正**（推翻了 8.10 / 8.11 的跟随分档）：

- **确认只看一根 K。** 信号 K 的下一根已收盘 K 不破**信号 K 的收盘价** → 确认，**该收盘价即入场价**，升【入场】栏。原来的 A（收盘破信号 K 高/低）/ C（回踩守住清扫极值）/ flat（几根不破）/ none 四档，以及"只有 A 才升栏"的门槛全部删除：`judgeFollow()` 现在只返回 `confirmed` / `pending` / `failed`。
- **确认失败回待观察。** 下一根收盘破了信号 K 收盘价，既不是硬信号也不是入场，`isHard()` 排除它，分栏直接落【待观察】（`failed` 分支排在候选之前，否则会被别的品种候选顶掉）。【硬信号】栏只保留"信号已成立、下一根还没收盘"的标的，不做双栏并存。
- **两个价位分开**：确认线 = 信号 K 收盘价；止损 / 作废线 = 信号 K 影线极值（收盘打回、或盘中触及止损才判结构死）。
- **小周期不再决定能否入场**，只用来优化成交价：窗口限定在「大周期信号 K 收盘 → 确认 K 收盘」之间，找 C（小周期自己的前低被刺破后收回）> B（回踩信号 K 区间守住）> A（直接突破），且成交价不得比确认收盘更差。找不到就按确认收盘入场。
- **止损改锚信号 K 的影线极值**（外侧仍留 `max(0.15×tol, 0.05×ATR)`），不再用清扫极值。清扫 K 与信号 K 分离时，旧锚点会让止损跑到结构外面去。止损不随小周期入场点移动。
- **作废也改锚信号 K 极值**：收盘打回该极值即作废（`invalidationReason` 先查止损、再查收盘，两者同时成立时按"打到止损"记）。

**顺带修掉的 bug**：

| 问题 | 位置 | 处理 |
|---|---|---|
| OKX `1H` / 日线信号永远进不了【入场】栏 | `engine/entry.ts`、`engine/analyze.ts` | 阶梯补 `1H→15m`、`4H→15m`；`resolveFrame()` 让 `60m`/`1H` 互为别名，日线信号能落到 OKX 的 `1H` 上。新增回归用例 |
| 同一等点"首个事件定终身"，作废后不会 re-arm | `engine/structure.ts` `evaluateEq()` | 遍历全部刺破事件，保留**最新**的合格信号；弱收回不再短路，止损打掉后新的清扫+收回会重新出信号。真破位仍然立即终止。新增 re-arm 用例 |
| C 级入场与止损空间冲突（信号 K 即清扫 K 时几乎不可达） | `engine/entry.ts` | C 改用**小周期自己的**前低，并要求收盘在止损安全侧 |
| B 判定过松、A 几乎不可达 | `engine/entry.ts` | 只影响成交价，不再影响分栏；窗口限定 + 不得更差 |
| 评分第 8 项在入场栏恒为 12 | `engine/score.ts` | 改为确认 8 + 精度（C 4 / B 3 / A 2 / 无 1），上限 12 |
| `judgeFollow` 索引空间不一致（`closed` 下标 + 原始 `bars`） | `engine/structure.ts` | 统一传 `closed`，下标与数组同源 |
| 封顶分栏分支重复计算 | `engine/analyze.ts` | 收敛成一次筛选 |
| 文档漂移（README 仍写"≥2 等点"硬条件、止损锚清扫极值） | `README.md` | 同步为单点前低 + 信号 K 收盘确认 + 信号 K 极值止损 |

**验证**：`npm test` **112/112**（新增确认三态、入场窗口、re-arm、OKX 1H 入场、确认失败回观察）；`npx tsc --noEmit` 零错误；`npx eslint .` 零告警。

**行为变化**：

- 不锈钢 SS2701：信号 K 12-04 22:00 收 **13790**，下一根 23:00 收 **13785**，破了信号 K 收盘价 → 【待观察】，写「信号 K 收 13790，下一根收盘没守住，不算确认，回到观察」。
- 若下一根收在 13790 以上（测试里用 13795）→ 【入场】，入场 13795、止损 13737、目标 13995 / 14130，分数 69。
- 【硬信号】栏现在只放"信号已成立、下一根还没收盘"的标的。

### 8.13 入场通知改企微、通知开关面板、首次识别入场时间（2026-12-08）

**需求**：信号第一次进入【入场】栏时改用企业微信通知；工作台右上角加设置面板，用邮件 / 企业微信两个开关控制通知方式；记录并显示"扫描台首次识别到入场"的时间（不是信号 K 时间）。

| 改动 | 位置 | 处理 |
|---|---|---|
| 通知时机 | `server/tick.ts` | 从"新硬信号"改为"首次进入 ENTRY"；去重键 `entry:<signalKey>`，与历史原始键一起落 `markSignals`，同一根信号 K 的首次入场只提醒一次。硬信号栏、候选、确认失败都不发。 |
| 企业微信 | `server/wecom.ts` | 群机器人 webhook，markdown 消息含等点 / 清扫 / 信号 K / 入场 / 止损 / 目标 / 作废 / 首次识别时间 / 链接；校验域名与 key，检查 `errcode`，4096 字节截断。地址可在设置面板填，兜底 `WECOM_WEBHOOK` / `WECOM_WEBHOOK_URL`。 |
| 通知开关 | `server/settings.ts`、`app/api/settings/route.ts`、`components/settings-panel.tsx` | 开关与 webhook 存服务端（Redis/内存 store），后台 tick 直接读；webhook 只回显掩码，回传掩码视为"沿用已保存值"。邮件开关同时控制「信号结束」邮件。 |
| 首次识别入场时间 | `server/entry-first.ts`、`server/store.ts` | 独立存储 `ks:entry-first`，`hsetnx` 保证先写为准；浏览器 `/api/scan`、后台 tick、品种页首次拉到 ENTRY 都会记；入场卡片与详情页面板展示，邮件/企微正文也带上。 |
| 详情页文案 | `components/instrument-screen.tsx` | 补 ENTRY 栏的 headline（原来落到"缺数据"），作废条件在 ENTRY 时也取实时值。 |

**验证**：`npm test` **131/131**（新增通知设置、企微消息、首次入场时钟、API 掩码、tick 通道开关与去重）；`tsc --noEmit` 零错误；`eslint .` 零告警；`npm run build` 成功。

### 8.14 硬信号阶段也发通知，标题分级（2026-12-08，黄总要求）

**需求**：进入【硬信号】栏也发通知，标题要和【入场】区分开。

| 改动 | 位置 | 处理 |
|---|---|---|
| 两级通知 | `server/tick.ts` | 抽出 `notifyStage()`，硬信号与入场各跑一次；去重键分别用 `hard:` / `entry:` 前缀，互不干扰。新增 `TickRecord.hardSignals`。 |
| 分级标题 | `server/mail.ts`、`server/wecom.ts` | 邮件主题 `[Keyshot] 硬信号 · …` / `[Keyshot] 入场确认 · …`；企微 markdown 标题 `## 流动性扫描台 · 硬信号` / `## 流动性扫描台 · 入场确认`，与邮件主题共用 `KIND_SUBJECT`，文案只在一处定义（2026-12-08 黄总要求两边一致，去掉了原先的 🔔 / ✅ 与尾缀）。正文各带一句该阶段的含义。 |
| 硬信号正文 | `server/mail.ts` | 硬阶段还没有可成交入场，不再打印空的「入场」行。 |
| 阶段开关 | `server/settings.ts`、`components/settings-panel.tsx` | 新增 `hardSignal`（可选，缺省为开）。面板「提醒阶段」区加「硬信号也提醒」，关掉后只剩入场那一条。旧设置没有该字段按开启处理。 |
| 兼容 | `server/wecom.ts` | `sendEntryWecom` / `buildEntryWecomMessage` 保留为薄封装，指向新的分级实现。 |

**验证**：`npm test` **136/136**（新增硬信号→入场两级去重、单 tick 两阶段分桶、阶段开关、邮件与企微标题区分、旧设置默认值）；`tsc --noEmit` 零错误；`eslint .` 零告警。

### 8.15 返回看板不再全量重扫（2026-12-08，黄总反馈「每次返回都要等好久」）

**现象**：点进品种详情再返回，看板每次都要重新扫一遍，线上单次全量扫描 30 秒左右。

**根因**：`app/page.tsx` 只在服务端存有 15 分钟内的看板时给 `bootBoard`。线上没有 Redis、也没有常驻定时任务，`setBoard` 只有后台 tick 会调用，所以 `bootBoard` 恒为空 → 客户端 `workbench.tsx` 的兜底分支里 `known` 为空、`unknown` 等于整个自选池 → 每次挂载都全量扫描。详情页本身有缓存（`PAGE_TTL_MS` 15 分钟），不是瓶颈。

| 改动 | 位置 | 处理 |
|---|---|---|
| 扫描结果落盘 | `app/api/scan/route.ts` | 整池扫描（无 body，或 ids 覆盖整个池）结束后 `setBoard`，下次进入直接读缓存；局部刷新不覆盖整张板。 |
| 读缓存的轻接口 | `app/api/board/route.ts` | 返回 `{ board, savedAt, ageMs, fresh }`，只做一次 store 读，实测 6–9 ms。 |
| 启动改用服务端板 | `components/workbench.tsx` `bootFromServer()` | 本 tab 无可用缓存时先问 `/api/board`：5 分钟内的板整体采用并把各组标记为已扫，**完全不扫**；过期板先画出来，只扫到期分组；完全没有才全量扫。 |
| 返回时兜底 | `components/workbench.tsx` | 浏览器可能复用组件实例而不重新挂载，补 `visibilitychange`（离开 ≥60 秒）与 `pageshow(persisted)` 重新走一遍 `bootFromServer`。 |

**验证**：`npm test` **138/138**（新增 `/api/board` 读缓存与空态）；`tsc --noEmit` 零错误；`eslint .` 零告警。本地实测：全量扫描 5.8 s，`/api/board` 6–9 ms，首页 0.06–0.18 s，详情页 1.0 s。

## 8.16 详情页：近期信号 + 时间/周期口径

用户反馈两点：点进从入场栏降级的信号后找不到它曾存在过的痕迹；「小周期 15m 入场」
被读成「信号在 15 分钟」，但清扫与信号箭头画在 60 分钟图上，去 5 分钟页自然找不到。

- `src/lib/server/signal-history.ts`（新增）：按 id 取 journal（最近 5 条，排除当前信号），
  用 signal key 关联 `entryFirst` 拿到首次识别入场时间；结局用固定中文标签，不编造盈亏。
- `src/app/instruments/[id]/page.tsx`：服务端读历史，当前信号与历史用同一个 skipKey 去重。
- `src/components/instrument-screen.tsx`：右侧重排为「当前判定 → 交易参数 → 近期信号」。
  交易参数把「扫描台检测到入场 · 上海时间」独立成行并注明不是信号 K 时间；
  信号 K 与入场价各自标周期；删掉 12-05 快照对比、一致/不一致徽章、方向参考长句、
  habitNote 等模糊或无用字段。
- `src/lib/engine/analyze.ts`：摘要改为「{周期}信号K」+「入场价（{周期}取点）」，
  不再写「小周期 15m 入场」。
- `src/components/chart-desk.tsx`：非信号周期明确提示「信号 K、入场、止损、目标都在 X 图上」。

验证：148/148 测试、tsc、eslint、生产构建全过。

### 详情页：15 分钟入场标记（2026-12-08）

- 问题：XAU 的 ENTRY 卡片入场是在 15 分钟上取点（C），但详情页只有 60 分钟图有信号箭头/入场线，切到 15 分钟只剩等点，看不到入场，用户会以为入场周期和图表对不上。
- 原因：`levelsFor` 只标 `sourceTf`（信号周期），没有记录成交 K 的周期和时间；`ChartLevels` 也没有 `entryTf`。
- 修复：`Setup.entryTime` / `SignalSnapshot.entryTime` 记录成交 K 时间；`levelsFor` 在 ENTRY 栏追加 `kind="entry"` 标记（文本「入场 C/B/A」）并返回 `entryTf`；`chart-filter` 新增 `isTradeTimeframe()`——信号周期和入场周期两栏都画完整交易参数与入场标记，其他周期仍只画等点，并提示「信号 K 在 X 图，入场在 Y 图」。
- 验证：XAU 现在 `levels.entryTf=15m`、标记含 `entry@2026-12-07 08:30:00 入场 C`；新增 analyze / chart-filter 用例；150/150 测试、tsc、eslint、build 全过。

### 看板与详情页口径不一致（2026-12-08）

- 现象：不锈钢看板在「硬信号」下，详情页是「观察 · 等高 13965 对侧流动性已兑现」。
- 原因：看板那一行是 **12-05 冻结快照**（这台机器的 tick 从未扫到它），`snapshotRow` 兜底后没有任何标记；详情页是实时拉取，夜盘已经把对侧流动性兑现，按 `targetRealized` 降为观察。旧 tick 只在开市时扫组，收盘那一刻的最后一根 K 从未被扫到，快照行就一直留着。
- 修复：
  1. `WorkbenchRow.staleSnapshot` 标记快照兜底行，卡片显示「快照」；
  2. tick 在「没有看板 / 看板超过 1 小时 / 仍含快照行」时做一次全组 cold scan；
  3. 会话刚结束 6 分钟内补扫一次（finalize），让最后一根已收盘 K 进入看板；
  4. 旧看板里没打标的快照行按内容识别（summary + lastLabel 与 snapshot 相同）并迁移。
- 验证：不锈钢看板已从「硬信号（12-05 快照）」更新为「观察 · 等高 13965 对侧流动性已兑现」，与详情页一致；152/152 测试、tsc、eslint、build 全过。

### 入场提醒为什么没发企业微信（2026-12-08）

- 现象：品种进了【入场】栏，但企业微信没收到。
- 排查（本地 3000 实例）：`notifySettings = { wecom: true, wecomWebhook: "" }`，`.env.local` 没有可用的 webhook → `resolveWebhook()` 返回空，tick 的 `if (settings.wecom && webhook)` 直接跳过，`notified: 0` 且不写错误，所以面板上看不出原因。
- 同时发现：邮件日计数被「尝试次数」撑到 **124/40**（`incrMailCount` 在判断上限之前就 +1），当天后续邮件全被上限挡掉；本地也没配 SMTP。
- 修复：
  1. tick 在「开关打开但没配 webhook / 没配 SMTP」时写入明确错误（如 `企业微信没发：没有配置 webhook`）；
  2. 邮件计数改成「成功发出才 +1」，上限判断先读再发（新增 `getMailCount`）；
  3. 提醒失败时不再把信号标记成已发，配好 webhook 后下一轮会补发；
  4. `GET /api/notify/test?channel=wecom` 可发一条测试消息（Bearer `CRON_SECRET`）。
- 配置方式：设置 → 企业微信机器人 webhook，粘贴 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...` 保存；或在服务器设 `WECOM_WEBHOOK`（旧名 `WECOM_WEBHOOK_URL` 也认，本地 `.env.local` 用的就是前者）。

## 8.17 本机常驻：通知配置的两处暗坑

- `scripts/setup-local.mjs` 写入 `WECOM_WEBHOOK`，但第一版服务端只读 `WECOM_WEBHOOK_URL`，
  本机 `.env.local` 填了也不生效。现在两个名字都认（同时存在时 `WECOM_WEBHOOK_URL` 优先），
  `/api/settings`、`/api/notify/test` 与设置面板提示同步；README、`.env.example` 也标清。
- 早期失败的 SMTP 尝试会累加每日邮件计数，旧快照留下 `mail: {20261208: 126}`。
  修复后只在 `mail.ok` 时计数；本机把失效计数清零，重启后连续两轮 `/api/cron/tick` 均 200，
  不再误报「到了上限」。

验证：153/153 测试、tsc、eslint 通过；重启后两轮定时任务均正常返回 200。

### 通知设置为什么会“丢”（2026-12-08）

- 现象：面板里保存过企业微信 webhook，后来刷新/重启/重新部署又变回空。
- 原因：本地文件存储 `KS_STORE_FILE` 是 **2026-12-08 01:02（8a0abe3）** 才加的；在那之前 `createStore()` 没有 Redis 就退回**进程内存**，保存只在当前进程有效，重启即丢。线上如果没配 Upstash，同样每次冷启动/重新部署都会丢。
- 现状：本地文件存储已验证——PUT 保存 webhook 后落盘到 `.data/store.json`，重启后 `GET /api/settings` 仍返回已配置。
- 改进：`/api/settings` 返回 `store`（redis/file/memory），设置面板据此提示——memory 时明确警告「重启/重新部署会丢，请配 Upstash 或 WECOM_WEBHOOK」；file 时提示「已落盘」。
- 推荐做法：webhook 这种一次性的密钥写进环境变量 `WECOM_WEBHOOK`（本地 `.env.local`、线上 Vercel 加密变量），不要写进代码；面板保存适合已配 Upstash 的线上实例。

### 焦煤入场 21:03 才提醒（2026-12-08）

- 信号 K：12-08 11:15（60m），15m 入场 K 11:30；下一根 60m 确认 K 是 14:15（收 1495.5，站上信号收盘 1492）。
- `entryFirstAt = 21:03` 是**扫描台第一次识别入场**的时间，不是入场 K 的时间。下午轮次里 14:15 这根 K 的收盘还在形成，确认没成立；15:00 收盘后才成立，而期货组 15:00 就停扫，收盘后补扫窗口只有 6 分钟，没等到最后一根 K 定稿；下一次扫描是 21:00 夜盘开盘 → 21:03 首次识别。
- 修复：收盘后补扫窗口由 6 分钟延长到 **40 分钟**，覆盖最后一根 60m K 的定稿；通知里的入场价后面带上成交 K 时间/周期（`入场 1492.5（11:30 · 15m）`），并把「首次识别入场」改名为「扫描台首次识别」，避免和信号 K 时间混淆。

### 8.18 企微消息复盘与时效闸（2026-12-09）

- 复盘 `ks:sig:*` 去重记录发现：看板只通知 rank 最高的主信号，老信号可能几天后才成为主信号，导致 12-04/12-07 的信号在 12-08 才发入场提醒（MA、XAU）。JM 的 11:15 多单也被 13:45 空单压到 21:03。
- 新增 `ks:notify-log`（最近 200 条）：阶段、品种、signalKey、信号K、入场K、结果（已发/过期未发/失败）、原因；`/journal` 底部「通知记录」+ `GET /api/notify/log`。
- 通知时效闸：1d 48h、4H 12h、1H/60m 6h、15m 3h、5m 1h；超时记 `stale` 并标记，不再重试。
- 消息正文增加「信号已过去 X 小时」；journal 备注改为记录自己的最后 summary（原来可能取到同品种另一条信号的摘要）。
- 测试 155/155、tsc、eslint、build 全过。
