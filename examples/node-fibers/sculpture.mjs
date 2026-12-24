import {loadTimeline} from '../../src/animation.mjs';
import {
  CircleGeometry, DirectionalLight, Group, HemisphereLight,
  InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, OrthographicCamera,
  RoundedBoxGeometry, Scene, SphereGeometry, Vector2, compileVectorGraph, createNodeFiber
} from '../../src/engine/index.js';

import {finishField} from './finishes.mjs';
import {createRipples} from './ripples.mjs';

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
      const wave = .7 * Math.sin(t * 2 + .85 * x - .5 * z) + .32 * Math.cos(t * 3 + z + x * .4);
      // Ease each lamp into its recess, then lift it clear of the copper rim.
      const level = Math.max(0, Math.min(1, (wave + .76) / 1.72));
      return .075 + 2.28 * level * level * (3 - 2 * level);
    }), 'linear');
    fibers.push({tracks: ['axis' + x, height, 'axis' + z], slot: height});
  }
  return loadTimeline({version: 2, scene: 'phase_field', duration_ms: duration, tracks, fibers});
}

// Seek this second timeline independently of the wave. Its single scalar
// steers a light, while the normalized direction determines the exposure.
function daylightRig(sun, sky, rim, opal, reflection) {
  const path = loadTimeline({
    version: 2, scene: 'daylight', duration_ms: 1000,
    tracks: {hour: [{at: 0, value: 0, ease: 'linear'}, {at: 1000, value: 1, ease: 'linear'}]},
    fibers: [{track: 'hour', slot: 'phase'}]
  });
  const graph = compileVectorGraph(path, {
    ray: {op: 'mix', args: [[-1, .12, .07], [-.22, 1, .32], 'phase']},
    direction: {op: 'normalize', args: ['ray']},
    elevation: {op: 'dot', args: ['direction', [0, 1, 0]]},
    daylight: {op: 'smoothstep', args: [.1, .92, 'elevation']},
    sunlight: {op: 'mix', args: [[1, .25, .07], [1, .96, .91], 'daylight']},
    direct: {op: 'mix', args: [.95, 3.2, 'daylight']},
    ambient: {op: 'mix', args: [.62, 1.75, 'daylight']},
    edge: {op: 'mix', args: [1.6, 3.15, 'daylight']},
    glow: {op: 'mix', args: [.43, .08, 'daylight']}
  });
  return createNodeFiber(graph, {
    direction: {node: sun, property: 'position'},
    sunlight: {node: sun, property: 'color'},
    direct: {node: sun, property: 'intensity'},
    ambient: {node: sky, property: 'intensity'},
    edge: {node: rim, property: 'intensity'},
    glow: [{material: opal, property: 'emissiveIntensity'}, {material: reflection, property: 'opacity'}]
  });
}

export function createSculpture() {
  const timeline = score(), scene = new Scene(), camera = new OrthographicCamera();
  const table = new Group();
  const copper = new MeshStandardMaterial({color: 0xf3a17b, metalness: .82});
  const opal = new MeshStandardMaterial({roughness: .26});
  const slate = new MeshStandardMaterial({color: 0x273447, roughness: .48, metalness: .33});
  const sun = new DirectionalLight(), rim = new DirectionalLight(0xbadfff);
  const sky = new HemisphereLight(0xd9ecff, 0x7b697e);
  rim.position.set(4, 3, -6);
  scene.add(table, sun, rim, sky);
  camera.position.set(0, 9, 11);
  camera.lookAt(0, .91, 0);

  function layer(width, height, y, material) {
    const mesh = new Mesh(new RoundedBoxGeometry(width, height, width, 2, height * .4), material);
    mesh.position.y = y;
    table.add(mesh);
  }
  layer(7.3, .28, -.14, slate);
  layer(7.17, .075, -.297, copper);
  layer(7.05, .17, -.405, slate);

  function field(geometry, material) {
    const mesh = new InstancedMesh(geometry, material, count);
    table.add(mesh);
    return mesh;
  }
  // Spin both parts from radial cross sections. The widest part of the
  // rolled cup fits inside the socket, even at the bottom of a wave.
  function turn(profile) {
    return field(new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 32), copper);
  }
  const globes = field(new SphereGeometry(.31, 32, 18), opal);
  const cups = turn([
    [0,-.342],[.105,-.327],[.201,-.278],[.269,-.211],[.303,-.151],
    [.315,-.111],[.313,-.098],[.309,-.094],[.31,-.087],[.321,-.082],
    [.326,-.073],[.323,-.062],[.315,-.056],[.302,-.057]
  ]);
  const rings = turn([
    [.388,-.016],[.384,.001],[.37,.009],[.364,.009],[.362,.006],
    [.356,.011],[.346,.014],[.337,.01],[.333,.001],[.333,-.015]
  ]);
  const disk = new CircleGeometry(.48, 24).rotateX(-Math.PI / 2);
  const reflection = new MeshBasicMaterial({transparent: true, opacity: .24, depthWrite: false});
  const pools = field(disk, reflection);
  pools.instanceMatrix = globes.instanceMatrix;

  // One position drives both parts of a lamp. The same linear RGB sample
  // colors the glass and its pool of light on the turntable.
  const slots = {
    turntable: {node: table, property: 'rotationY'},
    brushed: {material: copper, property: 'roughness'},
    tint: [{material: opal, property: 'color'}, {material: opal, property: 'emissive'},
      {material: reflection, property: 'color'}]
  };
  const base = new Matrix4();
  for (let i = 0; i < count; i++) {
    base.makeTranslation(i % size - 3, .015, Math.floor(i / size) - 3);
    rings.setMatrixAt(i, base);
    slots['lift' + i] = [
      {mesh: globes, instance: i, property: 'position'},
      {mesh: cups, instance: i, property: 'position'}
    ];
  }
  const grain = finishField(opal, copper, slate, reflection);
  const ripples = createRipples(camera, table, globes, cups, pools, size);
  cups.instanceColor = rings.instanceColor = globes.instanceColor;
  const fiber = createNodeFiber(timeline, slots);
  const daylight = daylightRig(sun, sky, rim, opal, reflection);

  function frame(aspect) {
    const half = Math.max(4.4, 5.55 / aspect);
    Object.assign(camera, {left: -half * aspect, right: half * aspect, top: half, bottom: -half});
    camera.updateProjectionMatrix();
  }

  function dispose() {
    fiber.dispose();
    daylight.dispose();
    grain.dispose();
    table.traverse(object => {
      object.geometry?.dispose();
      if (object.isInstancedMesh) object.dispose();
    });
    for (const material of [copper, slate, opal, reflection]) material.dispose();
  }
  return {scene, camera, timeline, fiber, daylight, frame, dispose, ripples, table, globes, cups, copper, brass: copper, opal, reflection,
    sun, sky, rim};
}
