// 移植自 starflight/xr/pico.mjs，改动处见 README「参考」。
import {pointFlight} from './point-flight.mjs'
import * as T from 'three'
const translate=s=>s
// All poses and interaction targets below use metres in XR's local reference space.
import { controllerMode, isController } from './controller.mjs'
import { createPalmMenu } from './palm-menu.mjs'
import { handPoses } from './hand-pose.mjs'

export function timer() {
  let key = null, start = 0, fired = false
  return (next, now, confirm = false) => {
    if (key !== next || now < start) {
      key = next
      start = now
      fired = false
    }
    const progress = key == null ? 0 : Math.min(1, (now - start) / 1000)
    const fire = key != null && !fired && (confirm || progress === 1)
    if (fire) fired = true
    return { progress, fire }
  }
}

function distance(a, b) {
  return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z)
}
export function pinch(frame, src, ref, held) {
  const point = name => {
    const joint = src.hand.get(name)
    return joint && frame.getJointPose(joint, ref)?.transform.position
  }
  const a = point('thumb-tip'), b = point('index-finger-tip')
  const i = point('index-finger-metacarpal'), p = point('pinky-finger-metacarpal')
  const w = point('wrist'), m = point('middle-finger-phalanx-proximal')
  const width = w && m ? distance(w,m) : i && p ? distance(i,p) : 0
  return !!(a && b && width > .025 && distance(a,b) / width < (held ? .46 : .28))
}
const tr=s=>translate(s.split('|')[0])
const tau = Math.PI * 2
const dead = v => Math.abs(v) > .18 ? v : 0

export function installXR(renderer, scene, base, opts) {
  const [dark, ink, light] = opts.colors
  const rig = new T.Group(), eye = new T.PerspectiveCamera(60,1,.1,base.far)
  eye.layers.mask = base.layers.mask
  rig.add(eye)
  if(opts.gloves)rig.add(opts.gloves.group)
  rig.renderOrder=10000
  const vector = () => new T.Vector3()
  const viewer = vector(), forward = vector(), point = vector(), origin = vector(), facing = vector()
  let lastView
  const rot = new T.Quaternion(), up = new T.Vector3(0,1,0)
  const pitchRot=new T.Quaternion(),rightAxis=vector().set(1,0,0)
  const aimLimit=opts.aimLimit??0
  const aimPose={position:viewer,orientation:new T.Quaternion()}
  const panelPose={orientation:new T.Quaternion()}
  const pitchAxis=vector(),sightLine=vector(),restingPoint=vector()
  // Measure elevation in tracking space. Keep yaw and the physical view
  // unchanged, even when the pilot rolls their head or the suit pitches.
  function assistedAim(out,pose,gain=1){
    out.copy(pose.orientation)
    if(!aimLimit||!gain)return
    sightLine.set(0,0,-1).applyQuaternion(out)
    const flat=Math.hypot(sightLine.x,sightLine.z)
    if(flat<1e-6)return
    const pitch=Math.atan2(sightLine.y,flat)
    // Proportional from the horizon to subtitle height, then capped.
    // Near the poles taper the offset so the ray never flips behind us.
    const offset=Math.min(Math.abs(pitch),aimLimit,(Math.PI/2-Math.abs(pitch))*.5)
    pitchAxis.crossVectors(sightLine,up).multiplyScalar(1/flat)
    out.premultiply(pitchRot.setFromAxisAngle(pitchAxis,Math.sign(pitch)*offset*gain))
  }
  let flyingUntil=-Infinity,sealLatched=false,awaitingAim=false
  const palm = createPalmMenu(), focus = timer(), away = timer()
  const poses = handPoses(), controllers=controllerMode()
  const useSeal = opts.seal !== false
  let controllerSelect=null
  let lastPointer=null
  const state = {
    head:vector(),look:vector(),suitRotation:new T.Quaternion(),roomYaw:0,roomLook:vector(),stickFlight:false,orientation:new T.Quaternion(),rayOrigin:vector(),rayDirection:vector(),
    active:false, menu:false, x:0, y:0, drive:0, steer:0, thrust:0, aim:0, elevation:0,
    action:false, pressed:false, grip:false, dt:0, source:'head', turn:0, pitch:0, begin, draw, settle, absorb, lift:0,
    pulse(strength=.25,ms=30){
      if(state.source==='controller')lastPointer?.s?.gamepad?.hapticActuators?.[0]?.pulse?.(strength,ms)
    }
  }
  state.setFoveation=k=>renderer.xr.setFoveation?.(k)
  state.openMenu=()=>{if(lastView)open(lastView)}
  let session, pending = false, last = 0, initPose = true, previous = false, blocked = false
  let quickHeld=false, click = false, menuKey = false, current = -1, activatedAt = -Infinity
  let wasEnabled, wasClear, reference, transient = null, xrTarget
  const entry = document.createElement('button')
  entry.type = 'button'
  entry.className = 'pico-enter'
  const title = tr('进入全空间|Enter VR')
  entry.textContent = title
  if(!opts.entryParent)entry.style.cssText = `position:fixed;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:2147483646;display:block;pointer-events:auto;border:1px solid ${ink};border-radius:30px;padding:14px 22px;font:600 17px system-ui;color:${light};background:${dark};box-shadow:0 3px 22px #0006;cursor:pointer;letter-spacing:.02em`
  entry.title = tr('掌心向上或看向右下角徽记一秒打开控制面|Palm up or look at the lower-right emblem for 1 s')
  entry.setAttribute('aria-label',title+' · '+entry.title)
  entry.onpointerdown = e => e.stopPropagation()
  entry.onclick = async e => {
    e.stopPropagation()
    if (pending || session) return
    pending = true
    entry.textContent = tr('连接中…|Connecting…')
    let requested
    try {
      requested = await navigator.xr.requestSession('immersive-vr',{optionalFeatures:['hand-tracking'], requiredFeatures:renderer.backend?.isWebGPUBackend?['webgpu']:[]})
      session = requested
      if(session.supportedFrameRates?.includes(90))session.updateTargetFrameRate?.(90).then(()=>state.governor?.rate(session?.frameRate||90)).catch(()=>{})
      wasEnabled = renderer.xr.enabled
      wasClear = renderer.autoClear
      session.addEventListener('end', finish, {once:true})
      session.addEventListener('visibilitychange', interrupt)
      session.addEventListener('selectstart', select)
      renderer.xr.enabled = true
      renderer.xr.setReferenceSpaceType('local')
      renderer.xr.setFramebufferScaleFactor(opts.quality?.scale ?? opts.resolution ?? .72)
      await renderer.xr.setSession(session)
      state.setFoveation(opts.quality?.foveation ?? .65)
      if(opts.watch){
        state.governor??=opts.watch(opts.quality,{
          foveation:state.setFoveation,
          frameRate(hz){
            if((session.frameRate||90)>hz&&session.supportedFrameRates?.includes(hz))
              session.updateTargetFrameRate?.(hz).then(()=>state.governor.rate(hz)).catch(()=>{})
          }
        })
        state.governor.start(session.frameRate||72)
      }
      if (session !== requested) return
      reference = renderer.xr.getReferenceSpace()
      reference.addEventListener?.('reset', interrupt)
      initPose = true
      state.roomYaw = state.turn = state.pitch = 0
      last = 0
      scene.add(rig)
      state.active = true
      entry.style.display = 'none'
      opts.enter?.()
    } catch (error) {
      console.warn('PICO XR', error)
      if (requested) await requested.end().catch(()=>{})
      entry.style.display = 'block'
      entry.textContent = tr('重试全空间|Retry VR')
    } finally { pending = false }
  }
  if (window.isSecureContext && navigator.xr) {
    navigator.xr.isSessionSupported('immersive-vr').then(ok => {
      if (ok) (opts.entryParent||document.body).append(entry)
    }).catch(()=>{})
  }
  const handDrive=pointFlight()
  // Measure hand displacement in the horizontal frame captured at pinch
  // start. Turning the virtual rig must not feed back into the drag.
  const grab=vector(),shift=vector(),across=vector(),steady=vector()
  let owner=null,turning=false,sealHover=false
  function dragView(source,frame){
    if(!source){owner=null;return}
    const anchor=frame.getJointPose(source.hand.get('middle-finger-phalanx-proximal')||source.hand.get('wrist'),reference)?.transform.position
    // Ride out a dropped sample instead of letting go of the view.
    if(!anchor)return
    shift.subVectors(anchor,viewer)
    // Fingers opening or closing shift the knuckles; that is not a drag.
    if(poses.changing(source)){steady.copy(shift);grab.copy(shift);return}
    if(source!==owner){
      owner=source;turning=false
      steady.copy(shift)
      grab.copy(shift)
      across.set(1,0,0).applyQuaternion(lastView.orientation).setY(0).normalize()
      return
    }
    // Joint jitter is magnified by the drag gain, so ease it out first.
    shift.copy(steady.lerp(shift,1-Math.exp(-state.dt/.03))).sub(grab)
    const x=shift.dot(across),y=shift.y
    const distance=Math.hypot(x,y)
    if(!turning&&distance<=.012)return
    const gain=turning?1:1-.012/distance
    grab.add(shift)
    turning=true
    state.turn-=T.MathUtils.clamp(x*3.2*gain,-.085,.085)
    state.pitch=T.MathUtils.clamp(state.pitch+T.MathUtils.clamp(y*2.6*gain,-.07,.07),-1.48,1.48)
  }
  function clearInput() {
    owner=null;sealHover=false
    handDrive.reset()
    flyingUntil=-Infinity;sealLatched=false
    poses.reset()
    state.lift = state.x = state.y = state.drive = state.steer = state.thrust = 0
    state.action = state.pressed = state.grip = false
    blocked = true
    state.primaryHeld = previous = menuKey = click = false
    transient = null
    focus(null,0)
    away(null,0)
    palm.reset()
  }
  function interrupt() {
    controllers.reset()
    controllerSelect=null
    clearInput()
    initPose = true
    state.menu = false
    state.source = 'head'
    opts.release?.()
  }
  function finish() {
    session.removeEventListener('visibilitychange',interrupt)
    session.removeEventListener('selectstart',select)
    reference?.removeEventListener?.('reset',interrupt)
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
  function select(e) {
    const src = e.inputSource
    if (!state.active || !reference || session.visibilityState !== 'visible') return
    // Joint pinches and controller buttons are already edge detected below.
    if(isController(src)){controllerSelect=src;return}
    if(src.hand||state.source==='controller')return
    transient = e.frame.getPose(src.targetRaySpace,reference)?.transform
    click = true
  }

  function mesh(geometry, color, order) {
    const m = new T.Mesh(geometry,new T.MeshBasicMaterial({
      color, transparent:true, depthTest:false, depthWrite:false, toneMapped:false, fog:false,
      side:T.DoubleSide
    }))
    m.frustumCulled = false
    m.renderOrder = 10000 + order
    rig.add(m)
    return m
  }
  function label(w,h,width,height,order) {
    const canvas = document.createElement('canvas')
    canvas.width=w
    canvas.height=h
    const m = mesh(new T.PlaneGeometry(width,height),0xffffff,order)
    const map = new T.CanvasTexture(canvas)
    map.colorSpace = T.SRGBColorSpace
    map.generateMipmaps = false
    map.minFilter = T.LinearFilter
    m.material.map = map
    return {m, c:canvas.getContext('2d'), map}
  }
  function pin(parent, child, x,y,z) {
    parent.add(child)
    child.position.set(x,y,z)
  }
  const seal = new T.Group(), panel = new T.Group()
  rig.add(seal,panel)
  seal.renderOrder=panel.renderOrder=10000
  const body = mesh(new T.CylinderGeometry(.085,.097,.04,opts.sides ?? 8),dark,1)
  body.rotation.x=Math.PI/2
  pin(seal,body,0,0,0)
  const rim = mesh(new T.TorusGeometry(.083,.004,6,48),ink,2)
  pin(seal,rim,0,0,.024)
  const badge = label(256,256,.145,.145,3)
  pin(seal,badge.m,0,0,.027)
  const tall=!!opts.atlas,ph=tall?912:640,split=tall?560:0,pw=1152+split,width=pw*1.08/1152,height=ph*1.08/1152
  const pad = label(pw,ph,width,height,1)
  pin(panel,pad.m,0,0,0)
  const cursor = label(192,192,.058,.058,9)
  const laser=new T.Line(new T.BufferGeometry().setFromPoints([vector(),vector()]),
    new T.LineBasicMaterial({color:ink,transparent:true,opacity:.59,depthWrite:false,depthTest:false}))
  laser.frustumCulled=false;laser.renderOrder=10008
  rig.add(laser)
  const pointerOrigin=vector(),pointerDir=vector()
  state.placeCursor=dist=>{
    cursor.m.visible=true
    cursor.m.position.copy(pointerOrigin).addScaledVector(pointerDir,dist)
    cursor.m.scale.setScalar(Math.max(.55,dist*.53))
    if(laser.visible){
      const pos=laser.geometry.attributes.position
      pos.setXYZ(0,...pointerOrigin)
      pos.setXYZ(1,...cursor.m.position)
      pos.needsUpdate=true
    }
  }
  const ring = label(192,192,.14,.14,10)
  const center = label(192,192,.068,.068,8)
  seal.visible=panel.visible=cursor.m.visible=ring.m.visible=center.m.visible=false
  function emblem(target,size) {
    const c=target.c
    c.translate(size/2,size/2)
    c.scale(size/100,size/100)
    c.lineJoin=c.lineCap='round'
    c.lineWidth=4
    c.strokeStyle=light
    c.shadowColor=ink
    c.shadowBlur=14
    c.stroke(new Path2D(opts.icon))
    target.map.needsUpdate=true
  }
  emblem(badge,256)
  emblem(center,192)
  function progress(target,k) {
    const value=Math.round(k*60)
    if(target.last===value) return
    target.last=value
    const c=target.c
    c.clearRect(0,0,192,192)
    c.beginPath();c.arc(96,96,76,0,tau);c.strokeStyle=dark;c.lineWidth=18;c.stroke()
    c.strokeStyle=light;c.lineWidth=target===cursor?11:5;c.stroke()
    c.beginPath();c.arc(96,96,76,-Math.PI/2,tau*k-Math.PI/2);c.strokeStyle=ink;c.lineWidth=14;c.stroke()
    if(target===cursor) {
      c.beginPath();c.arc(96,96,22,0,tau);c.fillStyle=light;c.fill()
      c.strokeStyle=dark;c.lineWidth=5;c.stroke()
    }
    target.map.needsUpdate=true
  }
  const count=tall?9:3
  const actions = [...opts.actions,...Array(count-3).fill(['',()=>{}]), ['回正|Recenter',()=>{state.roomYaw=state.turn=state.pitch=0;initPose=true;close()}],
    ['收起|Close',close],['退出全空间|Exit VR',()=>session?.end()]]
  const buttons = actions.map(([text,run],i)=>({
    text:tr(text),run,x:split+36+(i%3)*364,y:tall?[106,246,520,660][Math.floor(i/3)]:i<3?116:372,w:352,h:tall?122:136
  }))
  const choices=[{id:0,x:79,y:233,w:698,h:450},{id:1,x:935,y:233,w:698,h:450},
    {id:count+2,x:626,y:741,w:460,h:106}]
  let paintKey='',chartMode=false,sliderMode=false,dragging=false
  const trackX=split+212,trackWidth=728
  const chartX=split+176,chartY=91
  function paint(hit) {
    const page=opts.page?.()
    if(page)for(const [i,[name,run]] of page.actions.entries()){
      buttons[i].text=name
      buttons[i].run=run
    }
    chartMode=!!page?.chart
    sliderMode=page?.slider!=null
    const key=String(page?.chart?.image.naturalWidth)+!!page?.portrait+hit+state.source+(page?.object?.id??'')+(page?.range??'')+(page?.title??'')+(page?.hint??'')+buttons.map(b=>b.text).join()
    if(paintKey===key)return
    paintKey=key
    const c=pad.c
    c.clearRect(0,0,pw,ph)
    function box(x,y,w,h,r,bg,line){
      c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=bg;c.fill()
      c.lineWidth=4;c.strokeStyle=line;c.stroke()
    }
    function text(str,x,y,size,color,max){
      c.fillStyle=color;c.font='600 '+size+'px system-ui,sans-serif'
      c.textAlign='center';c.textBaseline='middle';c.fillText(translate(str),x,y,max)
    }
    box(6,6,pw-12,ph-12,opts.sides===4?12:58,dark,ink)
    if(page?.choice){
      text(page.title,pw/2,102,62,light,1310)
      const control=state.source==='controller'
      text(control?'指向选项，按扳机确认':'用圆点对准选项，停留一秒或捏合确认',pw/2,171,34,ink,1320)
      for(const [i,b] of choices.entries()){
        const x=b.x+b.w/2,on=hit===b.id
        box(b.x,b.y,b.w,b.h,38,on?'#123f50':'#0b2438',on?light:'#2e7885')
        if(i===2){
          text('退出全空间',x,794,37,on?light:ink,400)
          continue
        }
        const y=361
        const grad=c.createRadialGradient(x-29,y-34,0,x,y,69)
        grad.addColorStop(0,'#e4fffa');grad.addColorStop(.34,i?'#7aa5ff':ink)
        grad.addColorStop(1,'#08152e')
        c.fillStyle=grad;c.beginPath();c.arc(x,y,65,0,tau);c.fill()
        c.strokeStyle=i?'#93bdff':ink;c.lineWidth=4
        c.beginPath();c.ellipse(x,y,135,38,-.31,0,tau);c.stroke()
        if(i){
          c.beginPath();c.moveTo(x-5,y+13);c.lineTo(x+37,y-33)
          c.lineTo(x+19,y+28);c.lineTo(x+10,y+8);c.fillStyle=light;c.fill()
        }else{
          for(const a of [.2,2.4,4.2]){
            c.beginPath();c.arc(x+128*Math.cos(a)+12*Math.sin(a),y-41*Math.cos(a)+36*Math.sin(a),10,0,tau)
            c.fillStyle=light;c.fill()
          }
        }
        text(buttons[i].text,x,504,59,light,606)
        text(page.choice[i],x,595,36,ink,608)
      }
      pad.map.needsUpdate=true
      return
    }
    text(page?.title||tr(opts.title),split+576,61,46,light,1000)
    if(tall){
      box(28,28,525,ph-56,34,'#102d40','#245062')
      const target=page.object
      text(page.article?'目标档案':'当前位置',290,87,32,ink,438)
      const tint=page.color
      const grad=c.createRadialGradient(256,173,7,293,224,109)
      grad.addColorStop(0,'#ffffff');grad.addColorStop(.33,tint);grad.addColorStop(1,'#061522')
      if(page.portrait)c.drawImage(page.portrait,200,129,180,180)
      else{c.fillStyle=grad;c.beginPath();c.arc(290,219,90,0,tau);c.fill()}
      c.strokeStyle=ink;c.lineWidth=3
      c.beginPath();c.ellipse(290,219,163,47,-.34,0,tau);c.stroke()
      text(target.name,290,366,55,light,468)
      text(target.kind+'   ·   '+page.range,290,429,32,ink,466)
      c.textAlign='left';c.textBaseline='middle';c.fillStyle=light
      c.font='34px system-ui,sans-serif'
      let line='',y=508
      const raw=translate(target.info)
      const tokens=raw.includes(' ')?raw.match(/\S+\s*/g)||[raw]:Array.from(raw)
      for(const tok of tokens){
        if(line&&c.measureText(line+tok).width>446){
          c.fillText(line.trimEnd(),70,y);line='';y+=49
        }
        line+=tok
      }
      if(line)c.fillText(line.trimEnd(),70,y)
      text(state.source==='controller'?'扳机确认   ·   A / X 导航':'翻掌导航   ·   抬右手推进',290,828,30,ink,452)
    }
    if(page?.chart){
      const {image,sites,point}=page.chart
      if(image.naturalWidth)c.drawImage(image,chartX,chartY,800,400)
      for(const s of [...sites,point]){
        c.beginPath();c.arc(chartX+400+s.lon*800/360,chartY+200-s.lat*400/180,s===point?15:6,0,tau)
        c.fillStyle=ink;c.strokeStyle='#ffcc68';c.lineWidth=5
        if(s===point)c.stroke();else c.fill()
      }
    }
    if(sliderMode){
      for(const [i,x] of [[0,split+36],[2,split+980]]){
        box(x,106,136,122,28,i===hit?ink:dark,ink)
        text(buttons[i].text,x+68,167,55,i===hit?dark:light,110)
      }
      box(trackX,146,trackWidth,9,5,'#244d61','#244d61')
      const k=page.slider*trackWidth
      c.fillStyle=ink;c.fillRect(trackX,146,k,9)
      c.beginPath();c.arc(trackX+k,150,hit===1?21:16,0,tau);c.fill()
      for(const [i,label] of ['0.01×','0.1×','1×','10×','100×'].entries())
        text(label,trackX+i*trackWidth/4,205,27,light,105)
    }
    for(const [i,b] of buttons.entries()){
      if(sliderMode&&i<3)continue
      if(chartMode&&i<6)continue
      if(!b.text)continue
      box(b.x,b.y,b.w,b.h,opts.sides===4?8:36,i===hit?ink:dark,i===hit?light:ink)
      const lines=b.text.split('\n')
      text(lines[0],b.x+b.w/2,b.y+b.h/2-(lines[1]?21:0),41,i===hit?dark:light,320)
      if(lines[1])text(lines[1],b.x+b.w/2,b.y+b.h/2+25,28,i===hit?dark:ink,329)
    }
    const mode={head:'头瞄|Head',gaze:'注视|Gaze',controller:'手柄|Controller',select:'点选|Select'}[state.source]
    if(!chartMode)text(tr(mode)+'  ·  '+tr(state.source==='controller'?'扳机确认|Trigger to select':'停留 1 秒|Hold 1 s'),split+543,ph/2,33,ink,300)
    if(!chartMode)text(tr('移出 1 秒收起|Aim away 1 s to hide'),split+901,ph/2,29,ink,358)
    const hint=translate(page?.hint)||tr(state.source==='controller'&&opts.controllerHint||opts.hint)
    if(page?.article)text('选择「飞往目标」启航   ·   从星图选择其他目的地',split+576,ph-72,31,ink,1030)
    else if(hint.length<=34)text(hint,split+576,ph-72,31,light,1050)
    else {
      const cut=Math.ceil(hint.length/2)
      text(hint.slice(0,cut),split+576,ph-92,29,light,1050)
      text(hint.slice(cut),split+576,ph-52,29,light,1050)
    }
    pad.map.needsUpdate=true
  }

  // Transform both origins and directions into the very same plane used to draw.
  const inverse = new T.Quaternion(), local = vector(), ray = vector()
  function hit(target,pose) {
    inverse.copy(target.quaternion).invert()
    local.copy(pose.position).sub(target.position).applyQuaternion(inverse)
    ray.set(0,0,-1).applyQuaternion(pose.orientation).applyQuaternion(inverse)
    if(ray.z>=-.001 || local.z<=0) return -2
    point.copy(local).addScaledVector(ray,-local.z/ray.z)
    if(target===seal) return point.lengthSq()<(sealHover?.136:.108)**2 ? 6 : -2
    const x=(point.x/width+.5)*pw, y=(.5-point.y/height)*ph
    if(x<0 || y<0 || x>pw || y>ph)return -2
    // A newly opened panel can sit under the reticle. Let the user
    // move off the landing spot before any automatic dwell can begin.
    if(awaitingAim){
      if(point.distanceToSquared(restingPoint)<.052**2)return -1
      awaitingAim=false
    }
    if(opts.choosing?.())return choices.find(b=>x>=b.x&&x<=b.x+b.w&&y>=b.y&&y<=b.y+b.h)?.id??-1
    if(sliderMode&&(dragging||y>=106&&y<=228)){
      state.fraction=Math.max(0,Math.min(1,(x-trackX)/trackWidth))
      if(dragging||x>=trackX-32&&x<=trackX+trackWidth+32)return 1
      if(x>=split+36&&x<=split+172)return 0
      if(x>=split+980&&x<=split+1116)return 2
      return -1
    }
    if(chartMode&&y<512){
      state.mapX=(x-chartX)/800;state.mapY=(y-chartY)/400
      return state.mapX>=0&&state.mapX<=1&&state.mapY>=0&&state.mapY<=1?0:-1
    }
    return buttons.findIndex(b=>b.text&&x>=b.x&&x<=b.x+b.w&&y>=b.y&&y<=b.y+b.h)
  }
  function place(target,pose,x,y,z) {
    target.quaternion.copy(pose.orientation)
    target.position.set(x,y,z).applyQuaternion(target.quaternion).add(viewer)
  }
  function close() {
    state.menu=false
    dragging=false
    blocked=true
    focus(null,0);away(null,0)
    current=-1
  }
  function placePanel(pose,controller){
    awaitingAim=!controller
    assistedAim(panelPose.orientation,pose,controller?0:.5)
    place(panel,panelPose,0,0,-1.25)
    if(awaitingAim){
      // Capture at open, before the user can move to their first button.
      assistedAim(panelPose.orientation,pose)
      inverse.copy(panel.quaternion).invert()
      restingPoint.set(0,0,-1).applyQuaternion(panelPose.orientation).applyQuaternion(inverse)
      restingPoint.multiplyScalar(-1.25/restingPoint.z)
    }
  }
  function open(pose,controller=state.source==='controller',byPalm=false) {
    close()
    state.menu=true
    opts.menuOpen?.(byPalm)
    placePanel(pose,controller)
    opts.release?.()
  }
  // The same rigid transform is used for rendering the two eyes, laser and cursor.
  // Called again after the game has moved `base`, so the rig never trails a frame.
  function settle(){
    eye.near=Math.min(.2,base.near)
    base.getWorldDirection(facing)
    const yaw=Math.atan2(-facing.x,-facing.z)+state.turn
    rot.setFromAxisAngle(up,yaw).multiply(pitchRot.setFromAxisAngle(rightAxis,state.pitch))
    state.suitRotation.copy(rot)
    rot.multiply(pitchRot.setFromAxisAngle(up,-state.roomYaw))
    rig.quaternion.copy(rot)
    rig.position.copy(base.position).sub(point.copy(origin).applyQuaternion(rot))
    state.orientation.copy(lastView.orientation).premultiply(rot)
    state.head.copy(viewer).applyQuaternion(rot).add(rig.position)
    state.look.set(0,0,-1).applyQuaternion(state.orientation)
  }
  // Room-scale walking: hand the horizontal head offset to the player's body
  // and make the current head position the new tracking origin.
  const strode=vector()
  function absorb(){
    strode.set(viewer.x-origin.x,0,viewer.z-origin.z).applyQuaternion(rot).setY(0)
    origin.x=viewer.x;origin.z=viewer.z
    return strode
  }
  function begin(now,frame=renderer.xr.getFrame()) {
    if(!state.active || !frame || !reference)return false
    const view = frame.getViewerPose(reference)?.transform
    if(!view || session.visibilityState !== 'visible'){
      interrupt()
      return false
    }
    viewer.copy(view.position)
    state.roomLook.set(0,0,-1).applyQuaternion(view.orientation)
    lastView=view
    state.dt=last ? Math.min(.05,Math.max(0,(now-last)/1000)):0
    if(now-last>550 || last>now) { clearInput();opts.release?.() }
    last=now
    if(initPose) {
      origin.copy(viewer)
      place(seal,view,.87,-.56,-1.26)
      seal.quaternion.setFromUnitVectors(forward.set(0,0,1),point.subVectors(viewer,seal.position).normalize())
      initPose=false
    }
    const sources=Array.from(session.inputSources)
    const {pointer,active,changed}=controllers.sample(now,frame,reference,sources,controllerSelect,viewer)
    lastPointer=pointer
    opts.gloves?.draw(frame,reference,sources,pointer?active:null,viewer)
    const selected=!!pointer&&controllerSelect===pointer.s
    controllerSelect=null
    if(changed){
      clearInput()
      blocked=!pointer
      opts.release?.()
    }
    let hands={},gaze,rightHand,right=false,rightFist=false,left=false,menu=false,trigger=false,inspect=false,grip=false
    let quick=false,sx=0,sy=0,spin=0,lift=0
    const choosing=opts.choosing?.()
    if(choosing&&!state.menu){open(view,!!pointer);paint(-1)}
    else if(changed&&state.menu)placePanel(view,!!pointer)
    const target=state.menu?panel:seal
    if(pointer){
      trigger=!!pointer.buttons[0]?.pressed||selected
      inspect=!!pointer.buttons[5]?.pressed
      for(const {s,buttons,axes} of active){
        quick ||= !!buttons[3]?.pressed
        menu ||= !!buttons[4]?.pressed
        grip ||= !!buttons[1]?.pressed
        if(axes.length>=2){
          const x=dead(axes[axes.length-2]),y=-dead(axes[axes.length-1])
          if(s.handedness==='right'){spin=x;lift=y}
          else {sx=x;sy=y}
        }
      }
    }else{
      poses.sample(now,frame,reference,sources)
      for(const s of sources){
        if(s.hand){
          const pose=poses.of(s)
          if(s.handedness==='left')left ||= pose==='pinch'
          else if(pose==='pinch')right=true
          else if(pose==='fist'){rightFist=true;rightHand=s}
        }else if(s.targetRayMode==='gaze'){
          gaze=frame.getPose(s.targetRaySpace,reference)?.transform
        }
      }
    }
    const practising=opts.practising?.()
    // Once thrust is engaged neither the steering hand nor a raised boost
    // hand can start menu dwell. Allow brief tracking gaps and release.
    const flyingHands=!pointer&&now<flyingUntil
    // Either hand can open the menu, whatever the other one happens to be
    // resting in. Only a deliberate drag, flight or selection holds it back.
    if(left||rightFist||practising||flyingHands)palm.reset()
    else if(!pointer)hands=palm.sample(now,frame,reference,sources,view,s=>poses.of(s)==='open')
    const rightPalmUp=!!hands.anchor&&hands.side==='right'
    const canFly=!pointer&&!state.menu&&!right&&!rightFist&&!left&&!transient&&!opts.guided?.()&&!rightPalmUp&&!hands.held
    if(!canFly)handDrive.reset()
    const hand=canFly&&handDrive.sample(now,frame,reference,sources,viewer,s=>poses.of(s)==='point',poses.changing)
    if(hand||(handDrive.pointing&&!rightPalmUp)){palm.reset();hands={}}
    const down=left||right||inspect||trigger||click, edge=down&&!previous
    const primaryEdge=(left||inspect)&&!state.primaryHeld
    state.primaryHeld=left||inspect
    previous=down
    if(!down&&!grip&&!sx&&!sy)blocked=false
    const menuPress=menu&&!menuKey
    menuKey=menu
    // Keep the rendered reticle, seal, labels and buttons on one ray.
    // A pinch may emit a transient ray too. With continuous gaze, confirm
    // the highlighted target instead of switching rays for a single frame.
    const sight=gaze||view
    aimPose.position=sight.position
    assistedAim(aimPose.orientation,sight)
    const direct=!!transient
    let pose=pointer?.ray||(gaze?aimPose:transient||aimPose)
    state.source=pointer?'controller':gaze?'gaze':direct?'select':'head'
    if(!down)dragging=false
    // The physical emblem is also a direct gaze target. Pitch assistance
    // alone would send an eye ray aimed at its centre below the emblem.
    const rawSeal=useSeal&&!state.menu&&!pointer&&!direct&&hit(seal,sight)>=0
    if(rawSeal)pose=sight
    const onSeal=useSeal&&(rawSeal||!state.menu&&!pointer&&hit(seal,pose)>=0)
    sealHover=onSeal
    if(!state.menu&&!onSeal&&!transient&&!pointer)sealLatched=false
    const allowSeal=onSeal&&!sealLatched&&!flyingHands&&!handDrive.pointing&&!hands.anchor&&!down
    const h=state.menu?hit(panel,pose):allowSeal?6:-2
    const inside=h!==-2
    const confirm=(edge||click)&&(!blocked||changed&&!!pointer)
    transient=null;click=false
    const tick=focus(!pointer&&h>=0?state.source+h:null,now,confirm)
    if(choosing&&(menuPress||hands.open))open(view,!!pointer)
    else if(menuPress&&!choosing){if(state.menu)close();else open(view)}
    else if(!state.menu){
      if(hands.open)open(view,false,true)
      else if(tick.fire){
        sealLatched=true
        open(gaze||view)
      }
    }else if(!choosing&&away(inside?null:'away',now).fire)close()
    else if(dragging&&h===1)buttons[1].run()
    else if(h>=0&&(pointer?confirm:tick.fire)){
      dragging=sliderMode&&h===1&&down
      opts.feedback?.()
      pointer?.s?.gamepad?.hapticActuators?.[0]?.pulse?.(.32,28)
      activatedAt=now
      buttons[h].run()
      if(h<count&&opts.dismiss?.())close()
      blocked=true
    }
    const hovering = target===(state.menu?panel:seal) && inside
    current=hovering?h:-1
    seal.visible=useSeal&&!state.menu&&!pointer
    panel.visible=state.menu
    rim.scale.setScalar(1+.05*Math.sin(now*.003))
    badge.m.position.z=.031+.006*Math.sin(now*.003)
    if(state.menu) {
      paint(current)
      place(center.m,view,0,0,-1.16)
      center.m.rotateZ(.14*Math.sin(now*.004))
      center.m.scale.setScalar(1+.10*Math.sin(now*.005)+(now-activatedAt<230?.20:0))
    }
    center.m.visible=state.menu&&!!pointer&&!chartMode
    state.trackingLabel=!state.menu&&!onSeal&&!hands.anchor&&!menuPress&&!right&&!rightFist
    laser.visible=!!pointer
    pointerOrigin.copy(pose.position)
    pointerDir.set(0,0,-1).applyQuaternion(pose.orientation)
    cursor.m.visible=hovering||state.menu||!!pointer
    cursor.m.quaternion.copy(view.orientation)
    if(cursor.m.visible) {
      const dist=hovering ? point.applyQuaternion(target.quaternion).add(target.position).distanceTo(pose.position) : state.menu?1.24:3
      state.placeCursor(dist)
    }
    progress(cursor,hovering?tick.progress:0)
    ring.m.visible=!state.menu&&!!hands.anchor
    if(ring.m.visible) {
      ring.m.position.copy(hands.anchor);ring.m.position.y+=.055
      ring.m.quaternion.copy(view.orientation);progress(ring,hands.progress)
    }
    const free=!state.menu&&!blocked&&!inside&&!hands.anchor&&!hands.held&&!menuPress
    dragView(free&&!left?rightHand:null,frame)
    state.quick=free&&quick&&!quickHeld
    quickHeld=quick
    const response=x=>Math.sign(x)*Math.pow(Math.max(0,(Math.abs(x)-.18)/.82),1.45)
    // Apply angular velocity only while the stick is displaced. Never
    // integrate leftover easing, especially on release or reversal.
    if(free&&pointer){
      const interval=Math.min(state.dt,1/30)
      state.turn-=response(spin)*interval*.79
    }else if(free&&hand&&!rightFist){
      // Gently align body yaw toward the pointed direction when flying in free mode.
      // Deadzone (~17°) keeps straight-ahead flight steady with zero drift.
      const horiz=Math.hypot(hand.direction.x,hand.direction.z)
      if(horiz>.35){
        const headYaw=Math.atan2(-state.roomLook.x,-state.roomLook.z)
        const handYaw=Math.atan2(-hand.direction.x,-hand.direction.z)
        const aimDelta=Math.atan2(Math.sin(handYaw-headYaw),Math.cos(handYaw-headYaw))
        if(Math.abs(aimDelta)>.30){
          const excess=Math.sign(aimDelta)*(Math.abs(aimDelta)-.30)
          const interval=Math.min(state.dt,1/30)
          state.turn+=T.MathUtils.clamp(excess*.85,-.58,.58)*interval
        }
      }
    }
    state.lift=free&&pointer?response(lift):0
    settle()
    state.rayOrigin.copy(pointerOrigin).applyQuaternion(rot).add(rig.position)
    state.rayDirection.copy(pointerDir).applyQuaternion(rot)
    forward.copy(pointerDir)
    state.aim=Math.atan2(forward.x,-forward.z)-state.turn
    state.aim=Math.atan2(Math.sin(state.aim),Math.cos(state.aim))
    state.elevation=forward.y
    state.action=free&&!flyingHands&&(left||inspect||direct)
    state.pressed=!right&&!rightFist&&!trigger&&free&&!onSeal&&!flyingHands&&(primaryEdge||direct)
    if(hands.held)handDrive.reset()
    if(free&&hand){
      flyingUntil=now+320
      state.rayDirection.copy(hand.direction).applyQuaternion(rot)
    }
    state.grip=free&&(grip||!!hand?.boost)
    state.stickFlight=free&&!!pointer&&!trigger
    state.steer=free&&!trigger?sx:0
    state.thrust=free?(trigger||hand?1:sy):0
    const c=Math.cos(state.aim),s=Math.sin(state.aim)
    state.x=state.steer*c+state.thrust*s
    state.y=state.thrust*c-state.steer*s
    state.drive=state.steer || (state.thrust ? Math.sign(state.aim)*Math.min(1,Math.max(0,Math.abs(state.aim)-.09)*1.6) : 0)
    xrTarget=renderer.getRenderTarget()
    renderer.xr.enabled=false
    opts.input?.(state)
    return true
  }
  function draw() {
    if(!state.active)return
    rig.updateMatrixWorld(true)
    if(renderer.getRenderTarget()!==xrTarget)renderer.setRenderTarget(xrTarget)
    renderer.xr.enabled=true
    renderer.autoClear=true
    if (!renderer.reversedDepthBuffer || !renderer.backend?.isWebGLBackend) {
      renderer.render(scene,eye)
      return
    }
    // WebXR supplies forward-Z projections. The WebGL fallback on the island,
    // river and valley uses EXT_clip_control with reversed, zero-to-one depth.
    // First let Three compute the stereo culling frustum from the original pair.
    const xr=renderer.xr, auto=xr.cameraAutoUpdate
    xr.updateCamera(eye)
    for(const camera of xr.getCamera().cameras) {
      const {near,far,projectionMatrix:projection}=camera
      projection.elements[10]=near/(far-near)
      projection.elements[14]=near*far/(far-near)
      camera.projectionMatrixInverse.copy(projection).invert()
    }
    xr.cameraAutoUpdate=false
    try { renderer.render(scene,eye) }
    finally { xr.cameraAutoUpdate=auto }
  }
  return state
}
