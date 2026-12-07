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
