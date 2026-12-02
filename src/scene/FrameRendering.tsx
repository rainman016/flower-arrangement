import {creekDepthPass} from './CreekDepthPass'
import {displayLightTexture} from './display-light'
import {createContext,useEffect,useLayoutEffect,useMemo,type ReactNode} from 'react'
import {useThree} from '@react-three/fiber'
import {UnsignedInt101111Type,RGBFormat,LinearMipmapLinearFilter,Mesh,OrthographicCamera,PlaneGeometry,Scene,ShaderMaterial,Vector2,WebGLRenderTarget,type Texture,type Material,type Object3D} from 'three'
import {lowWoodlandQuality} from './render-quality'

export const FrameTransmission=createContext<{sampler:{value:Texture};size:Vector2}|null>(null)

function frameTargets(){
 const colour=new WebGLRenderTarget(1,1,{type:UnsignedInt101111Type,format:RGBFormat,samples:2,depthBuffer:true})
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
  const material=new ShaderMaterial({depthTest:false,depthWrite:false,uniforms:{image:{value:live.colour.texture}},
   vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
   fragmentShader:'uniform sampler2D image;varying vec2 vUv;void main(){gl_FragColor=texture2D(image,vUv);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}'})
  output.add(new Mesh(geometry,material))
  return {displayLight:displayLightTexture(),live,output,camera,geometry,material,transmission:{sampler:{value:live.transmitted.texture},size:new Vector2(1,1)}}
 },[gl,scene])
 useLayoutEffect(()=>{
  if(!frame)return
  const render=gl.render,draw=gl.renderBufferDirect,size=new Vector2(),rootScene=scene
  let water:Mesh|undefined,creekDepth:ReturnType<typeof creekDepthPass>|undefined
  let resting:ReturnType<typeof frameTargets>|undefined,activeColour=frame.live.colour
  let phase:'idle'|'opaque'|'overlay'='idle',view:Parameters<typeof gl.render>[1]|undefined
  let hasOverlay=false,hasTransmission=false
  const workbench=new WeakMap<Object3D,boolean>()
  const outdoors=new WeakMap<Object3D,boolean>()
  const onWorkbench=(object:Object3D)=>{
   const cached=workbench.get(object);if(cached!==undefined)return cached
   let found=false;for(let parent:Object3D|null=object;parent;parent=parent.parent)if(parent.name==='workbench_and_tools'||parent.name==='tool_contact_shadows'){found=true;break}
   workbench.set(object,found);return found
  }
  const inNature=(object:Object3D)=>{
   const cached=outdoors.get(object);if(cached!==undefined)return cached
   let found=false;for(let parent:Object3D|null=object;parent;parent=parent.parent)if(parent.name==='three_dimensional_nature'||parent.name==='nature_environment'){found=true;break}
   outdoors.set(object,found);return found
  }
  // Opaque desk surfaces cover much of the forest in the seated view. Write
  // their depth first, retaining explicit draw order and transparent sorting.
  gl.setOpaqueSort((a,b)=>a.groupOrder-b.groupOrder||a.renderOrder-b.renderOrder||Number(onWorkbench(b.object))-Number(onWorkbench(a.object))||a.material.id-b.material.id||a.z-b.z||a.id-b.id)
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
  const sizeTargets=({colour,transmitted}:ReturnType<typeof frameTargets>)=>{
   if(colour.width===size.x&&colour.height===size.y)return
   colour.setSize(size.x,size.y);transmitted.setSize(size.x,size.y)
   gl.initRenderTarget(transmitted)
  }
  scene.userData.warmFrame=(camera:Parameters<typeof gl.render>[1])=>{
   const previous=gl.getRenderTarget(),pending:Promise<unknown>[]=[]
   try{
    if(!water){const found=scene.getObjectByName('creek_surface');if(found instanceof Mesh){water=found;creekDepth=creekDepthPass(water)}}
    gl.getDrawingBufferSize(size);sizeTargets(frame.live);frame.transmission.size.copy(size)
    gl.initRenderTarget(frame.live.colour);water?.userData.warmOptics?.(gl)
    gl.setRenderTarget(frame.live.colour)
    if(creekDepth)pending.push(gl.compileAsync(creekDepth.scene,camera))
    gl.setRenderTarget(null);pending.push(gl.compileAsync(frame.output,frame.camera))
   }finally{gl.setRenderTarget(previous)}
   return Promise.all(pending)
  }
  gl.renderBufferDirect=function(camera,scene,geometry,material,object,group){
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
    const overlay=object!==water&&(material.transparent||transmission)
    if(phase==='opaque'&&overlay){
     hasOverlay=true
     hasTransmission||=transmission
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
   const wanted: number|undefined=scene.userData.runtimeTimings?.ready?scene.userData.framePixelRatio:undefined
   const buffers=wanted!==undefined&&scene.userData.restingResolution?.active?(resting??=frameTargets()):frame.live
   if(wanted===undefined)gl.getDrawingBufferSize(size)
   else {gl.getSize(size).multiplyScalar(wanted).floor();size.set(Math.max(1,size.x),Math.max(1,size.y))}
   sizeTargets(buffers)
   const {colour,transmitted}=buffers
   activeColour=colour
   frame.transmission.size.copy(size);frame.transmission.sampler.value=transmitted.texture
   frame.material.uniforms.image.value=colour.texture
   const clear=gl.autoClear,shadow=gl.shadowMap.autoUpdate,reset=gl.info.autoReset
   if(reset)gl.info.reset();gl.info.autoReset=false
   view=camera
   hasOverlay=false;hasTransmission=false
   try{
    phase='opaque';gl.setRenderTarget(colour);gl.autoClear=true
    if(!water){const found=scene.getObjectByName('creek_surface');if(found instanceof Mesh){water=found;creekDepth=creekDepthPass(water)}}
    if(creekDepth&&water?.visible){
     creekDepth.sync();gl.shadowMap.autoUpdate=false;render.call(this,creekDepth.scene,camera)
     gl.shadowMap.autoUpdate=shadow;gl.autoClear=false
    }
    render.call(this,scene,camera)
    // A view without glass needs no transmission mip chain. If every overlay
    // is outside this frustum, the resolved opaque image is already complete.
    if(hasTransmission)gl.copyTextureToTexture(colour.texture,transmitted.texture)
    if(hasOverlay){
     // copyTextureToTexture unbinds the read and draw framebuffers.
     phase='overlay';gl.setRenderTarget(colour);gl.autoClear=false;gl.shadowMap.autoUpdate=false
     // The opaque pass already drew the water. Hiding it here also skips its
     // reflection callback, which runs before the draw filter.
     const waterVisible=water?.visible
     if(water)water.visible=false
     try{render.call(this,scene,camera)}finally{if(water&&waterVisible!==undefined)water.visible=waterVisible}
    }
    phase='idle';gl.setRenderTarget(null);gl.autoClear=true
    render.call(this,frame.output,frame.camera)
   }finally{phase='idle';view=undefined;activeColour=frame.live.colour;gl.autoClear=clear;gl.shadowMap.autoUpdate=shadow;gl.info.autoReset=reset;gl.setRenderTarget(null)}
  }
  return()=>{resting?.dispose();creekDepth?.dispose();gl.setOpaqueSort(null);gl.render=render;gl.renderBufferDirect=draw;delete scene.userData.frameTransmission;delete scene.userData.warmFrame;for(const [material,old]of displays){material.onBeforeCompile=old.before;material.customProgramCacheKey=old.key;material.needsUpdate=true}}
 },[gl,scene,frame])
 useEffect(()=>()=>{frame?.displayLight.dispose();frame?.live.dispose();frame?.material.dispose();frame?.geometry.dispose()},[frame])
 return <FrameTransmission.Provider value={frame?.transmission??null}>{children}</FrameTransmission.Provider>
}
