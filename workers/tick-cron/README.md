# 5 分钟定时器（Cloudflare Worker）

Vercel Hobby 的原生 Cron 每天只能跑一次，所以盘中的 5 分钟节奏由这个 Worker 触发。

```bash
cd workers/tick-cron
npx wrangler login
npx wrangler secret put TICK_URL      # https://<你的域名>/api/cron/tick
npx wrangler secret put TICK_SECRET   # 和 Vercel 上的 CRON_SECRET 一致
npx wrangler deploy
```

验证：

```bash
npx wrangler tail        # 每 5 分钟应看到 tick 200 {...}
```

`/api/cron/tick` 自己判断哪个市场在盘中，所以 Worker 只用一个 `*/5 * * * *`，
不需要为 A 股 / 美股 / OKX 分别建定时任务。

免费档：100,000 请求/天，这个用法每天 288 次。
