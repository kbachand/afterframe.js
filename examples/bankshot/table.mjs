import {
  DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial, OrthographicCamera,
  RoundedBoxGeometry, Scene, SphereGeometry
} from '../../src/engine/index.js';
import {radius, halfPaddle} from './round.mjs';

// The contact shadows share the same interpolated pose as the meshes.
// A single shaded tabletop needs no shadow pass or background texture.
function court(ball, bat) {
  const surface = new MeshStandardMaterial({color: 0x05746a, roughness: .89});
  surface.onBeforeCompile = shader => {
    shader.uniforms.ball = {value: ball};
    shader.uniforms.bat = {value: bat};
    shader.fragmentShader = 'uniform vec3 ball, bat;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec2 p = afWorld.xz;
      float r = length(p);
      float aa = .65 * fwidth(p.x);
      float stripe = min(abs(r-1.13), abs(p.y));
      float gate = abs(length(vec2(p.x,4.-abs(p.y)))-1.84);
      stripe = min(stripe, gate);
      float inset = max(abs(p.x), abs(p.y));
      stripe = min(stripe, abs(inset-3.76));
      float ink = 1.-smoothstep(.012-aa, .012+aa, stripe);
      ink += 1.-smoothstep(.098-aa, .098+aa, r);
      outgoingLight = mix(outgoingLight, vec3(.81,.97,.84), .45*ink);
      // The camera is fixed. Screen-space grain stays on the felt during play.
      float nap = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.06711,.00584))));
      outgoingLight *= .67 + .25*nap + .44*exp(-.09*dot(p+vec2(1.,1.),p+vec2(1.,1.)));
      outgoingLight *= 1.-.58*smoothstep(3.55,4.07,max(abs(p.x),-p.y));
      vec2 shadow = p-ball.xz-vec2(.075,.09);
      outgoingLight *= 1.-.75*exp(-16.*dot(shadow,shadow));
      vec2 d = abs(p-bat.xz-vec2(.05,.07));
      d.x = max(d.x-.9,0.);
      outgoingLight *= 1.-.83*exp(-12.*dot(d,d));
      #include <opaque_fragment>
    `);
  };
  return surface;
}

export function createTable() {
  const scene = new Scene(), camera = new OrthographicCamera();
  camera.position.set(0, 12, 7);
  camera.lookAt(0, 0, 0);
  const key = new DirectionalLight(0xffefce, 2.7);
  key.position.set(-4, 7, -3);
  const rim = new DirectionalLight(0xafffee, 1.6);
  rim.position.set(5, 2, -3);
  scene.add(key, rim, new HemisphereLight(0xfffbeb, 0x7a818a, 1.5));

  function box(material, w, h, d, x, y, z) {
    const mesh = new Mesh(new RoundedBoxGeometry(w,h,d,2,.13), material);
    mesh.position.set(x,y,z);
    scene.add(mesh);
    return mesh;
  }
  const rails = new MeshStandardMaterial({color: 0x173445, metalness: .33, roughness: .34});
  const trim = new MeshStandardMaterial({color: 0xf9bd70, metalness: .67, roughness: .29});
  const ivory = new MeshStandardMaterial({color: 0xfff8e4, roughness: .35});
  const orange = new MeshStandardMaterial({color: 0xff480e, roughness: .21, specularAA: true, emissive: 0x962705});
  const ball = new Mesh(new SphereGeometry(radius, 32, 20), orange);
  scene.add(ball);
  const bat = box(ivory, 2 * halfPaddle, .38, .4, 0, .22, 3.5);
  box(rails, 8.86, .54, 8.86, 0, -.41, 0);
  box(trim, 8.8, .09, 8.8, 0, -.145, 0);
  const surface = court(ball.position, bat.position);
  box(surface, 8.68, .24, 8.68, 0, -.12, 0);
  for (const x of [-4.21, 4.21]) {
    box(rails, .42, .42, 8.8, x, .18, 0);
    box(trim, .065, .04, 8.36, x, .39, 0);
  }
  box(rails, 8.3, .38, .44, 0, .14, -4.22);
  const pads = Array.from({length: 5}, (_, i) =>
    box(ivory, 1.5, .29, .46, 1.6 * (i - 2), .4, -4.12));

  function frame(aspect) {
    const half = Math.max(4.46, 4.95 / aspect);
    Object.assign(camera, {left: -half * aspect, right: half * aspect, top: half, bottom: -half});
    camera.updateProjectionMatrix();
  }
  function pose({x,z,paddle,previous,lit}, alpha) {
    ball.position.set(previous.x + (x - previous.x) * alpha, radius, previous.z + (z - previous.z) * alpha);
    bat.position.x = previous.paddle + (paddle - previous.paddle) * alpha;
    for (let i = 0; i < pads.length; i++) pads[i].material = lit & (1 << i) ? orange : ivory;
  }
  function dispose() {
    scene.traverse(item => item.geometry?.dispose());
    for (const material of [rails, trim, ivory, orange, surface]) material.dispose();
    key.dispose();
    rim.dispose();
  }
  return {scene, camera, frame, pose, dispose};
}
