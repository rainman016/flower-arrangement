import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { gpuArguments, verifyGpu } from './browser-gpu.mjs'
import { deskMouseTargets, visibleDeskPoint } from './desk-mouse-targets.mjs'

const candidate = resolve(process.env.FLOWER_DELIVERY || '../../art/deliverables/desk-live-detail-review')
const reference = resolve(process.env.FLOWER_REFERENCE_DELIVERY || '../../art/deliverables/near-desk-response-review')
const output = resolve(process.env.FLOWER_VALIDATION || resolve(candidate, 'validation/near-desk-response'))
const sceneNames = { bamboo: '竹林清风', creek: '溪畔观流' }
const sceneIds = [...new Set((process.env.FLOWER_SCENES || 'bamboo').split(/[\s,]+/).filter(Boolean))]
assert.ok(sceneIds.length && sceneIds.every(id => Object.hasOwn(sceneNames, id)), 'FLOWER_SCENES accepts bamboo,creek')
const viewport = { width: 1536, height: 1024 }

async function bundle(folder) {
  const play = resolve(folder, 'play.html')
  const build = JSON.parse(await readFile(resolve(folder, 'build.json'), 'utf8'))
  const sha256 = createHash('sha256').update(await readFile(play)).digest('hex')
  assert.equal(sha256, build.sha256, 'play.html 和 build.json 的指纹一致')
  return { play, sha256 }
}

const [beforeBuild, afterBuild] = await Promise.all([bundle(reference), bundle(candidate)])
assert.notEqual(beforeBuild.sha256, afterBuild.sha256, '新旧测试包应是不同构建')
await mkdir(output, { recursive: true })

function installProbe() {
  const { renderer, scene, camera, world } = window.__coreInspect
  const canvas = renderer.domElement
  const originalRender = renderer.render
  const originalSetTarget = renderer.setRenderTarget
  let current
  let depth = 0
  let offscreen = 0
  let sampledDeskRatio
  let sampledDeskSize
  const renderRatio = () => {
    const ratio = scene.userData.framePixelRatio
    return Number.isFinite(ratio) && ratio > 0 ? ratio : renderer.getPixelRatio()
  }
  const deskRatio = () => {
    const ratio = scene.userData.frameDeskPixelRatio
    return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined
  }
  const buffer = () => [canvas.width, canvas.height]
  const snapshot = () => ({
    buffer: buffer(), canvasRatio: renderer.getPixelRatio(), renderRatio: renderRatio(),
    cacheReuses: scene.userData.deskEnvironmentCache?.reused ?? 0,
  })
  const pointer = event => {
    if (!current || event.target !== canvas || !event.isTrusted) return
    if (event.type === 'pointermove') {
      if (current.phase === 'move') current.moves.push(performance.now())
      if (current.phase === 'move-shot') current.shotMoveAt = performance.now()
      return
    }
    current.events.push({ phase: current.phase, type: event.type, at: performance.now(), eventAt: event.timeStamp })
  }
  for (const type of ['pointerdown', 'pointerup', 'pointermove']) document.addEventListener(type, pointer, true)
  new MutationObserver(records => {
    if (!current) return
    for (const record of records) current.mutations.push({
      phase: current.phase, at: performance.now(), key: record.attributeName,
      from: Number(record.oldValue), buffer: buffer(),
    })
  }).observe(canvas, { attributeFilter: ['width', 'height'], attributeOldValue: true })

  renderer.setRenderTarget = function (...args) {
    if (depth && current) {
      sampledDeskRatio = deskRatio() ?? sampledDeskRatio
      if (sampledDeskRatio && args[0] && !sampledDeskSize) sampledDeskSize = [args[0].width, args[0].height]
    }
    return originalSetTarget.apply(this, args)
  }

  renderer.render = function (subject, lens, ...args) {
    let frame
    if (!depth && current) {
      if (this.getRenderTarget()) offscreen++
      else {
        sampledDeskRatio = deskRatio()
        sampledDeskSize = undefined
        frame = {
          phase: current.phase, at: performance.now(), tick: document.timeline.currentTime,
          active: world.active?.id, kind: world.active?.kind,
          world: subject === scene && lens === camera, offscreen,
          resting: scene.userData.restingResolution?.active === true, ...snapshot(),
        }
        offscreen = 0
      }
    }
    depth++
    try {
      return originalRender.call(this, subject, lens, ...args)
    } finally {
      depth--
      if (frame) {
        frame.done = performance.now()
        const reportedDeskRatio = deskRatio() ?? sampledDeskRatio
        frame.deskRenderRatio = reportedDeskRatio ?? frame.renderRatio
        frame.deskRatioExplicit = reportedDeskRatio !== undefined
        frame.deskTarget = sampledDeskSize
        frame.drawCalls = this.info.render.calls
        frame.triangles = this.info.render.triangles
        const last = current.frames.at(-1)
        if (frame.tick != null && last?.tick === frame.tick && last.phase === frame.phase &&
            last.active === frame.active && last.kind === frame.kind) {
          last.done = frame.done
          last.offscreen += frame.offscreen
          last.world ||= frame.world
        } else current.frames.push(frame)
        if (current.shotSubject === frame.active && current.phase === 'move-shot' &&
            current.shotMoveAt !== undefined && !frame.resting && !current.shot) {
          // Copy the presented draw before Playwright can wait for the page to be idle.
          const image = document.createElement('canvas')
          ;[image.width, image.height] = frame.buffer
          image.getContext('2d').drawImage(canvas, 0, 0)
          current.shot = { image, frame: { ...frame, moveToDrawMs: frame.at - current.shotMoveAt } }
        }
      }
    }
  }
  window.__nearDeskQA = {
    arm() { offscreen = 0; current = { phase: 'pickup', before: snapshot(), events: [], moves: [], frames: [], mutations: [] } },
    phase(phase) { current.phase = phase },
    armShot(subject) { current.phase = 'move-shot'; current.shotSubject = subject },
    hasShot() { return Boolean(current.shot) },
    takeShot() {
      const { image, frame } = current.shot
      current.shot = null
      current.shotSubject = null
      return { frame, png: image.toDataURL('image/png').split(',')[1] }
    },
    finish() {
      const { shot, ...result } = current
      current = undefined
      return { ...result, after: snapshot() }
    },
  }
}

function percentile(sorted, q) {
  return sorted.length ? sorted[Math.ceil(sorted.length * q) - 1] : null
}

function movingStats(probe) {
  const moving = probe.frames.filter(frame => frame.phase === 'move')
  assert.ok(moving.length >= 6 && probe.moves.length >= 10, '拖动区间有足够实际画面和真实输入')
  const intervals = moving.slice(1).map((frame, i) => frame.at - moving[i].at).sort((a, b) => a - b)
  const inputIntervals = probe.moves.slice(1).map((time, i) => time - probe.moves[i]).sort((a, b) => a - b)
  const sortedUnique = field => [...new Set(moving.map(frame => frame[field]))].sort((a, b) => a - b)
  return {
    count: moving.length, pointerMoves: probe.moves.length,
    inputP95Ms: percentile(inputIntervals, .95),
    elapsedMs: moving.at(-1).at - moving[0].at,
    p50Ms: percentile(intervals, .50), p95Ms: percentile(intervals, .95), p99Ms: percentile(intervals, .99),
    maxMs: intervals.at(-1), over50Ms: intervals.filter(ms => ms > 50).length,
    renderRatios: sortedUnique('renderRatio'),
    deskRenderRatios: sortedUnique('deskRenderRatio'),
    explicitDeskRatioFrames: moving.filter(frame => frame.deskRatioExplicit).length,
    worldScreenDraws: moving.filter(frame => frame.world).length,
    offscreenRenders: moving.reduce((sum, frame) => sum + frame.offscreen, 0),
    trianglesP95: percentile(moving.map(frame => frame.triangles).sort((a, b) => a - b), .95),
    drawCallsP95: percentile(moving.map(frame => frame.drawCalls).sort((a, b) => a - b), .95),
  }
}

function summarize(probe, subject) {
  const down = probe.events.find(event => event.phase === 'pickup' && event.type === 'pointerdown')
  assert.ok(down, '捕获到真实鼠标按下事件')
  const first = probe.frames.find(frame => frame.at >= down.at && frame.phase === 'pickup')
  const acted = probe.frames.find(frame => frame.at >= down.at && frame.phase === 'pickup' && frame.active === subject)
  assert.ok(first && acted, '首次绘制与拿起物件后的绘制实际提交')
  const buffers = [...new Set([probe.before, ...probe.frames, ...probe.mutations, probe.after]
    .map(entry => entry.buffer.join('×')))]
  return {
    pointerdownToFirstDrawMs: first.at - down.at,
    pointerdownToObjectDrawMs: acted.at - down.at,
    pointerdownToObjectSubmissionMs: acted.done - down.at,
    eventToObjectSubmissionMs: acted.done - down.eventAt,
    pointerQueueMs: Math.max(0, down.at - down.eventAt),
    reusedOnPickup: acted.cacheReuses > probe.before.cacheReuses,
    moving: movingStats(probe),
    buffers, canvasSizeMutations: probe.mutations.length,
  }
}

async function waitForRest(page) {
  try {
    await page.waitForFunction(() => {
      const state = window.__coreInspect.scene.userData.restingResolution
      return !state || state.active
    }, null, { timeout: 12000 })
  } catch (error) {
    const observed = await page.evaluate(() => {
      const { scene, camera, world } = window.__coreInspect
      return {
        hidden: document.hidden, stage: document.querySelector('main')?.dataset.stage,
        pose: [...camera.position.toArray(), ...camera.quaternion.toArray()],
        active: world.active, stroke: !!world.stroke, pouring: !!world.pouring,
        resting: scene.userData.restingResolution, ratio: scene.userData.framePixelRatio,
      }
    }).catch(() => null)
    throw new Error('未在 12 秒内观察到停手清晰档 ' + JSON.stringify(observed), { cause: error })
  }
}

async function activeDraw(page, id) {
  await page.waitForFunction(subject => {
    const api = window.__nearDeskQA
    return !!api && window.__coreInspect.world.active?.id === subject
  }, id, { timeout: 6500 })
  // Keep this phase active across a paint even if pointerup already finished.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function screenshot(page, label) {
  const file = label + '.png'
  await page.screenshot({ path: resolve(output, file), timeout: 20000 })
  return file
}

async function movePointer(page, steps, intervalMs, position) {
  const started = performance.now()
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(...position(i / steps))
    // Pace against wall time so CDP's own latency does not add to every input interval.
    await delay(Math.max(1, started + i * intervalMs - performance.now()))
  }
}

async function orbit(page) {
  await waitForRest(page)
  const quaternion = () => page.evaluate(() => window.__coreInspect.camera.quaternion.toArray())
  const before = await quaternion()
  await page.mouse.move(1250, 590)
  await page.evaluate(() => window.__nearDeskQA.arm())
  await page.mouse.down()
  await page.evaluate(() => window.__nearDeskQA.phase('move'))
  await movePointer(page, 132, 1000 / 60, f => [1250 - Math.PI * f / (.005 * 4), 590])
  await page.evaluate(() => window.__nearDeskQA.phase('release'))
  await page.mouse.up()
  await waitForRest(page)
  const probe = await page.evaluate(() => window.__nearDeskQA.finish())
  const after = await quaternion()
  const dot = Math.abs(before.reduce((sum, value, i) => sum + value * after[i], 0))
  const angle = Math.acos(Math.min(1, dot)) * 360 / Math.PI
  assert.ok(angle > 40 && angle < 50, '从正面实际环视约 45°')
  return { angle, moving: movingStats(probe), probe }
}

async function carry(page, id, flower, label) {
  await waitForRest(page)
  const original = await page.evaluate(subject => {
    const { world, read } = window.__coreInspect
    const root = world.flowers.get(subject) || world[subject]
    return { position: root.position.toArray(), history: read().history.present }
  }, id)
  const grip = await visibleDeskPoint(page, id, flower ? 'part-stem' : undefined)
  assert.ok(grip, '花瓶或花枝有可用真实鼠标拿起的位置')
  const [start, end] = await deskMouseTargets(page, id, grip, flower ? [[-.34, .13], [-.24, .17]] : [[-.28, .16], [.26, .16]], flower)
  await page.mouse.move(grip.x, grip.y)
  await page.evaluate(() => window.__nearDeskQA.arm())
  await page.mouse.down()
  await page.mouse.up()
  await activeDraw(page, id)
  await page.evaluate(() => window.__nearDeskQA.phase('move'))
  const point = f => [start.x + (end.x - start.x) * f, start.y + (end.y - start.y) * f]
  await movePointer(page, 73, 13, t => point((1 - Math.cos(t * Math.PI * 5)) / 2))
  await page.evaluate(subject => window.__nearDeskQA.armShot(subject), id)
  await page.mouse.move(...point(.55))
  await page.waitForFunction(() => window.__nearDeskQA.hasShot(), null, { timeout: 5000 })
  const { frame: liveFrame, png } = await page.evaluate(() => window.__nearDeskQA.takeShot())
  const heldImage = label + '-held.png'
  await writeFile(resolve(output, heldImage), Buffer.from(png, 'base64'))
  assert.equal(liveFrame.active, id)
  assert.ok(!liveFrame.resting && liveFrame.moveToDrawMs >= 0, '画面来自真实移动后的非静止帧')
  await page.evaluate(() => window.__nearDeskQA.phase('place'))
  await page.mouse.click(end.x, end.y)
  await page.waitForFunction(() => !window.__coreInspect.world.active, null, { timeout: 6500 })
  const placed = await page.evaluate(subject => {
    const { read, world } = window.__coreInspect
    const state = read()
    const root = world.flowers.get(subject) || world[subject]
    return { position: root.position.toArray(), history: state.history.present, tool: state.tool }
  }, id)
  const branch = placed.history.flowers.find(value => value.id === id)
  const priorBranch = original.history.flowers.find(value => value.id === id)
  const destination = flower ? branch?.table : [placed.history.vase.x, placed.position[1], placed.history.vase.z - .025]
  assert.ok(destination && Math.hypot(destination[0] - original.position[0], destination[2] - original.position[2]) > .06, '物件在新位置落桌')
  if (flower) {
    assert.equal(branch.location, 'table')
    assert.equal(branch.length, priorBranch.length, '移动不裁剪花材')
    assert.equal(placed.tool, false, '移动不打开剪刀')
    assert.deepEqual(placed.history.flowers.filter(value => value.id !== id),
      original.history.flowers.filter(value => value.id !== id), '其他花材保持原样')
  }
  await waitForRest(page)
  const probe = await page.evaluate(() => window.__nearDeskQA.finish())
  const placedImage = await screenshot(page, label + '-placed')
  await page.keyboard.press('Control+z')
  const undone = await page.evaluate(() => window.__coreInspect.read().history.present)
  assert.deepEqual(undone, original.history, '原有撤销规则仍可恢复放置前的桌面')
  return { ...summarize(probe, id), images: { held: heldImage, placed: placedImage }, liveFrame, destination, probe }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: gpuArguments() })

async function measure(label, build, sceneId) {
  console.log('[' + label + '] ' + sceneId + ' opening offline ' + build.sha256.slice(0, 10))
  const context = await browser.newContext({ offline: true, viewport, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const errors = []
  const requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/Shader Error|WebGL: INVALID|WebGLProgram/.test(message.text())) errors.push(message.text())
  })
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  try {
    await page.addInitScript(() => { window.flowerCoreReview = true })
    const opened = performance.now()
    await page.goto(pathToFileURL(build.play).href, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.getByRole('group', { name: '选择场景' }).waitFor({ timeout: 15000 })
    const click = name => page.getByRole('button', { name, exact: true }).click({ timeout: 30000 })
    const selected = performance.now()
    await click(sceneNames[sceneId])
    await page.locator('main[data-core-ready="true"]').waitFor({ timeout: 60000 })
    const ready = performance.now()
    const gpu = verifyGpu(await page.evaluate(() => {
      const gl = window.__coreInspect.renderer.getContext()
      const info = gl.getExtension('WEBGL_debug_renderer_info')
      return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
    }))
    await page.evaluate(installProbe)
    const turn = await orbit(page)
    await click('开始插花')
    await click('准备花材')
    await click('用这些花材开始备席')
    await page.locator('main[data-stage="prepare"]').waitFor({ timeout: 15000 })
    const vase = await carry(page, 'vase', false, label + '-' + sceneId + '-vase')
    await click('操作帮助')
    await click('取出杯中花草')
    await click('完成备席')
    await click('略过注水')
    await click('看好了，开始修剪')
    await page.locator('main[data-stage="trim"]').waitFor({ timeout: 15000 })
    const legacyMove = page.getByRole('button', { name: '移动花材', exact: true })
    if (await legacyMove.isVisible()) await legacyMove.click()
    const flowerId = await page.evaluate(() => window.__coreInspect.read().history.present.flowers[0].id)
    const flower = await carry(page, flowerId, true, label + '-' + sceneId + '-flower')
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [], '离线包不发出 HTTP 请求')
    if (label === 'after' && process.env.FLOWER_REQUIRE_STABLE_OUTPUT === '1') {
      for (const value of [vase, flower]) {
        assert.equal(value.buffers.length, 1, '点击、移动、放下过程保持输出缓冲尺寸')
        assert.equal(value.canvasSizeMutations, 0, '没有重建可见 canvas')
      }
    }
    const minimumDeskRatio = Number(process.env.FLOWER_MIN_DESK_RATIO ?? 0)
    if (label === 'after' && minimumDeskRatio > 0) {
      for (const subject of [vase, flower]) {
        assert.ok(subject.liveFrame.deskRatioExplicit && subject.liveFrame.deskRenderRatio >= minimumDeskRatio,
          '拖动实拍达到所需桌面像素密度')
        assert.ok(subject.moving.explicitDeskRatioFrames > 0 && subject.moving.deskRenderRatios[0] >= minimumDeskRatio,
          '连续移动过程中保持所需桌面像素密度')
      }
    }
    const result = { label, sceneId, sha256: build.sha256, gpu, selectorMs: selected - opened, readyMs: ready - selected, orbit: turn, vase, flower }
    await writeFile(resolve(output, label + '-' + sceneId + '.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify({
      label, sceneId, gpu, readyMs: Math.round(result.readyMs),
      orbit: { degrees: turn.angle, p95: turn.moving.p95Ms, ratio: turn.moving.renderRatios },
      vase: { click: vase.eventToObjectSubmissionMs, p95: vase.moving.p95Ms, deskRatio: vase.liveFrame.deskRenderRatio, cache: vase.reusedOnPickup, buffers: vase.buffers },
      flower: { click: flower.eventToObjectSubmissionMs, p95: flower.moving.p95Ms, deskRatio: flower.liveFrame.deskRenderRatio, cache: flower.reusedOnPickup, buffers: flower.buffers },
    }))
    const { probe: vaseProbe, ...vaseSummary } = vase
    const { probe: flowerProbe, ...flowerSummary } = flower
    const { probe: orbitProbe, ...orbitSummary } = turn
    return { ...result, orbit: orbitSummary, vase: vaseSummary, flower: flowerSummary }
  } finally {
    await context.close()
  }
}

try {
  const results = []
  const reverse = process.env.FLOWER_REVERSE_ORDER === '1'
  for (const sceneId of sceneIds) {
    let before, after
    if (reverse) {
      after = await measure('after', afterBuild, sceneId)
      before = await measure('before', beforeBuild, sceneId)
    } else {
      before = await measure('before', beforeBuild, sceneId)
      after = await measure('after', afterBuild, sceneId)
    }
    assert.equal(before.gpu, after.gpu, '前后使用同一显卡')
    const differences = { orbit: { movingP95Ms: after.orbit.moving.p95Ms - before.orbit.moving.p95Ms } }
    for (const key of ['vase', 'flower']) differences[key] = {
      clickMs: after[key].pointerdownToObjectDrawMs - before[key].pointerdownToObjectDrawMs,
      movingP95Ms: after[key].moving.p95Ms - before[key].moving.p95Ms,
      liveDeskRatio: after[key].liveFrame.deskRenderRatio - before[key].liveFrame.deskRenderRatio,
    }
    results.push({ before, after, differences })
    await writeFile(resolve(output, 'report.json'), JSON.stringify({
      viewport, offline: true, order: reverse ? 'candidate-first' : 'reference-first',
      timing: 'trusted pointer to WebGL draw submission, not physical GPU presentation', results,
    }, null, 2))
  }
} finally {
  await browser.close()
}
