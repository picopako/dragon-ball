// 移植自 starflight/xr/gloves.mjs，改动处见 README「参考」。
// One instanced draw per hand. XR joints and controller grips are already in rig space.
import * as T from 'three'
const digits=['thumb','index-finger','middle-finger','ring-finger','pinky-finger'].map((finger,i)=>
  (i?['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip']:
    ['metacarpal','phalanx-proximal','phalanx-distal','tip']).map(j=>finger+'-'+j))
export function createGloves(){
  const group=new T.Group()
  const geometry=new T.SphereGeometry(1,10,8)
  const material=new T.MeshLambertMaterial()
  const hands=[0,1].map(()=>{
    const hand=new T.InstancedMesh(geometry,material,32)
    hand.frustumCulled=false
    hand.userData.wrist=new T.Vector3()
    hand.userData.toward=new T.Vector3()
    hand.instanceMatrix.setUsage(T.DynamicDrawUsage)
    group.add(hand)
    return hand
  })
  const color=new T.Color(),pose=new T.Object3D(),up=new T.Vector3(0,1,0)
  const a=new T.Vector3(),b=a.clone(),dir=a.clone(),wrist=a.clone(),toward=a.clone()
  function draw(frame,reference,sources,controllers,viewer){
    for(const hand of hands)hand.visible=false
    for(const input of controllers||sources){
      const src=controllers?input.s:input
      if(!controllers&&!src.hand)continue
      const hand=hands[src.handedness==='left'?0:1]
      let count=0
      function put(c,x,y,z){
        pose.scale.set(x,y,z);pose.updateMatrix()
        hand.setMatrixAt(count,pose.matrix)
        hand.setColorAt(count++,color.setHex(c))
      }
      if(src.hand){
        const joint=name=>{
          const space=src.hand.get(name)
          return space&&frame.getJointPose(space,reference)?.transform.position
        }
        const root=joint('wrist'),middle=joint('middle-finger-phalanx-proximal')
        if(!root||!middle)continue
        wrist.copy(root);toward.subVectors(middle,wrist).normalize()
        for(const finger of digits){
          a.copy(wrist)
          for(let i=0;i<finger.length;i++){
            const next=joint(finger[i])
            if(!next)break
            b.copy(next)
            const radius=i<2?.019:.0115
            pose.position.lerpVectors(a,b,.5)
            pose.quaternion.setFromUnitVectors(up,dir.subVectors(b,a).normalize())
            put(i===finger.length-1?0x617086:0xe3e9ef,radius,a.distanceTo(b)*.5+.009,radius)
            a.copy(b)
          }
        }
      }else{
        const grip=src.gripSpace&&frame.getPose(src.gripSpace,reference)?.transform
        if(!grip)continue
        pose.position.copy(grip.position)
        pose.quaternion.copy(grip.orientation)
        put(0xdce5ec,.05,.065,.052)
        toward.set(0,.6,-.8).applyQuaternion(pose.quaternion)
        wrist.copy(pose.position).addScaledVector(toward,-.066)
        const side=src.handedness==='left'?-1:1
        for(let i=0;i<4;i++){
          pose.position.set(.009*side,.045-i*.027,-.039+.004*i).applyQuaternion(pose.quaternion).add(grip.position)
          put(0xe6eef5,.041,.014,.025)
        }
        pose.position.set(-.036*side,.034,-.011).applyQuaternion(pose.quaternion).add(grip.position)
        put(0xc6d1dd,.023,.032,.044)
      }
      if(viewer&&wrist.distanceToSquared(viewer)<.20**2)continue
      pose.quaternion.setFromUnitVectors(up,toward)
      pose.position.copy(wrist).addScaledVector(toward,.019)
      put(0xe8edf4,.047,.048,.047)
      pose.position.copy(wrist)
      put(0x64768c,.052,.021,.052)
      hand.userData.wrist.copy(wrist)
      hand.userData.toward.copy(toward)
      hand.count=count;hand.visible=true
      hand.instanceMatrix.needsUpdate=hand.instanceColor.needsUpdate=true
    }
  }
  return {group,draw}
}
