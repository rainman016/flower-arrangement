import {
  BoxGeometry, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group,
  IcosahedronGeometry, InstancedMesh, Mesh, MeshBasicMaterial, Object3D, Vector3,
  type Material,
} from 'three'
import type {HeightAt} from './terrain-height'

const turn = Math.PI * 2
const wrapped = (angle: number, peak: number) => Math.atan2(Math.sin(angle - peak), Math.cos(angle - peak))
const shoulder = (angle: number, peak: number, width: number) =>
  Math.exp(-((wrapped(angle, peak) / width) ** 2))
const houseX = 21.88
const houseZ = -8.54
const eyeZ = 1.31
const houseBearing = Math.atan2(houseX, eyeZ - houseZ)
const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

/** The short plants here sit below a seated line of sight to the ridge. */
export function bambooVistaClearing(x: number, z: number) {
  const distance = Math.hypot(x, z - eyeZ)
  const bearing = Math.atan2(x, eyeZ - z)
  const centre = houseBearing - .03 + .025 * Math.sin(distance * .43)
  const angular = 1 - smooth(.16, .29, Math.abs(wrapped(bearing, centre)))
  return angular * smooth(5.7, 8.4, Math.hypot(x, z)) * (1 - smooth(44, 49, distance))
}

export function frameBambooVista(root: Object3D) {
  const position = new Vector3()
  root.traverse(node => {
    const prototype = node.userData.prototype
    if (typeof prototype !== 'string' || !prototype.startsWith('grove_')) return
    node.getWorldPosition(position)
    const opening = bambooVistaClearing(position.x, position.z)
    const regrowth = .074 + .037 * (.5 + .5 * Math.sin(position.x * 1.76 + position.z))
    if (!opening || node.scale.y <= regrowth) return
    node.scale.y += (regrowth - node.scale.y) * opening
    node.updateMatrixWorld(true)
  })
}

export function bambooVista(ground: HeightAt) {
  const group = new Group()
  group.name = 'bamboo_mountain_vista'
  const geometries: BufferGeometry[] = []
  const materials: Material[] = []
  const batches: InstancedMesh[] = []
  const keep = <T extends BufferGeometry>(geometry: T) => {
    geometries.push(geometry)
    return geometry
  }
  const matte = (colour: string) => {
    const material = new MeshBasicMaterial({color: colour, fog: false})
    materials.push(material)
    return material
  }
  const nearCrest = (angle: number) =>
    2.55 + 3.45 * shoulder(angle, 1.23, .53) + 3.05 * shoulder(angle, -.96, .43) +
    2.92 * shoulder(angle, 2.75, .68) + .65 * Math.sin(5 * angle - .33) + .34 * Math.sin(11 * angle)
  const farCrest = (angle: number) =>
    3.7 + 4.9 * shoulder(angle, .89, .58) + 3.7 * shoulder(angle, -1.37, .76) +
    3.78 * shoulder(angle, 2.71, .57) + .53 * Math.sin(7 * angle + .8) + .24 * Math.sin(17 * angle)

  const tint = new Color()
  function ridge(name: string, radius: number, crest: (angle: number) => number, low: string, high: string) {
    const sides = 144
    const profile = [[-4.3,-2.0],[-2.45,.33],[-.78,.75],[0,1],[1.12,.88],[2.95,.39],[3.6,-2.2]]
    const positions: number[] = []
    const colours: number[] = []
    const indices: number[] = []
    const shade = new Color(low)
    const light = new Color(high)
    for (const [row, [offset, height]] of profile.entries()) {
      for (let i = 0; i < sides; i++) {
        const angle = i / sides * turn
        const r = radius + offset + .92 * Math.sin(3 * angle + radius) + .38 * Math.cos(9 * angle)
        const y = height < 0 ? height : crest(angle) * height + .19 * Math.sin(angle * 29 + row)
        positions.push(Math.sin(angle) * r, y, -Math.cos(angle) * r)
        const lightness = .49 + .20 * Math.sin(angle * 7 - .7) + .15 * Math.sin(angle * 21 + row * .63)
        tint.copy(shade).lerp(light, lightness + (row === 3 ? .075 : 0))
        colours.push(tint.r, tint.g, tint.b)
        if (row < profile.length - 1) {
          const a = row * sides + i
          const b = row * sides + (i + 1) % sides
          indices.push(a, b + sides, b, a, a + sides, b + sides)
        }
      }
    }
    const geometry = keep(new BufferGeometry())
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    geometry.setAttribute('color', new Float32BufferAttribute(colours, 3))
    geometry.setIndex(indices)
    const material = new MeshBasicMaterial({vertexColors: true, side: DoubleSide, fog: false})
    materials.push(material)
    const mesh = new Mesh(geometry, material)
    mesh.name = name
    group.add(mesh)
  }
  ridge('bamboo_far_ridge', 54.8, farCrest, '#819192', '#9ca69d')
  ridge('bamboo_wooded_ridge', 46.4, nearCrest, '#4d655c', '#728376')

  // The nearest ridge reads as a forest edge from below. Crowns sit in groups
  // on its three-dimensional crest at subtly different heights and widths.
  const crown = keep(new IcosahedronGeometry(1, 0))
  const tops = new InstancedMesh(crown, matte('#ffffff'), 264)
  tops.name = 'bamboo_ridge_tree_cover'
  const transform = new Object3D()
  const forest = [new Color('#5b7064'), new Color('#697d6e'), new Color('#78877a')]
  let seed = 10847
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < tops.count; i++) {
    const angle = (Math.floor(i / 2) + rand()) / (tops.count / 2) * turn
    const offset = i % 2 ? -1.25 - .30 * rand() : .09 + .24 * rand()
    const r = 46.4 + offset + .92 * Math.sin(3 * angle + 46.4) + .38 * Math.cos(9 * angle)
    const scale = .42 + .43 * rand()
    transform.position.set(Math.sin(angle) * r, nearCrest(angle) * (i % 2 ? .68 : .94), -Math.cos(angle) * r)
    transform.scale.set(scale * (1.07 + .39 * rand()), scale * (.56 + .59 * rand()), scale)
    transform.rotation.y = rand() * turn
    transform.updateMatrix()
    tops.setMatrixAt(i, transform.matrix)
    tops.setColorAt(i, forest[Math.floor(rand() * forest.length)])
  }
  tops.computeBoundingSphere()
  batches.push(tops)
  group.add(tops)

  const cottage = new Group()
  cottage.name = 'bamboo_hillside_cottage'
  cottage.position.set(houseX, ground(houseX, houseZ) - .16, houseZ)
  cottage.scale.setScalar(.93)
  // One end faces the gap so the gable reads even from below the eave.
  cottage.rotation.y = Math.atan2(-houseX, -houseZ) + 1.02
  group.add(cottage)
  const plaster = matte('#9a907e')
  const stone = matte('#6b6c5d')
  const timber = matte('#514a3a')
  const slate = matte('#394440')
  const slateLit = matte('#535e55')
  const opening = matte('#393a30')
  const box = (name: string, dimensions: [number, number, number], position: [number, number, number], material: Material) => {
    const mesh = new Mesh(keep(new BoxGeometry(...dimensions)), material)
    mesh.name = name
    mesh.position.set(...position)
    cottage.add(mesh)
    return mesh
  }
  box('cottage_stone_footing', [4.86,.5,3.47], [0,.05,0], stone)
  box('cottage_plaster_wall', [4.52,1.91,3.13], [0,1.24,0], plaster)
  box('cottage_front_eave', [5.04,.17,.17], [0,2.25,1.73], timber)
  const rise = .94
  const run = 1.94
  const pitch = Math.atan2(rise, run)
  const roofLength = Math.hypot(rise, run)
  const tileCount = 31
  const tiles = new InstancedMesh(keep(new BoxGeometry(.027,.047,roofLength)), matte('#59665a'), tileCount * 2)
  tiles.name = 'cottage_tile_channels'
  const tile = new Object3D()
  for (const side of [-1, 1]) {
    const roof = box('cottage_roof_slope', [5.03,.13,roofLength], [0,2.38 + rise / 2,side * run / 2], side > 0 ? slateLit : slate)
    roof.rotation.x = side * pitch
    tile.rotation.x = roof.rotation.x
    for (let i = 0; i < tileCount; i++) {
      tile.position.set(-2.42 + i * 4.84 / (tileCount - 1),roof.position.y + .074,roof.position.z + side * .034)
      tile.updateMatrix()
      tiles.setMatrixAt((side < 0 ? 0 : tileCount) + i,tile.matrix)
    }
    const gable = keep(new BufferGeometry())
    gable.setAttribute('position', new Float32BufferAttribute([
      side * 2.259,2.18,-1.57, side * 2.259,2.18,1.57, side * 2.259,3.27,0,
    ],3))
    gable.setIndex(side > 0 ? [0,2,1] : [0,1,2])
    cottage.add(new Mesh(gable, plaster))
    const fascia = box('cottage_gable_eave', [.072,.17,roofLength + .07],
      [-2.535,2.38 + rise / 2,side * run / 2], slate)
    fascia.rotation.x = side * pitch
  }
  tiles.computeBoundingSphere()
  batches.push(tiles)
  cottage.add(tiles)
  box('cottage_tile_ridge', [5.1,.13,.18], [0,3.34,0], slate)
  box('cottage_door', [.65,1.31,.075], [.18,.96,1.58], timber)
  box('cottage_window', [.64,.49,.071], [-1.11,1.46,1.58], opening)
  box('cottage_window_sill', [.77,.072,.11], [-1.11,1.17,1.60], timber)
  box('cottage_end_window', [.08,.51,.63], [-2.29,1.49,.20], opening)

  return {
    group,
    dispose: () => {
      batches.forEach(batch => batch.dispose())
      geometries.forEach(geometry => geometry.dispose())
      materials.forEach(material => material.dispose())
    },
  }
}
