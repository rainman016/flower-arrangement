import {useEffect,useMemo} from 'react'
import {useFrame,useThree} from '@react-three/fiber'
import {
  Camera, DirectionalLight, DoubleSide, Group, HalfFloatType, Light, LinearMipmapLinearFilter, Matrix4, Mesh, MeshDepthMaterial, Object3D, OrthographicCamera,
  PlaneGeometry, RGBFormat, Scene, ShaderMaterial, UnsignedByteType, UnsignedInt101111Type, Vector2, WebGLRenderer, WebGLRenderTarget,
} from 'three'
import {useCoreStore} from '../../state/core-store'
import type {CoreWorld} from './CoreCanvas'
import {creekDepthPass} from '../CreekDepthPass'
import {qualityChoice,startingPixelRatio} from '../render-quality'

const focusLayer=11
const gardenQuietMs=180
const deskGestures=new Set(['carry','prop','move','pose','rotate'])

// The table exposure is cached in linear light. Cutting and falling leaves stay live.
function createFocusView(gl:WebGLRenderer,invalidate:()=>void){
  const target=new WebGLRenderTarget(1,1,{type:gl.extensions.has('EXT_color_buffer_float')?HalfFloatType:UnsignedByteType})
  target.texture.generateMipmaps=true;target.texture.minFilter=LinearMipmapLinearFilter
  // Outdoors is behind the entire desk. Reuse just that colour pass during an insertion
  // gesture; the desk, glass, vase and every stem still share the live depth buffer.
  let garden=new WebGLRenderTarget(1,1,{type:UnsignedInt101111Type,format:RGBFormat,samples:2}),nextGarden=garden.clone()
  let gardenPart=0,gardenTime=0,gardenPartStarted=-Infinity,fastDeskFrames=0
  let sampledMovingGarden=false,pauseMovingGarden=false
  const gardenCamera=new Matrix4(),gardenProjection=new Matrix4()
  let gardenWidth=0,gardenHeight=0,gardenReady=false,lastDeskChange=-Infinity
  let gardenWake:ReturnType<typeof setTimeout>|undefined
  let bench:Object3D|undefined,nature:Object3D|undefined,lastGarden=-Infinity
  let creekDepth:ReturnType<typeof creekDepthPass>|undefined
  let creekWater:Mesh|undefined
  const gardenStats={renders:0,reused:0,viewUpdates:0,batches:0,deferred:0}
  const deskDepth=new Scene(),deskDepthMaterial=new MeshDepthMaterial({colorWrite:false,side:DoubleSide}),deskDepthMeshes=new Map<Mesh,Mesh>()
  // Leave the visible antialiased silhouette uncovered. Resolving a partially
  // covered depth edge twice would otherwise darken a thin outer border.
  deskDepth.scale.set(.994,1,.994)
  function syncDeskDepth(scene:Scene){
    for(const proxy of deskDepthMeshes.values())proxy.visible=false
    scene.getObjectByName('wood_table_root')?.traverseVisible(source=>{
      if(!(source instanceof Mesh))return
      let proxy=deskDepthMeshes.get(source)
      if(!proxy){proxy=new Mesh(source.geometry,deskDepthMaterial);proxy.matrixAutoUpdate=false;deskDepth.add(proxy);deskDepthMeshes.set(source,proxy)}
      source.updateWorldMatrix(true,false);proxy.geometry=source.geometry;proxy.matrix.copy(source.matrixWorld);proxy.matrixWorldNeedsUpdate=true;proxy.visible=true
    })
  }
  const quad=new Scene(),camera2d=new OrthographicCamera(-1,1,1,-1,0,1)
  const material=new ShaderMaterial({
    depthWrite:false,depthTest:false,
    uniforms:{photo:{value:target.texture},stepUV:{value:new Vector2()}},
    vertexShader:'varying vec2 coord;void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`varying vec2 coord;uniform sampler2D photo;uniform vec2 stepUV;
      void main(){
        float blur=mix(.35,1.,smoothstep(.23,.60,coord.y));
        vec3 color=vec3(0.);float total=0.;
        for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
          vec2 p=vec2(float(x),float(y));float w=exp(-.44*dot(p,p));
          color+=w*texture2D(photo,coord+stepUV*p*blur,3.0*blur).rgb;total+=w;
        }
        color/=total;
        color=mix(vec3(dot(color,vec3(.2126,.7152,.0722))),color,.88);
        gl_FragColor=vec4(color*.91,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`})
  const plane=new PlaneGeometry(2,2);quad.add(new Mesh(plane,material))
  // The glass samples opaque objects in its own transmission pass. Include the
  // blurred desk in that pass as well as the final image.
  const pourBackdrop=new Mesh(plane,material)
  pourBackdrop.frustumCulled=false;pourBackdrop.layers.set(focusLayer);pourBackdrop.renderOrder=-100000
  const savedLayers=new Map<Object3D,number>(),cameraMatrix=new Matrix4()
  let key='',subjectKey='',lastShot=-Infinity,active=false
  function enable(object:Object3D){
    if(!savedLayers.has(object))savedLayers.set(object,object.layers.mask)
    object.layers.enable(focusLayer)
  }
  function restore(){
    for(const [object,mask] of savedLayers)object.layers.mask=mask
    savedLayers.clear();key='';subjectKey='';active=false
  }
  function wakeGarden(delay:number){
    if(gardenWake!==undefined)return
    gardenWake=setTimeout(()=>{gardenWake=undefined;invalidate()},Math.max(1,delay))
  }
  function outdoorShadowPending(sun:DirectionalLight|undefined){
    return gl.shadowMap.enabled&&(gl.shadowMap.autoUpdate||gl.shadowMap.needsUpdate)&&
      (sun?.shadow.autoUpdate||sun?.shadow.needsUpdate)
  }
  function advanceGarden(scene:Scene,camera:Camera,width:number,height:number,now:number){
    const part=gardenPart===0?1:2
    const previous=gl.getRenderTarget(),background=scene.background,clear=gl.autoClear,linear=scene.userData.frameLinearTarget,slice=scene.userData.frameEnvironmentSlice
    const autoUpdate=gl.shadowMap.autoUpdate,needsUpdate=gl.shadowMap.needsUpdate,showWater=creekWater?.visible
    const clock=(nature?.userData.natureClock??scene.getObjectByName('nature_environment')?.userData.natureClock) as {value:number}|undefined
    const liveTime=clock?.value
    try{
      if(part===1){nextGarden.setSize(width,height);gardenTime=liveTime??0;gardenPartStarted=now}
      if(clock)clock.value=gardenTime
      gl.setRenderTarget(nextGarden);scene.userData.frameLinearTarget=nextGarden
      gl.shadowMap.autoUpdate=false;gl.shadowMap.needsUpdate=false
      if(part===1){
        scene.userData.frameEnvironmentSlice=undefined
        syncDeskDepth(scene);gl.autoClear=true;gl.render(deskDepth,camera);gl.autoClear=false
        if(creekDepth){creekDepth.sync();gl.render(creekDepth.scene,camera)}
        if(creekWater)creekWater.visible=false
      }else {scene.background=null;gl.autoClear=false}
      scene.userData.frameEnvironmentSlice=part
      gl.render(scene,camera)
    }finally{
      if(creekWater)creekWater.visible=showWater!
      if(clock&&liveTime!==undefined)clock.value=liveTime
      scene.background=background;scene.userData.frameEnvironmentSlice=slice;scene.userData.frameLinearTarget=linear
      gl.setRenderTarget(previous);gl.shadowMap.autoUpdate=autoUpdate;gl.shadowMap.needsUpdate=needsUpdate;gl.autoClear=clear
    }
    gardenStats.batches++
    gardenPart=part===1?1:0
    if(part===2){
      if(!gardenReady)gardenStats.viewUpdates++
      const complete=nextGarden;nextGarden=garden;garden=complete
      gardenReady=true;lastGarden=now;gardenStats.renders++
    }
  }
  function drawCachedDesk(scene:Scene,camera:Camera,forest:Object3D,sun:DirectionalLight|undefined,postponeSun:boolean,deskRatio:number){
    const background=scene.background,cached=scene.userData.frameNatureCached,visible=forest.visible,showWater=creekWater?.visible
    const previousRatio=scene.userData.frameDeskPixelRatio,baseRatio=scene.userData.framePixelRatio??gl.getPixelRatio()
    const shadow=sun?.shadow,autoUpdate=shadow?.autoUpdate,needsUpdate=shadow?.needsUpdate
    try{
      if(shadow&&postponeSun){shadow.autoUpdate=false;shadow.needsUpdate=false}
      // Workbench lamps still update. Only an outdoor shadow refresh needs the forest tree.
      if(sun&&!outdoorShadowPending(sun))forest.visible=false
      scene.background=garden.texture;scene.userData.frameNatureCached=true
      if(qualityChoice!=='low'&&!scene.userData.restingResolution?.active&&baseRatio<deskRatio){
        scene.userData.frameDeskPixelRatio=deskRatio
      }
      if(creekWater)creekWater.visible=false
      gl.render(scene,camera)
    }finally{
      if(shadow&&postponeSun){shadow.autoUpdate=autoUpdate!;shadow.needsUpdate=needsUpdate!}
      forest.visible=visible;scene.background=background;scene.userData.frameNatureCached=cached
      if(previousRatio===undefined)delete scene.userData.frameDeskPixelRatio
      else scene.userData.frameDeskPixelRatio=previousRatio
      if(creekWater)creekWater.visible=showWater!
    }
  }
  function draw(scene:Scene,camera:Camera,world:CoreWorld,width:number,height:number,delta:number){
    const state=useCoreStore.getState(),id=state.heldId,stage=state.ritual?.stage
    const pour=stage==='prepare'&&state.pourPhase!=='carry'
    const subject=(state.vaseFocus||pour)?world.vase:id?world.flowers.get(id):undefined
    const deskStage=stage==='prepare'||stage==='trim'&&state.trimMoving||stage==='arrange'&&state.ritual?.arranging
    if(scene.userData.frameTransmission&&scene.userData.runtimeTimings?.ready&&!state.vaseFocus&&!pour&&deskStage){
      const now=performance.now(),calibration=scene.userData.runtimeCalibration
      const deskRatio=startingPixelRatio(width,height,window.devicePixelRatio)
      const ratio=Math.min(deskRatio,calibration?.chosenDpr??1)
      const w=Math.max(1,Math.floor(width*ratio)),h=Math.max(1,Math.floor(height*ratio))
      const nextBench=bench?.parent?bench:scene.getObjectByName('workbench_and_tools')
      const nextNature=nature?.parent?nature:(scene.getObjectByName('three_dimensional_nature')??scene.getObjectByName('nature_environment'))
      camera.updateWorldMatrix(true,false)
      const sceneChanged=nextNature!==nature||nextBench!==bench
      if(sceneChanged){
        bench=nextBench;nature=nextNature
        const water=nature?.getObjectByName('creek_surface')
        creekDepth?.dispose();creekWater=water instanceof Mesh?water:undefined;creekDepth=creekWater&&creekDepthPass(creekWater)
      }
      if(sceneChanged||gardenWidth!==w||gardenHeight!==h||!gardenCamera.equals(camera.matrixWorld)||!gardenProjection.equals(camera.projectionMatrix)){
        gardenPart=0;gardenReady=false;lastDeskChange=now
        fastDeskFrames=0;sampledMovingGarden=false;pauseMovingGarden=false
        gardenWidth=w;gardenHeight=h;gardenCamera.copy(camera.matrixWorld);gardenProjection.copy(camera.projectionMatrix)
      }
      const busy=world.active||world.stroke||world.pouring||scene.userData.orbitDragging
      if(busy)lastDeskChange=now
      const gesture=world.active&&deskGestures.has(world.active.kind)?world.active:null
      if(bench&&nature){
        const sun=scene.children.find((object):object is DirectionalLight=>object instanceof DirectionalLight&&object.castShadow)
        const gardenInterval=creekWater?330:230
        scene.userData.deskEnvironmentCache=gardenStats
        if(gesture){
          if(active)restore()
          if(!gardenReady){
            // An input at a new eye uses one ordinary render. Fill the cache when the hand is idle.
            gardenPart=0;gl.render(scene,camera);return
          }
          const still=scene.userData.restingResolution?.active===true
          if(still)pauseMovingGarden=false
          else if(sampledMovingGarden&&delta>.025)pauseMovingGarden=true
          sampledMovingGarden=false
          fastDeskFrames=!still&&delta>0&&delta<=.019?Math.min(4,fastDeskFrames+1):0
          if(pauseMovingGarden)gardenPart=0
          if(gardenPart&&now-gardenPartStarted>420)gardenPart=0
          const due=gardenPart!==0||now-lastGarden>=gardenInterval
          const refresh=due&&(still||!pauseMovingGarden&&fastDeskFrames>=4)
          if(refresh&&still)advanceGarden(scene,camera,w,h,now)
          else if(due&&!refresh)gardenStats.deferred++
          gardenStats.reused++
          drawCachedDesk(scene,camera,nature,sun,true,deskRatio)
          // Submit the moving hand before spending spare time on a background slice.
          if(refresh&&!still){fastDeskFrames=0;sampledMovingGarden=true;advanceGarden(scene,camera,w,h,now)}
          return
        }
        fastDeskFrames=0;sampledMovingGarden=false;pauseMovingGarden=false
        if(gardenReady&&!busy&&!subject){
          if(active)restore()
          const refresh=!sun?.shadow.needsUpdate&&(gardenPart!==0||now-lastGarden>=gardenInterval)
          if(refresh)advanceGarden(scene,camera,w,h,now)
          drawCachedDesk(scene,camera,nature,sun,refresh,deskRatio)
          return
        }
        if(gardenReady||busy||document.hidden)gardenPart=0
        else{
          const quietFor=now-lastDeskChange
          if(quietFor<gardenQuietMs)wakeGarden(gardenQuietMs-quietFor)
          else if(outdoorShadowPending(sun))wakeGarden(32)
          else{
            advanceGarden(scene,camera,w,h,now)
            if(gardenPart)wakeGarden(1)
          }
        }
      }
    }else {gardenPart=0;fastDeskFrames=0;sampledMovingGarden=false;pauseMovingGarden=false;lastDeskChange=performance.now()}
    if(!subject||(!state.vaseFocus&&!pour&&stage!=='trim'&&stage!=='observe')){
      if(active)restore()
      gl.render(scene,camera);return
    }
    active=true
    const movingPieces=[...world.pieces].filter(([pieceId,obj])=>!obj.userData.settled||world.active?.id===pieceId)
    const movingKey=movingPieces.map(([pieceId])=>pieceId).join(',')
    const foreground=[subject,world.marker,world.ghost,...movingPieces.map(([,obj])=>obj)]
    const bottleFlowers=state.vaseFocus?state.history.present.flowers.filter(f=>f.location==='vase').flatMap(f=>world.flowers.get(f.id)??[]):[]
    foreground.push(...bottleFlowers)
    if(pour)foreground.push(world.cup,world.stream)
    if(state.scissors&&world.scissors)foreground.push(world.scissors)
    const visible=foreground.filter((o):o is Group|Mesh=>!!o)
    const version=[pour,state.vaseFocus,...bottleFlowers.map(o=>o.children[0]?.uuid),state.ritual?.sceneId,id,state.serial,state.scissors,subject.children[0]?.uuid,
      world.pieces.size,movingKey,world.ghost?.children[0]?.uuid].join('/')
    if(subjectKey!==version){
      for(const [object,mask] of savedLayers)object.layers.mask=mask
      savedLayers.clear()
      scene.traverse(o=>{if(o instanceof Light)enable(o)})
      visible.forEach(o=>o.traverse(enable));subjectKey=version
    }
    const size=Math.min(.45,560/Math.max(width,height))
    const w=Math.max(1,Math.round(width*size)),h=Math.max(1,Math.round(height*size))
    const shotKey=[pour,state.vaseFocus,state.vaseFocus?Math.round((world.vaseViewAngle??0)*9):0,id,state.serial,state.scissors,movingKey,state.ritual?.sceneId,w,h,camera.projectionMatrix.elements[5]].join('/')
    const now=performance.now(),previousTarget=gl.getRenderTarget()
    if(key!==shotKey||!camera.matrixWorld.equals(cameraMatrix)&&now-lastShot>75){
      const hidden=new Set<Object3D>(visible)
      if(world.vase)hidden.add(world.vase)
      if(world.cup&&!state.vaseFocus)hidden.add(world.cup)
      for(const f of state.history.present.flowers)if(f.location==='vase'){
        const root=world.flowers.get(f.id);if(root)hidden.add(root)
      }
      const shown=[...hidden].filter(o=>o.visible)
      try{
        shown.forEach(o=>o.visible=false)
        target.setSize(w,h);gl.setRenderTarget(target);gl.render(scene,camera)
      }finally{
        gl.setRenderTarget(previousTarget);shown.forEach(o=>o.visible=true)
      }
      const radius=Math.max(4,Math.min(9,height*.010))
      material.uniforms.stepUV.value.set(radius/width,radius/height)
      cameraMatrix.copy(camera.matrixWorld);key=shotKey;lastShot=now
    }
    const mask=camera.layers.mask,background=scene.background,clear=gl.autoClear
    try{
      if(pour)scene.add(pourBackdrop)
      else {gl.render(quad,camera2d);gl.clearDepth();gl.autoClear=false}
      camera.layers.set(focusLayer);scene.background=null
      gl.render(scene,camera)
    }finally{
      if(pour)pourBackdrop.removeFromParent()
      camera.layers.mask=mask;scene.background=background;gl.autoClear=clear
    }
  }
  return {draw,dispose(){if(gardenWake!==undefined)clearTimeout(gardenWake);restore();deskDepthMaterial.dispose();deskDepthMeshes.clear();creekDepth?.dispose();target.dispose();garden.dispose();nextGarden.dispose();plane.dispose();material.dispose()}}
}
export function FlowerFocus({world}:{world:CoreWorld}){
  const {gl,invalidate}=useThree(),view=useMemo(()=>createFocusView(gl,invalidate),[gl,invalidate])
  useEffect(()=>()=>view.dispose(),[view])
  useFrame(({scene,camera,size},delta)=>view.draw(scene,camera,world,size.width,size.height,delta),1)
  return null
}
