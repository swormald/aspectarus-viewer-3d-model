import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Parses a GLB and finds the object of every part.
async function parseModel(bytes, parts) {
  // Models must be self-contained, so reject external file references in the GLB's JSON chunk.
  const header = new DataView(bytes);
  if (bytes.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67
      || header.getUint32(4, true) !== 2 || header.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error('Expected a GLB 2 model.');
  }
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, header.getUint32(12, true))));
  if ([...(json.buffers || []), ...(json.images || [])].some(entry => entry.uri)) {
    throw new Error('Models must embed their buffers and images.');
  }

  const { scene: root, parser } = await new GLTFLoader().parseAsync(bytes, '');
  try {
    // three.js changes some node names, so look objects up by their name in the file.
    const objects = new Map();
    root.traverse(object => {
      const name = json.nodes[parser.associations.get(object)?.nodes]?.name;
      if (name !== undefined && !objects.has(name)) objects.set(name, object);
    });

    const nodes = new Map();
    const partForObject = new Map();
    const materials = new Map();
    for (const part of parts) {
      const object = objects.get(part.node);
      if (!object || partForObject.has(object)) throw new Error(`Invalid or duplicate model node: ${part.node}`);
      partForObject.set(object, part);
      const meshes = [];
      object.traverse(mesh => {
        if (!mesh.isMesh) return;
        meshes.push(mesh);
        if (materials.has(mesh)) return;
        // Parts can share a material, so give each mesh its own to highlight or fade.
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map(material => material.clone())
          : mesh.material.clone();
        materials.set(mesh, [mesh.material].flat().map(material => ({
          material, transparent: material.transparent, opacity: material.opacity,
          depthWrite: material.depthWrite, emissive: material.emissive?.getHex(),
        })));
      });
      if (!meshes.length) throw new Error(`Model node has no meshes: ${part.node}`);
      nodes.set(part.id, { object, meshes });
    }
    const bounds = new THREE.Box3().setFromObject(root);
    const size = bounds.getSize(new THREE.Vector3()).length();
    if (!Number.isFinite(size) || size <= 0) throw new Error('The model has no visible geometry.');
    return { root, nodes, partForObject, materials, size, center: bounds.getCenter(new THREE.Vector3()) };
  } catch (error) {
    dispose(root);
    throw error;
  }
}

function dispose(root) {
  root.traverse(object => {
    object.geometry?.dispose();
    object.skeleton?.dispose();
    for (const material of [object.material ?? []].flat()) {
      for (const texture of Object.values(material)) {
        if (!texture?.isTexture) continue;
        texture.source.data?.close?.();
        texture.dispose();
      }
      material.dispose();
    }
  });
}

// The closest and farthest distance of the camera, and where it starts, in sizes of the model.
const distances = { near: 0.25, far: 4, start: 1.65 };
const zoomRange = Math.log(distances.far / distances.near);
const zoomOf = distance => Math.log(distances.far / distance) / zoomRange;
const distanceOf = zoom => distances.far / Math.exp(zoom * zoomRange);
export const startZoom = zoomOf(distances.start);

// The 3D canvas. It shows one model at a time and calls onPick with a part id when a part is clicked,
// and onZoom with the zoom, from 0 to 1, when the camera moves.
export function createScene(container, onPick, onZoom) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  container.append(canvas);

  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight('#ffffff', 2);
  light.position.set(2, 4, 5);
  scene.add(light, new THREE.HemisphereLight('#ffffff', '#405447', 2));
  const camera = new THREE.PerspectiveCamera(34);
  const controls = new OrbitControls(camera, canvas);
  controls.zoomSpeed = 2.5;

  let model;
  let selected;
  let fadedMeshes = new Set();
  const faded = new Set();

  const render = () => renderer.render(scene, camera);
  controls.addEventListener('change', () => {
    render();
    if (model) onZoom(zoomOf(controls.getDistance() / model.size));
  });
  new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  }).observe(container);

  function paint() {
    fadedMeshes = new Set([...faded].flatMap(id => model.nodes.get(id).meshes));
    const selectedMeshes = new Set(model.nodes.get(selected)?.meshes);
    for (const [mesh, originals] of model.materials) {
      const isFaded = fadedMeshes.has(mesh);
      for (const { material, transparent, opacity, depthWrite, emissive } of originals) {
        if (material.transparent !== (isFaded || transparent)) {
          material.transparent = isFaded || transparent;
          material.needsUpdate = true;
        }
        material.opacity = isFaded ? Math.min(opacity, 0.08) : opacity;
        material.depthWrite = !isFaded && depthWrite;
        if (emissive !== undefined) {
          material.emissive.set(!isFaded && selectedMeshes.has(mesh) ? '#C47C39' : emissive);
        }
      }
    }
    render();
  }

  // The nearest part under the pointer. Faded parts are ignored; pickThrough parts only count if nothing else is hit.
  const ray = new THREE.Raycaster();
  function partAt(event) {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(
      2 * (event.clientX - box.left) / box.width - 1,
      1 - 2 * (event.clientY - box.top) / box.height,
    ), camera);
    let fallback;
    for (const hit of ray.intersectObject(model.root, true)) {
      if (fadedMeshes.has(hit.object)) continue;
      let object = hit.object;
      while (object && !model.partForObject.has(object)) object = object.parent;
      if (!object) continue;
      const part = model.partForObject.get(object);
      if (!part.pickThrough) return part;
      fallback ??= part;
    }
    return fallback;
  }

  let start;
  canvas.addEventListener('pointerdown', event => {
    start = event.isPrimary && event.button === 0 ? [event.clientX, event.clientY] : undefined;
  });
  canvas.addEventListener('pointercancel', () => { start = undefined; });
  canvas.addEventListener('pointerup', event => {
    if (!model || !start || Math.hypot(start[0] - event.clientX, start[1] - event.clientY) > 5) return;
    start = undefined;
    const part = partAt(event);
    if (part) onPick(part.id);
  });

  function clear() {
    if (!model) return;
    scene.remove(model.root);
    dispose(model.root);
    model = undefined;
    selected = undefined;
    faded.clear();
    fadedMeshes.clear();
    renderer.renderLists.dispose();
    render();
  }

  function zoomTo(zoom) {
    if (!model) return;
    camera.position.sub(controls.target).setLength(distanceOf(zoom) * model.size).add(controls.target);
    controls.update();
  }

  return {
    clear,
    zoomTo,

    // Shows a model unless `signal` was aborted while it was being parsed.
    async show(bytes, { name, parts }, zoom, signal) {
      const next = await parseModel(bytes, parts);
      if (signal.aborted) return dispose(next.root);
      clear();
      model = next;
      scene.add(model.root);
      canvas.setAttribute('aria-label', `3D model: ${name}`);
      const { size, center } = model;
      camera.near = size / 200;
      camera.far = size * 25;
      camera.updateProjectionMatrix();
      camera.position.copy(center).add(new THREE.Vector3(size * 0.13, size * 0.05, size * 1.65));
      controls.minDistance = size * distances.near;
      controls.maxDistance = size * distances.far;
      controls.target.copy(center);
      zoomTo(zoom);
      render();
    },

    // Highlights a part and centres the view on it. Without an id, no part is highlighted.
    select(id) {
      selected = id;
      if (!id) return paint();
      const center = new THREE.Box3().setFromObject(model.nodes.get(id).object).getCenter(new THREE.Vector3());
      camera.position.add(center).sub(controls.target);
      controls.target.copy(center);
      controls.update();
      paint();
    },

    toggleFade(id) {
      if (!faded.delete(id)) faded.add(id);
      paint();
    },
    restoreAll() {
      faded.clear();
      paint();
    },
    isFaded: id => faded.has(id),
    hasFaded: () => faded.size > 0,

    setPanning(panning) {
      controls.mouseButtons.LEFT = panning ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      controls.mouseButtons.RIGHT = panning ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      controls.touches.ONE = panning ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    },
  };
}
