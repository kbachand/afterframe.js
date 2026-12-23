import { Shape } from './curve_path.js';
import { ExtrudeGeometry, ShapeUtils } from './shape_geometry.js';
import { BufferGeometry, Float32BufferAttribute } from './geometry.js';

function encloses(points, p) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

// Typeface outlines put the end point before each pair of control points.
// Group contours by nesting rather than depending on a particular font's
// choice of winding direction or the order of its counters.
function outlines(commands, scale, x, y) {
  if (!commands) return [];
  const tokens = commands.trim().split(/\s+/), loops = [];
  let pen, cursor = 0;
  const readX = () => x + scale * Number(tokens[cursor++]);
  const readY = () => y + scale * Number(tokens[cursor++]);
  while (cursor < tokens.length) {
    const command = tokens[cursor++], endX = readX(), endY = readY();
    if (command === 'm') {
      pen = new Shape().moveTo(endX, endY);
      loops.push(pen);
    } else if (command === 'l') pen.lineTo(endX, endY);
    else if (command === 'q') pen.quadraticCurveTo(readX(), readY(), endX, endY);
    else if (command === 'b') pen.bezierCurveTo(readX(), readY(), readX(), readY(), endX, endY);
    else throw new RangeError('Unknown glyph command ' + command);
  }
  const sampled = loops.map(loop => loop.getPoints(8));
  const sizes = sampled.map(points => Math.abs(ShapeUtils.area(points)));
  const solid = [];
  for (const [i, loop] of loops.entries()) {
    let enclosing = 0, closest = -1;
    for (let j = 0; j < loops.length; j++) {
      if (sizes[j] <= sizes[i] || !encloses(sampled[j], sampled[i][0])) continue;
      enclosing++;
      if (closest === -1 || sizes[j] < sizes[closest]) closest = j;
    }
    if (enclosing % 2) loops[closest].holes.push(loop);
    else solid.push(loop);
  }
  return solid;
}

export class FontLoader {
  parse(data) {
    if (!data?.glyphs || !(data.resolution > 0)) throw new TypeError('Expected typeface outlines and resolution');
    return {
      isFont: true, type: 'Font', data,
      generateShapes(text, size = 100) {
        let x = 0, y = 0;
        const scale = size / data.resolution, result = [];
        for (const char of text) {
          if (char === '\n') {
            x = 0;
            y -= scale * (data.boundingBox.yMax - data.boundingBox.yMin + data.underlineThickness);
            continue;
          }
          const glyph = data.glyphs[char] ?? data.glyphs['?'];
          if (!glyph) continue;
          result.push(...outlines(glyph.o, scale, x, y));
          x += scale * glyph.ha;
        }
        return result;
      }
    };
  }
}

export class TextGeometry extends ExtrudeGeometry {
  constructor(text, options = {}) {
    const { font, size = 100 } = options;
    super(font.generateShapes(text, size), {depth: 50, bevelEnabled: false, bevelThickness: 10, bevelSize: 8, ...options});
    this.type = 'TextGeometry';
  }
}

const triangles = [
  [0, 3, 2, 3, 1, 2], // bisect AB
  [0, 1, 3, 3, 2, 0], // bisect BC
  [0, 1, 3, 3, 1, 2]  // bisect CA
];

function edgeSquared(positions, a, b) {
  const x = positions[a] - positions[b], y = positions[a + 1] - positions[b + 1], z = positions[a + 2] - positions[b + 2];
  return x * x + y * y + z * z;
}

// Subdivide only the longest edge on each pass. Carry the same barycentric
// interpolation through all channels, including UV seams and split normals.
export class TessellateModifier {
  constructor(maxEdgeLength = .1, maxIterations = 6) {
    this.maxEdgeLength = maxEdgeLength;
    this.maxIterations = maxIterations;
  }
  modify(geometry) {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const streams = Object.entries(source.attributes).map(([name, attr]) =>
      ({name, size: attr.itemSize, input: attr.array}));
    const position = streams.find(stream => stream.name === 'position');
    const limit = this.maxEdgeLength ** 2;
    for (let pass = 0; pass < this.maxIterations; pass++) {
      const p = position.input, choices = new Int8Array(p.length / 9);
      let splits = 0;
      for (let i = 0; i < p.length; i += 9) {
        const ab = edgeSquared(p, i, i + 3), bc = edgeSquared(p, i + 3, i + 6), ca = edgeSquared(p, i + 6, i);
        const longest = Math.max(ab, bc, ca);
        if (longest <= limit) continue;
        choices[i / 9] = longest === ab ? 1 : longest === bc ? 2 : 3;
        splits++;
      }
      if (!splits) break;
      for (const stream of streams) {
        const {input, size} = stream;
        const output = new Float64Array(input.length + splits * size * 3);
        let dst = 0;
        for (let i = 0; i < choices.length; i++) {
          const start = i * size * 3, edge = choices[i] - 1;
          if (edge < 0) {
            for (let j = 0; j < 3 * size; j++) output[dst++] = input[start + j];
            continue;
          }
          const a = start + edge * size, b = start + ((edge + 1) % 3) * size;
          for (const id of triangles[edge]) for (let k = 0; k < size; k++) {
            output[dst++] = id === 3 ? (input[a + k] + input[b + k]) * .5 : input[start + id * size + k];
          }
        }
        stream.input = output;
      }
    }
    const result = new BufferGeometry();
    for (const {name, size, input} of streams) result.setAttribute(name, new Float32BufferAttribute(input, size));
    return result;
  }
}
