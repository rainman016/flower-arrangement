import { useEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'

export function useEnvironmentMotion(){
  const {gl,scene,invalidate}=useThree()
  const active=useRef(false)
  useEffect(()=>{
    const preference=matchMedia('(prefers-reduced-motion: reduce)')
    let timer:ReturnType<typeof setInterval>|undefined,lastFrame=-Infinity
    const requestFrame=()=>{
      const now=performance.now()
      const interval=scene.userData.restingResolution?.ambientInterval??0
      if(now-lastFrame<interval)return
      lastFrame=now
      invalidate()
    }
    const sync=()=>{
      if(timer!==undefined)clearInterval(timer)
      active.current=!preference.matches&&!document.hidden
      gl.domElement.dataset.environmentMotion=active.current?'running':preference.matches?'reduced':'paused'
      lastFrame=-Infinity
      if(active.current)timer=setInterval(requestFrame,1000/30)
      invalidate()
    }
    sync()
    preference.addEventListener('change',sync)
    document.addEventListener('visibilitychange',sync)
    return()=>{
      if(timer!==undefined)clearInterval(timer)
      active.current=false
      preference.removeEventListener('change',sync)
      document.removeEventListener('visibilitychange',sync)
    }
  },[gl,scene,invalidate])
  return active
}
