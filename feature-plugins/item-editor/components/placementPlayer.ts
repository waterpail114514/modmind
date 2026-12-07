import * as THREE from 'three'
import { fittingAnchors, isWearableSlot, type PreviewSlot, type Triple } from '../placement'

// Same six face regions, outer-layer padding and directional brightness as Moko
// Launcher's SkinCharacter. The mesh shares a depth buffer with the held item.
export async function placePlayer(scene: THREE.Scene, anchor: THREE.Group, slot: PreviewSlot, dataUrl: string) {
  const texture = await new THREE.TextureLoader().loadAsync(dataUrl)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter; texture.generateMipmaps = false
  const player = new THREE.Group()
  scene.add(player)
  const geometries: THREE.BoxGeometry[] = []
  const materials = [.86,.91,1.05,.72,.88,1].map(level => new THREE.MeshBasicMaterial({
    map:texture, alphaTest: .1, color: new THREE.Color().setRGB(level,level,level,THREE.SRGBColorSpace)
  }))
  type Region = [number,number,number,number]
  function layer(parent: THREE.Group, size: Triple, center: Triple, u: number, v: number, pad = 0) {
    const [w,h,d] = size
    const uv: Region[] = [[u,v+d,d,h],[u+d+w,v+d,d,h],[u+d,v,w,d],[u+d+w,v,w,d],
      [u+2*d+w,v+d,w,h],[u+d,v+d,w,h]]
    const geometry = new THREE.BoxGeometry(w+pad,h+pad,d+pad)
    const attrib = geometry.getAttribute('uv')
    for (let f=0; f<6; f++) {
      const [x,y,width,height] = uv[f]
      for (let j=0; j<4; j++) {
        const i=f*4+j
        const a=attrib.getX(i), b=attrib.getY(i)
        const cap = f === 2 || f === 3
        // The last atlas row meets the chin on the bottom face (-Z is forward).
        const atlasX = cap ? 1-a : a
        const atlasY = f === 2 ? b : 1-b
        attrib.setXY(i,(x+atlasX*width)/64,1-(y+atlasY*height)/64)
      }
    }
    geometries.push(geometry)
    const mesh = new THREE.Mesh(geometry,materials)
    mesh.position.set(...center); parent.add(mesh)
  }
  function part(parent: THREE.Group,size: Triple,center: Triple,base: [number,number],outer: [number,number],pad=.5) {
    layer(parent,size,center,...base); layer(parent,size,center,...outer,pad)
  }
  part(player,[8,8,8],[0,28,0],[0,0],[32,0],1)
  part(player,[8,12,4],[0,18,0],[16,16],[16,32])
  part(player,[4,12,4],[2,6,0],[0,16],[0,32])
  part(player,[4,12,4],[-2,6,0],[16,48],[0,48])
  const hand = slot.endsWith('lefthand') ? -1 : 1
  const holding = slot.startsWith('third')
  for (const side of [-1,1]) {
    const arm = new THREE.Group(); player.add(arm)
    arm.position.set(side*5.5,22,0)
    if (side===hand && holding) arm.rotation.x=THREE.MathUtils.degToRad(22.5)
    part(arm,[3,12,4],[0,-4,0],side===1 ? [40,16] : [32,48],side===1 ? [40,32] : [48,48])
    if (side===hand && holding) { arm.add(anchor); anchor.position.set(0,-10,-2); anchor.rotation.x=-Math.PI/2 }
  }
  if (slot==='head') { anchor.position.set(0,28,0); anchor.scale.setScalar(.625) }
  if (isWearableSlot(slot)) anchor.position.fromArray(fittingAnchors[slot])
  return {
    ghost(active: boolean) {
      for (const material of materials) {
        material.transparent = active
        material.depthWrite = !active
        material.opacity = active ? .23 : 1
        material.needsUpdate = true
      }
    },
    dispose() { player.removeFromParent(); geometries.forEach(g=>g.dispose()); materials.forEach(m=>m.dispose()); texture.dispose() }
  }
}

