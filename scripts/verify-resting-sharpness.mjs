import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { gpuArguments, verifyGpu } from './browser-gpu.mjs'
import { deskMouseTargets, visibleDeskPoint } from './desk-mouse-targets.mjs'

const folder = resolve(process.env.FLOWER_DELIVERY || '../../art/deliverables/resting-sharpness-review')
const output = resolve(process.env.FLOWER_VALIDATION || resolve(folder, 'validation/resting-sharpness'))
const play = resolve(folder, 'play.html')
const build = JSON.parse(await readFile(resolve(folder, 'build.json'), 'utf8'))
const fingerprint = createHash('sha256').update(await readFile(play)).digest('hex')
assert.equal(fingerprint, build.sha256, '验收文件与 build.json 一致')
await mkdir(output, { recursive: true })

const viewport = { width: 1536, height: 1024 }
const scenes = [['bamboo', '竹林清风'], ['creek', '溪畔观流']]
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: gpuArguments() })
const results = []

function frameStats(frames) {
  const intervals = frames.slice(1).map((frame, i) => frame.at - frames[i].at).sort((a, b) => a - b)
  const percentile = q => intervals.length === 0 ? null : intervals[Math.ceil(intervals.length * q) - 1]
  return {
    count: frames.length,
    p50: percentile(.50),
    p95: percentile(.95),
    p99: percentile(.99),
    over100: intervals.filter(ms => ms > 100).length,
    renderRatios: [...new Set(frames.map(frame => frame.ratio))],
    interactiveDraws: frames.filter(frame => !frame.resting && frame.ratio < .90).length,
  }
}

async function enterTrim(page, click) {
  await click('开始插花')
  await click('准备花材')
  await click('用这些花材开始备席')
  await click('操作帮助')
  await click('取出杯中花草')
  await click('完成备席')
  await click('略过注水')
  await click('看好了，开始修剪')
  await page.locator('main[data-stage="trim"]').waitFor()
  const legacyMove = page.getByRole('button', { name: '移动花材', exact: true })
  if (await legacyMove.isVisible()) await legacyMove.click()
}

function installProbe() {
  const { renderer, camera, scene } = window.__coreInspect
  const main = renderer.domElement
  const records = []
  let phase = null
  let depth = 0
  let lastDraw
  const render = renderer.render

  function state() {
    const rect = main.getBoundingClientRect()
    const css = [rect.width, rect.height]
    const expected = Math.min(1, devicePixelRatio, Math.sqrt(1500000 / (rect.width * rect.height)))
    const renderRatio = scene.userData.framePixelRatio ?? renderer.getPixelRatio()
    return {
      css,
      buffer: [main.width, main.height],
      visibleRatio: Math.min(main.width / rect.width, main.height / rect.height),
      expected,
      renderRatio,
      renderSize: css.map(value => Math.floor(value * renderRatio)),
      resting: scene.userData.restingResolution?.active === true,
      drawn: lastDraw?.[0] === main.width && lastDraw?.[1] === main.height && lastDraw?.[2] === renderRatio,
      eye: camera.position.toArray(),
      orientation: camera.quaternion.toArray(),
    }
  }

  renderer.render = function (subject, lens) {
    const userFrame = depth === 0 && subject === scene && lens === camera && !this.getRenderTarget()
    const frame = userFrame && phase ? {
      phase,
      at: performance.now(),
      ratio: scene.userData.framePixelRatio ?? this.getPixelRatio(),
      resting: scene.userData.restingResolution?.active === true,
    } : null
    depth++
    try {
      const result = render.call(this, subject, lens)
      if (userFrame) lastDraw = [main.width, main.height, scene.userData.framePixelRatio ?? this.getPixelRatio()]
      return result
    } finally {
      depth--
      if (frame) records.push(frame)
    }
  }

  window.__restingSharpnessQA = {
    state,
    records,
    capture() {
      const snapshot = state()
      const image = document.createElement('canvas')
      ;[image.width, image.height] = snapshot.css
      image.getContext('2d').drawImage(main, 0, 0, image.width, image.height)
      return { snapshot, png: image.toDataURL('image/png').split(',')[1] }
    },
    phase(name) { phase = name },
  }
}

function waitForRest(page) {
  return page.waitForFunction(() => {
    const state = window.__restingSharpnessQA.state()
    return state.drawn && state.resting && state.renderRatio >= state.expected - .035
  }, null, { timeout: 12000 })
}

function waitForInteractive(page) {
  return page.waitForFunction(() => {
    const state = window.__restingSharpnessQA.state()
    return state.drawn && !state.resting && state.renderRatio < state.expected - .06
  }, null, { timeout: 5000 })
}

async function capture(page, name) {
  const { snapshot, png } = await page.evaluate(() => window.__restingSharpnessQA.capture())
  assert.ok(snapshot.drawn, '抓图像素尺寸与已完成的实际绘制相符')
  const image = name + '.png'
  await writeFile(resolve(output, image), Buffer.from(png, 'base64'))
  return { ...snapshot, image }
}

try {
  for (const [id, name] of scenes) {
    const context = await browser.newContext({ offline: true, viewport, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const errors = []
    const httpRequests = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (/Shader Error|WebGL: INVALID|WebGLProgram/.test(message.text())) errors.push(message.text())
    })
    page.on('request', request => { if (/^https?:/.test(request.url())) httpRequests.push(request.url()) })
    try {
      await page.addInitScript(() => { window.flowerCoreReview = true })
      await page.goto(pathToFileURL(play).href, { timeout: 30000 })
      const click = label => page.getByRole('button', { name: label, exact: true }).click({ timeout: 30000 })
      const selectedAt = performance.now()
      await click(name)
      await page.locator('main[data-core-ready="true"]').waitFor({ timeout: 45000 })
      const readyMs = Math.round(performance.now() - selectedAt)
      const gpu = await page.evaluate(() => {
        const gl = window.__coreInspect.renderer.getContext()
        const info = gl.getExtension('WEBGL_debug_renderer_info')
        return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      })
      verifyGpu(gpu)
      await page.evaluate(installProbe)
      await waitForRest(page)
      const initialRestMs = Math.round(performance.now() - selectedAt)

      await page.evaluate(() => window.__restingSharpnessQA.phase('orbit'))
      await page.mouse.move(1260, 600)
      await page.mouse.down()
      for (let i = 1; i <= 40; i++) {
        await page.mouse.move(1260 - i * Math.PI / 4 / .005 / 40, 600)
        await page.waitForTimeout(14)
      }
      await waitForInteractive(page)
      await page.evaluate(() => window.__restingSharpnessQA.phase(null))
      const orbitInteractive = await capture(page, id + '-orbit-interactive')
      assert.equal(orbitInteractive.resting, false)
      const orbitReleasedAt = performance.now()
      await page.mouse.up()
      await waitForRest(page)
      const orbitRestoreMs = Math.round(performance.now() - orbitReleasedAt)
      const orbitRest = await capture(page, id + '-orbit-resting')
      assert.ok(orbitRest.renderRatio > orbitInteractive.renderRatio + .06, '松手后场景的实际绘制分辨率提高')
      const dot = orbitRest.orientation.reduce((sum, value, i) => sum + value * orbitInteractive.orientation[i], 0)
      const eyeShift = Math.hypot(...orbitRest.eye.map((value, i) => value - orbitInteractive.eye[i]))
      assert.ok(Math.abs(dot) > .9999 && eyeShift < .005, '环视清晰对照使用同机位')

      await enterTrim(page, click)
      await waitForRest(page)
      const flower = await page.evaluate(() => {
        const api = window.__coreInspect
        const current = api.read().history.present.flowers[0]
        return { id: current.id, length: current.length, origin: api.world.flowers.get(current.id).position.toArray() }
      })
      const grip = await visibleDeskPoint(page, flower.id, 'part-stem')
      assert.ok(grip, '第三式花材可用真实鼠标选中')
      const [first, last] = await deskMouseTargets(page, flower.id, grip, [[-.34,.13],[-.24,.17]], true)
      await page.mouse.click(grip.x, grip.y)
      await page.waitForFunction(id => window.__coreInspect.world.active?.id === id &&
        window.__coreInspect.world.active.kind === 'carry', flower.id)
      await page.evaluate(() => window.__restingSharpnessQA.phase('carry'))
      for (let i = 0; i <= 40; i++) {
        const f = (1 - Math.cos(i / 40 * Math.PI * 3)) / 2
        await page.mouse.move(first.x + (last.x - first.x) * f, first.y + (last.y - first.y) * f)
        await page.waitForTimeout(14)
      }
      await waitForInteractive(page)
      await page.evaluate(() => window.__restingSharpnessQA.phase(null))
      const carryInteractive = await capture(page, id + '-carry-interactive')
      assert.equal(carryInteractive.resting, false)
      const releasedAt = performance.now()
      await page.mouse.click(last.x, last.y)
      const placed = await page.evaluate(id => {
        const { read, world } = window.__coreInspect
        const state = read()
        return { flower: state.history.present.flowers.find(f => f.id === id), active: world.active?.id, tool: state.tool }
      }, flower.id)
      assert.equal(placed.active, undefined, '花材已放下')
      assert.equal(placed.flower.location, 'table')
      assert.equal(placed.flower.length, flower.length)
      assert.equal(placed.tool, false)
      const [x,,z] = placed.flower.table
      assert.ok(Math.hypot(x - flower.origin[0], z - flower.origin[2]) > .06, '花材实际落在新位置')
      await waitForRest(page)
      const carryRestoreMs = Math.round(performance.now() - releasedAt)
      const carryRest = await capture(page, id + '-carry-resting')
      assert.ok(carryRest.renderRatio > carryInteractive.renderRatio + .06, '放下后恢复场景绘制分辨率')
      const frames = await page.evaluate(() => window.__restingSharpnessQA.records)
      const orbit = frameStats(frames.filter(frame => frame.phase === 'orbit'))
      const carry = frameStats(frames.filter(frame => frame.phase === 'carry'))
      assert.ok(orbit.interactiveDraws > 1 && carry.interactiveDraws > 1, '环视和拿放均有多帧低分辨率实绘')
      assert.deepEqual(errors, [])
      assert.deepEqual(httpRequests, [])
      const result = {
        id, gpu, readyMs, initialRestMs, orbitRestoreMs, carryRestoreMs, orbit, carry,
        orbitInteractive, orbitRest, carryInteractive, carryRest, flowerPlaced: true,
      }
      results.push(result)
      console.log(JSON.stringify({ id, gpu, readyMs, initialRestMs, orbitRestoreMs, carryRestoreMs, orbit, carry }))
      await writeFile(resolve(output, id + '.json'), JSON.stringify({ build: fingerprint, viewport, ...result, frames }, null, 2))
    } finally {
      await context.close()
    }
  }
  await writeFile(resolve(output, 'report.json'), JSON.stringify({ build: fingerprint, offline: true, viewport, results }, null, 2))
} finally {
  await browser.close()
}
