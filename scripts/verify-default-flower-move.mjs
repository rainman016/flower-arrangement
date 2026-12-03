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
const deskViewport = { width: 1280, height: 587 }
const narrowViewport = { width: 390, height: 844 }
const scenes = { bamboo: '竹林清风', creek: '溪畔观流' }
const sceneIds = [...new Set((process.env.FLOWER_SCENES || 'bamboo,creek').split(/[\s,]+/).filter(Boolean))]
assert.ok(sceneIds.length && sceneIds.every(id => Object.hasOwn(scenes, id)), 'FLOWER_SCENES 只接受 bamboo,creek')
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: gpuArguments() })

const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click({ timeout: 30000 })
const read = page => page.evaluate(() => window.__coreInspect.read())
const stage = (page, name) => page.locator('main[data-stage="' + name + '"]').waitFor({ timeout: 15000 })
const deskAction = page => page.locator('.desk-flower-trigger')

async function noMoveButton(page) {
  assert.equal(await button(page, '移动花材').count(), 0, '默认移动无需额外的移动按钮')
}

function sameBox(before, after, label) {
  assert.ok(['x', 'y', 'width', 'height'].every(key => Math.abs(before[key] - after[key]) <= 1), label)
}

async function deskActionBox(page, label) {
  const control = deskAction(page)
  await control.waitFor({ timeout: 6500 })
  assert.equal((await control.textContent()).trim(), label)
  assert.ok(await control.isEnabled(), '持花时可以直接点' + label)
  const box = await control.boundingBox()
  const { width, height } = page.viewportSize()
  assert.ok(box && box.height >= 44 && box.x >= 0 && box.y >= 0 &&
    box.x + box.width <= width && box.y + box.height <= height, label + '按钮完整可见且可触按')
  const x = (box.x + box.width / 2) / width
  const y = (box.y + box.height / 2) / height
  assert.ok(y >= .72 && y <= .88, label + '按钮在桌面左下的标注高度')
  assert.ok(width <= 680 ? x < .3 : x >= .234 && x <= .35, label + '按钮在桌面左下的标注列')
  assert.ok(await control.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }), label + '按钮未被桌面或浮层遮住')
  return box
}

async function waitForCarry(page, id) {
  await page.waitForFunction(id => {
    const { world, read } = window.__coreInspect
    const state = read()
    return world.active?.id === id && world.active.kind === 'carry' && !state.held && !state.tool
  }, id, { timeout: 6500 })
}

async function pickFlower(page, id) {
  await page.evaluate(() => { delete window.__flowerPickProbe })
  await page.waitForFunction(id => {
    const { world, camera, read } = window.__coreInspect
    const root = world.flowers.get(id)
    if (!root || world.active || read().held) return false
    const pose = [...root.position.toArray(), ...root.quaternion.toArray(), ...camera.matrixWorld.elements]
      .map(value => Math.round(value * 1e6)).join()
    const previous = window.__flowerPickProbe
    window.__flowerPickProbe = { pose, frames: previous?.pose === pose ? previous.frames + 1 : 0 }
    return window.__flowerPickProbe.frames >= 3
  }, id, { timeout: 6500 })
  const grip = await visibleDeskPoint(page, id, 'part-stem')
  assert.ok(grip, '可以点中桌面的这一枝花')
  await page.mouse.click(grip.x, grip.y)
  await waitForCarry(page, id)
}

async function moveByDefault(page, stageId) {
  const action = deskAction(page)
  const label = stageId === 'observe' ? '赏花' : '裁剪'
  await action.waitFor({ state: 'detached', timeout: 6500 })
  await noMoveButton(page)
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
  await waitForCarry(page, flower.id)
  const buttonBeforeMove = await deskActionBox(page, label)
  await noMoveButton(page)

  await page.mouse.move(target.x, target.y, { steps: 10 })
  sameBox(buttonBeforeMove, await deskActionBox(page, label), label + '按钮在桌面移花时保持位置')
  const held = await page.evaluate(id => window.__coreInspect.world.flowers.get(id).position.toArray(), flower.id)
  assert.ok(Math.hypot(held[0] - origin[0], held[2] - origin[2]) > .06, '浮起的花材实际跟随鼠标')
  await page.mouse.click(target.x, target.y)
  await page.waitForFunction(() => !window.__coreInspect.world.active, null, { timeout: 6500 })
  await action.waitFor({ state: 'detached', timeout: 6500 })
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
  await page.waitForFunction(({ id, origin }) => {
    const position = window.__coreInspect.world.flowers.get(id).position
    return Math.hypot(position.x - origin[0], position.z - origin[2]) < .002
  }, { id: flower.id, origin }, { timeout: 6500 })
  await action.waitFor({ state: 'detached', timeout: 6500 })
  await noMoveButton(page)
  return { id: flower.id, movedMetres: moved }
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
    await page.setViewportSize(deskViewport)
    await page.waitForTimeout(500)
    await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
    await noMoveButton(page)
    const idleImage = sceneId + '-observe-idle.png'
    await page.screenshot({ path: resolve(output, idleImage), timeout: 20000 })
    const observe = await moveByDefault(page, 'observe')

    const beforeInspect = (await read(page)).history.present
    const flower = beforeInspect.flowers.find(item => item.id !== observe.id && item.location === 'table')
    assert.ok(flower, '使用非默认花枝验证赏花会拿近当前手中的一枝')
    const grip = await visibleDeskPoint(page, flower.id, 'part-stem')
    assert.ok(grip, '可以点中准备拿起赏花的花枝')
    const [target] = await deskMouseTargets(page, flower.id, grip, [[.16, .16]], true)
    await page.mouse.click(grip.x, grip.y)
    await waitForCarry(page, flower.id)
    const buttonWhileHeld = await deskActionBox(page, '赏花')
    await page.mouse.move(target.x, target.y, { steps: 8 })
    sameBox(buttonWhileHeld, await deskActionBox(page, '赏花'), '拿起并移动花材时赏花按钮保持位置')
    const buttonImage = sceneId + '-observe-button.png'
    await page.screenshot({ path: resolve(output, buttonImage), timeout: 20000 })
    await click(page, '赏花')
    await page.waitForFunction(id => {
      const { world, read } = window.__coreInspect
      return world.active?.kind !== 'carry' && read().held === id && !read().tool
    }, flower.id, { timeout: 6500 })
    assert.deepEqual((await read(page)).history.present, beforeInspect, '赏花点击没有在桌面落下花枝')
    await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
    await noMoveButton(page)
    const observeBar = await focusBar(page)
    await page.waitForTimeout(450)
    const image = sceneId + '-observe-actions.png'
    await page.screenshot({ path: resolve(output, image), timeout: 20000 })
    await click(page, '放回')
    await page.waitForFunction(() => !window.__coreInspect.read().held, null, { timeout: 6500 })
    await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
    assert.deepEqual((await read(page)).history.present, beforeInspect, '赏花放回保留原来的桌面摆放')
    await pickFlower(page, flower.id)
    sameBox(buttonWhileHeld, await deskActionBox(page, '赏花'), '再次拿起花枝时按钮出现在同一个位置')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.__coreInspect.world.active, null, { timeout: 6500 })
    await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
    assert.deepEqual((await read(page)).history.present, beforeInspect, 'Esc 取消移动保留原来的桌面摆放')

    let narrowBar, narrowButton
    if (process.env.FLOWER_CHECK_NARROW === '1') {
      await pickFlower(page, flower.id)
      await page.setViewportSize(narrowViewport)
      narrowButton = await deskActionBox(page, '赏花')
      await click(page, '赏花')
      await page.waitForFunction(id => window.__coreInspect.read().held === id, flower.id, { timeout: 6500 })
      await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
      narrowBar = await focusBar(page)
      assert.ok(narrowBar.controlHeights.every(height => height >= 44), '窄屏赏花工具条可触按')
      await click(page, '放回')
      await page.waitForFunction(() => !window.__coreInspect.read().held, null, { timeout: 6500 })
      await deskAction(page).waitFor({ state: 'detached', timeout: 6500 })
    }

    await page.setViewportSize(deskViewport)
    await click(page, '看好了，开始修剪')
    await stage(page, 'trim')
    await page.waitForTimeout(500)
    const trim = await moveByDefault(page, 'trim')
    await pickFlower(page, trim.id)
    const cut = deskAction(page)
    const trimButtonWhileHeld = await deskActionBox(page, '裁剪')
    sameBox(buttonWhileHeld, trimButtonWhileHeld, '同一宽屏中赏花和裁剪按钮的位置及尺寸一致')
    const trimButtonImage = sceneId + '-trim-button.png'
    await page.screenshot({ path: resolve(output, trimButtonImage), timeout: 20000 })
    let narrowTrimButton
    if (narrowButton) {
      await page.setViewportSize(narrowViewport)
      narrowTrimButton = await deskActionBox(page, '裁剪')
      sameBox(narrowButton, narrowTrimButton, '同一窄屏中赏花和裁剪按钮的位置及触按尺寸一致')
    }
    await cut.click({ timeout: 15000 })
    await page.waitForFunction(id => {
      const state = window.__coreInspect.read()
      return state.held === id && state.tool
    }, trim.id, { timeout: 6500 })
    await cut.waitFor({ state: 'detached', timeout: 6500 })
    const trimTools = page.locator('.core-context[data-held-card="true"] .desk-trim-actions')
    await trimTools.waitFor({ timeout: 6500 })
    for (const name of ['收剪', '选剪口', '整枝放到桌边']) {
      const tool = trimTools.getByRole('button', { name, exact: true })
      assert.ok(await tool.isEnabled(), '近看时可以使用' + name)
      assert.ok(await tool.evaluate(element => {
        const rect = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }), name + '在近看工具条中可直接点击')
    }
    await trimTools.getByRole('button', { name: '收剪', exact: true }).click({ timeout: 15000 })
    await page.waitForFunction(id => {
      const state = window.__coreInspect.read()
      return state.held === id && !state.tool
    }, trim.id, { timeout: 6500 })
    await cut.waitFor({ state: 'detached', timeout: 6500 })
    await trimTools.getByRole('button', { name: '裁剪', exact: true }).click({ timeout: 15000 })
    await page.waitForFunction(() => window.__coreInspect.read().tool, null, { timeout: 6500 })
    await click(page, '放回')
    await page.waitForFunction(() => {
      const state = window.__coreInspect.read()
      return !state.held && !state.tool
    }, null, { timeout: 6500 })
    await cut.waitFor({ state: 'detached', timeout: 6500 })
    await noMoveButton(page)
    await page.setViewportSize(deskViewport)
    await pickFlower(page, trim.id)
    await cut.waitFor({ timeout: 6500 })
    await cut.click({ timeout: 15000 })
    await click(page, '整枝放到桌边')
    await cut.waitFor({ state: 'detached', timeout: 6500 })
    await pickFlower(page, trim.id)
    await cut.waitFor({ timeout: 6500 })
    await page.keyboard.press('Escape')
    await cut.waitFor({ state: 'detached', timeout: 6500 })
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [], '离线验收无 HTTP 请求')
    return { sceneId, gpu, observe, trim, observedWhileMoving: flower.id, buttonWhileHeld, trimButtonWhileHeld,
      narrowButton, narrowTrimButton, observeBar, narrowBar, idleImage, buttonImage, trimButtonImage, image }
  } finally {
    await context.close()
  }
}

try {
  const results = []
  for (const sceneId of sceneIds) {
    const result = await run(sceneId)
    results.push(result)
    await writeFile(resolve(output, 'report.json'), JSON.stringify({ sha256, viewport, deskViewport, offline: true, results }, null, 2))
    console.log(JSON.stringify(result))
  }
} finally {
  await browser.close()
}
