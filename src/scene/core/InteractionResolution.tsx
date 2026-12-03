import {ResolutionChange} from './ResolutionChange'
import { useCallback, useContext, useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Matrix4, Vector3 } from 'three'
import { DESK } from '../../game/desk-layout'
import { useCoreStore } from '../../state/core-store'
import { lowWoodlandQuality, qualityChoice, startingPixelRatio } from '../render-quality'
import type { CoreWorld } from './CoreCanvas'

const quietMs=450
const canSharpenAtRest=lowWoodlandQuality&&qualityChoice!=='low'
const deskPixelBudget=2600000

export function InteractionResolution({world}:{world:CoreWorld}){
  const {size,setDpr,gl,scene,invalidate}=useThree(),notifyResolution=useContext(ResolutionChange)
  const budget=useRef({
    lastInput:0,lastChange:0,pressed:false,interactiveRatio:1,ceiling:1,quietRatio:1,deskRatio:1,
    seconds:0,frames:0,overBudget:0,slowStreak:0,fast:0,cooldown:0,
    calibration:undefined as object|undefined,timer:undefined as ReturnType<typeof setTimeout>|undefined,
    cameraWorld:new Matrix4(),projection:new Matrix4(),deskOnScreen:new Vector3(),
    resting:{active:false,ratio:1,width:0,height:0,ambientInterval:0},
  })
  const setCanvasRatio=useCallback((ratio:number)=>{
    if(Math.abs(gl.getPixelRatio()-ratio)<.001)return
    setDpr(ratio);notifyResolution(ratio)
  },[gl,setDpr,notifyResolution])
  const setRatio=useCallback((ratio:number)=>{
    // After warmup, only the scene target changes when the player acts.
    if(canSharpenAtRest&&scene.userData.frameTransmission&&scene.userData.runtimeTimings?.ready){
      scene.userData.framePixelRatio=ratio
    }else setCanvasRatio(ratio)
  },[scene,setCanvasRatio])
  const wakeAfterQuiet=useCallback((now:number)=>{
    const b=budget.current
    if(!canSharpenAtRest||b.timer!==undefined||b.pressed||document.hidden||!scene.userData.runtimeTimings?.ready)return
    b.timer=setTimeout(()=>{
      b.timer=undefined
      invalidate()
    },Math.max(1,quietMs-(now-b.lastChange)))
  },[invalidate,scene])
  const noteChange=useCallback((now:number)=>{
    const b=budget.current
    b.lastChange=now
    if(b.resting.active){
      b.resting.active=false
      b.resting.ambientInterval=0
      b.cooldown=now+300
      setRatio(b.interactiveRatio)
    }
    wakeAfterQuiet(now)
  },[setRatio,wakeAfterQuiet])

  useEffect(()=>{
    const state=budget.current
    state.quietRatio=startingPixelRatio(size.width,size.height,window.devicePixelRatio)
    state.deskRatio=Math.max(state.quietRatio,Math.min(1.35,Math.sqrt(deskPixelBudget/Math.max(1,size.width*size.height))))
    state.ceiling=Math.min(state.quietRatio,scene.userData.runtimeCalibration?Math.sqrt(scene.userData.runtimeCalibration.pixels/(size.width*size.height)):Infinity)
    state.seconds=0;state.frames=0;state.overBudget=0;state.slowStreak=0;state.fast=0
    state.lastChange=performance.now();state.cooldown=state.lastChange+1000
    state.resting.active=false;state.resting.ambientInterval=0;state.interactiveRatio=state.ceiling
    // Warmup owns the first canvas size, including a recent calibrated budget.
    if(!lowWoodlandQuality||scene.userData.runtimeTimings?.ready)setRatio(state.ceiling)
    if(!lowWoodlandQuality)return
    scene.userData.restingResolution=state.resting
    const studio=gl.domElement.closest('.core-studio')
    const pointerActivity=()=>{
      state.lastInput=performance.now()
      noteChange(state.lastInput)
      invalidate()
    }
    const down=(event:PointerEvent)=>{
      if(!(event.target instanceof Node)||!studio?.contains(event.target))return
      if(event.target===gl.domElement)state.pressed=true
      pointerActivity()
    }
    const move=(event:PointerEvent)=>{
      if(event.target!==gl.domElement&&!state.pressed&&!world.active)return
      const wasPressed=state.pressed
      state.pressed=event.buttons!==0
      const game=useCoreStore.getState()
      if(wasPressed||state.pressed||world.active||world.marker?.visible||game.scissors)pointerActivity()
    }
    const up=()=>{
      if(!state.pressed)return
      state.pressed=false
      pointerActivity()
    }
    const wheel=(event:WheelEvent)=>{if(event.target===gl.domElement)pointerActivity()}
    const visibility=()=>{
      state.pressed=false
      noteChange(performance.now())
      if(!document.hidden)invalidate()
    }
    const unsubscribe=useCoreStore.subscribe((s,previous)=>{
      if(s.epoch!==previous.epoch||s.serial!==previous.serial||s.heldId!==previous.heldId||s.scissors!==previous.scissors||
          s.vaseFocus!==previous.vaseFocus||s.pourPhase!==previous.pourPhase||s.ritual?.stage!==previous.ritual?.stage){
        noteChange(performance.now())
        invalidate()
      }
    })
    window.addEventListener('pointerdown',down,true)
    window.addEventListener('pointermove',move,true)
    window.addEventListener('pointerup',up,true)
    window.addEventListener('pointercancel',up,true)
    window.addEventListener('wheel',wheel,{capture:true,passive:true})
    window.addEventListener('blur',visibility)
    document.addEventListener('visibilitychange',visibility)
    wakeAfterQuiet(state.lastChange)
    return ()=>{
      if(state.timer!==undefined){clearTimeout(state.timer);state.timer=undefined}
      unsubscribe()
      delete scene.userData.restingResolution
      delete scene.userData.framePixelRatio
      window.removeEventListener('pointerdown',down,true)
      window.removeEventListener('pointermove',move,true)
      window.removeEventListener('pointerup',up,true)
      window.removeEventListener('pointercancel',up,true)
      window.removeEventListener('wheel',wheel,true)
      window.removeEventListener('blur',visibility)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[gl,scene,size.width,size.height,world,invalidate,noteChange,setRatio,wakeAfterQuiet])
  useFrame(({camera},delta)=>{
    const b=budget.current,now=performance.now()
    if(!lowWoodlandQuality||document.hidden||!scene.userData.runtimeTimings?.ready)return
    const calibration=scene.userData.runtimeCalibration
    if(calibration&&b.calibration!==calibration){
      b.calibration=calibration
      b.ceiling=Math.min(b.quietRatio,Math.sqrt(calibration.pixels/(size.width*size.height)))
      b.interactiveRatio=gl.getPixelRatio()
      b.cooldown=now+800
      noteChange(now)
    }
    const viewChanged=!b.cameraWorld.equals(camera.matrixWorld)||!b.projection.equals(camera.projectionMatrix)
    if(viewChanged){
      b.cameraWorld.copy(camera.matrixWorld);b.projection.copy(camera.projectionMatrix)
      noteChange(now)
    }
    if(world.stroke||world.pouring||b.pressed)noteChange(now)
    const moving=world.stroke||world.pouring||(now-b.lastInput<Math.max(130,delta*1200)&&(b.pressed||world.active||world.marker?.visible))
    if(canSharpenAtRest&&!moving&&!b.pressed&&!b.resting.active){
      if(now-b.lastChange>=quietMs){
        const desk=b.deskOnScreen.set(0,DESK.top,(DESK.front+DESK.back)/2).project(camera)
        const deskInView=desk.z>-1&&desk.z<1&&Math.abs(desk.x)<.86&&Math.abs(desk.y)<.94
        const ratio=deskInView?b.deskRatio:b.quietRatio
        b.resting.active=true
        b.resting.ratio=ratio
        // Repaint ambient movement less often while displaying more pixels.
        b.resting.ambientInterval=ratio>b.interactiveRatio*1.15?125:0
        // Supersample the scene targets, then present at the physical display density.
        // Filling a second supersampled backbuffer adds no screen detail.
        if(scene.userData.frameTransmission)setCanvasRatio(Math.min(b.deskRatio,window.devicePixelRatio||1))
        setRatio(ratio)
        b.resting.width=Math.floor(size.width*ratio);b.resting.height=Math.floor(size.height*ratio)
      }else wakeAfterQuiet(now)
    }
    if(!moving){
      b.fast=0;b.seconds=0;b.frames=0;b.overBudget=0;b.slowStreak=0
      return
    }
    // Keep the next animation frame pending throughout a drag, independent of
    // operating-system pointer event coalescing and the 30 Hz idle scenery clock.
    invalidate()
    if(now<b.cooldown||delta<=0)return
    b.seconds+=delta;b.frames++
    b.fast=delta<.022?b.fast+delta:0
    b.slowStreak=delta>=.075?b.slowStreak+1:0
    const current=b.interactiveRatio
    if(delta>.0333)b.overBudget++
    // Keep the regular window for small fluctuations, but don't wait for 30
    // renders when sustained stalls have already exhausted the input budget.
    const stalled=b.slowStreak>=4
    if(!stalled&&(b.seconds<1.5||b.frames<30))return
    const floor=Math.min(b.ceiling,.53)
    const next=stalled||b.overBudget/b.frames>.05?Math.max(floor,current-(stalled?.12:.06)):b.fast>8?Math.min(b.ceiling,current+.08):current
    b.seconds=0;b.frames=0;b.overBudget=0;b.slowStreak=0
    if(Math.abs(next-current)<.001)return
    b.fast=0;b.cooldown=now+(stalled?900:1700);b.interactiveRatio=next;setRatio(next)
  },.5)
  return null
}
