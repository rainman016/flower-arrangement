import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: { delivery: { type: 'string' }, sha: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } },
})
if (flags.help) {
  console.log('node scripts/check-desk-render-acceptance.mjs [--delivery <离线包目录>] [--sha <SHA-256>] [--json] <报告.json> ...')
  process.exit(0)
}

const sceneNames = { bamboo: '竹林', creek: '溪畔' }
const subjects = { vase: '花瓶', flower: '花材' }
const limits = { deskRatio: .95, clickMs: 50, movingP50Ms: 20, movingP95Ms: 25, orbitP95Ms: 34, startupPairs: 3 }
const shaPattern = /^[0-9a-f]{64}$/i
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const hash = data => createHash('sha256').update(data).digest('hex')
const round = value => Number(value.toFixed(3))
const gates = []
const sources = []
const seen = new Set()
const rows = []
let expectedSha = flags.sha?.toLowerCase()
let packageVerified = false

function status(name, result, detail, data = {}) {
  gates.push({ name, status: result, detail, ...data })
}

if (expectedSha && !shaPattern.test(expectedSha)) {
  status('候选指纹', 'failed', '--sha 需要完整的 SHA-256 指纹')
}
if (flags.delivery) {
  const folder = resolve(flags.delivery)
  try {
    const manifest = JSON.parse(await readFile(resolve(folder, 'build.json'), 'utf8'))
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(resolve(folder, 'play.html'))) digest.update(chunk)
    const actualSha = digest.digest('hex')
    packageVerified = actualSha === manifest.sha256?.toLowerCase() && (!expectedSha || expectedSha === actualSha)
    status('候选离线包', packageVerified ? 'passed' : 'failed',
      packageVerified ? 'play.html、build.json 和指定指纹一致' : 'play.html、build.json 或指定指纹不一致',
      { folder, sha256: actualSha })
    expectedSha = actualSha
  } catch (error) {
    status('候选离线包', 'pending', '无法读取离线包和构建指纹', { folder, error: error.message })
  }
} else {
  status('候选离线包', 'pending', '正式验收需用 --delivery 校验实际试玩文件')
}

const files = positionals.length ? positionals : flags.delivery ? [resolve(flags.delivery, 'validation/near-desk-response/report.json')] : []
if (!files.length) status('测试报告', 'pending', '请提供验收报告 JSON 的路径')
for (const file of files) {
  const path = resolve(file)
  try {
    const bytes = await readFile(path)
    const digest = hash(bytes)
    if (seen.has(digest)) continue
    seen.add(digest)
    const report = JSON.parse(bytes)
    if (report.offline !== true || !Array.isArray(report.results) || !report.results.length) {
      status('测试报告', 'pending', '缺少离线前后对照结果', { file: path })
      continue
    }
    sources.push(path)
    for (const pair of report.results) rows.push({ ...pair, viewport: report.viewport, file: path })
  } catch (error) {
    status('测试报告', 'pending', '无法读取验收报告', { file: path, error: error.message })
  }
}

expectedSha ??= rows.find(row => shaPattern.test(row.after?.sha256 ?? ''))?.after.sha256.toLowerCase()
const measured = rows.filter(row => {
  const { after, before, viewport, file } = row
  if (!after || !Object.hasOwn(sceneNames, after.sceneId) || !shaPattern.test(after.sha256 ?? '')) {
    status('报告身份', 'pending', '缺少候选场景或完整构建指纹', { file })
    return false
  }
  if (after.sha256.toLowerCase() !== expectedSha) {
    status('报告身份', 'failed', '候选构建和验收指纹不一致', { file, reportedSha256: after.sha256 })
    return false
  }
  if (!after.gpu || before?.gpu !== after.gpu || before?.sceneId !== after.sceneId ||
      !viewport?.width || !viewport?.height) {
    status('测试条件', 'pending', '缺少同景同显卡对照或有效视口', { file })
    return false
  }
  if (!/Intel.*UHD/i.test(after.gpu) || viewport.width !== 1536 || viewport.height !== 1024) {
    status('测试条件', 'pending', '正式验收使用实机 Intel UHD 与 1536×1024 视口', { file, gpu: after.gpu, viewport })
    return false
  }
  return true
})
const conditions = [...new Set(measured.map(row => row.after.gpu + ' / ' + row.viewport.width + '×' + row.viewport.height))]
if (conditions.length !== 1) {
  status('测试条件', conditions.length ? 'failed' : 'pending', conditions.length ? '报告使用了不同显卡或测试视口' : '缺少可比的实机结果', { conditions })
}

function median(list) {
  const values = [...list].sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function numeric(name, list, limit, unit, aggregate = median, minimum = false) {
  const values = list.filter(number)
  const value = values.length ? aggregate(values) : null
  const passes = value !== null && (minimum ? value >= limit : value <= limit)
  const result = value !== null && !passes ? 'failed' : !values.length || values.length !== list.length ? 'pending' : 'passed'
  const op = minimum ? '≥' : '≤'
  const label = value === null ? '无实测值' : round(value) + ' ' + unit
  status(name, result, label + '（' + op + ' ' + limit + ' ' + unit + '）',
    { value, limit, evaluated: values.length, samples: list.length })
}

function deskRatio(value) {
  const motion = value?.moving
  const frame = value?.liveFrame
  if (!Number.isInteger(motion?.count) || motion.count < 1 || motion.explicitDeskRatioFrames !== motion.count ||
      !Array.isArray(motion.deskRenderRatios) || !motion.deskRenderRatios.length || !motion.deskRenderRatios.every(number) ||
      frame?.deskRatioExplicit !== true || frame.resting !== false ||
      !number(frame.moveToDrawMs) || !number(frame.deskRenderRatio)) return null
  return Math.min(frame.deskRenderRatio, ...motion.deskRenderRatios)
}

function sizeChanges(value) {
  const buffers = value?.buffers
  const mutations = value?.canvasSizeMutations
  if (!Array.isArray(buffers) || !buffers.length || !Number.isInteger(mutations) || mutations < 0) return null
  return Math.max(new Set(buffers).size - 1, mutations)
}

function compareStartup(name, runs, field) {
  const paired = runs.filter(row => shaPattern.test(row.before?.sha256 ?? '') && row.before.sha256.toLowerCase() !== expectedSha &&
    number(row.before[field]) && number(row.after[field]))
  const baseline = [...new Set(paired.map(row => row.before.sha256.toLowerCase()))]
  if (paired.length < limits.startupPairs || baseline.length !== 1) {
    status(name, 'pending', '需要至少 3 组使用同一旧版指纹的前后实测', { pairs: paired.length, baseline })
    return
  }
  const beforeMs = median(paired.map(row => row.before[field]))
  const afterMs = median(paired.map(row => row.after[field]))
  const budgetMs = Math.max(beforeMs * .10, 600)
  status(name, afterMs <= beforeMs + budgetMs ? 'passed' : 'failed',
    round(beforeMs) + ' → ' + round(afterMs) + ' ms（允许增加 ' + round(budgetMs) + ' ms）',
    { pairs: paired.length, baseline: baseline[0], beforeMs, afterMs, budgetMs })
}

for (const [scene, sceneName] of Object.entries(sceneNames)) {
  const runs = measured.filter(row => row.after.sceneId === scene)
  for (const [kind, subject] of Object.entries(subjects)) {
    const samples = runs.map(row => row.after[kind])
    const label = sceneName + '・' + subject + ' '
    numeric(label + '拖动桌面比例', samples.map(deskRatio), limits.deskRatio, '×', values => Math.min(...values), true)
    numeric(label + '点击至绘制提交', samples.map(op => op?.eventToObjectSubmissionMs), limits.clickMs, 'ms', values => Math.max(...values))
    numeric(label + '移动 P50', samples.map(op => op?.moving?.p50Ms), limits.movingP50Ms, 'ms')
    numeric(label + '移动 P95', samples.map(op => op?.moving?.p95Ms), limits.movingP95Ms, 'ms')
    numeric(label + '输出画布尺寸变化', samples.map(sizeChanges), 0, '次', values => Math.max(...values))
  }
  numeric(sceneName + '・环视 P95', runs.map(row => row.after.orbit?.moving?.p95Ms), limits.orbitP95Ms, 'ms')
  compareStartup(sceneName + '・选景到可玩', runs, 'readyMs')
  if (runs.some(row => number(row.after.prepareMs) || number(row.before.prepareMs))) compareStartup(sceneName + '・进入备席', runs, 'prepareMs')
}

const result = gates.some(gate => gate.status === 'failed') ? 'failed' : gates.some(gate => gate.status === 'pending') ? 'pending' : 'passed'
const receipt = {
  status: result, candidateSha256: expectedSha ?? null, acceptedSha256: result === 'passed' ? expectedSha : null,
  packageVerified, sources, conditions,
  aggregation: '每景每项操作计算。拖动清晰度取全部有效帧和拖动实拍的最低比例，点击时延及尺寸变化取全部试次最大值。移动 P50/P95 和环视 P95 取各试次百分位的中位数。启动对照每景至少 3 组，同旧版指纹，比较前后中位数，容差取旧版的 10% 与 600 ms 中较大值。',
  visualReview: '数值验收之后，仍需并排查看同机位拖动实拍的桌纹、花材边缘和地面表现。',
  gates,
}
if (flags.json) {
  console.log(JSON.stringify(receipt, null, 2))
} else {
  const labels = { passed: '通过', failed: '未达标', pending: '待测' }
  console.log('验收' + labels[result] + '  ' + (receipt.candidateSha256 ?? '缺少候选指纹'))
  console.log(receipt.aggregation)
  for (const gate of gates) console.log('[' + labels[gate.status] + '] ' + gate.name + '  ' + gate.detail)
  console.log(receipt.visualReview)
}
process.exitCode = result === 'passed' ? 0 : result === 'pending' ? 2 : 1
