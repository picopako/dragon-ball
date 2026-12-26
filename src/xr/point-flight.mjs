// 移植自 starflight/xr/point-flight.mjs，改动处见 README「参考」。
// WebXR joint positions are relative to the tracking origin, in metres.
import * as T from 'three'
export function pointFlight(){
  const axis=new T.Vector3(),direction=new T.Vector3(),steering=new T.Vector3(),palm=new T.Vector3(),segment=new T.Vector3(),origin=new T.Vector3()
  let since=null,boostSince=null,lastRight=-Infinity,lastLeft=-Infinity
  function reset(){since=boostSince=null;lastRight=lastLeft=-Infinity}
  function sample(now,frame,ref,sources,eye,pointing=()=>true,changing=()=>false){
    let right=false,left=false,missingRight=false,missingLeft=false
    for(const s of sources){
      if(!s.hand)continue
      const point=name=>{
        const joint=s.hand.get(name)
        return joint&&frame.getJointPose(joint,ref)?.transform.position
      }
      const w=point('wrist'),base=point('index-finger-phalanx-proximal')
      const hand=base||point('middle-finger-phalanx-proximal')||w
      const boost=s.handedness==='left',held=(boost?boostSince:since)!=null
      if(!hand){
        if(boost)missingLeft=true
        else if(s.handedness==='right')missingRight=true
        continue
      }
      const reach=Math.hypot(hand.x-eye.x,hand.z-eye.z),drop=eye.y-hand.y
      const raised=reach>=.11&&drop<=(reach>.24?.60:.48)+(held?.06:0)
      if(boost){left=raised;continue}
      if(s.handedness!=='right'||!pointing(s))continue
      // A finger that is curling up must brake, not steer into a dive.
      if(changing(s)){missingRight=true;continue}
      const middle=point('index-finger-phalanx-intermediate'),knuckle=base||middle
      const tip=point('index-finger-tip')||point('index-finger-phalanx-distal')
      if(!tip||!knuckle){missingRight=true;continue}
      axis.subVectors(tip,knuckle)
      const length=axis.length()
      if(!(length>(base?.030:.015)&&length<.16))continue
      axis.normalize()
      // Use straightness ratio (chord / polyline) rather than strict per-segment
      // dot products, which break under camera foreshortening when pointing forward.
      if(base&&middle){
        const s1=segment.subVectors(middle,base).length()
        const s2=palm.subVectors(tip,middle).length()
        const ratio=length/Math.max(1e-5,s1+s2)
        if(ratio<(held?.80:.84))continue
      }else if(w&&palm.subVectors(knuckle,w).normalize().dot(axis)<-.18&&Math.abs(axis.y)<.55)continue
      if(!raised){
        // Lifting the arm overhead or dropping it for a dive reduces
        // horizontal reach. A low, relaxed hand must not engage thrust.
        const forwardReach=Math.max(reach,w?Math.hypot(w.x-eye.x,w.z-eye.z):0)
        const overhead=drop<(held?-.05:-.10)&&axis.y>.75
        if(!overhead&&(drop>.95||forwardReach<(held?.08:.11)||axis.y>(held?-.35:-.48)))continue
        if(length<(base?.042:.022))continue
      }
      if(since==null||now-lastRight>180||direction.dot(axis)<-.95)direction.copy(axis)
      else{
        // Steady while aiming, quick to follow a deliberate swing.
        const swing=T.MathUtils.smoothstep(direction.angleTo(axis),.05,.35)
        direction.lerp(axis,1-Math.exp((lastRight-now)/T.MathUtils.lerp(70,18,swing))).normalize()
      }
      origin.copy(knuckle)
      right=true
    }
    // Do not thrust on a missing sample. Keep the dwell clock briefly so a
    // single occluded joint doesn't require the pilot to start over.
    if(!right){
      if(!missingRight||now-lastRight>180)reset()
      return null
    }
    lastRight=now
    since??=now
    if(left){boostSince??=now;lastLeft=now}
    else if(!missingLeft||now-lastLeft>180)boostSince=null
    if(now-since<160)return null
    // A small cone of fingertip noise should still produce a straight
    // climb or dive. Keep the filter history independent of this correction.
    const lateral=T.MathUtils.smoothstep(Math.hypot(direction.x,direction.z),.18,.42)
    steering.set(direction.x*lateral,direction.y,direction.z*lateral).normalize()
    return {direction:steering,origin,boost:left&&boostSince!=null&&now-boostSince>=180}
  }
  return {sample,reset,get pointing(){return since!=null}}
}
