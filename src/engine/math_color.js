import { LinearSRGBColorSpace, SRGBColorSpace, SRGBTransfer } from './constants.js';

const saturation = x => Math.max(0, Math.min(x, 1));
// Rounded coefficients are part of the saved linear pigment stream.
const decode = x => x < .04045 ? x * .0773993808 : Math.pow(.9478672986 * x + .0521327014, 2.4);
const encode = x => x < .0031308 ? x * 12.92 : 1.055 * Math.pow(x, .41666) - .055;
const byte = x => Math.round(255 * saturation(x));
const names = { black: 0, white: 0xffffff, red: 0xff0000, blue: 255, green: 0x008000,
  gray: 0x808080, grey: 0x808080, yellow: 0xffff00, pink: 0xffc0cb, orange: 0xffa500, purple: 0x800080 };

export const ColorManagement = {
  enabled: true,
  workingColorSpace: LinearSRGBColorSpace,
  getTransfer(space) { return space === SRGBColorSpace ? SRGBTransfer : 'linear'; },
  convert(color, from, to) {
    if (!this.enabled || from === to || !from || !to) return color;
    if (from === SRGBColorSpace) color.convertSRGBToLinear();
    if (to === SRGBColorSpace) color.convertLinearToSRGB();
    return color;
  },
  toWorkingColorSpace(color, from) { return this.convert(color, from, this.workingColorSpace); },
  fromWorkingColorSpace(color, to) { return this.convert(color, this.workingColorSpace, to); }
};

function ramp(h, low, high) {
  if (h < 0) h++;
  if (h > 1) h--;
  if (h < 1 / 6) return low + (high - low) * 6 * h;
  if (h < 1 / 2) return high;
  if (h < 2 / 3) return low + (high - low) * (2 / 3 - h) * 6;
  return low;
}

export class Color {
  constructor(r, g, b) {
    this.r = this.g = this.b = 1;
    if (r !== undefined) this.set(r, g, b);
  }
  get isColor() { return true; }
  set(r, g, b) {
    if (g !== undefined || b !== undefined) return this.setRGB(r, g, b);
    if (r?.isColor) return this.copy(r);
    if (typeof r === 'number') return this.setHex(r);
    return typeof r === 'string' ? this.setStyle(r) : this;
  }
  setScalar(value) { this.r = this.g = this.b = value; return this; }
  setRGB(r, g, b, space = LinearSRGBColorSpace) {
    this.r = r; this.g = g; this.b = b;
    return ColorManagement.toWorkingColorSpace(this, space);
  }
  setHex(value, space = SRGBColorSpace) {
    const n = Math.floor(value);
    return this.setRGB(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, space);
  }
  setStyle(value, space = SRGBColorSpace) {
    const text = value.toLowerCase().trim();
    if (text[0] === '#') {
      let hex = text.slice(1);
      if (hex.length === 3) hex = hex.replace(/./g, c => c + c);
      if (/^[a-f\d]{6}$/.test(hex)) return this.setHex(Number.parseInt(hex, 16), space);
    }
    if (Object.hasOwn(names, text)) return this.setHex(names[text], space);
    const match = /^(rgb|hsl)a?\(([^)]*)\)$/.exec(text);
    if (match) {
      const parts = match[2].split(/[,\s]+/), [x, y, z] = parts.map(parseFloat);
      if (match[1] === 'hsl') return this.setHSL(x / 360, y / 100, z / 100, space);
      const full = parts[0].endsWith('%') ? 100 : 255;
      return this.setRGB(saturation(x / full), saturation(y / full), saturation(z / full), space);
    }
    return this;
  }
  setHSL(h, s, l, space = LinearSRGBColorSpace) {
    h = ((h % 1) + 1) % 1;
    s = saturation(s); l = saturation(l);
    if (s === 0) return this.setRGB(l, l, l, space);
    const high = l <= .5 ? l * (1 + s) : l + s - l * s, low = 2 * l - high;
    return this.setRGB(ramp(h + 1 / 3, low, high), ramp(h, low, high), ramp(h - 1 / 3, low, high), space);
  }
  getHex(space = SRGBColorSpace) {
    const transfer = space === SRGBColorSpace && ColorManagement.enabled ? encode : Number;
    return (byte(transfer(this.r)) << 16) | (byte(transfer(this.g)) << 8) | byte(transfer(this.b));
  }
  getHexString(space) { return this.getHex(space).toString(16).padStart(6, '0'); }
  getStyle(space = SRGBColorSpace) {
    const hex = this.getHex(space);
    return 'rgb(' + (hex >> 16) + ',' + ((hex >> 8) & 255) + ',' + (hex & 255) + ')';
  }
  getRGB(out, space = LinearSRGBColorSpace) {
    const transfer = space === SRGBColorSpace && ColorManagement.enabled ? encode : Number;
    out.r = transfer(this.r); out.g = transfer(this.g); out.b = transfer(this.b);
    return out;
  }
  clone() { return new Color(this.r, this.g, this.b); }
  copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  copySRGBToLinear(c) { return this.setRGB(decode(c.r), decode(c.g), decode(c.b)); }
  copyLinearToSRGB(c) { return this.setRGB(encode(c.r), encode(c.g), encode(c.b)); }
  convertSRGBToLinear() { return this.copySRGBToLinear(this); }
  convertLinearToSRGB() { return this.copyLinearToSRGB(this); }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
  multiply(c) { this.r *= c.r; this.g *= c.g; this.b *= c.b; return this; }
  add(c) { this.r += c.r; this.g += c.g; this.b += c.b; return this; }
  addScalar(s) { this.r += s; this.g += s; this.b += s; return this; }
  lerp(c, t) { return this.lerpColors(this, c, t); }
  lerpColors(a, b, t) {
    return this.setRGB(a.r + t * (b.r - a.r), a.g + t * (b.g - a.g), a.b + t * (b.b - a.b));
  }
  equals(c) { return this.r === c.r && this.g === c.g && this.b === c.b; }
  fromArray(a, i = 0) { return this.setRGB(a[i], a[i + 1], a[i + 2]); }
  fromBufferAttribute(a, i) { return this.setRGB(a.getX(i), a.getY(i), a.getZ(i)); }
  toArray(a = [], i = 0) { a[i] = this.r; a[i + 1] = this.g; a[i + 2] = this.b; return a; }
  toJSON() { return this.getHex(); }
  *[Symbol.iterator]() { yield this.r; yield this.g; yield this.b; }
}
