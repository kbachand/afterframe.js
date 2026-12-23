#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float angle, tilt, sunlight, zoom;
out vec4 outColor;

// The camera looks along -Z. Positions and distances are in planet radii.
float hash(vec2 p) {
  vec3 q = fract(p.xyx * vec3(.1031, .11369, .13787));
  q += dot(q, q.yzx + 19.19);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
             mix(hash(i + vec2(0,1)), hash(i + 1.), f.x), f.y);
}

float cloud(vec2 p) {
  mat2 turn = mat2(1.67, 1.21, -1.21, 1.67);
  float f = 0.;
  for (int i = 0; i < 5; i++) {
    f += (noise(p) - .5) * exp2(-float(i));
    p = turn * p + 7.9;
  }
  return f;
}

vec3 sky(vec2 p, float pixel) {
  float haze = max(0., .52 + cloud(p * 1.9 + 34.));
  vec3 c = vec3(.0017, .0031, .007) + vec3(.009, .018, .035) * haze * haze *
           exp(-1.3 * abs(.36 * p.x + p.y + .28));
  for (int i = 0; i < 2; i++) {
    float scale = i == 0 ? 14. : 41.;
    vec2 q = p * scale + float(i) * 24.7;
    vec2 id = floor(q);
    float brightness = hash(id + 12.9);
    if (brightness > .86) {
      vec2 anchor = .08 + .84 * vec2(hash(id), hash(id - 5.8));
      vec2 d = (fract(q) - anchor) / scale;
      float size = (.00054 + .0011 * pow(brightness, 35.)) * (i == 0 ? 1.0 : .55);
      float area = size * size + .19 * pixel * pixel;
      float light = size * size / area * exp(-dot(d,d) / area);
      c += mix(vec3(.37,.69,1.), vec3(1.,.79,.56), hash(id + 18.)) *
           light * (.18 + 2.3 * pow(brightness, 45.));
    }
  }
  return c;
}

float band(float lo, float hi, float x, float blur) {
  return smoothstep(lo - blur, lo + blur, x) * (1. - smoothstep(hi - blur, hi + blur, x));
}

// Concentric bands have separate density and color. Use the same optical
// depth for the visible rings and their shadow projected onto the atmosphere.
float depthAt(float r, float aa) {
  float inner = band(1.19, 1.42, r, aa) * .19;
  float middle = band(1.42, 1.88, r, aa) * .96;
  float outer = band(1.941, 2.25, r, aa) * .62;
  float gaps = 1. - .82 * band(2.147, 2.162, r, aa) - .51 * band(1.54, 1.555, r, aa);
  float filaments = .46 * noise(vec2(53. * r, .7)) + .22 * noise(vec2(182. * r, 3.1));
  float lines = (.5 - noise(vec2(463. * r, 5.4))) * (1. - smoothstep(.001, .006, aa));
  return (inner + middle + outer + .21 * band(2.291, 2.298, r, aa)) *
         gaps * (.61 + filaments + .51 * lines);
}

vec3 atmosphere(vec3 n, vec3 axis, vec3 sun, float pixel) {
  vec3 east = normalize(vec3(axis.y, -axis.x, 0.));
  vec3 meridian = cross(east, axis);
  float longitude = atan(dot(n, east), dot(n, meridian)) + angle;
  float lat = dot(axis,n);
  vec2 q = vec2(longitude, lat);
  // Curl the long zonal streams around a storm in the southern hemisphere.
  vec2 delta = vec2(atan(sin(longitude + .26), cos(longitude + .26)), (lat + .24) * 2.1);
  float vortex = length(delta);
  float curl = 3.2 * exp(-vortex * vortex * 14.);
  vec2 spiral = mat2(cos(curl), sin(curl), -sin(curl), cos(curl)) * delta;
  q += (spiral - delta) * vec2(1., .476);
  // Cylindrical sampling closes the seam at +/- pi.
  vec2 flow = vec2(sin(q.x) * 3.7 + 1.5 * cos(q.x), q.y * 13. + cos(q.x));
  float billow = cloud(flow) + .34 * cloud(flow * 3.4);
  float y = q.y + .029 * billow + .006 * sin(q.x * 7. + lat * 29.);
  float stripes = noise(vec2(16. * y, .217));
  float wisps = cloud(vec2(7. * sin(q.x), y * 83. + billow));
  float current = .51 + .39 * sin(15. * y + .56 * billow) + .44 * (stripes - .5) + .13 * wisps;
  vec3 base = mix(vec3(.055,.148,.184), vec3(.54,.70,.69), smoothstep(.08,.78,current));
  float copper = smoothstep(.49,.91,noise(vec2(y * 8.6, 44.)) + .17 * wisps + .08 * billow);
  base = mix(base, mix(vec3(.38,.13,.056),vec3(.97,.63,.31), stripes), copper);
  base += vec3(.39,.31,.20) * smoothstep(.68,1.,current);
  base *= .85 + .32 * wisps + .27 * billow + .15 * noise(vec2(4.*sin(q.x), y * 213.));
  base = mix(base, vec3(.89,.42,.18) * (1. + .48 * wisps),
             .85 * (1. - smoothstep(.07,.15,vortex + .03 * billow)));
  float distanceToPlane = -dot(n,axis) / dot(sun,axis);
  float shade = 1.;
  if (distanceToPlane > 0.) {
    float radius = length(n + distanceToPlane * sun);
    shade = exp(-2.9 * depthAt(radius, .009 + pixel));
  }
  float day = smoothstep(-.07, .15, dot(n,sun));
  float illumination = max(0., dot(n, sun));
  vec3 ambient = vec3(.013,.024,.047) * (.45 + .55 * n.z);
  vec3 radiance = base * (ambient + vec3(1.26,1.12,.96) * (sqrt(illumination) * shade + day * .047));
  float rim = pow(1. - n.z, 3.2);
  return radiance + rim * mix(vec3(.027,.085,.17), vec3(.62,.84,1.), day * shade);
}

void main() {
  float pixel = 1. / (zoom * min(.348 * uResolution.y, .214 * uResolution.x));
  vec2 p = (gl_FragCoord.xy - .5 * uResolution) * pixel;
  vec3 axis = normalize(vec3(-.345, .87, tilt));
  vec3 sun = normalize(vec3(-.82, .56, sunlight));
  float radius = length(p);
  float z = sqrt(max(0.,1. - radius * radius));
  vec3 n = normalize(vec3(p,z));
  vec3 color;
  if (radius > 1. - pixel) {
    color = sky(p + vec2(.075 * sin(angle), .04 * cos(angle)), pixel);
    float limb = exp(-max(0., radius - 1.) * 44.);
    color += vec3(.14,.41,.85) * limb * (.018 + .36 * max(0.,dot(n,sun)));
  }
  if (radius < 1. + pixel) {
    vec3 planet = atmosphere(n, axis, sun, pixel);
    color = radius < 1. - pixel ? planet : mix(planet, color, smoothstep(1. - pixel, 1. + pixel, radius));
  }

  // Analytic ray/plane intersection sorts near and far arcs with the sphere.
  vec3 hit = vec3(p, -dot(axis.xy,p)/axis.z);
  float r = length(hit);
  if (r > 1.15 && r < 2.34 && (radius > 1. || hit.z > z)) {
    float aa = pixel * .54 * length((p - hit.z * axis.xy / axis.z) / r);
    float tau = depthAt(r, aa);
    float ahead = max(0., -dot(hit, sun));
    float light = smoothstep(.977, 1.028, length(hit + ahead * sun));
    vec3 rock = mix(vec3(.34,.26,.22), vec3(.95,.81,.62), clamp(.18 + tau * .69, 0., 1.));
    rock *= (.82 + .32 * noise(vec2(37. * r, 8.2))) * (vec3(.041,.06,.092) + light * .86);
    color = mix(color, rock, 1. - exp(-1.02 * tau / axis.z));
  }
  // A small companion follows its own orbit, with a consistent terminator.
  vec3 moon = vec3(1.74*cos(angle + .68), .90*sin(angle + .68) + .37, 1.72*sin(angle + .68));
  vec2 m = (p - moon.xy) / .121;
  float edge = length(m);
  if (edge < 1.04 && (moon.z > 0. || (radius > 1. && r > 2.31))) {
    vec3 mn = normalize(vec3(m, sqrt(max(0., 1. - dot(m,m)))));
    float rock = .38 + .19 * cloud(mn.xy * 4. + mn.z) + .09 * cloud(mn.xy * 18.);
    vec3 albedo = rock * vec3(1.,.81,.66) * (.04 + max(0.,dot(mn,sun)));
    color = mix(color, albedo, 1. - smoothstep(1. - pixel*7., 1. + pixel*7., edge));
  }
  vec3 mapped = color * (2.51 * color + .03) / (color * (2.43 * color + .59) + .14);
  outColor = vec4(pow(max(mapped,vec3(0.)),vec3(1./2.2)), 1.);
}
