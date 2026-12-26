// 移植自 starflight/xr/palm-menu.mjs，改动处见 README「参考」。
// WebXR reference-space palm geometry; no eye data and no identity/pose logging.
export const PALM_HOLD_MS=1000
const UP=.46, MOVE=.15, GRACE=200
const JOINTS=['wrist','middle-finger-phalanx-proximal','index-finger-phalanx-proximal','pinky-finger-phalanx-proximal','middle-finger-tip','index-finger-tip']
const coords=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z)
export function palmSample(frame,source,ref){
  if(!source.hand||(source.handedness!=='left'&&source.handedness!=='right'))return null
  let joints
  try{joints=JOINTS.map(name=>{
    const space=source.hand.get(name)
    return space?frame.getJointPose?.(space,ref)?.transform.position:null
  })}catch{return null}
  if(!joints.every(coords))return null
  const [w,m,i,p,mt,it]=joints
  const ax=i.x-p.x,ay=i.y-p.y,az=i.z-p.z,bx=m.x-w.x,by=m.y-w.y,bz=m.z-w.z
  const width=Math.hypot(ax,ay,az),length=Math.hypot(bx,by,bz)
  if(width<.025||width>.16||length<.025||length>.19)return null
  const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx
  const size=Math.hypot(nx,ny,nz)
  if(size<width*length*.42)return null
  const flip=source.handedness==='left'?-1:1
  const normal={x:nx/size*flip,y:ny/size*flip,z:nz/size*flip}
  const normalY=normal.y
  const extended=(tip,base)=>{
    const x=tip.x-base.x,y=tip.y-base.y,z=tip.z-base.z
    return (x*bx+y*by+z*bz)/length>=length*.26
  }
  return {normal,normalY,openFingers:extended(mt,m)&&extended(it,i),point:{x:(w.x+m.x)/2,y:(w.y+m.y)/2,z:(w.z+m.z)/2}}
}
export function createPalmMenu(){
  let owner=null,origin=null,since=0,latched=null,latchSeen=0,seen=0,progress=0
  const reset=()=>{owner=null;origin=null;latched=null;since=0}
  function sample(now,frame,ref,sources,viewer,open=()=>true){
    // A hand that left view and came back may open the menu again.
    if(latched&&now-latchSeen>400)latched=null
    let hand=null,chosen=null,tracked=false,held=false
    const eye=viewer.position,mat=viewer.matrix
    const fx=-(mat?.[8]??0),fz=-(mat?.[10]??1),flen=Math.hypot(fx,fz)
    for(const source of sources){
      const palm=palmSample(frame,source,ref)
      if(!palm)continue
      tracked=true
      const {point,normal,normalY,openFingers}=palm
      const side=point.x-eye.x,ahead=point.z-eye.z,height=point.y-eye.y
      const dist=Math.hypot(side,height,ahead)||1
      const toEye=(-side*normal.x-height*normal.y-ahead*normal.z)/dist
      // Accept both a flat palm-up pose and a natural tilted palm facing the viewer's eyes.
      const facingUp=normalY>=UP||(normalY>=.28&&toEye>=.55)
      const inFront=flen<.20||((side*fx+ahead*fz)/flen)>.06
      const eligible=open(source)&&openFingers&&facingUp&&height>=-.56&&height<=.35&&inFront&&Math.hypot(side,ahead)<1.15
      if(source.handedness===latched&&!eligible)latched=null
      if(!eligible)continue
      if(source.handedness===latched){held=true;latchSeen=now;continue}
      if(!hand||source===owner){hand=source;chosen=point}
    }
    if(!hand){
      // One lost or wavering sample must not restart the countdown.
      if(owner&&now>=seen&&now-seen<GRACE)return {tracked,held,progress,anchor:origin,side:owner.handedness,open:false}
      owner=null;origin=null;return {tracked,held,progress:0,anchor:null,open:false}
    }
    seen=now
    if(owner!==hand||!origin||now<since||Math.hypot(chosen.x-origin.x,chosen.y-origin.y,chosen.z-origin.z)>MOVE){
      owner=hand;origin=chosen;since=now
    }
    progress=Math.max(0,Math.min(1,(now-since)/PALM_HOLD_MS))
    if(progress===1){
      latched=hand.handedness;latchSeen=now;owner=null;origin=null
      return {tracked,progress,anchor:chosen,side:latched,open:true}
    }
    return {tracked,progress,anchor:chosen,side:hand.handedness,open:false}
  }
  return {reset,sample}
}
