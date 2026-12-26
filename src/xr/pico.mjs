// 移植并增强自 starflight/xr/pico.mjs，改动处见 README「参考」。
// 完整降级链：手势追踪 (hand) → 手柄 (controller) → 注视/头瞄 (gaze/head) → 桌面键鼠。
import { pointFlight } from './point-flight.mjs'
import * as T from 'three'
const translate = s => s
import { controllerMode, isController } from './controller.mjs'
import { createPalmMenu } from './palm-menu.mjs'
import { handPoses, readHand } from './hand-pose.mjs'

export function timer(durationMs = 1000) {
  let key = null, start = 0, fired = false
  return (next, now, confirm = false) => {
    if (key !== next || now < start) {
      key = next
      start = now
      fired = false
    }
    const progress = key == null ? 0 : Math.min(1, (now - start) / durationMs)
    const fire = key != null && !fired && (confirm || progress === 1)
    if (fire) fired = true
    return { progress, fire }
  }
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}
export function pinch(frame, src, ref, held) {
  const point = name => {
    const joint = src.hand.get(name)
    return joint && frame.getJointPose(joint, ref)?.transform.position
  }
  const a = point('thumb-tip'), b = point('index-finger-tip')
  const i = point('index-finger-metacarpal'), p = point('pinky-finger-metacarpal')
  const w = point('wrist'), m = point('middle-finger-phalanx-proximal')
  const width = w && m ? distance(w, m) : i && p ? distance(i, p) : 0
  return !!(a && b && width > .025 && distance(a, b) / width < (held ? .46 : .28))
}
const tr = s => translate(s.split('|')[0])
const tau = Math.PI * 2
const dead = v => Math.abs(v) > .18 ? v : 0

export function installXR(renderer, scene, base, opts) {
  const [dark, ink, light] = opts.colors
  const rig = new T.Group(), eye = new T.PerspectiveCamera(60, 1, .1, base.far)
  eye.layers.mask = base.layers.mask
  rig.add(eye)
  if (opts.gloves) rig.add(opts.gloves.group)
  rig.renderOrder = 10000
  const vector = () => new T.Vector3()
  const viewer = vector(), forward = vector(), point = vector(), origin = vector(), facing = vector()
  let lastView
  const rot = new T.Quaternion(), up = new T.Vector3(0, 1, 0)
  const pitchRot = new T.Quaternion(), rightAxis = vector().set(1, 0, 0)
  const aimLimit = opts.aimLimit ?? 0
  const aimPose = { position: viewer, orientation: new T.Quaternion() }
  const panelPose = { orientation: new T.Quaternion() }
  const pitchAxis = vector(), sightLine = vector(), restingPoint = vector()

  function assistedAim(out, pose, gain = 1) {
    out.copy(pose.orientation)
    if (!aimLimit || !gain) return
    sightLine.set(0, 0, -1).applyQuaternion(out)
    const flat = Math.hypot(sightLine.x, sightLine.z)
    if (flat < 1e-6) return
    const pitch = Math.atan2(sightLine.y, flat)
    const offset = Math.min(Math.abs(pitch), aimLimit, (Math.PI / 2 - Math.abs(pitch)) * .5)
    pitchAxis.crossVectors(sightLine, up).multiplyScalar(1 / flat)
    out.premultiply(pitchRot.setFromAxisAngle(pitchAxis, Math.sign(pitch) * offset * gain))
  }

  let flyingUntil = -Infinity, sealLatched = false, awaitingAim = false
  const palm = createPalmMenu(), focus = timer(1000), away = timer(1000)
  const poses = handPoses(), controllers = controllerMode()
  const useSeal = opts.seal !== false
  let controllerSelect = null, controllerSqueeze = null
  let lastPointer = null

  const state = {
    head: vector(), look: vector(), suitRotation: new T.Quaternion(), roomYaw: 0, roomLook: vector(),
    stickFlight: false, orientation: new T.Quaternion(), rayOrigin: vector(), rayDirection: vector(),
    active: false, available: false, menu: false,
    referenceSpaceType: 'local', eyeHeight: 1.6,
    /** 当前输入方式，优先级：controller → hand → gaze / head（只能选中） */
    inputMode: 'head',
    source: 'head',
    handTracked: false,
    x: 0, y: 0, drive: 0, steer: 0, thrust: 0, aim: 0, elevation: 0,
    action: false, pressed: false, quick: false, grip: false,
    triggerHeld: false, triggerEdge: false,
    squeezeHeld: false, squeezeEdge: false, squeezeReleased: false,
    pinchHeld: false, pinchEdge: false,
    primaryHeld: false,
    /** 食指指向的世界射线，at 为最近一次有效的时刻；步行时用来瞄准瞬移 */
    handAim: { origin: vector(), direction: vector(), at: -Infinity },
    dt: 0, turn: 0, pitch: 0, lift: 0,
    begin, draw, settle, absorb, enter: () => {}, setExternalCursor,
    pulse(strength = .25, ms = 30) {
      if (state.source === 'controller') lastPointer?.s?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms)
    }
  }
  state.setFoveation = k => renderer.xr.setFoveation?.(k)
  state.openMenu = () => { if (lastView) open(lastView) }

  let session, pending = false, last = 0, initPose = true, previous = false, blocked = false
  let snapped = false, quickHeld = false, click = false, menuKey = false, current = -1, activatedAt = -Infinity
  let prevTrigger = false, prevSqueeze = false, prevPinch = false
  let handSelectClick = false, lastHandSelectAt = -Infinity
  let wasEnabled, wasClear, reference, transient = null, xrTarget

  const entry = document.createElement('button')
  entry.type = 'button'
  entry.className = 'pico-enter'
  const title = tr('进入全空间|Enter VR')
  entry.textContent = title
  if (!opts.entryParent) {
    entry.style.cssText = `position:fixed;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:2147483646;display:block;pointer-events:auto;border:1px solid ${ink};border-radius:30px;padding:14px 22px;font:600 17px system-ui;color:${light};background:${dark};box-shadow:0 3px 22px #0006;cursor:pointer;letter-spacing:.02em`
  }
  entry.title = tr('掌心向上或看向右下角徽记一秒打开控制面|Palm up or look at the lower-right emblem for 1 s')
  entry.setAttribute('aria-label', title + ' · ' + entry.title)
  entry.onpointerdown = e => e.stopPropagation()

  async function requestVRSession() {
    const optionalFeatures = ['local-floor', 'bounded-floor', 'hand-tracking', 'layers']
    const requiredFeatures = renderer.backend?.isWebGPUBackend ? ['webgpu'] : []
    return navigator.xr.requestSession('immersive-vr', { optionalFeatures, requiredFeatures })
  }

  async function bindReferenceSpace(sess) {
    // 优先使用 local-floor（1:1 真实地面高度与 6DoF 走动），不支持时安全降级到 local
    for (const kind of ['local-floor', 'local']) {
      try {
        renderer.xr.setReferenceSpaceType(kind)
        await renderer.xr.setSession(sess)
        state.referenceSpaceType = kind
        return
      } catch (err) {
        if (kind === 'local') throw err
      }
    }
  }

  async function startSession(e) {
    e?.stopPropagation?.()
    if (pending || session || !navigator.xr) return
    pending = true
    entry.textContent = tr('连接中…|Connecting…')
    let requested
    try {
      requested = await requestVRSession()
      session = requested
      if (session.supportedFrameRates?.includes(90)) {
        session.updateTargetFrameRate?.(90).then(() => state.governor?.rate(session?.frameRate || 90)).catch(() => {})
      }
      wasEnabled = renderer.xr.enabled
      wasClear = renderer.autoClear
      session.addEventListener('end', finish, { once: true })
      session.addEventListener('visibilitychange', interrupt)
      session.addEventListener('selectstart', onSelectStart)
      session.addEventListener('squeezestart', onSqueezeStart)
      renderer.xr.enabled = true
      renderer.xr.setFramebufferScaleFactor(opts.quality?.scale ?? opts.resolution ?? .72)
      await bindReferenceSpace(session)
      state.setFoveation(opts.quality?.foveation ?? .65)
      if (opts.watch) {
        state.governor ??= opts.watch(opts.quality, {
          foveation: state.setFoveation
        })
        state.governor.start(session.frameRate || 72)
      }
      if (session !== requested) return
      reference = renderer.xr.getReferenceSpace()
      reference?.addEventListener?.('reset', interrupt)
      initPose = true
      state.roomYaw = state.turn = state.pitch = 0
      last = 0
      scene.add(rig)
      state.active = true
      entry.style.display = 'none'
      opts.enter?.()
    } catch (error) {
      console.warn('PICO XR', error)
      if (requested) await requested.end().catch(() => {})
      session = null
      entry.style.display = 'block'
      entry.textContent = tr('重试全空间|Retry VR')
    } finally {
      pending = false
    }
  }
  entry.onclick = startSession
  state.enter = () => startSession()

  if (window.isSecureContext && navigator.xr) {
    navigator.xr.isSessionSupported('immersive-vr').then(ok => {
      if (ok) {
        state.available = true
        ;(opts.entryParent || document.body).append(entry)
        opts.onAvailable?.(entry)
      }
    }).catch(() => {})
  }

  const handDrive = pointFlight()
  const grab = vector(), shift = vector(), across = vector(), steady = vector()
  let owner = null, turning = false, sealHover = false

  function dragView(source, frame) {
    if (!source) { owner = null; return }
    const anchor = frame.getJointPose(source.hand.get('middle-finger-phalanx-proximal') || source.hand.get('wrist'), reference)?.transform.position
    if (!anchor) return
    shift.subVectors(anchor, viewer)
    if (poses.changing(source)) { steady.copy(shift); grab.copy(shift); return }
    if (source !== owner) {
      owner = source; turning = false
      steady.copy(shift)
      grab.copy(shift)
      across.set(1, 0, 0).applyQuaternion(lastView.orientation).setY(0).normalize()
      return
    }
    shift.copy(steady.lerp(shift, 1 - Math.exp(-state.dt / .03))).sub(grab)
    const x = shift.dot(across), y = shift.y
    const dist = Math.hypot(x, y)
    if (!turning && dist <= .012) return
    const gain = turning ? 1 : 1 - .012 / dist
    grab.add(shift)
    turning = true
    state.turn -= T.MathUtils.clamp(x * 3.2 * gain, -.085, .085)
    state.pitch = T.MathUtils.clamp(state.pitch + T.MathUtils.clamp(y * 2.6 * gain, -.07, .07), -1.48, 1.48)
  }

  function clearInput() {
    owner = null; sealHover = false
    handDrive.reset()
    flyingUntil = -Infinity; sealLatched = false
    poses.reset()
    state.lift = state.x = state.y = state.drive = state.steer = state.thrust = 0
    state.action = state.pressed = state.grip = state.quick = false
    state.triggerHeld = state.triggerEdge = false
    state.squeezeHeld = state.squeezeEdge = state.squeezeReleased = false
    state.pinchHeld = state.pinchEdge = false
    blocked = true
    state.primaryHeld = previous = menuKey = click = handSelectClick = false
    prevTrigger = prevSqueeze = prevPinch = false
    transient = null
    focus(null, 0)
    away(null, 0)
    palm.reset()
  }

  function interrupt() {
    controllers.reset()
    controllerSelect = null
    controllerSqueeze = null
    clearInput()
    initPose = true
    state.menu = false
    state.source = 'head'
    state.inputMode = 'head'
    opts.release?.()
  }

  function finish() {
    session.removeEventListener('visibilitychange', interrupt)
    session.removeEventListener('selectstart', onSelectStart)
    session.removeEventListener('squeezestart', onSqueezeStart)
    reference?.removeEventListener?.('reset', interrupt)
    reference = session = null
    state.active = false
    interrupt()
    rig.removeFromParent()
    renderer.xr.enabled = wasEnabled
    renderer.autoClear = wasClear
    entry.textContent = title
    entry.style.display = 'block'
    opts.leave?.()
  }

  function onSelectStart(e) {
    const src = e.inputSource
    if (!state.active || !reference || session.visibilityState !== 'visible') return
    if (isController(src)) { controllerSelect = src; return }
    if (src.hand) {
      // 兼容头显原生手势 pinch selectstart 事件（与关节捏合去重，避免同帧双触发）
      handSelectClick = true
      lastHandSelectAt = performance.now()
      return
    }
    if (state.source === 'controller') return
    transient = e.frame.getPose(src.targetRaySpace, reference)?.transform
    click = true
  }

  function onSqueezeStart(e) {
    const src = e.inputSource
    if (!state.active || !reference || session.visibilityState !== 'visible') return
    if (isController(src)) controllerSqueeze = src
  }

  function mesh(geometry, color, order) {
    const m = new T.Mesh(geometry, new T.MeshBasicMaterial({
      color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
      side: T.DoubleSide
    }))
    m.frustumCulled = false
    m.renderOrder = 10000 + order
    rig.add(m)
    return m
  }
  function label(w, h, width, height, order) {
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const m = mesh(new T.PlaneGeometry(width, height), 0xffffff, order)
    const map = new T.CanvasTexture(canvas)
    map.colorSpace = T.SRGBColorSpace
    map.generateMipmaps = false
    map.minFilter = T.LinearFilter
    m.material.map = map
    return { m, c: canvas.getContext('2d'), map }
  }
  function pin(parent, child, x, y, z) {
    parent.add(child)
    child.position.set(x, y, z)
  }

  const seal = new T.Group(), panel = new T.Group()
  rig.add(seal, panel)
  seal.renderOrder = panel.renderOrder = 10000
  const body = mesh(new T.CylinderGeometry(.085, .097, .04, opts.sides ?? 8), dark, 1)
  body.rotation.x = Math.PI / 2
  pin(seal, body, 0, 0, 0)
  const rim = mesh(new T.TorusGeometry(.083, .004, 6, 48), ink, 2)
  pin(seal, rim, 0, 0, .024)
  const badge = label(256, 256, .145, .145, 3)
  pin(seal, badge.m, 0, 0, .027)

  const tall = !!opts.atlas, ph = tall ? 912 : 640, split = tall ? 560 : 0
  const pw = 1152 + split, width = pw * 1.08 / 1152, height = ph * 1.08 / 1152
  const pad = label(pw, ph, width, height, 1)
  pin(panel, pad.m, 0, 0, 0)
  const cursor = label(192, 192, .058, .058, 9)
  const laser = new T.Line(
    new T.BufferGeometry().setFromPoints([vector(), vector()]),
    new T.LineBasicMaterial({ color: ink, transparent: true, opacity: .68, depthWrite: false, depthTest: false })
  )
  laser.frustumCulled = false; laser.renderOrder = 10008
  rig.add(laser)
  const pointerOrigin = vector(), pointerDir = vector()
  state.placeCursor = dist => {
    cursor.m.visible = true
    cursor.m.position.copy(pointerOrigin).addScaledVector(pointerDir, dist)
    cursor.m.scale.setScalar(Math.max(.55, dist * .53))
    if (laser.visible) {
      const pos = laser.geometry.attributes.position
      pos.setXYZ(0, ...pointerOrigin)
      pos.setXYZ(1, ...cursor.m.position)
      pos.needsUpdate = true
    }
  }
  /** 供世界交互系统（注视停留 / 射线悬停）在控制面外驱动可见光标与进度环 */
  function setExternalCursor(visible, prog = 0, dist = 3) {
    if (state.menu || sealHover) return
    cursor.m.visible = visible || state.source === 'controller' || state.inputMode === 'gaze' || state.inputMode === 'head'
    if (cursor.m.visible) {
      if (lastView) cursor.m.quaternion.copy(lastView.orientation)
      state.placeCursor(Math.max(.6, Math.min(12, dist)))
    }
    progress(cursor, prog)
  }

  const ring = label(192, 192, .14, .14, 10)
  const center = label(192, 192, .068, .068, 8)
  seal.visible = panel.visible = cursor.m.visible = ring.m.visible = center.m.visible = false

  function emblem(target, size) {
    const c = target.c
    c.translate(size / 2, size / 2)
    c.scale(size / 100, size / 100)
    c.lineJoin = c.lineCap = 'round'
    c.lineWidth = 4
    c.strokeStyle = light
    c.shadowColor = ink
    c.shadowBlur = 14
    c.stroke(new Path2D(opts.icon))
    target.map.needsUpdate = true
  }
  emblem(badge, 256)
  emblem(center, 192)

  function progress(target, k) {
    const value = Math.round(k * 60)
    if (target.last === value) return
    target.last = value
    const c = target.c
    c.clearRect(0, 0, 192, 192)
    c.beginPath(); c.arc(96, 96, 76, 0, tau); c.strokeStyle = dark; c.lineWidth = 18; c.stroke()
    c.strokeStyle = light; c.lineWidth = target === cursor ? 11 : 5; c.stroke()
    c.beginPath(); c.arc(96, 96, 76, -Math.PI / 2, tau * k - Math.PI / 2); c.strokeStyle = ink; c.lineWidth = 14; c.stroke()
    if (target === cursor) {
      c.beginPath(); c.arc(96, 96, 22, 0, tau); c.fillStyle = light; c.fill()
      c.strokeStyle = dark; c.lineWidth = 5; c.stroke()
    }
    target.map.needsUpdate = true
  }

  const count = tall ? 9 : 3
  const actions = [
    ...opts.actions,
    ...Array(Math.max(0, count - opts.actions.length)).fill(['', () => {}]),
    ['回正|Recenter', () => { state.roomYaw = state.turn = state.pitch = 0; initPose = true; close() }],
    ['收起|Close', close],
    ['退出全空间|Exit VR', () => session?.end()]
  ]
  const buttons = actions.map(([text, run], i) => ({
    text: tr(text), run,
    x: split + 36 + (i % 3) * 364,
    y: tall ? [106, 246, 520, 660][Math.floor(i / 3)] : i < 3 ? 116 : 372,
    w: 352, h: tall ? 122 : 136
  }))
  const choices = [
    { id: 0, x: 56, y: 178, w: 496, h: 316 },
    { id: 1, x: 600, y: 178, w: 496, h: 316 },
    { id: count + 2, x: 356, y: 522, w: 440, h: 86 },
  ]

  let paintKey = ''
  function paint(hit) {
    const page = opts.page?.()
    // 页面没给出的按钮回到默认（回正 / 收起 / 退出）
    for (const [i, b] of buttons.entries()) {
      const [name, run] = page?.actions?.[i] ?? actions[i]
      b.text = tr(name)
      b.run = run
    }
    const modeLabel = { hand: '手势|Hand', controller: '手柄|Controller', gaze: '注视|Gaze', head: '头瞄|Head' }[state.inputMode] || '头瞄|Head'
    const key = String(!!page?.choice) + hit + state.inputMode + state.source + (page?.title ?? '') + (page?.hint ?? '') + buttons.map(b => b.text).join()
    if (paintKey === key) return
    paintKey = key
    const c = pad.c
    c.clearRect(0, 0, pw, ph)
    function box(x, y, w, h, r, bg, line) {
      c.beginPath(); c.roundRect(x, y, w, h, r); c.fillStyle = bg; c.fill()
      c.lineWidth = 4; c.strokeStyle = line; c.stroke()
    }
    function text(str, x, y, size, color, max) {
      c.fillStyle = color; c.font = '600 ' + size + 'px system-ui,sans-serif'
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(translate(str), x, y, max)
    }
    box(6, 6, pw - 12, ph - 12, opts.sides === 4 ? 12 : 58, dark, ink)
    if (page?.choice) {
      text(page.title || tr(opts.title), pw / 2, 74, 52, light, 1020)
      const tip = state.inputMode === 'controller'
        ? '手柄模式 · 指向选项按扳机或侧键确认'
        : state.inputMode === 'hand'
          ? '手势模式 · 对准选项捏合或停留 1 秒确认'
          : '注视模式 · 圆点对准选项停留 1 秒确认'
      text(tip, pw / 2, 134, 30, ink, 1040)
      for (const [i, b] of choices.entries()) {
        const cx = b.x + b.w / 2, on = hit === b.id
        box(b.x, b.y, b.w, b.h, 30, on ? '#1d4c7a' : '#0d2240', on ? light : ink)
        if (i === 2) {
          text('退出全空间', cx, b.y + b.h / 2, 34, on ? light : ink, 380)
          continue
        }
        // 简约筋斗云 / 天神殿徽标
        const iy = b.y + 88
        c.save()
        c.fillStyle = i ? '#76f5de' : '#ffb545'
        c.beginPath()
        if (i === 0) {
          c.arc(cx - 28, iy + 8, 22, 0, tau); c.arc(cx, iy - 6, 28, 0, tau); c.arc(cx + 30, iy + 6, 22, 0, tau)
        } else {
          c.ellipse(cx, iy + 12, 54, 16, 0, 0, tau)
          c.arc(cx, iy - 4, 24, Math.PI, 0)
        }
        c.fill()
        c.restore()
        text(buttons[i].text, cx, b.y + 184, 44, light, 440)
        const desc = page.choice[i] || ''
        if (desc.length <= 18) text(desc, cx, b.y + 248, 26, ink, 440)
        else {
          const cut = Math.ceil(desc.length / 2)
          text(desc.slice(0, cut), cx, b.y + 236, 25, ink, 440)
          text(desc.slice(cut), cx, b.y + 270, 25, ink, 440)
        }
      }
      pad.map.needsUpdate = true
      return
    }
    text(page?.title || tr(opts.title), split + 576, 61, 46, light, 1000)
    for (const [i, b] of buttons.entries()) {
      if (!b.text) continue
      box(b.x, b.y, b.w, b.h, opts.sides === 4 ? 8 : 36, i === hit ? ink : dark, i === hit ? light : ink)
      const lines = b.text.split('\n')
      text(lines[0], b.x + b.w / 2, b.y + b.h / 2 - (lines[1] ? 21 : 0), 41, i === hit ? dark : light, 320)
      if (lines[1]) text(lines[1], b.x + b.w / 2, b.y + b.h / 2 + 25, 28, i === hit ? dark : ink, 329)
    }
    const confirmTip = state.inputMode === 'controller' ? '扳机/侧键确认' : state.inputMode === 'hand' ? '捏合或停留 1 秒' : '停留 1 秒确认'
    text(tr(modeLabel) + '  ·  ' + confirmTip, split + 470, ph / 2, 32, ink, 480)
    text(tr('移出 1 秒收起|Aim away 1 s to hide'), split + 910, ph / 2, 29, ink, 358)
    const hint = translate(page?.hint) || tr(
      state.inputMode === 'controller' ? (opts.controllerHint || opts.hint)
        : state.inputMode === 'hand' ? opts.hint
        : (opts.gazeHint || '注视目标 1 秒选中 · 看右下角徽记开菜单')
    )
    if (hint.length <= 34) text(hint, split + 576, ph - 72, 31, light, 1050)
    else {
      const cut = Math.ceil(hint.length / 2)
      text(hint.slice(0, cut), split + 576, ph - 92, 29, light, 1050)
      text(hint.slice(cut), split + 576, ph - 52, 29, light, 1050)
    }
    pad.map.needsUpdate = true
  }

  const inverse = new T.Quaternion(), local = vector(), ray = vector()
  function hit(target, pose) {
    inverse.copy(target.quaternion).invert()
    local.copy(pose.position).sub(target.position).applyQuaternion(inverse)
    ray.set(0, 0, -1).applyQuaternion(pose.orientation).applyQuaternion(inverse)
    if (ray.z >= -.001 || local.z <= 0) return -2
    point.copy(local).addScaledVector(ray, -local.z / ray.z)
    if (target === seal) return point.lengthSq() < (sealHover ? .136 : .108) ** 2 ? 6 : -2
    const x = (point.x / width + .5) * pw, y = (.5 - point.y / height) * ph
    if (x < 0 || y < 0 || x > pw || y > ph) return -2
    if (awaitingAim) {
      if (point.distanceToSquared(restingPoint) < .052 ** 2) return -1
      awaitingAim = false
    }
    if (opts.choosing?.()) {
      return choices.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)?.id ?? -1
    }
    return buttons.findIndex(b => b.text && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)
  }

  function place(target, pose, x, y, z) {
    target.quaternion.copy(pose.orientation)
    target.position.set(x, y, z).applyQuaternion(target.quaternion).add(viewer)
  }
  function close() {
    state.menu = false
    blocked = true
    focus(null, 0); away(null, 0)
    current = -1
  }
  function placePanel(pose, controller) {
    awaitingAim = !controller
    assistedAim(panelPose.orientation, pose, controller ? 0 : .5)
    place(panel, panelPose, 0, 0, -1.35)
    if (awaitingAim) {
      assistedAim(panelPose.orientation, pose)
      inverse.copy(panel.quaternion).invert()
      restingPoint.set(0, 0, -1).applyQuaternion(panelPose.orientation).applyQuaternion(inverse)
      restingPoint.multiplyScalar(-1.35 / restingPoint.z)
    }
  }
  function open(pose, controller = state.source === 'controller', byPalm = false) {
    close()
    state.menu = true
    opts.menuOpen?.(byPalm)
    placePanel(pose, controller)
    opts.release?.()
  }

  // The same rigid transform is used for rendering the two eyes, laser and cursor.
  // In local-floor mode, origin.y tracks viewer.y while base.position.y = feet.y + eyeHeight,
  // so rig.position.y sits cleanly at the virtual floor and head.y reflects 1:1 real height.
  function settle() {
    eye.near = Math.min(.2, base.near)
    base.getWorldDirection(facing)
    const yaw = Math.atan2(-facing.x, -facing.z) + state.turn
    rot.setFromAxisAngle(up, yaw).multiply(pitchRot.setFromAxisAngle(rightAxis, state.pitch))
    state.suitRotation.copy(rot)
    rot.multiply(pitchRot.setFromAxisAngle(up, -state.roomYaw))
    rig.quaternion.copy(rot)
    const floorOrigin = state.referenceSpaceType === 'local-floor' ? viewer.y : origin.y
    rig.position.copy(base.position).sub(point.set(origin.x, floorOrigin, origin.z).applyQuaternion(rot))
    state.orientation.copy(lastView.orientation).premultiply(rot)
    state.head.copy(viewer).applyQuaternion(rot).add(rig.position)
    state.look.set(0, 0, -1).applyQuaternion(state.orientation)
    state.rayOrigin.copy(pointerOrigin).applyQuaternion(rot).add(rig.position)
    state.rayDirection.copy(pointerDir).applyQuaternion(rot)
  }

  // Room-scale walking: hand the horizontal head offset to the player's body
  // and make the current head position the new tracking origin.
  const strode = vector()
  function absorb() {
    strode.set(viewer.x - origin.x, 0, viewer.z - origin.z).applyQuaternion(rot).setY(0)
    origin.x = viewer.x; origin.z = viewer.z
    return strode
  }

  function begin(now, frame = renderer.xr.getFrame()) {
    if (!state.active || !frame || !reference) return false
    const view = frame.getViewerPose(reference)?.transform
    if (!view || session.visibilityState !== 'visible') {
      interrupt()
      return false
    }
    viewer.copy(view.position)
    if (state.referenceSpaceType === 'local-floor') {
      state.eyeHeight = T.MathUtils.clamp(viewer.y, 0.55, 2.25)
    } else {
      state.eyeHeight = 1.6
    }
    state.roomLook.set(0, 0, -1).applyQuaternion(view.orientation)
    lastView = view
    state.dt = last ? Math.min(.05, Math.max(0, (now - last) / 1000)) : 0
    if (now - last > 550 || last > now) { clearInput(); opts.release?.() }
    last = now
    if (initPose) {
      origin.copy(viewer)
      place(seal, view, .87, -.56, -1.26)
      seal.quaternion.setFromUnitVectors(forward.set(0, 0, 1), point.subVectors(viewer, seal.position).normalize())
      initPose = false
    }

    const sources = Array.from(session.inputSources)
    // 手部关节是否真实可读
    let handTracked = false
    for (const s of sources) {
      if (s.hand && readHand(frame, s, reference)) {
        handTracked = true
        break
      }
    }
    state.handTracked = handTracked

    // 手柄优先于手势；手柄闲置 3.5 秒且看得到手时才让给手势
    const { pointer, active, changed } = controllers.sample(
      now, frame, reference, sources, controllerSelect, viewer, controllerSqueeze, handTracked
    )
    lastPointer = pointer
    opts.gloves?.draw(frame, reference, sources, pointer ? active : null, viewer)
    const selected = !!pointer && controllerSelect === pointer.s
    const squeezed = !!pointer && controllerSqueeze === pointer.s
    controllerSelect = null
    controllerSqueeze = null
    if (changed) {
      clearInput()
      blocked = !pointer
      opts.release?.()
    }

    let hands = {}, gaze, rightHand, right = false, rightFist = false, left = false
    let menu = false, trigger = false, inspect = false, grip = false
    let quick = false, sx = 0, sy = 0, spin = 0, lift = 0

    const choosing = !!opts.choosing?.()
    if (choosing && !state.menu) { open(view, !!pointer); paint(-1) }
    else if (changed && state.menu) placePanel(view, !!pointer)
    const target = state.menu ? panel : seal

    if (pointer) {
      trigger = !!pointer.buttons[0]?.pressed || selected
      grip = !!pointer.buttons[1]?.pressed || squeezed
      inspect = !!pointer.buttons[5]?.pressed
      for (const { s, buttons, axes } of active) {
        quick ||= !!buttons[3]?.pressed
        menu ||= !!buttons[4]?.pressed
        grip ||= !!buttons[1]?.pressed
        if (axes.length >= 2) {
          const x = dead(axes[axes.length - 2]), y = -dead(axes[axes.length - 1])
          if (s.handedness === 'right') { spin = x; lift = y }
          else { sx = x; sy = y }
        }
      }
    } else {
      poses.sample(now, frame, reference, sources)
      for (const s of sources) {
        if (s.hand) {
          const pose = poses.of(s)
          if (s.handedness === 'left') left ||= pose === 'pinch'
          else if (pose === 'pinch') right = true
          else if (pose === 'fist') { rightFist = true; rightHand = s }
        } else if (s.targetRayMode === 'gaze') {
          gaze = frame.getPose(s.targetRaySpace, reference)?.transform
        }
      }
    }

    const flyingHands = !pointer && now < flyingUntil
    if (left || right || rightFist || flyingHands) palm.reset()
    else if (!pointer) hands = palm.sample(now, frame, reference, sources, view, s => poses.of(s) === 'open')
    const rightPalmUp = !!hands.anchor && hands.side === 'right'
    const canFly = !pointer && !state.menu && !right && !rightFist && !left && !transient && !rightPalmUp && !hands.held
    if (!canFly) handDrive.reset()
    const hand = canFly && handDrive.sample(now, frame, reference, sources, viewer, s => poses.of(s) === 'point', poses.changing)
    if (hand || (handDrive.pointing && !rightPalmUp)) { palm.reset(); hands = {} }

    // 统一边沿检测（手势捏合支持左右手 + 兼容原生 selectstart 去重）
    const jointPinch = left || right
    const sysHandPinch = !pointer && handSelectClick && (!jointPinch || now - lastHandSelectAt < 50)
    handSelectClick = false
    const pinchNow = jointPinch || sysHandPinch
    const pinchEdge = pinchNow && !prevPinch
    prevPinch = pinchNow

    const triggerEdge = trigger && !prevTrigger
    prevTrigger = trigger
    const squeezeEdge = grip && !prevSqueeze
    const squeezeReleased = !grip && prevSqueeze
    prevSqueeze = grip

    const down = pinchNow || inspect || trigger || (state.menu && grip) || click
    const edge = down && !previous
    const primaryEdge = (pinchNow || inspect) && !state.primaryHeld
    state.primaryHeld = pinchNow || inspect
    previous = down
    if (!down && !grip && !sx && !sy) blocked = false
    const menuPress = menu && !menuKey
    menuKey = menu

    const sight = gaze || view
    aimPose.position = sight.position
    assistedAim(aimPose.orientation, sight)
    const direct = !!transient
    let pose = pointer?.ray || (gaze ? aimPose : transient || aimPose)
    state.source = pointer ? 'controller' : gaze ? 'gaze' : direct ? 'select' : 'head'
    state.inputMode = pointer ? 'controller' : handTracked ? 'hand' : gaze ? 'gaze' : 'head'

    const rawSeal = useSeal && !state.menu && !pointer && !direct && hit(seal, sight) >= 0
    if (rawSeal) pose = sight
    const onSeal = useSeal && (rawSeal || (!state.menu && !pointer && hit(seal, pose) >= 0))
    sealHover = onSeal
    if (!state.menu && !onSeal && !transient && !pointer) sealLatched = false
    const allowSeal = onSeal && !sealLatched && !flyingHands && !handDrive.pointing && !hands.anchor && !down
    const h = state.menu ? hit(panel, pose) : allowSeal ? 6 : -2
    const inside = h !== -2
    const confirm = (edge || click || (state.menu && squeezeEdge)) && (!blocked || (changed && !!pointer))
    transient = null; click = false

    const tick = focus(!pointer && h >= 0 ? state.source + h : null, now, confirm)
    if (choosing && (menuPress || hands.open)) {
      open(view, !!pointer)
    } else if (menuPress && !choosing) {
      if (state.menu) close()
      else open(view)
    } else if (!state.menu) {
      if (hands.open) open(view, false, true)
      else if (tick.fire) {
        sealLatched = true
        open(gaze || view)
      }
    } else if (!choosing && away(inside ? null : 'away', now).fire) {
      close()
    } else if (h >= 0 && (pointer ? confirm : tick.fire)) {
      opts.feedback?.()
      pointer?.s?.gamepad?.hapticActuators?.[0]?.pulse?.(.32, 28)
      activatedAt = now
      buttons[h].run()
      if (h < count && opts.dismiss?.()) close()
      blocked = true
    }

    const hovering = target === (state.menu ? panel : seal) && inside
    current = hovering ? h : -1
    seal.visible = useSeal && !state.menu && !pointer
    panel.visible = state.menu
    rim.scale.setScalar(1 + .05 * Math.sin(now * .003))
    badge.m.position.z = .031 + .006 * Math.sin(now * .003)
    if (state.menu) {
      paint(current)
      place(center.m, view, 0, 0, -1.26)
      center.m.rotateZ(.14 * Math.sin(now * .004))
      center.m.scale.setScalar(1 + .10 * Math.sin(now * .005) + (now - activatedAt < 230 ? .20 : 0))
    }
    center.m.visible = state.menu && !!pointer
    laser.visible = !!pointer
    pointerOrigin.copy(pose.position)
    pointerDir.set(0, 0, -1).applyQuaternion(pose.orientation)

    // 光标在菜单/徽记/手柄/注视模式下保持可见，供注视停留与射线拾取提供明确反馈
    cursor.m.visible = hovering || state.menu || !!pointer || state.inputMode === 'gaze' || state.inputMode === 'head'
    cursor.m.quaternion.copy(view.orientation)
    if (cursor.m.visible) {
      const dist = hovering ? point.applyQuaternion(target.quaternion).add(target.position).distanceTo(pose.position) : state.menu ? 1.34 : 3
      state.placeCursor(dist)
    }
    progress(cursor, hovering ? tick.progress : 0)

    ring.m.visible = !state.menu && !!hands.anchor
    if (ring.m.visible) {
      ring.m.position.copy(hands.anchor); ring.m.position.y += .055
      ring.m.quaternion.copy(view.orientation); progress(ring, hands.progress)
    }

    const free = !state.menu && !blocked && !inside && !hands.anchor && !hands.held && !menuPress
    dragView(free && !left ? rightHand : null, frame)
    state.quick = free && quick && !quickHeld
    quickHeld = quick

    const response = x => Math.sign(x) * Math.pow(Math.max(0, (Math.abs(x) - .18) / .82), 1.45)
    const walking = !!opts.walking?.()
    if (Math.abs(spin) < .35) snapped = false
    if (free && pointer) {
      if (opts.smoothTurn?.()) state.turn -= response(spin) * Math.min(state.dt, 1 / 30) * .79
      else if (!snapped && Math.abs(spin) > .6) {
        // 分段转身：推一下转 30°，回中后才能再转
        snapped = true
        state.turn -= Math.sign(spin) * Math.PI / 6
      }
    } else if (free && hand && !rightFist && !walking) {
      const horiz = Math.hypot(hand.direction.x, hand.direction.z)
      if (horiz > .35) {
        const headYaw = Math.atan2(-state.roomLook.x, -state.roomLook.z)
        const handYaw = Math.atan2(-hand.direction.x, -hand.direction.z)
        const aimDelta = Math.atan2(Math.sin(handYaw - headYaw), Math.cos(handYaw - headYaw))
        if (Math.abs(aimDelta) > .30) {
          const excess = Math.sign(aimDelta) * (Math.abs(aimDelta) - .30)
          const interval = Math.min(state.dt, 1 / 30)
          state.turn += T.MathUtils.clamp(excess * .85, -.58, .58) * interval
        }
      }
    }
    state.lift = free && pointer ? response(lift) : 0
    settle()

    state.rayOrigin.copy(pointerOrigin).applyQuaternion(rot).add(rig.position)
    state.rayDirection.copy(pointerDir).applyQuaternion(rot)
    forward.copy(pointerDir)
    state.aim = Math.atan2(forward.x, -forward.z) - state.turn
    state.aim = Math.atan2(Math.sin(state.aim), Math.cos(state.aim))
    state.elevation = forward.y

    state.triggerHeld = free && trigger
    state.triggerEdge = free && triggerEdge
    state.squeezeHeld = free && grip
    state.squeezeEdge = free && squeezeEdge
    state.squeezeReleased = !state.menu && squeezeReleased
    state.pinchHeld = free && pinchNow
    state.pinchEdge = free && (pinchEdge || direct)

    state.action = free && !flyingHands && (pinchNow || inspect || direct)
    // 双手捏合（左或右）、手柄 B/Y、系统点选均可触发交互
    state.pressed = !rightFist && !trigger && free && !onSeal && (!flyingHands || walking) && (primaryEdge || direct)

    if (hands.held) handDrive.reset()
    if (free && hand) {
      flyingUntil = now + 320
      if (walking) {
        state.handAim.origin.copy(hand.origin).applyQuaternion(rot).add(rig.position)
        state.handAim.direction.copy(hand.direction).applyQuaternion(rot)
        state.handAim.at = now
      } else state.rayDirection.copy(hand.direction).applyQuaternion(rot)
    }
    state.grip = free && (grip || !!hand?.boost)
    state.stickFlight = free && !!pointer && !trigger
    state.steer = free && !trigger ? sx : 0
    state.thrust = free ? (trigger || hand ? 1 : sy) : 0
    const c = Math.cos(state.aim), s = Math.sin(state.aim)
    state.x = state.steer * c + state.thrust * s
    state.y = state.thrust * c - state.steer * s
    state.drive = state.steer || (state.thrust ? Math.sign(state.aim) * Math.min(1, Math.max(0, Math.abs(state.aim) - .09) * 1.6) : 0)
    xrTarget = renderer.getRenderTarget()
    renderer.xr.enabled = false
    opts.input?.(state)
    return true
  }

  function draw() {
    if (!state.active) return
    rig.updateMatrixWorld(true)
    if (renderer.getRenderTarget() !== xrTarget) renderer.setRenderTarget(xrTarget)
    renderer.xr.enabled = true
    renderer.autoClear = true
    if (!renderer.reversedDepthBuffer || !renderer.backend?.isWebGLBackend) {
      renderer.render(scene, eye)
      return
    }
    const xr = renderer.xr, auto = xr.cameraAutoUpdate
    xr.updateCamera(eye)
    for (const camera of xr.getCamera().cameras) {
      const { near, far, projectionMatrix: projection } = camera
      projection.elements[10] = near / (far - near)
      projection.elements[14] = near * far / (far - near)
      camera.projectionMatrixInverse.copy(projection).invert()
    }
    xr.cameraAutoUpdate = false
    try { renderer.render(scene, eye) }
    finally { xr.cameraAutoUpdate = auto }
  }

  return state
}
