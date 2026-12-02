// One request at a time, bounded failures, no work in hidden pages. No automatic retry loop after failure limit.
export function createPoller(task, { base = 8000, max = 30000, maxFailures = 3,
  active = () => true, onError = () => {}, env = globalThis, doc = globalThis.document } = {}) {
  let enabled = false, timer = null, pending = null, controller = null, epoch = 0, failures = 0, idle = 0
  const visible = () => !doc?.hidden
  const clear = () => { if (timer !== null) env.clearTimeout(timer); timer = null }
  const schedule = delay => {
    clear()
    if (enabled && visible() && active() && failures < maxFailures) timer = env.setTimeout(tick, delay)
  }
  async function tick() {
    clear()
    if (!enabled || !visible() || !active() || failures >= maxFailures) return
    if (pending) return pending
    const generation = epoch
    controller = new globalThis.AbortController()
    pending = (async () => {
      try {
        const changed = await Promise.resolve().then(()=>task(controller.signal))
        if (generation !== epoch) return
        failures = 0; idle = changed ? 0 : idle + 1
      } catch (error) {
        if (generation !== epoch || error.name === 'AbortError') return
        failures++; idle++
        onError(error, failures >= maxFailures)
      } finally {
        pending = null; controller = null
        if (generation === epoch) schedule(Math.min(max, base * 2 ** Math.min(idle, 4)) * (.85 + .3 * Math.random()))
        else if (enabled) schedule(100 + Math.random() * 400)
      }
    })()
    return pending
  }
  function visibility() {
    if (!visible()) { clear(); controller?.abort(); return }
    if (enabled) { failures = 0; idle = 0; schedule(100 + Math.random() * 400) }
  }
  return {
    start() {
      if (!enabled) { enabled = true; epoch++; doc?.addEventListener?.('visibilitychange', visibility) }
      failures = 0; idle = 0; schedule(100 + Math.random() * 400)
    },
    wake() { failures = 0; idle = 0; return tick() },
    stop() { enabled = false; epoch++; clear(); controller?.abort(); doc?.removeEventListener?.('visibilitychange', visibility) },
    get paused() { return failures >= maxFailures },
  }
}
