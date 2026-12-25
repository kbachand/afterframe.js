import {detailPixelRatio} from '../capabilities.mjs';

// Convert Carbon's relative scale into a bounded drawing ratio. The base is
// the application's selected ratio, before any optional detail. A slower
// connection is never evidence that a GPU needs less work.
export function createDetailBudget(profile, {ratioCap, software=false, composite=false, fineDetail=false}={}) {
  if (!(Number.isFinite(ratioCap) && ratioCap>0)) throw new RangeError('Invalid baseline pixel ratio');
  const limited = (profile.threads ?? 8) <= 1 || (profile.memoryGiB ?? 8) <= 1;
  const capable = !software && profile.maxWidth>=4096 && profile.maxHeight>=4096 && profile.fragmentPrecision>=23;
  const maxScale = !capable ? 1 : limited ? 1.12 : profile.compact ? 1.25 : fineDetail ? 2 : 1.5;
  // Keep sizing in double precision. A float32 DPR of 1.4 can lose a pixel
  // at an integral CSS boundary when the drawing buffer rounds down.
  const ratios = new Float64Array(4);
  let w, h, density, samples, ceiling, base, scaleLimit = 1;
  // A negative sample count means direct output. Zero means a single-sample
  // intermediate target, which also consumes memory.
  function sample(scale,width,height,dpr,passSamples=-1) {
    if (!(Number.isFinite(scale) && scale>0)) throw new RangeError('Invalid detail scale');
    if (w!==width || h!==height || dpr!==density || passSamples!==samples) {
      if (!Number.isSafeInteger(passSamples) || passSamples < -1) throw new RangeError('Invalid pass samples');
      let limit = detailPixelRatio(profile,width,height,dpr);
      if (passSamples>=0) {
        // Reserve the visible canvas as well as the HDR colour/depth set.
        // Composite views also need downsampled glow and a resolve surface.
        const output = 8*(1+Math.min(profile.maxSamples,4));
        const pass = 12*(1+Math.min(profile.maxSamples,passSamples)) + (composite ? 16 : 0);
        const bytes = (profile.compact ? 48 : 192)*1024*1024;
        limit = Math.min(limit, Math.sqrt(Math.floor(bytes/(output+pass))/(width*height)));
      }
      w=width; h=height; density=dpr; samples=passSamples;
      base = Math.min(ratioCap,dpr);
      // Never trim the authored floor here. The normal renderer and pass
      // allocation limits still apply independently at every size.
      ceiling = Math.max(base, Math.min(limit,base*maxScale));
      scaleLimit = Math.min(maxScale,ceiling/base);
    }
    const ratio = Math.min(ceiling,base*scale);
    ratios[0] = ratio;
    ratios[1] = composite ? Math.max(base,ratio) : ratio;
    ratios[2] = ratio/base;
    ratios[3] = base;
    return ratios;
  }
  return Object.freeze({maxScale,sample,get scaleLimit(){return scaleLimit;}});
}
