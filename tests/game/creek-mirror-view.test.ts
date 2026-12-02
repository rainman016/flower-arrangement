import { describe, expect, it } from 'vitest'
import { Matrix4, PerspectiveCamera, Vector4 } from 'three'
import { coversCreekMirrorView } from '../../src/scene/CreekOptics'

function isCovered(yaw: number, pitch = 0) {
  const camera = new PerspectiveCamera(47, 1.5, .015, 60)
  const capture = camera.clone()
  capture.fov = 2 * Math.atan(Math.tan(camera.fov * Math.PI / 360) * 1.6) * 180 / Math.PI
  capture.updateProjectionMatrix()
  camera.rotation.set(pitch, yaw, 0, 'YXZ')
  camera.updateMatrixWorld(true)
  const clipToCapture = new Matrix4()
    .multiplyMatrices(capture.matrixWorldInverse, camera.matrixWorld)
    .multiply(camera.projectionMatrixInverse)
    .premultiply(capture.projectionMatrix)
  return coversCreekMirrorView(clipToCapture, new Vector4())
}

describe('creek mirror view coverage', () => {
  it('reuses a captured view during a small head turn', () => {
    expect(isCovered(.08, .04)).toBe(true)
  })

  it('refreshes before horizontal or vertical rays reach the capture edge', () => {
    expect(isCovered(.28)).toBe(false)
    expect(isCovered(0, -.25)).toBe(false)
  })

  it('does not reuse a view behind the capture camera', () => {
    expect(isCovered(Math.PI)).toBe(false)
  })
})
