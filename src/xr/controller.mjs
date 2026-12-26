// 移植并增强自 starflight/xr/controller.mjs，改动处见 README「参考」。
// WebXR exposes poses and buttons, but no universal "held" flag.
// Supports explicit fallback: when hands are actively tracked, a stationary
// controller on a desk will not steal input; when no hands are tracked, a
// tracked controller activates immediately so the laser ray is visible right away.
export function isController(s) {
  return s.targetRayMode === 'tracked-pointer' && !s.hand && (s.gamepad || s.gripSpace)
    && !s.profiles?.some(p => p.includes('hand-select') || p.includes('hand-track'))
}

export function controllerMode() {
  const tracks = new Map()
  let owner = null
  function reset() { tracks.clear(); owner = null }
  function sample(now, frame, ref, sources, select = null, viewer = null, squeeze = null, preferHands = false) {
    const active = []
    for (const s of tracks.keys()) if (!sources.includes(s)) tracks.delete(s)
    for (const s of sources) {
      if (!isController(s)) continue
      const ray = frame.getPose(s.targetRaySpace, ref)?.transform
      if (!ray) { tracks.delete(s); continue }
      const grip = (s.gripSpace && frame.getPose(s.gripSpace, ref)?.transform) || ray
      const { position: p, orientation: q } = grip
      let t = tracks.get(s)
      const firstSeen = !t
      if (!t) {
        // When no hands are tracked, treat a newly tracked controller as immediately ready
        // so the user sees their laser pointer upon entering XR without having to wave it.
        t = { p, q, last: preferHands ? -Infinity : now }
        tracks.set(s, t)
      }
      const d = Math.hypot(p.x - t.p.x, p.y - t.p.y, p.z - t.p.z)
      const angle = Math.abs(q.x * t.q.x + q.y * t.q.y + q.z * t.q.z + q.w * t.q.w)
      // A steady hand aiming a controller is not a switch to gaze.
      const raised = viewer && p.y > viewer.y - .55 && Math.hypot(p.x - viewer.x, p.z - viewer.z) > .08
      const held = now - t.last < 3500 || (s === owner && raised && !preferHands)
      const moved = held ? d > .008 || angle < .9998 : d > .035 || angle < .996
      const buttons = s.gamepad?.buttons || [], axes = s.gamepad?.axes || []
      const pressed = s === select || s === squeeze || buttons.some(b => b.pressed || b.value > .15)
      const engaged = pressed || buttons.some(b => b.touched) || axes.some(a => Math.abs(a) > .18)
      if (moved || engaged) {
        t.last = now
        t.p = p
        t.q = q
      }
      // If hand tracking is active, only explicit controller button/stick engagement takes over.
      const allow = preferHands ? engaged : (firstSeen || held || moved || engaged)
      if (allow) {
        const priority = buttons[0]?.pressed || s === select ? 6
          : buttons[1]?.pressed || s === squeeze ? 5
          : buttons[5]?.pressed ? 4
          : s === owner ? 3
          : pressed ? 2 : 1
        active.push({ s, ray, buttons, axes, priority, engaged })
      }
    }
    // Keep one stable pointer. The other hand can still operate a stick.
    let best = null
    for (const c of active) {
      if (!best || c.priority > best.priority || (c.priority === best.priority && c.s === owner)) best = c
    }
    const changed = owner !== (best?.s ?? null)
    owner = best?.s ?? null
    return { pointer: best, active, changed }
  }
  return { sample, reset }
}
