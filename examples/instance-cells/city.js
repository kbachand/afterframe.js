import {
  BoxGeometry, Color, DataTexture, DirectionalLight, Group, HemisphereLight,
  InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, MeshBasicMaterial,
  MeshStandardMaterial, OrthographicCamera, Scene, partitionInstances
} from '../../src/engine/index.js';

// A deterministic port in miniature. The same meshes and materials drive
// both paths. None of the lights, windows or bridges use external assets.
export function createCity() {
  let seed = 229;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const scene = new Scene(), camera = new OrthographicCamera(-1, 1, 1, -1, .1, 300);
  scene.background = new Color(0x0d1c31);
  const sunset = new DirectionalLight(0xffc197, 3.7);
  sunset.position.set(-6, 4, 2);
  const rim = new DirectionalLight(0x80cafa, 2.2);
  rim.position.set(2, 3, -4);
  scene.add(sunset, rim, new HemisphereLight(0xb8e6ff, 0x927a99, 1.4));

  const cube = new BoxGeometry();
  const {uv, normal} = cube.attributes;
  for (let i = 0; i < uv.count; i++) {
    if (normal.getY(i) !== 0) uv.setXY(i, 0, 0);
  }
  const pixels = new Uint8Array(48 * 96 * 4);
  for (let row = 0; row < 12; row++) for (let col = 0; col < 6; col++) {
    const value = random();
    const light = value < .27 ? [255, 155, 55, 255] : value < .42 ? [46, 130, 205, 255] : [2, 5, 9, 255];
    for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) {
      pixels.set(light, 4 * ((8 * row + y) * 48 + 8 * col + x));
    }
  }
  const windows = new DataTexture(pixels, 48, 96);
  windows.minFilter = LinearMipmapLinearFilter;
  windows.magFilter = LinearFilter;
  windows.generateMipmaps = windows.needsUpdate = true;
  const towers = [], stone = [], lamps = [];
  const blocks = [0x335977, 0x194e66, 0x216674, 0x865f69, 0x7184a2, 0x384e71];
  const add = (list, x, y, z, w, h, d, tint) => list.push([x, y, z, w, h, d, tint]);
  add(stone, 0, -.48, 0, 64, .5, 64, 0x166276);
  for (const sign of [-1, 1]) {
    add(stone, sign * 17.5, -.16, 0, 29, .32, 64, 0x213450);
    add(lamps, sign * 3.07, .02, 0, .034, .04, 64, 0x87fff2);
  }
  for (let i = -32; i < 32; i++) for (let j = -32; j < 32; j++) {
    const x = i + .5, z = j + .5;
    if (Math.abs(x) < 3) {
      if (random() < .55) add(lamps, x, -.225, z, .06 + random() * .24, .003, .035, 0x4a9eb1);
      continue;
    }
    if ((i + 1) % 8 === 0 || j % 8 === 0) {
      if (j % 2 === 0) add(lamps, x, .018, z, .055, .036, .18, 0xffb268);
      continue;
    }
    const cluster = Math.exp(-.028 * ((Math.abs(x) - 6) ** 2 + (Math.abs(z) - 4) ** 2));
    const h = .35 + random() ** 2 * (2.3 + 6 * cluster);
    const w = .56 + random() * .30, d = .53 + random() * .30;
    const color = blocks[Math.floor(random() * blocks.length)];
    add(towers, x, .5 * h, z, w, h, d, color);
    add(stone, x, h + .036, z, w + .024, .072, d + .024, 0x59829a);
    if (h > 2) {
      add(stone, x, h + .17, z, w * .63, .23, d * .70, color);
      add(lamps, x, h + .4, z, .036, .25, .036, 0xff9663);
    }
  }
  for (const z of [-15.5, .5, 16.5]) {
    add(stone, 0, .10, z, 6.75, .19, .81, 0x6990a2);
    for (const side of [-1, 1]) {
      const edge = z + side * .36;
      add(lamps, 0, .22, edge, 6.72, .042, .045, 0xffbd64);
      for (const x of [-1.75, 1.75]) {
        add(stone, x, .78, edge, .12, 2, .15, 0xf5794b);
        add(lamps, x, 1.806, edge, .13, .055, .16, 0xffdfac);
      }
      for (let k = -24; k <= 24; k++) {
        const x = k / 8, t = Math.max(0, 1 - Math.abs(Math.abs(x) - 1.75) / 1.48);
        const h = .13 + 1.28 * t * t;
        add(lamps, x, .24 + .5 * h, edge, .019, h, .019, 0xffbf6e);
      }
    }
  }

  const batch = new Group(), cells = new Group(), matrix = new Matrix4(), tint = new Color();
  const sources = [];
  for (const [list, material] of [
    [towers, new MeshStandardMaterial({roughness: .48, emissive: 0xffffff, emissiveMap: windows, emissiveIntensity: .9})],
    [stone, new MeshStandardMaterial({roughness: .7})],
    [lamps, new MeshBasicMaterial()]
  ]) {
    const mesh = new InstancedMesh(cube, material, list.length);
    list.forEach(([x, y, z, w, h, d, color], i) => {
      mesh.setMatrixAt(i, matrix.makeScale(w, h, d).setPosition(x, y, z));
      mesh.setColorAt(i, tint.set(color));
    });
    sources.push(mesh);
    batch.add(mesh);
    cells.add(partitionInstances(mesh, {cellSize: 8}));
  }
  scene.add(batch, cells);

  function frame(view, aspect) {
    const wide = view === 'wide', crossing = view === 'crossing';
    const extent = wide ? Math.max(35, 47 / aspect) : crossing ? 8 : 6.5;
    camera.left = -extent * aspect;
    camera.right = extent * aspect;
    camera.top = extent;
    camera.bottom = -extent;
    const x = crossing ? -7 : 0, z = crossing ? -4 : .5;
    camera.position.set(x + 53, crossing ? 37 : 81, z + 77);
    camera.lookAt(x, wide ? .7 : 1.15, z);
    camera.updateProjectionMatrix();
  }

  function dispose() {
    for (const group of [...cells.children]) group.dispose();
    for (const mesh of sources) {
      mesh.dispose();
      mesh.material.dispose();
    }
    cube.dispose();
    windows.dispose();
  }
  return {scene, camera, batch, cells, buildings: towers.length, frame, dispose};
}
