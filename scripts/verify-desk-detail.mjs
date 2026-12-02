import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { gpuArguments, verifyGpu } from './browser-gpu.mjs'

const candidate = resolve(process.env.FLOWER_DELIVERY || '../../art/deliverables/desk-detail-review')
const reference = resolve(process.env.FLOWER_REFERENCE_DELIVERY || '../../art/deliverables/resting-sharpness-review')
const output = resolve(candidate, 'validation/desk-detail')
const viewport = { width: 1536, height: 1024 }
assert.notEqual(candidate, reference, '基线与候选目录必须不同')
await mkdir(output, { recursive: true })

async function bundle(folder) {
  const play = resolve(folder, 'play.html')
  const manifest = JSON.parse(await readFile(resolve(folder, 'build.json'), 'utf8'))
  const sha256 = createHash('sha256').update(await readFile(play)).digest('hex')
  assert.equal(sha256, manifest.sha256, 'play.html 与 build.json 的指纹一致')
  return { play, sha256 }
}

const beforeBuild = await bundle(reference)
const afterBuild = await bundle(candidate)
assert.notEqual(beforeBuild.sha256, afterBuild.sha256, '基线与候选包必须来自不同构建')
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: gpuArguments() })

async function waitForStationaryCamera(page, stage) {
  await page.locator(`main[data-stage="${stage}"]`).waitFor({ timeout: 35000 })
  await page.evaluate(() => { window.__deskDetailSettle = null })
  await page.waitForFunction(() => {
    const { camera, scene } = window.__coreInspect
    const pose = [...camera.position.toArray(), ...camera.quaternion.toArray(), ...camera.projectionMatrix.elements]
    const previous = window.__deskDetailSettle
    const now = performance.now()
    if (!previous || pose.some((value, i) => Math.abs(value - previous.pose[i]) > .00005)) {
      window.__deskDetailSettle = { pose, at: now }
      return false
    }
    const resting = scene.userData.restingResolution
    return now - previous.at > 650 && (!resting || resting.active)
  }, null, { timeout: 15000 })
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function capture(page, label, stage, projectedClip) {
  await waitForStationaryCamera(page, stage)
  const view = await page.evaluate(() => {
    const { renderer, scene, camera, world, Box3, Vector3 } = window.__coreInspect
    const canvas = renderer.domElement
    const rect = canvas.getBoundingClientRect()
    const points = []
    for (const object of [world.table, world.vase, world.scissors, world.cup]) {
      if (!object) continue
      const { min, max } = new Box3().setFromObject(object)
      const heights = object === world.table ? [max.y] : [min.y, max.y]
      for (const x of [min.x, max.x]) for (const y of heights) for (const z of [min.z, max.z]) {
        const point = new Vector3(x, y, z).project(camera)
        points.push([rect.x + (point.x + 1) * rect.width / 2, rect.y + (1 - point.y) * rect.height / 2])
      }
    }
    const left = Math.max(0, Math.floor(Math.min(...points.map(point => point[0])) - 24))
    const top = Math.max(0, Math.floor(Math.min(...points.map(point => point[1])) - 28))
    const right = Math.min(innerWidth, Math.ceil(Math.max(...points.map(point => point[0])) + 24))
    const bottom = Math.min(innerHeight, Math.ceil(Math.max(...points.map(point => point[1])) + 28))
    const gl = renderer.getContext()
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return {
      stage: document.querySelector('main').dataset.stage,
      gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      css: { width: rect.width, height: rect.height },
      buffer: { width: canvas.width, height: canvas.height },
      ratio: renderer.getPixelRatio(),
      resting: scene.userData.restingResolution?.active ?? null,
      eye: camera.position.toArray(),
      orientation: camera.quaternion.toArray(),
      projection: camera.projectionMatrix.toArray(),
      projectedClip: { x: left, y: top, width: right - left, height: bottom - top },
    }
  })
  verifyGpu(view.gpu)
  assert.equal(view.stage, stage)
  assert.deepEqual(view.css, viewport, '实际画布的 CSS 视口尺寸与测试设置一致')
  const clip = projectedClip || view.projectedClip
  assert.ok(clip.width > 100 && clip.height > 100, '投影后的桌面区域在视窗内')
  const screenshot = `${label}-${stage}.png`
  const desk = `${label}-${stage}-desk.png`
  await page.screenshot({ path: resolve(output, screenshot), timeout: 20000 })
  await page.screenshot({ path: resolve(output, desk), clip, timeout: 20000 })
  return { ...view, clip, screenshot, desk }
}

async function measure(label, build, clips = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, offline: true })
  const page = await context.newPage()
  const errors = []
  const network = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/Shader Error|WebGL: INVALID|WebGLProgram/.test(message.text())) errors.push(message.text())
  })
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()) })
  try {
    await page.addInitScript(() => { window.flowerCoreReview = true })
    const opened = performance.now()
    await page.goto(pathToFileURL(build.play).href, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const click = name => page.getByRole('button', { name, exact: true }).click({ timeout: 35000 })
    await page.getByRole('group', { name: '选择场景' }).waitFor({ timeout: 15000 })
    const selected = performance.now()
    await click('竹林清风')
    await page.locator('main[data-core-ready="true"]').waitFor({ timeout: 60000 })
    const ready = performance.now()
    const arrival = await capture(page, label, 'arrival', clips.arrival)
    await click('开始插花')
    await click('准备花材')
    await click('用这些花材开始备席')
    const prepare = await capture(page, label, 'prepare', clips.prepare)
    assert.deepEqual(errors, [])
    assert.deepEqual(network, [], '离线模式不发出 HTTP 请求')
    return {
      label, sha256: build.sha256, selectorMs: Math.round(selected - opened),
      sceneReadyMs: Math.round(ready - selected), arrival, prepare,
    }
  } finally {
    await context.close()
  }
}

try {
  const before = await measure('before', beforeBuild)
  const after = await measure('after', afterBuild, { arrival: before.arrival.clip, prepare: before.prepare.clip })
  const comparisons = {}
  for (const stage of ['arrival', 'prepare']) {
    const a = before[stage]
    const b = after[stage]
    const eyeShift = Math.hypot(...a.eye.map((value, i) => value - b.eye[i]))
    const orientationDot = Math.abs(a.orientation.reduce((sum, value, i) => sum + value * b.orientation[i], 0))
    const projectionDelta = Math.max(...a.projection.map((value, i) => Math.abs(value - b.projection[i])))
    assert.ok(eyeShift < .005 && orientationDot > .9999 && projectionDelta < .0001, `${stage} 使用同机位与投影`)
    assert.equal(a.gpu, b.gpu, '两包使用同一显卡')
    const bufferPixelRatio = b.buffer.width * b.buffer.height / (a.buffer.width * a.buffer.height)
    const minimumGain = Number(process.env.FLOWER_EXPECT_DESK_PIXEL_GAIN || 0)
    if (minimumGain) assert.ok(bufferPixelRatio >= minimumGain, `${stage} 实际画布像素量达到预期`)
    comparisons[stage] = { eyeShift, orientationDot, projectionDelta, bufferPixelRatio }
  }
  const report = { viewport, offline: true, before, after, comparisons }
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} finally {
  await browser.close()
}
