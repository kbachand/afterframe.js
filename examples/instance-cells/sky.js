// Display-space radiance for the horizon and its reflection. All layers
// depend on the world ray so clouds and coastlines stay fixed during an orbit.
export const skyGLSL = /* glsl */ `
float portCloudNoise(vec2 p) {
  vec2 cell = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  uvec4 seed = uvec4(ivec4(cell.xyxy)) + uvec4(0, 0, 1, 1);
  uvec4 h = seed.xzxz * 1597334677u + seed.yyww * 3812015801u;
  h = (h ^ (h >> 16u)) * 2246822519u;
  vec4 n = vec4(h ^ (h >> 13u)) * (1. / 4294967296.);
  vec2 rows = mix(n.xz, n.yw, f.x);
  return mix(rows.x, rows.y, f.y);
}

// Three independently seeded profiles share the same angular sampling.
vec3 portRidges(float x) {
  float t = fract(x);
  uvec3 i = uvec3(int(floor(x))) + uvec3(19, 171, 947);
  uvec3 a = i * 1597334677u, b = a + 1597334677u;
  a = (a ^ (a >> 16u)) * 2246822519u;
  b = (b ^ (b >> 16u)) * 2246822519u;
  return mix(vec3(a), vec3(b), t) * (1. / 4294967296.);
}

vec3 portSky(vec3 rd) {
  float h = max(rd.y, 0.);
  float az = atan(rd.x, -rd.z);
  float dx = az - .008;
  float evening = exp2(-3.8 * dx * dx);
  float glow = exp2(-26. * dx * dx - 14. * h);
  vec3 blue = vec3(.019,.044,.154) + vec3(.24,.55,.79) * exp2(-2.92 * h);
  vec3 horizon = mix(vec3(.86,.535,.63), vec3(1.15,.67,.385), evening);
  float haze = exp2(-(4.7 + 2.1 * (1. - evening) + 21. * h) * h);
  vec3 sky = mix(blue, horizon, haze);
  sky += vec3(.17,.205,.06) * glow + vec3(.245,.147,.023) * exp2(-170. * dx * dx - 42. * h);

  // Project two bands of cloud across the dome. Compress distant filaments
  // into atmospheric haze before they become too fine for the horizon.
  if (rd.y > .012) {
    vec2 p = vec2(rd.x + .11 * rd.z, -.86 * rd.z + .25 * rd.x) / (h + .046);
    float warp = portCloudNoise(p * vec2(.61,1.13) + 12.);
    p.y += .61 * (warp - .5);
    vec2 q = p * vec2(1.22, 1.62) + vec2(4.3, -3.2);
    float cover = portCloudNoise(q);
    float light = cover - portCloudNoise(q + vec2(.015,.23));
    float billows = portCloudNoise(q * vec2(2.42,2.7) + 2.);
    q.y += .095 * (billows - .5);
    float streaks = portCloudNoise(q * vec2(5.8,6.6) - 4.);
    float fine = mix(.5, portCloudNoise(q * vec2(16.8,14.6)), smoothstep(.075,.21,h));
    if (h > .14) fine += .47 * (portCloudNoise(q * vec2(42.7,31.2)) - .5) * smoothstep(.14,.32,h);
    float body = .391 * cover + .254 * billows + .201 * streaks + .154 * fine;
    float veil = smoothstep(.47, .619, body);
    float lit = clamp(.57 + 2.12 * light + .52 * (streaks - .5) - 1.38 * (body - .5) + .3 * (fine - .5), 0., 1.);
    float sunset = exp2(-4.15 * h) * (.68 + .32 * evening);
    vec3 shade = mix(vec3(.052,.12,.28), vec3(.608,.344,.406), sunset);
    vec3 edge = mix(vec3(.45,.517,.739), vec3(1.49,.763,.5), sunset);
    vec3 cloud = mix(shade, edge, lit) + vec3(.16,.069,.034) * glow;
    float distanceFade = smoothstep(.012,.058,h);
    sky = mix(sky, cloud, veil * distanceFade * .82);
    float cirrus = smoothstep(.45,.81, .52 * warp + .31 * streaks + .17 * fine);
    sky += cirrus * distanceFade * vec3(.134,.083,.065);
  }

  // The distant sun has a small disk with a broad warm aureole. Its
  // angular size stays fixed when the camera changes elevation.
  float sun = length(vec2(dx, h - .027));
  sky += vec3(.15,.12,.092)*exp(-25.*sun);
  sky = mix(sky, vec3(1.,.999,.916), 1.-smoothstep(.0067,.0084,sun));
  if (rd.y < .115) {
    float openSea = smoothstep(.016,.36,abs(dx));
    vec3 profile = .046 * portRidges(az * 7.5) + .019 * portRidges(az * 21.7)
                 + .0084 * portRidges(az * 59.) + .0031 * portRidges(az * 169.)
                 + .0013 * portRidges(az * 435.);
    vec3 heights = profile * vec3(.52 + .84 * openSea, .52 + .29 * openSea, .51);
    heights += vec3(-.009, -.017, -.022);
    vec3 mask = smoothstep(vec3(-.00075), vec3(.00075), heights - rd.y);
    float mist = exp2(-54. * h);
    vec3 reflected = vec3(.27,.136,.07) * glow;
    sky = mix(sky, vec3(.357,.316,.433) + reflected + .104 * evening + .109 * mist, mask.x);
    sky = mix(sky, vec3(.153,.166,.297) + .57 * reflected + .08 * evening + .076 * mist, mask.y);
    sky = mix(sky, vec3(.072,.12,.208) + .21 * reflected, mask.z);
    vec3 marine=mix(vec3(.47,.48,.625),vec3(.98,.65,.39),evening);
    sky=mix(sky,marine,.39*mist*max(mask.x,max(mask.y,mask.z)));
  }
  return clamp(sky, 0., 1.);
}
`;
