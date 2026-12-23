import {loadTimeline} from '../../src/animation.mjs';
import {
  AdditiveBlending, CircleGeometry, DirectionalLight, Float32BufferAttribute, Group, HemisphereLight,
  InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera,
  RoundedBoxGeometry, Scene, SphereGeometry, TorusGeometry, Vector2, createNodeFiber
} from '../../src/engine/index.js';

const size = 7, count = size * size, duration = 12000;

// Generate a regular version-2 program. Each row and column reuses one
// constant coordinate track. Only the heights need independent curves.
function score() {
  function keys(values, ease = 'smooth') {
    return values.map((value, i) => ({at: duration * i / (values.length - 1), value, ease}));
  }
  const tracks = {
    turn: keys([.35, 1.19, .35]), finish: keys([.22, .51, .22]),
    red: keys([.09, .37, 1, .85, .09]), green: keys([.87, .45, .34, .64, .87]),
    blue: keys([.93, 1, .1, .22, .93])
  };
  const fibers = [
    {track: 'turn', slot: 'turntable'}, {track: 'finish', slot: 'brushed'},
    {tracks: ['red', 'green', 'blue'], slot: 'tint'}
  ];
  for (let i = 0; i < size; i++) tracks['axis' + i] = keys([i - 3, i - 3]);
  for (let i = 0; i < count; i++) {
    const x = i % size, z = Math.floor(i / size);
    const height = 'lift' + i;
    tracks[height] = keys(Array.from({length: 49}, (_, step) => {
      const t = Math.PI * 2 * (step % 48) / 48;
      return 1.47 + .7 * Math.sin(t * 2 + .85 * x - .5 * z) + .32 * Math.cos(t * 3 + z + x * .4);
    }), 'linear');
    fibers.push({tracks: ['axis' + x, height, 'axis' + z], slot: height});
  }
  return loadTimeline({version: 2, scene: 'phase_field', duration_ms: duration, tracks, fibers});
}

export function createSculpture() {
  const timeline = score(), scene = new Scene(), camera = new OrthographicCamera();
  const table = new Group();
  const brass = new MeshStandardMaterial({color: 0xe6a860, metalness: .62});
  const opal = new MeshStandardMaterial({roughness: .26, emissive: 0x393b40});
  const slate = new MeshStandardMaterial({color: 0x273447, roughness: .48, metalness: .33});
  const key = new DirectionalLight(0xfff4e1, 2.6), rim = new DirectionalLight(0xbadfff, 3.8);
  key.position.set(-4, 7, 3);
  rim.position.set(4, 3, -6);
  scene.add(table, key, rim, new HemisphereLight(0xd9ecff, 0x7b697e, 1.7));
  camera.position.set(0, 9, 11);
  camera.lookAt(0, .91, 0);

  function layer(width, height, y, material) {
    const mesh = new Mesh(new RoundedBoxGeometry(width, height, width, 2, height * .4), material);
    mesh.position.y = y;
    table.add(mesh);
  }
  layer(7.3, .28, -.14, slate);
  layer(7.17, .075, -.297, brass);
  layer(7.05, .17, -.405, slate);

  function field(geometry, material) {
    const mesh = new InstancedMesh(geometry, material, count);
    table.add(mesh);
    return mesh;
  }
  const globes = field(new SphereGeometry(.31, 24, 14), opal);
  const profile = [[0,-.34],[.15,-.32],[.26,-.23],[.325,-.12],[.33,-.065],[.30,-.06]];
  const cups = field(new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), 24), brass);
  const rings = field(new TorusGeometry(.29, .022, 6, 24).rotateX(Math.PI / 2), brass);
  const disk = new CircleGeometry(.47, 24).rotateX(-Math.PI / 2);
  const gradient = new Float32Array(disk.attributes.position.count * 3);
  gradient.fill(1, 0, 3);
  disk.setAttribute('color', new Float32BufferAttribute(gradient, 3));
  const reflection = new MeshBasicMaterial({vertexColors: true, transparent: true, opacity: .24,
    blending: AdditiveBlending, depthWrite: false});
  const pools = field(disk, reflection);

  // One position drives both parts of a lamp. The same linear RGB sample
  // colors the glass and its pool of light on the turntable.
  const slots = {
    turntable: {node: table, property: 'rotationY'},
    brushed: {material: brass, property: 'roughness'},
    tint: [{material: opal, property: 'color'}, {material: reflection, property: 'color'}]
  };
  const base = new Matrix4();
  for (let i = 0; i < count; i++) {
    base.makeTranslation(i % size - 3, .015, Math.floor(i / size) - 3);
    rings.setMatrixAt(i, base);
    pools.setMatrixAt(i, base);
    slots['lift' + i] = [
      {mesh: globes, instance: i, property: 'position'},
      {mesh: cups, instance: i, property: 'position'}
    ];
  }
  const fiber = createNodeFiber(timeline, slots);

  function frame(aspect) {
    const half = Math.max(4.4, 5.55 / aspect);
    Object.assign(camera, {left: -half * aspect, right: half * aspect, top: half, bottom: -half});
    camera.updateProjectionMatrix();
  }

  function dispose() {
    fiber.dispose();
    table.traverse(object => {
      object.geometry?.dispose();
      if (object.isInstancedMesh) object.dispose();
    });
    for (const material of [brass, slate, opal, reflection]) material.dispose();
  }
  return {scene, camera, timeline, fiber, frame, dispose, table, globes, cups, brass, opal, reflection};
}
