import {creekDepthPass} from './CreekDepthPass'
import {displayLightTexture} from './display-light'
import {createContext,useEffect,useLayoutEffect,useMemo,type ReactNode} from 'react'
import {useThree} from '@react-three/fiber'
import {Box2,Matrix3,Matrix4,UnsignedInt101111Type,RGBFormat,LinearMipmapLinearFilter,Mesh,OrthographicCamera,PerspectiveCamera,PlaneGeometry,Scene,ShaderMaterial,Texture,Vector2,Vector3,Vector4,WebGLRenderTarget,type Material,type Object3D,type BufferGeometry} from 'three'
import {lowWoodlandQuality} from './render-quality'

export const FrameTransmission=createContext<{sampler:{value:Texture};size:Vector2;region:Vector4}|null>(null)
const isNatureRoot=(object:Object3D)=>object.name==='three_dimensional_nature'||object.name==='nature_environment'
const isDeskRoot=(object:Object3D)=>object.name==='workbench_and_tools'||object.name==='tool_contact_shadows'

function frameTargets(samples=2){
 const colour=new WebGLRenderTarget(1,1,{type:UnsignedInt101111Type,format:RGBFormat,samples,depthBuffer:true})
 const transmitted=new WebGLRenderTarget(1,1,{type:UnsignedInt101111Type,format:RGBFormat,depthBuffer:false,generateMipmaps:true,minFilter:LinearMipmapLinearFilter})
 return {colour,transmitted,dispose(){colour.dispose();transmitted.dispose()}}
}

/** Reuse the current opaque HDR frame for glass instead of drawing the forest twice. */
export function FrameRendering({children}:{children:ReactNode}){
 const {gl,scene}=useThree()
 useEffect(()=>{
  // Navigation does not unmount React. Release this document's GPU allocations
  // before a replacement Canvas starts; preserve pages retained in the back cache.
  const release=(event:PageTransitionEvent)=>{if(!event.persisted){gl.dispose();gl.forceContextLoss()}}
  window.addEventListener('pagehide',release)
  return()=>window.removeEventListener('pagehide',release)
 },[gl])
 const frame=useMemo(()=>{
  if(!lowWoodlandQuality||new URLSearchParams(location.search).has('native-render')||!gl.extensions.has('EXT_color_buffer_float'))return null
  const live=frameTargets()
  const output=new Scene(),camera=new OrthographicCamera(-1,1,1,-1,0,1),geometry=new PlaneGeometry(2,2)
  const material=new ShaderMaterial({depthTest:false,depthWrite:false,uniforms:{image:{value:live.colour.texture},garden:{value:live.colour.texture},band:{value:1}},
   vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
   fragmentShader:'uniform sampler2D image,garden;uniform float band;varying vec2 vUv;void main(){gl_FragColor=vUv.y>band?texture2D(garden,vUv):texture2D(image,vec2(vUv.x,vUv.y/band));\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}'})
  output.add(new Mesh(geometry,material))
  return {displayLight:displayLightTexture(),live,output,camera,geometry,material,transmission:{sampler:{value:live.transmitted.texture},size:new Vector2(1,1),region:new Vector4(0,0,1,1)}}
 },[gl,scene])
 useLayoutEffect(()=>{
  if(!frame)return
  const render=gl.render,draw=gl.renderBufferDirect,size=new Vector2(),rootScene=scene
  let water:Mesh|undefined,creekDepth:ReturnType<typeof creekDepthPass>|undefined
  let resting:ReturnType<typeof frameTargets>|undefined,desk:ReturnType<typeof frameTargets>|undefined,activeColour=frame.live.colour
  let phase:'idle'|'opaque'|'overlay'='idle',view:Parameters<typeof gl.render>[1]|undefined
  let hasOverlay=false,hasTransmission=false,hasNatureOverlay=false
  let measureGlass=false,glassOutside=false
  const glassBounds=new Box2(),glassRegion=new Box2(),projection=new Matrix4(),point=new Vector3(),pointUV=new Vector2()
  const deskBounds=new Box2(),deskCamera=new PerspectiveCamera(),backgroundMatrix=new Matrix3(),deskProjection=new Matrix4(),deskView=new Matrix4()
  let deskBand=0
  const extendBounds=(bounds:Box2,object:Object3D,geometry:BufferGeometry,matrix:Matrix4)=>{
   if(!geometry.boundingBox)geometry.computeBoundingBox()
   const box=geometry.boundingBox
   if(!box||box.isEmpty())return true
   for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
    point.set(x,y,z).applyMatrix4(object.matrixWorld).applyMatrix4(matrix)
    if(Math.abs(point.z)>=1||!Number.isFinite(point.y)||!Number.isFinite(point.x))return false
    bounds.expandByPoint(pointUV.set(.5+.5*point.x,.5+.5*point.y))
   }
   return true
  }
  const prepareDeskView=(camera:PerspectiveCamera)=>{
   if(!deskProjection.equals(camera.projectionMatrix)||!deskView.equals(camera.matrixWorld)){
    deskBand=0;deskProjection.copy(camera.projectionMatrix);deskView.copy(camera.matrixWorld)
   }
   if(deskBand===1)return
   projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
   deskBounds.makeEmpty()
   let fits=true
   for(const root of scene.children){
    if(!root.visible||!isDeskRoot(root))continue
    root.updateWorldMatrix(true,true)
    root.traverseVisible(object=>{if(fits&&object instanceof Mesh)fits=extendBounds(deskBounds,object,object.geometry,projection)})
   }
   // Quantise the upper boundary and keep it for this view so flower movement doesn't reallocate every frame.
   const coverage=fits&&!deskBounds.isEmpty()?Math.max(.5,Math.min(1,Math.ceil((deskBounds.max.y+.025)*16)/16)):1
   deskBand=Math.max(deskBand,coverage)
   if(deskBand===1)return
   const height=Math.min(size.y,Math.ceil(size.y*deskBand))
   deskCamera.copy(camera,false)
   deskCamera.setViewOffset(size.x,size.y,0,size.y-height,size.x,height)
   deskCamera.matrixWorldAutoUpdate=false
   size.y=height
   return deskCamera
  }
  const workbench=new WeakMap<Object3D,boolean>()
  const outdoors=new WeakMap<Object3D,boolean>()
  const onWorkbench=(object:Object3D)=>{
   const cached=workbench.get(object);if(cached!==undefined)return cached
   let found=false;for(let parent:Object3D|null=object;parent;parent=parent.parent)if(isDeskRoot(parent)){found=true;break}
   workbench.set(object,found);return found
  }
  const inNature=(object:Object3D)=>{
   const cached=outdoors.get(object);if(cached!==undefined)return cached
   let found=false;for(let parent:Object3D|null=object;parent;parent=parent.parent)if(isNatureRoot(parent)){found=true;break}
   outdoors.set(object,found);return found
  }
  const findWater=()=>{
   if(water?.parent)return
   creekDepth?.dispose();creekDepth=undefined;water=undefined
   const found=scene.getObjectByName('creek_surface')
   if(found instanceof Mesh){water=found;creekDepth=creekDepthPass(water)}
  }
  // Opaque desk surfaces cover much of the forest in the seated view. Write
  // their depth first, retaining explicit draw order and transparent sorting.
  gl.setOpaqueSort((a,b)=>Number(b.object===creekDepth?.proxy)-Number(a.object===creekDepth?.proxy)||a.groupOrder-b.groupOrder||a.renderOrder-b.renderOrder||Number(onWorkbench(b.object))-Number(onWorkbench(a.object))||a.material.id-b.material.id||a.z-b.z||a.id-b.id)
  scene.userData.frameTransmission=true
  const displays=new Map<Material,{before:Material['onBeforeCompile'];key:Material['customProgramCacheKey'];linear:{value:number};exposure:{value:number}}>()
  const prepareDisplay=(material:Material)=>{
    if(!material.colorWrite||displays.has(material)||material.toneMapped&&(!(material instanceof ShaderMaterial)||material.fragmentShader.includes('<tonemapping_fragment>')))return
   const before=material.onBeforeCompile,key=material.customProgramCacheKey,baseKey=key.call(material),linear={value:0},exposure={value:1}
   displays.set(material,{before,key,linear,exposure});material.customProgramCacheKey=()=>baseKey+'-frame-display-v1'
   material.onBeforeCompile=(shader,renderer)=>{
    before.call(material,shader,renderer)
    shader.uniforms.flowerInverseDisplay={value:frame.displayLight};shader.uniforms.flowerLinearDisplay=linear;shader.uniforms.flowerDisplayExposure=exposure
    shader.fragmentShader='uniform highp sampler3D flowerInverseDisplay;uniform float flowerLinearDisplay,flowerDisplayExposure;\n'+shader.fragmentShader.replace('#include <colorspace_fragment>',`
     if(flowerLinearDisplay>.5){vec3 lookup=sqrt(clamp(gl_FragColor.rgb,0.,1.))*(32./33.)+(.5/33.);gl_FragColor.rgb=texture(flowerInverseDisplay,lookup).rgb/max(.0001,flowerDisplayExposure);}
     #include <colorspace_fragment>
    `)
   };material.needsUpdate=true
  }
  scene.traverse(o=>{if(o instanceof Mesh)for(const m of Array.isArray(o.material)?o.material:[o.material])prepareDisplay(m)})
  const sizeTransmission=(transmitted:WebGLRenderTarget,width:number,height:number)=>{
   if(transmitted.width!==width||transmitted.height!==height){
    transmitted.setSize(width,height);gl.initRenderTarget(transmitted)
   }
  }
  scene.userData.warmFrame=(camera:Parameters<typeof gl.render>[1])=>{
   const previous=gl.getRenderTarget(),pending:Promise<unknown>[]=[]
   try{
    findWater()
    gl.getDrawingBufferSize(size);frame.live.colour.setSize(size.x,size.y);sizeTransmission(frame.live.transmitted,size.x,size.y);frame.transmission.size.copy(size)
    gl.initRenderTarget(frame.live.colour);water?.userData.warmOptics?.(gl)
    gl.setRenderTarget(frame.live.colour)
    if(creekDepth&&creekDepth.proxy.parent===creekDepth.scene)pending.push(gl.compileAsync(creekDepth.scene,camera))
    gl.setRenderTarget(null);pending.push(gl.compileAsync(frame.output,frame.camera))
   }finally{gl.setRenderTarget(previous)}
   return Promise.all(pending)
  }
  gl.renderBufferDirect=function(camera,scene,geometry,material,object,group){
   if(object===creekDepth?.proxy&&(phase!=='opaque'||camera!==view||gl.getRenderTarget()!==activeColour))return
   // Keep the workbench present for real shadow maps, but omit its colour from
   // the cached outdoor pass. It is drawn live in front of that pass every frame.
   if(rootScene.userData.frameLinearTarget&&gl.getRenderTarget()===rootScene.userData.frameLinearTarget){
    if(onWorkbench(object))return
    const slice=rootScene.userData.frameEnvironmentSlice,foliage=material.alphaTest>0||material.alphaToCoverage||material.transparent
    if(slice===1&&foliage||slice===2&&!foliage)return
   }
   if(phase!=='idle'&&camera===view&&gl.getRenderTarget()===activeColour){
    if(rootScene.userData.frameNatureCached&&inNature(object))return
    const transmission=material.userData.frameTransmission===true
    const contactShadow=object.parent?.name==='tool_contact_shadows'
    const overlay=object!==water&&(transmission||material.transparent&&!contactShadow)
    if(phase==='opaque'&&overlay){
     hasOverlay=true
     hasTransmission||=transmission
     hasNatureOverlay||=inNature(object)
     if(measureGlass&&transmission&&!glassOutside)glassOutside=!extendBounds(glassBounds,object,geometry,projection)
     return
    }
    if(phase==='overlay'&&!overlay)return
   }
   const linear=gl.getRenderTarget()===activeColour||Boolean(rootScene.userData.frameLinearTarget&&gl.getRenderTarget()===rootScene.userData.frameLinearTarget)
   if(linear)prepareDisplay(material)
   const display=displays.get(material)
   if(display){display.linear.value=linear?1:0;display.exposure.value=gl.toneMappingExposure;if(material instanceof ShaderMaterial)material.uniformsNeedUpdate=true}
   return draw.call(this,camera,scene,geometry,material,object,group)
  }
  gl.render=function(object,camera){
   if(object!==scene||gl.getRenderTarget()||!gl.autoClear||phase!=='idle')return render.call(this,object,camera)
   const deskRatio: number|undefined=scene.userData.frameDeskPixelRatio
   const wanted: number|undefined=scene.userData.runtimeTimings?.ready?deskRatio??scene.userData.framePixelRatio:undefined
   const buffers=deskRatio!==undefined?(desk??=frameTargets(0)):wanted!==undefined&&scene.userData.restingResolution?.active?(resting??=frameTargets()):frame.live
   if(wanted===undefined)gl.getDrawingBufferSize(size)
   else {gl.getSize(size).multiplyScalar(wanted).floor();size.set(Math.max(1,size.x),Math.max(1,size.y))}
   const outdoor=scene.background
   const height=size.y
   const reducedView=deskRatio!==undefined&&outdoor instanceof Texture&&camera instanceof PerspectiveCamera&&!camera.view?.enabled?prepareDeskView(camera):undefined
   const lens=reducedView??camera
   const plate=reducedView&&outdoor instanceof Texture?outdoor:undefined
   const band=size.y/height
   const {colour,transmitted}=buffers
   colour.setSize(size.x,size.y)
   activeColour=colour
   frame.transmission.size.copy(size);frame.transmission.sampler.value=transmitted.texture
   frame.transmission.region.set(0,0,1,1)
   frame.material.uniforms.image.value=colour.texture
   frame.material.uniforms.garden.value=plate??colour.texture;frame.material.uniforms.band.value=band
   const clear=gl.autoClear,shadow=gl.shadowMap.autoUpdate,reset=gl.info.autoReset
   if(reset)gl.info.reset();gl.info.autoReset=false
   view=lens
   hasOverlay=false;hasTransmission=false;hasNatureOverlay=false
   measureGlass=deskRatio!==undefined;glassOutside=false;glassBounds.makeEmpty()
   if(measureGlass)projection.multiplyMatrices(lens.projectionMatrix,lens.matrixWorldInverse)
   const autoUV=plate?.matrixAutoUpdate
   if(plate){backgroundMatrix.copy(plate.matrix);plate.matrixAutoUpdate=false;plate.matrix.scale(1,band)}
   findWater()
   const depthProxy=creekDepth?.proxy
   try{
    phase='opaque';gl.setRenderTarget(colour);gl.autoClear=true
    if(creekDepth&&depthProxy&&water?.visible){
     if(depthProxy.parent!==scene)scene.add(depthProxy)
     creekDepth.sync()
    }
    render.call(this,scene,lens)
    if(depthProxy)depthProxy.visible=false
    // A view without glass needs no transmission mip chain. If every overlay
    // is outside this frustum, the resolved opaque image is already complete.
    if(hasTransmission){
     const width=Math.min(size.x,512),height=Math.min(size.y,512),pad=48
     const fits=measureGlass&&!glassOutside&&!glassBounds.isEmpty()&&
      (glassBounds.max.x-glassBounds.min.x)*size.x+2*pad<=width&&
      (glassBounds.max.y-glassBounds.min.y)*size.y+2*pad<=height
     if(fits){
      const x=Math.max(0,Math.min(size.x-width,Math.floor((glassBounds.min.x+glassBounds.max.x)*.5*size.x-width*.5)))
      const y=Math.max(0,Math.min(size.y-height,Math.floor((glassBounds.min.y+glassBounds.max.y)*.5*size.y-height*.5)))
      glassRegion.min.set(x,y);glassRegion.max.set(x+width,y+height)
      frame.transmission.region.set(x/size.x,y/size.y,width/size.x,height/size.y)
      sizeTransmission(transmitted,width,height)
      gl.copyTextureToTexture(colour.texture,transmitted.texture,glassRegion)
     }else{
      sizeTransmission(transmitted,size.x,size.y)
      gl.copyTextureToTexture(colour.texture,transmitted.texture)
     }
    }
    if(hasOverlay){
     // copyTextureToTexture unbinds the read and draw framebuffers.
     phase='overlay';gl.setRenderTarget(colour);gl.autoClear=false;gl.shadowMap.autoUpdate=false
     // The opaque pass already drew the water. Hiding it here also skips its
     // reflection callback, which runs before the draw filter.
     const waterVisible=water?.visible
     if(water)water.visible=false
     // Opaque-only woods add no draws to this pass, but would still be traversed and sorted.
     const hidden=hasNatureOverlay?[]:scene.children.filter(object=>object.visible&&isNatureRoot(object))
     for(const object of hidden)object.visible=false
     const refreshMatrices=scene.matrixWorldAutoUpdate
     scene.matrixWorldAutoUpdate=false
     try{render.call(this,scene,lens)}finally{
      scene.matrixWorldAutoUpdate=refreshMatrices
      for(const object of hidden)object.visible=true
      if(water&&waterVisible!==undefined)water.visible=waterVisible
     }
    }
    phase='idle';gl.setRenderTarget(null);gl.autoClear=true
    render.call(this,frame.output,frame.camera)
   }finally{
    if(depthProxy)depthProxy.visible=false
    if(plate){plate.matrix.copy(backgroundMatrix);plate.matrixAutoUpdate=autoUV!}
    phase='idle';view=undefined;activeColour=frame.live.colour;gl.autoClear=clear;gl.shadowMap.autoUpdate=shadow;gl.info.autoReset=reset;gl.setRenderTarget(null)
   }
  }
  return()=>{resting?.dispose();desk?.dispose();creekDepth?.dispose();gl.setOpaqueSort(null);gl.render=render;gl.renderBufferDirect=draw;delete scene.userData.frameTransmission;delete scene.userData.warmFrame;for(const [material,old]of displays){material.onBeforeCompile=old.before;material.customProgramCacheKey=old.key;material.needsUpdate=true}}
 },[gl,scene,frame])
 useEffect(()=>()=>{frame?.displayLight.dispose();frame?.live.dispose();frame?.material.dispose();frame?.geometry.dispose()},[frame])
 return <FrameTransmission.Provider value={frame?.transmission??null}>{children}</FrameTransmission.Provider>
}
