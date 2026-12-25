// 移植自 starflight/xr/hand-pose.mjs，改动处见 README「参考」。
// One exclusive pose per hand, so a gesture can never be read as two commands.
//   fist   drag the view        pinch  select
//   point  fly                  open   palm menu (palm-menu.mjs checks which way it faces)
// Everything is a ratio of the wearer's own hand, so hand size does not matter.
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
const PALM_GRACE=180
export function readHand(frame,src,ref){
  const point=name=>{
    const joint=src.hand.get(name)
    const p=joint&&frame.getJointPose(joint,ref)?.transform.position
    return p&&Number.isFinite(p.x+p.y+p.z)?p:null
  }
  const wrist=point('wrist'),middle=point('middle-finger-phalanx-proximal')||point('index-finger-phalanx-proximal')
  if(!wrist||!middle)return null
  const palm=gap(wrist,middle)
  if(palm<.025||palm>.19)return null
  const centre={x:(wrist.x+middle.x)/2,y:(wrist.y+middle.y)/2,z:(wrist.z+middle.z)/2}
  // 1 is straight and about .5 is folded: the knuckle-to-tip chord against the
  // length along the bones. Null when the headset cannot see the finger.
  function straight(name){
    const tip=point(name+'-finger-tip')||point(name+'-finger-phalanx-distal')
    const base=point(name+'-finger-phalanx-proximal'),mid=point(name+'-finger-phalanx-intermediate')
    if(!tip)return null
    const tucked=gap(tip,centre)<palm*.78
    if(!base&&!mid)return tucked?.5:null
    let along=palm*.9
    const far=point(name+'-finger-phalanx-distal')
    // The knuckle is the first joint to disappear behind a raised hand.
    if(!base){
      const ratio=Math.min(1,gap(mid,tip)/(far&&far!==tip?gap(mid,far)+gap(far,tip):palm*.5))
      return tucked?Math.min(ratio,.6):ratio
    }
    if(mid){
      along=gap(base,mid)+(far&&far!==tip?gap(mid,far)+gap(far,tip):gap(mid,tip))
    }
    const ratio=Math.min(1,gap(base,tip)/Math.max(.01,along))
    return tucked?Math.min(ratio,.6):ratio
  }
  const thumb=point('thumb-tip'),index=point('index-finger-tip')
  return {palm,index:straight('index'),others:['middle','ring','pinky'].map(straight).filter(v=>v!=null),
    pinch:thumb&&index?gap(thumb,index)/palm:Infinity}
}
// `last` widens every threshold for the pose already held.
export function classify(h,last=null){
  const {index,others}=h,mean=others.reduce((a,b)=>a+b,0)/others.length
  const curled=others.filter(v=>v<(last==='fist'?.86:.74)).length
  if(index!=null&&index<(last==='fist'?.84:.72)&&curled>=2)return 'fist'
  if(h.pinch<(last==='pinch'?.46:.28))return 'pinch'
  if(index==null)return null
  // Pointing is the index finger standing out from the rest. Unseen fingers are
  // usually curled behind the hand, so they do not count against it.
  if(index>=(last==='point'?.78:.86)&&(!others.length||index-mean>(last==='point'?.05:.12)))return 'point'
  if(index>=.76&&others.length&&mean>=(last==='open'?.70:.78))return 'open'
  return null
}
export function handPoses(){
  const tracks=new Map()
  // Changes must last a few frames. Pinches stay immediate, because they are clicks.
  const settle=(from,to)=>to==='pinch'||from==='pinch'?0:to==='fist'||to==='point'?65:90
  function sample(now,frame,ref,sources){
    for(const s of tracks.keys())if(!sources.includes(s))tracks.delete(s)
    for(const s of sources){
      if(!s.hand)continue
      let t=tracks.get(s)
      if(!t)tracks.set(s,t={pose:null,next:null,since:now,seen:-Infinity})
      const joints=readHand(frame,s,ref)
      if(!joints){
        if(now-t.seen>PALM_GRACE){t.pose=t.next=null}
        continue
      }
      const first=t.seen===-Infinity
      t.seen=now
      const raw=classify(joints,t.pose)
      if(raw===t.pose){t.next=raw;continue}
      if(raw!==t.next){t.next=raw;t.since=now}
      if(first||now-t.since>=settle(t.pose,raw))t.pose=raw
    }
  }
  // `changing` marks the frames in which a held pose is already breaking up.
  return {sample,of:s=>tracks.get(s)?.pose??null,changing:s=>{const t=tracks.get(s);return !!t&&t.next!==t.pose},reset:()=>tracks.clear()}
}
