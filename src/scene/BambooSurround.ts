import {Box3,Matrix4,Mesh,Object3D,Vector3} from 'three'
import type {HeightAt} from './terrain-height'
import {bambooOuterGroundHeight} from './BambooDepth'

/** Continue the authored grove around the player with the same rooted prototypes. */
export function bambooSurround(root:Object3D,ground:HeightAt,kit?:Object3D){
  const footprints=new Map<string,{width:number;height:number;base:number}>()
  for(const kind of ['fern','ground_herb_0','ground_herb_1','sedge_0','understory']){
    let source=kind==='fern'?kit?.getObjectByName('forest_fern_0'):undefined
    if(!source)root.traverse(node=>{if(node.userData.gardenPrototype===kind)source=node})
    if(!source)continue
    source.updateWorldMatrix(true,true)
    const box=new Box3(),local=source.userData.gardenPrototype?source.matrixWorld.clone().invert():new Matrix4()
    source.traverse(node=>{if(node instanceof Mesh){node.geometry.computeBoundingBox();box.union(node.geometry.boundingBox!.clone().applyMatrix4(local.clone().multiply(node.matrixWorld)))}})
    if(!box.isEmpty()){const size=box.getSize(new Vector3());footprints.set(kind,{width:Math.max(.01,size.x,size.z),height:Math.max(.01,size.y),base:box.min.y})}
  }
  let seed=81731,planted=0
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  const add=(kind:string,x:number,z:number,width:number,height=width,prefix='bamboo_surround_')=>{
    const plant=new Object3D();plant.name=prefix+planted++
    plant.userData.prototype=kind
    const footprint=footprints.get(kind),sx=footprint?width/footprint.width:width,sy=footprint?height/footprint.height:height
    const outer=Math.hypot(x,z)>28
    const floor=outer?bambooOuterGroundHeight(ground,x,z):ground(x,z)
    plant.position.set(x,floor-(outer?.11:.028)-(footprint?.base??0)*sy,z)
    plant.rotation.set((random()-.5)*.07,random()*Math.PI*2,(random()-.5)*.07)
    plant.scale.set(sx,sy,sx*(.83+random()*.30))
    root.add(plant);plant.updateMatrixWorld(true)
  }
  const herbs=['fern','ground_herb_0','ground_herb_1','sedge_0','understory']
  // A seated eye sees mostly the first few metres when turning sideways.
  // Low fronds soften the clearing edge without putting tall culms by the desk.
  for(const radius of [2.35,3.5]){
    const count=Math.round(Math.PI*2*radius/.85)
    for(let k=0;k<count;k++){
      const angle=(k+.2+random()*.55)/count*Math.PI*2
      if(Math.cos(angle)>.20)continue
      for(let j=0;j<4;j++){
        const a=angle+(random()-.5)*.27,r=radius+(random()-.5)*.65
        const x=Math.sin(a)*r,z=-Math.cos(a)*r,size=.80+random()*.40
        if(Math.hypot(x,z)<1.95)continue
        add(j%2===0?'fern':herbs[1+k%3],x,z,size,.24+random()*.16)
      }
    }
  }
  for(const [band,radius] of [4.7,7.8,11.4,16.2,21.8,27.3].entries()){
    const count=Math.round(Math.PI*2*radius/3.5)
    for(let k=0;k<count;k++){
      const angle=(k+.28+random()*.45)/count*Math.PI*2
      // Leave the agreed front composition intact. Side pockets overlap the
      // existing margins, while the rear is fully planted instead of bare hills.
      if(Math.cos(angle)>.48)continue
      const r=radius+(random()-.5)*1.65,x=Math.sin(angle)*r,z=-Math.cos(angle)*r
      add('grove_'+k%3,x,z,.62+random()*.24,.76+random()*.30)
      const offset=.70+random()*.55
      add('grove_'+(k+1)%3,x+Math.cos(angle)*offset,z+Math.sin(angle)*offset,
        .54+random()*.32,.24+random()*.29)
      const population=band<3?13:6
      for(let j=0;j<population;j++){
        const a=random()*Math.PI*2,d=Math.sqrt(random())*(band<2?1.85:2.50)
        const px=x+Math.cos(a)*d,pz=z+Math.sin(a)*d
        if(Math.hypot(px,pz)<3.3)continue
        const size=.95+random()*.55
        add(herbs[(k+j)%herbs.length],px,pz,size,.29+random()*.27)
      }
    }
  }
  // The rings above leave the authored forecourt intact, but their broad
  // cutoff also leaves a diagonal view straight out of the forest. Connect
  // these shoulders outside the working area and the centre path.
  for(const side of [-1,1]){
    const shoulders=side===1
      ? [[2.65,-1.72],[3.84,-2.65],[3.18,-.32],[4.24,1.31]]
      : [[2.85,-2.10],[3.55,-3.35],[3.45,-.65],[4.32,1.69]]
    for(const [index,[x,z]] of shoulders.entries()){
      add('grove_'+index%3,x*side,z,.68+random()*.18,.83+random()*.28)
      for(let j=0;j<8;j++){
        const angle=j*2.399963+random()*.4,radius=.42+random()*.8
        const px=side*(x+Math.cos(angle)*radius),pz=z+Math.sin(angle)*radius
        if(Math.abs(px)<1.85||Math.hypot(px,pz)>4.19)continue
        add(herbs[(j+index)%herbs.length],px,pz,.64+random()*.5,.20+random()*.24)
      }
    }
    // Fronds follow the inner edge in unequal pockets, leaving gaps of leaf
    // litter between the ferns and the workbench.
    for(const [index,[x,z]] of [[2.18,-.71],[2.08,-1.48],[2.49,-.42],[2.84,.55],[3.24,1.26]].entries()){
      for(let j=0;j<4;j++){
        const angle=j*2.399963+index*.7
        add(j===0?'fern':herbs[(index+j)%herbs.length],side*(x+Math.cos(angle)*.28),
          z+Math.sin(angle)*.38,.69+random()*.41,.18+random()*.20)
      }
    }
    // Higher adult crowns and smaller undergrowth occupy different depths.
    // Irregular angles keep the distant profiles from lining up as a hedge.
    for(const [row,radius] of [7.4,11.6,17.5,23.2,30.9,40.1].entries()){
      const angles=row<3?[.61,.80,1.05,1.44,1.87,2.34,2.80]:[.65,.87,1.12,1.38,1.66,1.93,2.23,2.54,2.87,3.04]
      for(const [index,bearing] of angles.entries()){
        const angle=bearing+(random()-.5)*.17,r=radius+(random()-.5)*2.7
        const x=side*Math.sin(angle)*r,z=-Math.cos(angle)*r
        add('grove_'+(row+index)%3,x,z,.68+random()*.26,.91+random()*.42)
        if(row>2&&index%2===0)continue
        const shift=.7+random()*1.2
        add('grove_'+(row+index+1)%3,x+side*Math.cos(angle)*shift,z+Math.sin(angle)*shift,
          .62+random()*.32,.32+random()*.41)
        if(row>2)continue
        for(let j=0;j<3;j++){
          const heading=random()*Math.PI*2,offset=.45+random()*1.25
          add(herbs[(index+j)%herbs.length],x+Math.cos(heading)*offset,z+Math.sin(heading)*offset,
            .82+random()*.65,.28+random()*.26)
        }
      }
    }
    // Stagger the far ranks between the broader side pockets. These enter the
    // measured distance capture, outside the live-geometry radius.
    for(const [row,radius] of [9.6,14.1,20.6,26.6,35.6,44.2].entries()){
      const stride=row<2?.24:.17
      for(let bearing=.60+random()*.15;bearing<3.02;bearing+=stride){
        const angle=bearing+(random()-.5)*stride*.80,r=radius+(random()-.5)*2.6
        add('grove_'+(row+Math.floor(random()*3))%3,side*Math.sin(angle)*r,-Math.cos(angle)*r,
          .72+random()*.32,.81+random()*.49)
      }
    }
  }
  // Only the table-side strip is thinned. Keep the distinctive left fern clump
  // farther behind the table and preserve the ground cover around the player.
  let shortened=0,omitted=0
  const p=new Vector3()
  root.traverse(node=>{
    if(!/^(fern|understory|ground_herb_\d|sedge_\d)$/.test(node.userData.prototype??''))return
    node.getWorldPosition(p)
    if(node.name.startsWith('bamboo_surround_'))return
    if(p.z< -3.5||p.z>-.9||Math.abs(p.x)<1.15||Math.abs(p.x)>3.4||Math.hypot(p.x,p.z)>3.9)return
    const sample=Math.sin(p.x*24.71+p.z*13.13)*43758.5453
    const fraction=sample-Math.floor(sample),front=p.z> -2.35,fern=node.userData.prototype==='fern'
    if(front&&Math.abs(p.x)<2.1&&fraction<.42){node.userData.bambooOmit=true;omitted++;return}
    const width=fern?.84:front?.67:.81,height=fern?(p.x>0?.70:.82):front?.49:.66
    node.scale.multiply(new Vector3(width,height,width))
    if(front){
      const oldGround=ground(p.x,p.z)
      p.x+=Math.sign(p.x)*.07;p.z-=.13;p.y+=ground(p.x,p.z)-oldGround
      node.position.copy(node.parent!.worldToLocal(p))
    }
    node.updateMatrixWorld(true);shortened++
  })
  root.userData.bambooSurround={planted,shortened,omitted}
  // Ground cover occupies a separate, irregular layer between clusters of
  // young bamboo. Start behind the live foreground and keep the main path open.
  const slopeGround=['fern','understory','ground_herb_0','ground_herb_1']
  for(const side of [-1,1]){
    // The exposed sill turns from the path shoulder onto the side bank.
    // Overlap a few wide fronds and shrubs along the contour.
    const sill=side===1
      ? [[7.7,-4.9],[8.45,-3.5],[9.8,-2.5],[11.4,-1.6],[7.08,-1.4],[8.37,-.8],[9.2,.55]]
      : [[7.4,-5.4],[8.1,-3.7],[9.5,-2.7],[10.5,-.4],[7.6,-1.3],[8.7,.65]]
    for(const [x,z] of sill){
      add('understory',side*x,z,2.2+random()*.62,.88+random()*.24,'bamboo_slope_cover_')
      add('fern',side*(x-.61),z+.37,1.48+random()*.49,.47+random()*.25,'bamboo_slope_cover_')
      add('fern',side*(x+.56),z-.58,1.67+random()*.47,.52+random()*.29,'bamboo_slope_cover_')
    }
    for(const [row,radius] of [7.7,9.8,12.5,15.6,19.5,23].entries()){
      const stride=1.55/radius
      for(let bearing=.55+stride*random();bearing<3.11;bearing+=stride){
        const angle=bearing+(random()-.5)*stride*.78,distance=radius+(random()-.5)*2.2
        const x=side*Math.sin(angle)*distance,z=-Math.cos(angle)*distance
        if(z<0&&Math.abs(x)<4.1)continue
        if(.57+.23*Math.sin(x*.87+z*.63)+.19*Math.cos(z*.64-x*.23)<random())continue
        const kind=slopeGround[Math.floor(random()*slopeGround.length)]
        add(kind,x,z,1.3+random()*.79,.52+random()*.53,'bamboo_slope_cover_')
        if(row<3&&random()<.5){
          add('fern',x+side*.49,z-.46,1.12+random()*.55,.34+random()*.27,'bamboo_slope_cover_')
        }
      }
    }
  }
}

/** Close the middle slope behind the first line of adult bamboo. */
export function bambooSlopeGrove(root:Object3D,ground:HeightAt){
  let seed=28953,planted=0
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  const add=(x:number,z:number,width:number,height:number)=>{
    if(Math.abs(x)<3.7&&z<0)return
    const node=new Object3D()
    node.name='bamboo_slope_'+planted
    node.userData.prototype='grove_'+planted%3
    const radius=Math.hypot(x,z)
    const floor=radius>28?bambooOuterGroundHeight(ground,x,z):ground(x,z)
    node.position.set(x,floor-.085,z)
    node.scale.set(width,height,width*(.87+.28*random()))
    node.rotation.set((random()-.5)*.22,random()*Math.PI*2,(random()-.5)*.2)
    root.add(node);node.updateMatrixWorld(true);planted++
  }
  for(const [slope,radius] of [7.3,9.1,11.3,14.2,17.7,21.4,25.4,31.5,38.5].entries()){
    const lower=slope<7
    const step=(lower?1.35:2.5)/radius
    for(const side of [-1,1]){
      const first=.55+step*random()
      for(let bearing=first;bearing<Math.PI+.04;bearing+=step){
        const angle=bearing+(random()-.5)*step*.82
        const radiusAt=radius+(random()-.5)*(lower?1.45:3.8)
        const x=side*Math.sin(angle)*radiusAt,z=-Math.cos(angle)*radiusAt
        const patch=.5+.5*Math.sin(x*.87+z*.51)*Math.cos(z*.42-x*.38)
        if(random()<.10+.17*(1-patch))continue
        // Young bamboo puts the leaves at eye height; a few tall stems bridge
        // the back of each patch into the adult canopy already on the slope.
        const adult=!lower||random()<.19
        if(adult)add(x,z,.79+random()*.37,1.1+random()*.55)
        else add(x,z,.83+random()*.52,.23+.30*random()+.10*patch)
      }
    }
  }
  root.userData.bambooSlopeGrove={planted}
}

/** A clump can have several culm feet across a slope; anchor height alone is insufficient. */
export function seatBambooGroves(root:Object3D,ground:HeightAt){
  const prototypes=new Map<string,Object3D>(),p=new Vector3(),matrix=new Matrix4(),local=new Matrix4()
  root.traverse(node=>{if(String(node.userData.gardenPrototype??'').startsWith('grove_'))prototypes.set(node.userData.gardenPrototype,node)})
  const anchors:Object3D[]=[]
  root.traverse(node=>{if(String(node.userData.prototype??'').startsWith('grove_'))anchors.push(node)})
  let seated=0
  for(const anchor of anchors){
    anchor.getWorldPosition(p)
    if(Math.hypot(p.x,p.z)>25||(!anchor.name.startsWith('bamboo_surround_')&&p.z<0&&Math.abs(p.x)<4))continue
    const prototype=prototypes.get(anchor.userData.prototype);if(!prototype)continue
    const inverse=prototype.matrixWorld.clone().invert();let gap=-Infinity
    prototype.traverse(mesh=>{
      if(!(mesh instanceof Mesh)||!mesh.name.endsWith('_culm'))return
      const vertices=mesh.geometry.attributes.position
      mesh.geometry.computeBoundingBox();const base=mesh.geometry.boundingBox!.min.y+.07
      local.multiplyMatrices(inverse,mesh.matrixWorld);matrix.multiplyMatrices(anchor.matrixWorld,local)
      for(let i=0;i<vertices.count;i++)if(vertices.getY(i)<=base){
        p.fromBufferAttribute(vertices,i).applyMatrix4(matrix);gap=Math.max(gap,p.y-ground(p.x,p.z))
      }
    })
    if(gap>-.025){anchor.getWorldPosition(p);p.y-=gap+.025;anchor.position.copy(anchor.parent!.worldToLocal(p));anchor.updateMatrixWorld(true);seated++}
  }
  root.userData.bambooSeatedGroves=seated
}

/** Settle the actual scan footprint, including prototype transforms, into soil. */
export function seatBambooRocks(root:Object3D,kit:Object3D,ground:HeightAt,include:(anchor:Object3D)=>boolean=()=>true){
  const point=new Vector3(),world=new Matrix4(),stats:{kind:string;before:number;after:number}[]=[]
  for(const kind of ['rock','ledge']){
    const prototypes:Object3D[]=[]
    kit.traverse(node=>{if(new RegExp('^forest_'+kind+'_\\d+$').test(node.name))prototypes.push(node)})
    if(!prototypes.length)continue
    const anchors:Object3D[]=[]
    root.traverse(node=>{if(node.userData.prototype===kind&&include(node))anchors.push(node)})
    anchors.forEach((anchor,index)=>{
      const gaps:number[]=[]
      prototypes[index%prototypes.length].traverse(mesh=>{
        if(!(mesh instanceof Mesh))return
        world.multiplyMatrices(anchor.matrixWorld,mesh.matrixWorld)
        const positions=mesh.geometry.attributes.position,step=Math.max(1,Math.floor(positions.count/400))
        for(let i=0;i<positions.count;i+=step){
          point.fromBufferAttribute(positions,i).applyMatrix4(world)
          gaps.push(point.y-ground(point.x,point.z))
        }
      })
      if(!gaps.length)return
      gaps.sort((a,b)=>a-b)
      const before=gaps[Math.floor((gaps.length-1)*.12)],shift=Math.min(0,-.018-before)
      if(shift<-.001){
        anchor.getWorldPosition(point);point.y+=shift
        anchor.position.copy(anchor.parent!.worldToLocal(point));anchor.updateMatrixWorld(true)
      }
      stats.push({kind,before,after:before+shift})
    })
  }
  root.userData.bambooStoneContact=stats
}
