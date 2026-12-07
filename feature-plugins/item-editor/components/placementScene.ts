import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createMinecraftModel } from '../../../src/renderer/src/lib/minecraftModelScene'
import { createItemSpriteScene } from '../../../src/renderer/src/lib/itemSpriteScene'
import type { ItemAppearance } from './itemAppearance'
import { isWearableSlot, type PreviewSlot, type FittingView, type Pose, type Triple } from '../placement'
import { placePlayer } from './placementPlayer'

const radians = THREE.MathUtils.degToRad
const round = (v: number, limit: number) => Math.round(THREE.MathUtils.clamp(v, -limit, limit) * 1000) / 1000
async function reference(slot: PreviewSlot, scene: THREE.Scene, anchor: THREE.Group, skin: string) {
  const meshes: THREE.Mesh<THREE.BoxGeometry, THREE.MeshLambertMaterial>[] = []
  function box(size: Triple, center: Triple, color: number, parent: THREE.Object3D = scene) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshLambertMaterial({ color }))
    mesh.position.set(...center); parent.add(mesh); meshes.push(mesh)
    return mesh
  }
  const hand = slot.endsWith('lefthand') ? -1 : 1
  if (slot.startsWith('third') || slot === 'head' || isWearableSlot(slot)) {
    return placePlayer(scene,anchor,slot,skin)
  } else if (slot.startsWith('first')) {
    anchor.position.set(hand * 9.039, 15.682, 20.8)
  } else if (slot === 'fixed') {
    box([16,16,1], [0,0,-1.2], 0x8a684a)
    box([14.5,14.5,.5], [0,0,-.55], 0xb69876)
    anchor.scale.setScalar(.5); anchor.rotation.y = Math.PI
  } else if (slot === 'ground') {
    box([16,16,16], [0,-8,0], 0x88938d); box([16.1,1,16.1], [0,-.45,0], 0x818e78)
    anchor.position.y = 4
  } else {
    box([18,18,.4], [0,0,-12], 0x778486); box([16,16,.4], [0,0,-11.7], 0xb1bbba)
  }
  return { dispose: () => meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose() }) }
}

// Shoulder and waist crossbars extend around the torso so they remain visible side-on.
function fittingGuides(anchor: THREE.Group) {
  const points: number[] = []
  for (const y of [-6,6]) {
    const z = -anchor.position.z
    points.push(-9,y,z,9,y,z, 0,y,z-5,0,y,z+5)
  }
  points.push(-1,0,0,1,0,0, 0,-1,0,0,1,0, 0,0,-1,0,0,1)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  const material = new THREE.LineBasicMaterial({color:0x299f9b, depthTest:false, depthWrite:false, transparent:true, opacity:.85})
  const lines = new THREE.LineSegments(geometry,material)
  lines.renderOrder = 1
  lines.visible = false
  anchor.add(lines)
  return lines
}

export async function createPlacementScene(container: HTMLElement, appearance: Pick<ItemAppearance, 'model'|'dataUrl'>, slot: PreviewSlot, skin: string, onOrbit?: () => void) {
  const model = appearance.model ? await createMinecraftModel(appearance.model) : await createItemSpriteScene(appearance.dataUrl)
  let renderer: THREE.WebGLRenderer
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }) }
  catch (e) { model.dispose(); throw e }
  const scene = new THREE.Scene(), anchor = new THREE.Group(), pivot = new THREE.Group()
  scene.add(anchor); anchor.add(pivot); pivot.add(model.group); model.group.position.set(-8,-8,-8)
  const wearing = isWearableSlot(slot)
  if (wearing) {
    // Use the center of the torso-facing bounding plane as the initial contact point.
    model.group.rotation.y = slot === 'back' ? Math.PI : 0
    const bounds = new THREE.Box3().setFromObject(model.group,true)
    if (bounds.isEmpty()) {
      model.dispose(); renderer.dispose(); renderer.forceContextLoss()
      throw new Error('没有可试戴的模型几何')
    }
    const contact = bounds.getCenter(new THREE.Vector3())
    contact.z = slot === 'back' ? bounds.min.z : bounds.max.z
    model.group.position.sub(contact)
  }
  let referenceScene: { dispose(): void; ghost?(active:boolean): void }
  try { referenceScene = await reference(slot, scene, anchor, skin) }
  catch (error) { model.dispose(); renderer.dispose(); renderer.forceContextLoss(); throw error }
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb4c0c4, 1.8))
  const light = new THREE.DirectionalLight(0xffffff, 2); light.position.set(-24,50,-30); scene.add(light)
  const guides = wearing ? fittingGuides(anchor) : undefined
  const first = slot.startsWith('first'), character = slot.startsWith('third') || slot === 'head' || wearing
  const flat = slot === 'gui' || slot === 'fixed'
  const camera = first ? new THREE.PerspectiveCamera(70,1,.1,250) : new THREE.OrthographicCamera(-20,20,20,-20,.1,300)
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  container.appendChild(renderer.domElement)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enabled = !first && slot !== 'gui'
  controls.enablePan = false; controls.minZoom = .35; controls.maxZoom = 5
  const target = new THREE.Vector3(0, first ? 24 : character ? 17 : slot === 'ground' ? 1 : 0,0)
  if (first) camera.position.set(0,24,32.4)
  else if (flat) camera.position.set(0,0,65)
  else camera.position.set(slot.endsWith('lefthand') ? -24 : 24, character ? 26 : 22, -54)
  controls.target.copy(target); camera.lookAt(target); controls.update(); controls.saveState()
  function setView(view: FittingView) {
    const directions: Record<FittingView, Triple> = {
      oblique: [1,.30,slot === 'back' ? 1 : -1], rear: [0,0,1], front: [0,0,-1], left: [-1,0,0], right: [1,0,0]
    }
    camera.position.fromArray(directions[view]).normalize().multiplyScalar(65).add(target)
    controls.target.copy(target); controls.update()
  }
  if (wearing) { setView('oblique'); controls.saveState() }
  if (wearing && onOrbit) {
    const direction = new THREE.Vector3()
    const lastDirection = camera.getWorldDirection(new THREE.Vector3())
    controls.addEventListener('change',() => {
      camera.getWorldDirection(direction)
      if (direction.distanceToSquared(lastDirection) > 1e-9) onOrbit()
      lastDirection.copy(direction)
    })
  }
  const mirror = slot.endsWith('lefthand') ? -1 : 1
  const viewport = {left:0,top:0,width:1,height:1}
  const draw = () => renderer.render(scene,camera)
  function resize() {
    const w = container.clientWidth, h = container.clientHeight
    if (!w || !h) return
    renderer.setSize(w,h,false)
    // Keep first-person framing independent of the workbench's very wide preview panel.
    viewport.width = first ? Math.min(w,h*16/9) : w
    viewport.height = first ? Math.min(h,w*9/16) : h
    viewport.left = (w-viewport.width)/2; viewport.top = (h-viewport.height)/2
    renderer.setViewport(viewport.left,viewport.top,viewport.width,viewport.height)
    if (camera instanceof THREE.OrthographicCamera) {
      const radius = (character ? 20 : flat ? 10 : 17) * Math.max(1,h/w)
      camera.left = -radius*w/h; camera.right = radius*w/h; camera.top = radius; camera.bottom = -radius
    } else camera.aspect = viewport.width/viewport.height
    camera.updateProjectionMatrix(); draw()
  }
  controls.addEventListener('change', draw)
  const observer = new ResizeObserver(resize); observer.observe(container); resize()
  function update(pose: Pose) {
    pivot.rotation.set(radians(pose.rotation[0]),radians(pose.rotation[1]*mirror),radians(pose.rotation[2]*mirror))
    pivot.scale.fromArray(pose.scale); pivot.position.fromArray(pose.translation); pivot.position.x *= mirror
    draw()
  }
  function grip(x: number,y: number): Triple | undefined {
    const rect = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((x-rect.left-viewport.left)/viewport.width*2-1,1-(y-rect.top-viewport.top)/viewport.height*2),camera)
    for (const hit of ray.intersectObject(model.group,true)) {
      // Raycaster intersects transparent sprite caps too. Sample the clicked texel.
      const material = (hit.object as THREE.Mesh).material as THREE.MeshBasicMaterial
      if (hit.uv && material.map?.image && material.alphaTest > 0) {
        const image = material.map.image as HTMLImageElement
        const pixel = document.createElement('canvas'); pixel.width = pixel.height = 1
        const ctx = pixel.getContext('2d')
        const px = THREE.MathUtils.clamp(Math.floor(hit.uv.x * image.width),0,image.width-1)
        const py = THREE.MathUtils.clamp(Math.floor((1-hit.uv.y)*image.height),0,image.height-1)
        ctx?.drawImage(image,px,py,1,1,0,0,1,1)
        if (ctx && ctx.getImageData(0,0,1,1).data[3] < material.alphaTest*255) continue
      }
      const local = anchor.worldToLocal(hit.point.clone())
      return [round((pivot.position.x-local.x)*mirror,80),round(pivot.position.y-local.y,80),round(pivot.position.z-local.z,80)]
    }
  }
  function fit(pose: Pose): Pose {
    // Measure rendered vertices in GUI coordinates, including rotated geometry.
    const bounds = new THREE.Box3(), point = new THREE.Vector3()
    model.group.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return
      const positions = obj.geometry.getAttribute('position')
      // Sprite caps span the transparent PNG padding. Only the contour tracks visible texels.
      for (let i=appearance.model ? 0 : 8;i<positions.count;i++) bounds.expandByPoint(point.fromBufferAttribute(positions,i).applyMatrix4(obj.matrixWorld))
    })
    const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3())
    const factor = Math.min(14.5 / Math.max(size.x,size.y,.001), 4 / Math.max(...pose.scale.map(Math.abs),.001))
    return { ...pose, scale: pose.scale.map(n => round(n*factor,4)) as Triple,
      translation: [round((pose.translation[0]-center.x)*factor,80),round((pose.translation[1]-center.y)*factor,80),pose.translation[2]] }
  }
  return { update, grip, fit, setView,
    setFittingAids(showGuides: boolean, picking: boolean) {
      if (!guides) return
      referenceScene.ghost?.(picking)
      guides.visible = showGuides || picking
      draw()
    },
    canvas: renderer.domElement, reset: () => controls.reset(),
    dispose() {
      observer.disconnect(); controls.dispose(); referenceScene.dispose(); guides?.geometry.dispose(); guides?.material.dispose()
      model.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove()
    } }
}

