// 移植自 starflight/xr/controller.mjs，改动处见 README「参考」。
// WebXR exposes poses and buttons, but no universal "held" flag.
// A paired controller on a desk must not block gaze or palm dwell.
export function isController(s) {
  return s.targetRayMode==='tracked-pointer' && !s.hand && (s.gamepad || s.gripSpace)
    && !s.profiles?.some(p=>p.includes('hand-select') || p.includes('hand-track'))
}

export function controllerMode() {
  const tracks=new Map()
  let owner=null
  function reset(){tracks.clear();owner=null}
  function sample(now,frame,ref,sources,select=null,viewer=null) {
    const active=[]
    for(const s of tracks.keys())if(!sources.includes(s))tracks.delete(s)
    for(const s of sources){
      if(!isController(s))continue
      const ray=frame.getPose(s.targetRaySpace,ref)?.transform
      if(!ray){tracks.delete(s);continue}
      const grip=(s.gripSpace&&frame.getPose(s.gripSpace,ref)?.transform)||ray
      const {position:p,orientation:q}=grip
      let t=tracks.get(s)
      if(!t){
        t={p,q,last:-Infinity}
        tracks.set(s,t)
      }
      const d=Math.hypot(p.x-t.p.x,p.y-t.p.y,p.z-t.p.z)
      const angle=Math.abs(q.x*t.q.x+q.y*t.q.y+q.z*t.q.z+q.w*t.q.w)
      // A steady hand aiming a controller is not a switch to gaze.
      const raised=viewer&&p.y>viewer.y-.49&&Math.hypot(p.x-viewer.x,p.z-viewer.z)>.12
      const held=now-t.last<2800||(s===owner&&raised)
      const moved=held ? d>.008||angle<.9998 : d>.035||angle<.996
      const buttons=s.gamepad?.buttons||[],axes=s.gamepad?.axes||[]
      const pressed=s===select||buttons.some(b=>b.pressed||b.value>.15)
      const engaged=pressed||buttons.some(b=>b.touched)||axes.some(a=>Math.abs(a)>.18)
      if(moved||engaged){
        t.last=now
        t.p=p;t.q=q
      }
      if(held||moved||engaged){
        const priority=buttons[0]?.pressed||s===select?5:buttons[5]?.pressed?4:s===owner?3:pressed?2:1
        active.push({s,ray,buttons,axes,priority})
      }
    }
    // Keep one stable pointer. The other hand can still operate a stick.
    let best=null
    for(const c of active){
      if(!best||c.priority>best.priority||(c.priority===best.priority&&c.s===owner))best=c
    }
    const changed=owner!==(best?.s??null)
    owner=best?.s??null
    return {pointer:best,active,changed}
  }
  return {sample,reset}
}
