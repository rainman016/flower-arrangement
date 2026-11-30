import {afterEach,describe,expect,it,vi} from 'vitest'
import {PerspectiveCamera,Scene,type WebGLRenderer} from 'three'
import {calibrateScene} from '../../src/scene/core/calibrate-scene'

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()})
describe('scene calibration',()=>{
 it.each(['measured','draw-error','timeout'])('restores the seated camera after %s',async result=>{
  let now=0
  vi.spyOn(performance,'now').mockImplementation(()=>now)
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{now+=200;callback(now);return now})
  const camera=new PerspectiveCamera();camera.rotation.set(-.2,.3,0);camera.updateMatrixWorld(true)
  const before=camera.quaternion.clone(),matrix=camera.matrixWorld.clone(),views:number[][]=[]
  let count=0
  const context={getExtension:()=>({TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2}),
   createQuery:()=>({}),beginQuery:()=>{},endQuery:()=>{},deleteQuery:vi.fn(),
   getParameter:()=>false,QUERY_RESULT_AVAILABLE:3,QUERY_RESULT:4,
   getQueryParameter:(_q:unknown,p:number)=>p===3?result!=='timeout':20e6}
  const renderer={getContext:()=>context,render:()=>{
   views.push(camera.quaternion.toArray())
   if(result==='draw-error'&&++count===3)throw new Error('draw failed')
  }} as unknown as WebGLRenderer
  const scene=new Scene();scene.userData.runtimeTimings={}
  const pending=calibrateScene(renderer,scene,camera,()=>false)
  if(result==='draw-error')await expect(pending).rejects.toThrow('draw failed')
  else{
   expect(await pending).toEqual(result==='timeout'?{timedOut:true}:{gpuMs:20})
   expect(context.deleteQuery).toHaveBeenCalledTimes(3)
  }
  expect(views.some(v=>Math.abs(camera.quaternion.clone().fromArray(v).dot(before))<.9)).toBe(true)
  expect(camera.quaternion.equals(before)).toBe(true)
  expect(camera.matrixWorld.equals(matrix)).toBe(true)
  expect(context.deleteQuery).toHaveBeenCalled()
 })
})
