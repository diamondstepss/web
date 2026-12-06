import openNext from './.open-next/worker.js'

// OpenNext's generated worker has no scheduled handler, so the nightly
// auto-cancel of unpaid orders is wired up here: the cron trigger calls the
// same /api/cron/cancel-unpaid route Vercel's cron used to, through the
// service binding (no public round trip), authenticated with CRON_SECRET.
export default {
  fetch: openNext.fetch,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      env.WORKER_SELF_REFERENCE.fetch('https://diamondstepss.com/api/cron/cancel-unpaid', {
        headers: { authorization: `Bearer ${env.CRON_SECRET}` },
      }).then(async (res) => {
        console.log('cancel-unpaid', res.status, await res.text())
      }),
    )
  },
}
