import {
  BoxGeometry, BufferGeometry, Color, CylinderGeometry, DataTexture, DodecahedronGeometry,
  DoubleSide, ExtrudeGeometry, Float32BufferAttribute, Group, InstancedMesh,
  LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, Object3D,
  Path, Shape, SRGBColorSpace, type Material,
} from 'three'

type Extents = [left: number, right: number, bottom: number, top: number]
type Point = [x: number, y: number, z: number]

function plasterMap() {
  const size = 128, data = new Uint8Array(size * size * 4)
  let seed = 17831
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const u = i / size, v = j / size
    const patches = Math.sin(u * 19 + Math.cos(v * 17)) * Math.sin(v * 22 - u * 8)
    const specks = Math.sin(u * 137 + v * 119) * Math.cos(v * 93 - u * 66)
    const lime = 8 * patches + 6 * specks + 15 * (random() - .5)
    const runoff = .5 + .5 * Math.sin(u * 103 + 1.4 * Math.sin(v * 9))
    const damp = clamp((.29 - v) * 5.4 + .21 * patches) * (20 + 14 * runoff + 7 * patches)
    const eave = clamp((v - .48) * 4.9) * (26 + 4 * Math.sin(u * 39))
    const at = (j * size + i) * 4
    data[at] = 157 + lime - damp - eave
    data[at + 1] = 147 + lime - damp * .82 - eave
    data[at + 2] = 124 + lime - damp * .78 - eave
    data[at + 3] = 255
  }
  const texture = new DataTexture(data, size, size)
  texture.colorSpace = SRGBColorSpace
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

/** Half-round clay cover with a raised lip along the overlapping course. */
function clayTile(length: number, width: number) {
  const positions: number[] = [], colours: number[] = [], indices: number[] = []
  const span = 6
  for (const [row, t] of [0,.43,.89,1].entries()) {
    for (let i = 0; i <= span; i++) {
      const angle = Math.PI * i / span
      const arch = Math.sin(angle)
      const lip = row === 3 ? .011 : 0
      positions.push((i / span - .5) * width * (.95 + .10 * t),arch * .047 + lip,t * length - length / 2)
      const shade = (.59 + .41 * arch) * (row === 3 ? .68 : row === 2 ? .94 : 1)
      colours.push(shade,shade,shade)
      if (row && i) {
        const a = row * (span + 1) + i
        const b = a - span - 1
        indices.push(b - 1, b, a, b - 1, a, a - 1)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3))
  geometry.setAttribute('color',new Float32BufferAttribute(colours,3))
  geometry.setIndex(indices)
  return geometry
}

export function bambooCottage() {
  const group = new Group()
  group.name = 'bamboo_hillside_cottage'
  const geometries: BufferGeometry[] = [], materials: Material[] = [], instances: InstancedMesh[] = []
  const keep = <T extends BufferGeometry>(geometry: T) => {
    geometries.push(geometry)
    return geometry
  }
  const matte = (color: string) => {
    const material = new MeshBasicMaterial({color,fog:false})
    materials.push(material)
    return material
  }
  const addMesh = (host: Group, name: string, geometry: BufferGeometry, material: Material, point: Point) => {
    const mesh = new Mesh(keep(geometry),material)
    mesh.name = name
    mesh.position.set(...point)
    host.add(mesh)
    return mesh
  }
  const box = (host: Group, name: string, dimensions: Point, point: Point, material: Material) =>
    addMesh(host,name,new BoxGeometry(...dimensions),material,point)
  const width = 4.52, depth = 3.13, base = .27, wallTop = 2.23, roofTop = 3.32
  const timber = matte('#4b4033'), beam = matte('#362d25'), opening = matte('#292921')
  const stone = matte('#55594c'), ridge = matte('#47524d')
  const tileMaterial = new MeshBasicMaterial({vertexColors:true,side:DoubleSide,fog:false})
  materials.push(tileMaterial)
  const texture = plasterMap()
  const wall = new MeshBasicMaterial({map:texture,side:DoubleSide,fog:false})
  materials.push(wall)
  const transform = new Object3D()
  const colour = new Color()
  let seed = 71853
  const random = () => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  function plaster(geometry: BufferGeometry) {
    const vertices = geometry.attributes.position
    const uv = new Float32Array(vertices.count * 2)
    for (let i=0;i<vertices.count;i++) {
      uv[i*2] = .5 + vertices.getX(i) / 5.8
      uv[i*2+1] = vertices.getY(i) / 3.72
    }
    geometry.setAttribute('uv',new Float32BufferAttribute(uv,2))
    return geometry
  }
  const outline = (shape: Shape | Path, area: Extents) => {
    const [a,b,y,h] = area
    shape.moveTo(a,y); shape.lineTo(b,y); shape.lineTo(b,h); shape.lineTo(a,h); shape.closePath()
  }
  const frontDoor: Extents = [.20,.96,base + .055,1.84]
  const frontWindow: Extents = [-1.37,-.68,1.08,1.7]
  const endWindow: Extents = [-.36,.36,1.05,1.72]
  function facade(name: string, length: number, x: number, z: number, rotation: number, holes: Extents[]) {
    const face = new Group()
    face.name = name
    face.position.set(x,0,z)
    face.rotation.y = rotation
    group.add(face)
    const shape = new Shape()
    outline(shape,[-length/2,length/2,base,wallTop])
    for (const bounds of holes) {
      const hole = new Path()
      outline(hole,bounds)
      shape.holes.push(hole)
    }
    const mesh = new ExtrudeGeometry(shape,{depth:.19,bevelEnabled:false})
    mesh.translate(0,0,-.19)
    addMesh(face,'cottage_lime_plaster',plaster(mesh),wall,[0,0,0])
    return face
  }
  function inset(face: Group, bounds: Extents, door = false) {
    const [left,right,bottom,top] = bounds, width = right - left, height = top - bottom
    const center = (left + right) / 2, mid = (bottom + top) / 2
    box(face,'cottage_recess_shadow',[width + .016,height + .016,.043],[center,mid,-.192],opening)
    for (const x of [left + .036,right - .036])box(face,'cottage_timber_jamb',[.074,height,.103],[x,mid,-.049],timber)
    for (const y of [bottom + .033,top - .033])box(face,'cottage_timber_lintel',[width,.075,.103],[center,y,-.049],timber)
    if (door) {
      const plank = matte('#584839')
      for (let i = 0; i < 6; i++)box(face,'cottage_door_plank',
        [(width-.13)/6-.008,height-.124,.035],[left+.065+(i+.5)*(width-.13)/6,mid,-.127],i%3===0 ? timber : plank)
      box(face,'cottage_door_threshold',[width+.09,.065,.2],[center,bottom+.023,.006],stone)
    }else {
      box(face,'cottage_window_mullion',[.046,height-.13,.065],[center,mid,-.07],timber)
      box(face,'cottage_window_crossbar',[width-.13,.042,.065],[center,mid+.011,-.066],timber)
      box(face,'cottage_window_sill',[width+.148,.08,.22],[center,bottom-.035,.018],stone)
    }
  }
  const front = facade('cottage_front_wall',width,0,depth/2,0,[frontWindow,frontDoor])
  const end = facade('cottage_west_gable',depth,-width/2,0,-Math.PI/2,[endWindow])
  facade('cottage_back_wall',width,0,-depth/2,Math.PI,[])
  const farEnd = facade('cottage_east_gable',depth,width/2,0,Math.PI/2,[])
  inset(front,frontWindow)
  inset(front,frontDoor,true)
  inset(end,endWindow)
  for (const face of [end,farEnd]) {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position',new Float32BufferAttribute([
      -depth/2,wallTop,0, depth/2,wallTop,0, 0,roofTop-.092,0,
    ],3))
    addMesh(face,'cottage_plaster_gable',plaster(geometry),wall,[0,0,0])
  }

  box(group,'cottage_stone_footing',[width+.18,.65,depth+.17],[0,base-.325,0],stone)
  const rubble = keep(new DodecahedronGeometry(.5,0))
  const normals = rubble.attributes.normal, stoneShades: number[] = []
  for (let i=0;i<normals.count;i++) {
    const faceLight = Math.max(0,.76*normals.getY(i) - .25*normals.getX(i) + .28*normals.getZ(i))
    const shade = .62 + .45 * faceLight
    stoneShades.push(shade,shade,shade)
  }
  rubble.setAttribute('color',new Float32BufferAttribute(stoneShades,3))
  const rubbleMaterial = matte('#ffffff')
  rubbleMaterial.vertexColors = true
  const stoneBatch = new InstancedMesh(rubble,rubbleMaterial,88)
  stoneBatch.name = 'cottage_foundation_rubble'
  let stoneIndex = 0
  for (const side of [-1,1]) for (let course = 0;course < 2;course++) {
    for (let i=0;i<12;i++) {
      transform.position.set(-width*.45 + i*width*.081 + (random()-.5)*.12,.035+course*.14,side*(depth*.5+.04))
      transform.scale.set(.34+random()*.13,.153+random()*.05,.23+random()*.07)
      transform.rotation.set((random()-.5)*.18,random()*.7,(random()-.5)*.22)
      transform.updateMatrix()
      stoneBatch.setMatrixAt(stoneIndex,transform.matrix)
      stoneBatch.setColorAt(stoneIndex++,colour.set('#79796d').multiplyScalar(.62+random()*.36))
    }
    for (let i=0;i<10;i++) {
      transform.position.set(side*(width*.5+.058),.042+course*.135,-depth*.46+i*depth*.103+(random()-.5)*.10)
      transform.scale.set(.23+random()*.075,.145+random()*.06,.3+random()*.09)
      transform.rotation.set((random()-.5)*.22,random()*.7,(random()-.5)*.22)
      transform.updateMatrix()
      stoneBatch.setMatrixAt(stoneIndex,transform.matrix)
      stoneBatch.setColorAt(stoneIndex++,colour.set('#747569').multiplyScalar(.62+random()*.36))
    }
  }
  stoneBatch.computeBoundingSphere()
  group.add(stoneBatch)
  instances.push(stoneBatch)

  const roofWidth = 5.11, run = 1.95, rise = 1.01, eave = roofTop - rise
  const pitch = Math.atan2(rise,run), slope = Math.hypot(rise,run)
  const rows = 7, columns = 31, spacing = .164, course = slope / rows
  const tileLength = course * 1.31
  const tiles = new InstancedMesh(keep(clayTile(tileLength,spacing * .98)),tileMaterial,rows * columns * 2)
  tiles.name = 'cottage_overlapped_clay_tiles'
  const tips = new InstancedMesh(keep(new BoxGeometry(.096,.133,.43)),beam,columns)
  tips.name = 'cottage_exposed_roof_rafters'
  let index = 0, rafter = 0
  const clay = ['#667277','#5b686d','#626e70','#5b6864','#556368']
  for (const side of [-1,1]) {
    const board = box(group,'cottage_roof_deck',[roofWidth,.11,slope],[0,eave+rise/2,side*run/2],beam)
    board.rotation.x = side * pitch
    box(group,'cottage_dark_fascia',[roofWidth,.158,.112],[0,eave-.049,side*(run-.034)],beam)
    for (const gable of [-1,1]) {
      const verge = box(group,'cottage_gable_bargeboard',[.086,.174,slope+.025],
        [gable*(roofWidth*.5-.012),eave+rise/2-.04,side*run/2],timber)
      verge.rotation.x = side * pitch
    }
    for (let row=0;row<rows;row++) for (let col=0;col<columns;col++) {
      const t = (row + .45 + (random() - .5) * .09) / rows
      const lateral = (col-(columns-1)/2)*spacing + (random()-.5)*.006
      // Upper courses sit above the next course throughout their overlap.
      // Tiny offsets age the roof without intersecting neighbouring covers.
      const overlap = (rows-1-row)*.014
      transform.position.set(lateral,roofTop-t*rise+.078+overlap+(random()-.5)*.002,side*t*run)
      transform.scale.set(.97+random()*.04,.95+random()*.10,.95+random()*.07)
      transform.rotation.set(side*pitch,(random()-.5)*.006,(random()-.5)*.009)
      transform.updateMatrix()
      tiles.setMatrixAt(index,transform.matrix)
      tiles.setColorAt(index++,colour.set(clay[Math.floor(random()*clay.length)]).multiplyScalar(.88+random()*.17))
    }
    for (let i=0;i<15;i++) {
      transform.position.set(-2.35+i*.333,eave-.101,side*(run-.19))
      transform.scale.setScalar(1)
      transform.rotation.set(side*pitch,0,0)
      transform.updateMatrix()
      tips.setMatrixAt(rafter++,transform.matrix)
    }
  }
  tips.count = rafter
  for (const batch of [tiles,tips]) {
    batch.computeBoundingSphere()
    group.add(batch)
    instances.push(batch)
  }
  box(group,'cottage_ridge_bed',[roofWidth+.04,.133,.227],[0,roofTop+.036,0],beam)
  const ridgeRoll = addMesh(group,'cottage_rounded_tile_ridge',new CylinderGeometry(.084,.084,roofWidth+.13,8),ridge,[0,roofTop+.139,0])
  ridgeRoll.rotation.z = Math.PI / 2

  return {group,dispose:()=>{
    instances.forEach(mesh=>mesh.dispose())
    geometries.forEach(geometry=>geometry.dispose())
    materials.forEach(material=>material.dispose())
    texture.dispose()
  }}
}
