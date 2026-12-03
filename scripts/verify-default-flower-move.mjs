import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { gpuArguments, verifyGpu } from './browser-gpu.mjs'
import { deskMouseTargets, visibleDeskPoint } from './desk-mouse-targets.mjs'

const folder = resolve(process.env.FLOWER_DELIVERY || '../../art/deliverables/flower-pick-default-move-review')
const output = resolve(process.env.FLOWER_VALIDATION || resolve(folder, 'validation/default-flower-move'))
const play = resolve(folder, 'play.html')
const build = JSON.parse(await readFile(resolve(folder, 'build.json'), 'utf8'))
const sha256 = createHash('sha256').update(await readFile(play)).digest('hex')
assert.equal(sha256, build.sha256, '验证与构建清单一致的离线包')
await mkdir(output, { recursive: true })

const viewport = { width: 1182, height: 676 }
const scenes = { bamboo: '竹林清风', creek: '溪畔观流' }
const sceneIds = [...new Set((process.env.FLOWER_SCENES || 'bamboo,creek').split(/[\s,]+/).filter(Boolean))]
assert.ok(sceneIds.length && sceneIds.every(id => Object.hasOwn(scenes, id)), 'FLOWER_SCENES 只接受 bamboo,creek')
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: gpuArguments() })

const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click({ timeout: 30000 })
const read = page => page.evaluate(() => window.__coreInspect.read())
const stage = (page, name) => page.locator('main[data-stage="' + name + '"]').waitFor({ timeout: 15000 })

async function movingRail(page, pressed) {
  const control = page.locator('.ritual-heading').getByRole('button', { name: '移动花材', exact: true })
  await control.and(page.locator('[aria-pressed="' + pressed + '"]')).waitFor({ timeout: 6500 })
  const box = await control.boundingBox()
  const size = page.viewportSize()
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width < size.width * .40, '移动花材控制在固定左侧')
  return box
}

function sameRail(before, after, label) {
  assert.ok(['x', 'y', 'width', 'height'].every(key => Math.abs(before[key] - after[key]) <= 1), label)
}

async function moveByDefault(page, stageId) {
  const rail = await movingRail(page, true)
  const before = await read(page)
  assert.equal(before.ritual.stage, stageId)
  assert.equal(before.held, null)
  assert.equal(before.tool, false)
  const flower = before.history.present.flowers.find(item => item.location === 'table')
  assert.ok(flower, '备席后桌上有花材')
  const origin = await page.evaluate(id => window.__coreInspect.world.flowers.get(id).position.toArray(), flower.id)
  const grip = await visibleDeskPoint(page, flower.id, 'part-stem')
  assert.ok(grip, '玩家可点到桌面花枝')
  const destination = origin[0] < -.05 ? [.16, .16] : [-.27, .18]
  const [target] = await deskMouseTargets(page, flower.id, grip, [destination], true)
  await page.mouse.click(grip.x, grip.y)
  await page.waitForFunction(id => {
    const { world, read } = window.__coreInspect
    const state = read()
    return world.active?.id === id && world.active.kind === 'carry' && !state.held && !state.tool
  }, flower.id, { timeout: 6500 })
  sameRail(rail, await movingRail(page, true), stageId + ' 拿着花材时左侧按钮保持位置')

  await page.mouse.move(target.x, target.y, { steps: 10 })
  const held = await page.evaluate(id => window.__coreInspect.world.flowers.get(id).position.toArray(), flower.id)
  assert.ok(Math.hypot(held[0] - origin[0], held[2] - origin[2]) > .06, '浮起的花材实际跟随鼠标')
  await page.mouse.click(target.x, target.y)
  await page.waitForFunction(() => !window.__coreInspect.world.active, null, { timeout: 6500 })
  const after = await read(page)
  const placed = after.history.present.flowers.find(item => item.id === flower.id)
  assert.equal(placed.location, 'table')
  assert.equal(placed.length, flower.length)
  assert.equal(after.tool, false)
  assert.equal(after.held, null)
  assert.ok(placed.table, '放下后记录了明确落点')
  const moved = Math.hypot(placed.table[0] - origin[0], placed.table[2] - origin[2])
  assert.ok(moved > .06, '默认模式真实放到新桌面位置')
  assert.deepEqual(after.history.present.flowers.filter(item => item.id !== flower.id),
    before.history.present.flowers.filter(item => item.id !== flower.id), '只移动所持花材')
  await page.keyboard.press('Control+z')
  assert.deepEqual((await read(page)).history.present, before.history.present, '一次撤销还原桌面')
  sameRail(rail, await movingRail(page, true), stageId + ' 放下并撤销后左侧按钮保持位置')
  return { id: flower.id, movedMetres: moved, rail }
}

async function focusBar(page) {
  const bar = page.locator('main[data-stage="observe"] .core-context[data-held-card="true"]')
  await bar.waitFor({ timeout: 6500 })
  for (const name of ['花枝左转', '花枝右转', '放回']) {
    assert.ok(await bar.getByRole('button', { name, exact: true }).isEnabled(), '赏花三个操作均可点击')
  }
  const geometry = await bar.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const controls = [...element.querySelectorAll('button')].map(control => control.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.height > 0).sort((a, b) => a.left - b.left)
    const [first, second, third] = controls
    const leftSpace = first && first.left - bounds.left
    const rightSpace = third && bounds.right - third.right
    return {
      width: bounds.width, height: bounds.height, count: controls.length, leftSpace, rightSpace,
      leftInset: parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth),
      rightInset: parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth),
      withinViewport: bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
      singleRow: !!third && Math.abs(first.top - second.top) <= 2 && Math.abs(third.top - second.top) <= 2,
      controlHeights: controls.map(rect => rect.height),
    }
  })
  assert.equal(geometry.count, 3)
  assert.ok(geometry.withinViewport && geometry.singleRow, '赏花工具条三颗按钮并排可见')
  assert.ok(geometry.leftSpace <= geometry.leftInset + 8 && geometry.rightSpace <= geometry.rightInset + 8,
    '赏花工具条贴合按钮内容，边缘无大片空白 ' + JSON.stringify(geometry))
  return geometry
}

async function run(sceneId) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, offline: true })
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
    await page.goto(pathToFileURL(play).href, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await click(page, scenes[sceneId])
    await page.locator('main[data-core-ready="true"]').waitFor({ timeout: 60000 })
    const gpu = verifyGpu(await page.evaluate(() => {
      const gl = window.__coreInspect.renderer.getContext()
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      return gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
    }))
    for (const name of ['开始插花', '准备花材', '用这些花材开始备席', '操作帮助',
      '取出杯中花草', '完成备席', '略过注水']) await click(page, name)
    await stage(page, 'observe')
    await page.waitForTimeout(500)
    const observe = await moveByDefault(page, 'observe')

    await page.getByRole('button', { name: /^(开始|重新)赏花$/ }).click({ timeout: 15000 })
    await page.waitForFunction(() => Boolean(window.__coreInspect.read().held), null, { timeout: 6500 })
    sameRail(observe.rail, await movingRail(page, false), '主动赏花时仍保留固定左侧位置')
    const observeBar = await focusBar(page)
    await page.waitForTimeout(450)
    const image = sceneId + '-observe-actions.png'
    await page.screenshot({ path: resolve(output, image), timeout: 20000 })
    let narrowBar
    if (process.env.FLOWER_CHECK_NARROW === '1') {
      await page.setViewportSize({ width: 390, height: 844 })
      narrowBar = await focusBar(page)
      assert.ok(narrowBar.controlHeights.every(height => height >= 44), '窄屏赏花按钮可触按')
      await page.setViewportSize(viewport)
    }
    await click(page, '放回')
    await page.waitForFunction(() => !window.__coreInspect.read().held, null, { timeout: 6500 })
    sameRail(observe.rail, await movingRail(page, true), '赏花放回后恢复默认移动')
    await click(page, '重新赏花')
    await page.waitForFunction(() => Boolean(window.__coreInspect.read().held), null, { timeout: 6500 })
    sameRail(observe.rail, await movingRail(page, false), '重新赏花时仍保留固定左侧位置')
    await click(page, '移动花材')
    sameRail(observe.rail, await movingRail(page, true), '左侧按钮可退出赏花并恢复移动')
    await page.waitForFunction(() => !window.__coreInspect.read().held, null, { timeout: 6500 })

    await click(page, '看好了，开始修剪')
    await stage(page, 'trim')
    await page.waitForTimeout(500)
    const trim = await moveByDefault(page, 'trim')
    sameRail(observe.rail, trim.rail, '第二、第三式使用同一固定左侧轨道位置')
    const cut = button(page, '裁剪')
    assert.ok(await cut.isEnabled(), '默认移动时可主动选择裁剪')
    const carried = await visibleDeskPoint(page, trim.id, 'part-stem')
    assert.ok(carried, '开剪前可在桌面点中这一枝')
    await page.mouse.click(carried.x, carried.y)
    await page.waitForFunction(id => window.__coreInspect.world.active?.id === id &&
      window.__coreInspect.world.active.kind === 'carry', trim.id, { timeout: 6500 })
    await cut.click({ timeout: 15000 })
    await movingRail(page, false)
    await page.waitForFunction(id => {
      const state = window.__coreInspect.read()
      return state.held === id && state.tool
    }, trim.id, { timeout: 6500 })
    sameRail(trim.rail, await movingRail(page, false), '裁剪时左侧按钮位置保持')
    await click(page, '移动花材')
    await movingRail(page, true)
    await page.waitForFunction(() => {
      const state = window.__coreInspect.read()
      return !state.held && !state.tool
    }, null, { timeout: 6500 })
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [], '离线验收无 HTTP 请求')
    return { sceneId, gpu, observe, trim, observeBar, narrowBar, image }
  } finally {
    await context.close()
  }
}

try {
  const results = []
  for (const sceneId of sceneIds) {
    const result = await run(sceneId)
    results.push(result)
    await writeFile(resolve(output, 'report.json'), JSON.stringify({ sha256, viewport, offline: true, results }, null, 2))
    console.log(JSON.stringify(result))
  }
} finally {
  await browser.close()
}
