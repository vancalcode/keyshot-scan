# 流动性扫描台

黄总的 Keyshotvv（PA + ICT 流动性）个人研究工作台。它按固定观察池拉取公开 K 线，标出等高 / 等低、流动性清扫和收盘信号 K，分成五栏：硬信号、候选、待观察、暂无格局、缺数据。

这不是交易终端，不会下单，也不是交易建议。价格以你自己的行情软件为准。公开接口会延迟，也会缺数据；缺数据就标出来，不编价格。

代码审计、已知问题与修复记录见 [docs/AUDIT.md](docs/AUDIT.md)。改动算法规则前先看里面的「规则可审计」与「已知限制」两节。

## 本地开发

需要 Node.js 20 或更新。

```bash
npm install
npm test
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)。页面会先带着 2026-12-05 17:37（上海）的快照，并马上按交易时段拉公开行情，不必等着点按钮。开市的市场每 5 分钟自动刷新；已收盘的国内期货和 A 股不重复请求。「回到 12-05 快照」可以看那次历史分栏。可以添加或移除标的，名单记在这台浏览器里，自动刷新和重新扫描都用这份名单。点品种名进入 K 线，可切换日线 / 60 分钟 / 15 分钟；硬信号和候选还会给出 5 分钟。最新价用交易所报价时间（上海），不是未收盘的 1 小时 K 线开盘时间。

```bash
npm run lint
npm run build
```

## 部署到 Vercel

仓库在 Origin，不需要为了部署再做一个 GitHub 镜像。用 Vercel CLI 即可：

```bash
npm i -g vercel
vercel
```

按提示登录，项目设置保持默认（Next.js，输出由框架识别）。生产环境：

```bash
vercel --prod
```

扫描在请求里完成，不需要常驻进程。`POST /api/scan` 和品种页都把 `maxDuration` 设成 60 秒。全池大约几十次公开请求，偶尔会有个别品种进「缺数据」。

### 环境变量

没有必填项也能用页面：公开的 OKX 和新浪接口不需要密钥。

要开后台上扫 + 邮件，需要这些（本地写 `.env.local`，线上写在 Vercel Project Settings）：

| 变量 | 作用 |
|---|---|
| `CRON_SECRET` | `/api/cron/tick` 和 `/api/notify/test` 的 Bearer 密钥；不设置时两个地址都返回 501 |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 缓存 + 名单 + 邮件去重。也认 `KV_REST_API_URL` / `KV_REST_API_TOKEN` |
| `SMTP_HOST` / `SMTP_PORT` | 默认 `smtp.163.com` / `465`（SSL） |
| `SMTP_USER` / `SMTP_PASS` | 163 邮箱 + **客户端授权码**（不是登录密码） |
| `MAIL_FROM` / `MAIL_TO` | 163 要求 From 和登录账号一致，默认都用 `SMTP_USER` |
| `MAIL_MAX_PER_DAY` | 每日最多发几封，默认 40 |
| `APP_BASE_URL` | 邮件里「打开 K 线」的站点地址 |
| `CRON_DEBUG` | 设成 `1` 时允许 `?at=2026-12-07T10:00:00+08:00` 覆盖时间，用来本地演练 |

没配 Redis 时会退回进程内存储：页面还能用，但缓存和邮件去重都只在单个进程里，后台扫描等于没有（响应里 `"store":"memory"` 就是这种状态）。

## 后台扫描与邮件通知

关掉浏览器也会继续扫。链路是：

```
Cloudflare Worker cron（*/5 * * * *）
  → GET /api/cron/tick   Authorization: Bearer <CRON_SECRET>
    → 读服务端名单 → 判断哪个组在盘中 → 只扫开市的组
    → 写 Upstash（品种页缓存 + 看板）→ 新硬信号发 163 邮件
```

- **为什么不用 Vercel Cron**：Hobby 的 Cron 每天只能跑一次（精度 ±59 分钟），做不了盘中 5 分钟。
- **时段**：A 股按 09:30–11:30 / 13:00–15:00（上海）扫；美股永续只在 09:30–16:00（纽约，自动处理夏令时）扫；OKX 的 BTC/ETH/XAU/XAG 24×7；国内期货沿用各自的日盘 / 夜盘模型。没有交易所节假日日历，节假日会照常扫，但没有新 K 线，同一根信号 K 不会重复发信。
- **什么情况发邮件**：只发**新出现的硬信号**（`HARD_SIGNAL`，四条硬条件全满足且信号 K 已收盘）。去重键是「品种 + 合约 + 层 + 方向 + 等点价 + 信号 K 时间」，同一根 K 不重复发；换月换合约或出现新的信号 K 会再发一封。候选和作废不发。
- **失败处理**：SMTP 失败不会记去重键，下一个 5 分钟重试（最多 3 次）；Redis 挂了会退回现场拉取，邮件仍发但去重变弱；同一时刻只允许一个 tick（Redis 锁）。
- 看板头部超过 15 分钟没新扫描、且现在有市场在盘中，会显示「后台扫描已停 X 分钟」。

### 部署后台扫描

1. Vercel Marketplace 装 Upstash Redis（免费档即可），`UPSTASH_REDIS_REST_URL/TOKEN` 自动进项目。
2. 在 Project Settings 里加上面的 `CRON_SECRET` 和 `SMTP_*`。
3. 部署 Worker（见 `workers/tick-cron/README.md`）：

```bash
cd workers/tick-cron
npx wrangler login
npx wrangler secret put TICK_URL      # https://<你的域名>/api/cron/tick
npx wrangler secret put TICK_SECRET   # 和 CRON_SECRET 一致
npx wrangler deploy
```

4. 验证：

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<你的域名>/api/notify/test   # 收一封测试信
curl -H "Authorization: Bearer $CRON_SECRET" https://<你的域名>/api/cron/tick     # 手动跑一轮
```

返回体里的 `groups / scanned / hard / newSignals / mailed / errors` 就是这一轮的账；同样的请求连发两次，第二次 `newSignals` 是 0。

品种页现在是「后台扫描写缓存、页面读缓存」：命中时是一次 Redis 读（本地实测 10ms 量级），没命中才回源拉 4–5 个周期 + 报价，并且报价和 K 线并行拉。缓存 15 分钟过期，超过 60 秒的缓存会先渲染再在后台刷新一次。

## 数据从哪来

- **OKX 公开 REST**：`XAU`、`XAG`、`BTC`、`ETH`，以及美股永续 `NVDA`、`MSFT`、`AAPL`、`META`、`ORCL` 的 `*-USDT-SWAP`。K 线是 `/api/v5/market/candles`。日线参数用 `1D`：2026-12-06 核对过，这根日线在上海时间 0 点切开；`1Dutc` 在 UTC 0 点切开，所以没有用它。`confirm=0` 的 K 线可以画，但不能升成硬信号。
- **新浪期货**：`hq.sinajs.cn` 按成交量找主力（请求必须带 `Referer: https://finance.sina.com.cn`，正文是 GBK）。K 线用 `InnerFuturesNewService.getDailyKLine` 和 `getFewMinLine`（60 / 15 / 5）。郑商所月码若仍是空的，就降级到 `SR0` / `UR0` / `MA0` 连续合约，页面会写明。
- **新浪 A 股**：报价同样是 `hq.sinajs.cn`（`sh600519` 这种代码，GBK + `Referer`），K 线用 `CN_MarketData.getKLineData`，`scale=240/60/15/5` 对应日线 / 60 / 15 / 5 分钟。支持沪深与北交所：6 开头上交所、0/3 开头深交所、8/4 开头北交所；创业板 300/301 与科创板 688/689 都在内。A 股按代码直取，没有换月。全 0 或空报价标 `NO_DATA`，不会显示 0 价。
- 比当前时间晚 6 小时以上的 K 线丢掉。第一轮里 SS2701 出现过 `2026-12-07 00:00` 这种条。
- 东方财富 K 线这次不用。
- 页面上「快照」是 2026-12-05 那次人工分栏；「实时扫描 / 当前 K 线复算」是这次拉到的行情算出来的。两套可能不一致，不一致就分开写，不把旧收盘价当成新的。

美股永续在周末仍可能有报价，页面不把它当成纽交所盘中。

## 规则（设计文档 v1.1.1）

硬条件不能关：

1. 至少两个较清晰的等高或等低
2. 流动性清扫（刺破后收回）
3. 信号 K 收盘确认
4. 等点在通道里，不用这个假突破模型反做

另外两件是黄总 2026-12-05 采纳、又在实现里保持可关的：

- **跨周期等点开着。** 1 小时找 5 分钟，4 小时找 15 分钟（只对 OKX；期货 4 小时要自己聚合，默认关），日线找 1 小时。原来的三层都还在：主层、快层、期货日线 + 60 分钟。
- **日线 EMA20 方向过滤默认关**（`bias_filter_enabled=false`，黄总 2026-12-06：先不判断排列）。代码里保留 `ema20_slope` 和更严的 `ema_stack`，打开开关才参与分栏。关着的时候侧栏仍会写一行备查，但不改栏目。

没有实现未采纳的推文规则：盈亏比不到 2 就跳过、只认长影线信号 K、去掉 5 分钟、保本做法的变化。图上的「计划目标」只在找不到对侧流动性时用来标一个位置，不会因此把信号丢掉。

阈值（摆动左右 4 根、ATR 容差、清扫深度等）是第一轮启发式，写在 `src/lib/config.ts`，不是视频里的硬数字。

止损画在清扫极值外侧一点。作废条件仍是：信号周期收盘打回清扫极值的另一边。不锈钢的例子是 60 分钟收盘跌破 13740。

## 回归

`npm test` 用新浪落盘的 SS2701 日线和 60 分钟（2026-11 到 2026-12-05，含那根未来时间戳）检查：

- 默认配置：硬信号做多，等低 13765 / 13770，清扫 13740，信号 K 为 12-04 22:00 的 O13795 H13840 L13740 C13790
- 方向过滤关闭时结论不变；按默认 EMA20 打开后仍是多头、仍是硬信号
- `bias_close_band_atr_k=0.04` 或 `ema_stack`：待观察
- 未收盘的信号 K 不能升硬信号；未来时间戳不进摆动

## 观察池

国内期货：鸡蛋、焦煤、铁矿、豆一、豆粕、生猪、白糖、天然橡胶、棕榈油、沪锡、沪镍、欧线集运、尿素、不锈钢。有条件：碳酸锂、甲醇、沪铜。

OKX：XAU、XAG、BTC、ETH、NVDA、MSFT、AAPL、META、ORCL。

A 股：默认不预置任何股票，只能在「添加标的 → A 股」里按代码手动加入。支持沪深和北交所；交易时段 09:30–11:30、13:00–15:00，无夜盘。主板涨跌停 10%（ST 5%）、创业板 / 科创板 20%、北交所 30%，T+1 当日不能平。这些都是**提示**，不改硬信号规则；涨跌停可能让止损失效，自己判断。

不扫沪金、沪银、焦炭、菜粕，也不做纳指 / 日经的替代。XAG 是黄总要求扫的，按同一套硬规则。

## K 线

图用 [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/)（Apache-2.0）。页脚有链接。这不是 TradingView 网站，也不是券商界面。
