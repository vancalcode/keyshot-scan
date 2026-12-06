/**
 * Deliberately dumb: Cloudflare owns the clock, Vercel owns the scan.
 * The endpoint is idempotent, so a retried or duplicated delivery is harmless.
 */
export interface Env {
  TICK_URL: string;
  TICK_SECRET: string;
}

const worker = {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(run(env));
  },
};

export default worker;

async function run(env: Env): Promise<void> {
  if (!env.TICK_URL || !env.TICK_SECRET) {
    console.error("TICK_URL / TICK_SECRET 没设置，跳过这次扫描");
    return;
  }
  try {
    const response = await fetch(env.TICK_URL, {
      method: "GET",
      headers: { authorization: `Bearer ${env.TICK_SECRET}` },
    });
    const text = await response.text();
    console.log(`tick ${response.status} ${text.slice(0, 300)}`);
  } catch (error) {
    console.error("tick 请求失败", error);
  }
}
