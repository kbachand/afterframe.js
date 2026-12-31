import {TRANSFORM_SLOTS} from './transform_batch.js';
import {reflectGPUInputs} from './fiber.js';
import {ShaderLib,stageSource,stockStages,slotSafeFragment} from './shaders.js';
import {ShaderMaterial,UniformsUtils} from './appearance.js';
import {BackSide,DoubleSide,NormalBlending} from './constants.js';

const maps=['map','normalMap','bumpMap','alphaMap','roughnessMap','metalnessMap','emissiveMap','aoMap'];
// Mapped or extended lit surfaces need an explicit coverage guarantee.
// An untextured stock shadow caster has that property by construction.
function solidSurface(m,depth){
  if(depth)return m.alphaTest===0&&m.opacity>=0&&!m.map&&!m.alphaMap;
  return (m.solidCoverage||m.depthPrepass)&&m.isMeshStandardMaterial&&
    !m.transparent&&m.opacity===1&&m.alphaTest===0&&!m.alphaMap&&
    !m.transmission&&m.blending===NormalBlending&&m.depthTest&&m.depthWrite&&m.colorWrite&&!m.wireframe;
}
const alphaCheck='if(diffuseColor.a<alphaTest)discard;';
function features(m,o,frame,depth,omitShadow){
  const a=o.geometry?.attributes??{};
  let str='#define NUM_DIR_LIGHTS '+frame.directional.length+'\n#define AF_LOCAL '+frame.local.length+'\n';
  function define(key,condition){if(condition)str+='#define '+key+' 1\n';}
  if(o.transformBatch)str+='#define AF_TRANSFORM_SLOTS '+(o.transformBatch.capacity??TRANSFORM_SLOTS)+'\n';
  define('USE_INSTANCING',o.isInstancedMesh);define('AF_INSTANCE_COLOR',o.instanceColor);
  define('USE_COLOR',m.vertexColors&&a.color);define('AF_POINTS',o.isPoints);
  define('DOUBLE_SIDED',m.side===DoubleSide);define('FLIP_SIDED',m.side===BackSide);
  define('AF_FLAT',m.flatShading);define('AF_NORMAL',m.isMeshNormalMaterial);
  define('AF_UNLIT',m.isMeshBasicMaterial||m.isPointsMaterial||m.isLineBasicMaterial);
  define('USE_SHADOWMAP',!depth&&!omitShadow&&frame.shadow);define('USE_FOG',m.fog&&frame.fog);
  define('AF_LINEAR_SHADOW',!depth&&!omitShadow&&frame.linearShadow);
  define('AF_FINITE_POINTS',!depth&&frame.finitePoints);
  define('FOG_EXP2',frame.fog?.isFogExp2);
  define('USE_SHEEN',m.sheen>0);define('USE_CLEARCOAT',m.clearcoat>0);
  define('USE_TRANSMISSION',!depth&&m.transmission>0);
  define('AF_OUTPUT',!depth&&frame.output);define('AF_TONEMAP',!depth&&frame.tone&&m.toneMapped);
  define('PREMULTIPLIED_ALPHA',m.premultipliedAlpha);
  for(const k of maps)define('USE_'+k.toUpperCase(),m[k]);
  for(const [k,v] of Object.entries(m.defines??{}))if(v!==false)str+='#define '+k+' '+v+'\n';
  return str;
}
// Only fold an explicitly grouped pair of built-in camera uniforms. Leave
// other multiplication orders, local declarations, macros and overrides alone.
// Parentheses matter here, e.g. a pair can be the sole argument to a function.
export function composeCameraPair(material, recipe) {
  // A basic material can supply a full vertex replacement in onBeforeCompile.
  // The stock stages contain directives and must go through chunk expansion.
  const vertex = recipe.vertexShader, uniforms = recipe.uniforms;
  if (material.precomposeCamera === false || !(material.isShaderMaterial || material.isMeshBasicMaterial) ||
      !vertex.includes('projectionMatrix') || /#|\/\*|\/\//.test(vertex) ||
      /\bafClipFromWorld\b/.test(vertex + '\n' + recipe.fragmentShader) ||
      Object.keys(material.defines ?? {}).length ||
      ['viewMatrix', 'projectionMatrix', 'afClipFromWorld'].some(key => Object.hasOwn(uniforms, key))) return false;
  const combined = vertex.replace(/\(\s*projectionMatrix\s*\*\s*viewMatrix\s*\)/g, '(afClipFromWorld)');
  if (combined === vertex || /\b(?:viewMatrix|projectionMatrix)\b/.test(combined)) return false;
  recipe.vertexShader = 'uniform mat4 afClipFromWorld;\n' + combined;
  return true;
}

// Only specialize reads of the built-in instance attribute in products.
// Declarations, macros and custom bindings may depend on its exact type.
function instanceProducts(m) {
  const v=m.vertexShader;
  if(!m.isShaderMaterial||!v||!/\binstanceMatrix\b/.test(v)||
      Object.hasOwn(m.uniforms??{},'instanceMatrix')||Object.keys(m.defines??{}).length||
      /#(?!\s*(?:ifdef|ifndef|else|endif)\b)|\/\*|\/\//.test(v))return false;
  return !/\binstanceMatrix\b/.test(v.replace(/([=(])\s*instanceMatrix\b(?=\s*\*)|(\*)\s*instanceMatrix\b(?=\s*[;*)])/g,'$1$2'));
}

// When the parent and instance are both affine, both constant last
// rows can be propagated through a world transform. Keep the original
// left-to-right multiplication and the mat4 uniform on the CPU side.
function affineParent(m) {
  const v=m.vertexShader;
  return !m.packModelRows && !Object.hasOwn(m.uniforms??{},'modelMatrix') &&
    /\bmodelMatrix\s*\*\s*instanceMatrix\b/.test(v) &&
    !/\bmodelMatrix\b/.test(v.replace(/([=(])\s*modelMatrix\b(?=\s*[*;)])/g,'$1'));
}

// Check the actual matrices, including custom projections and projective
// camera parents. A view inverse can round to 1 only at upload precision.
function sparseCamera(u) {
  const p = u?.projectionMatrix?.elements, v = u?.viewMatrix?.elements;
  return p && v && p[1]===0 && p[2]===0 && p[3]===0 && p[4]===0 &&
    p[6]===0 && p[7]===0 && p[8]===0 && p[9]===0 && p[11]===0 &&
    Math.fround(p[15])===1 && v[3]===0 && v[7]===0 && v[11]===0 && Math.fround(v[15])===1;
}

// Expose structural zeros and ones to the shader compiler without changing
// matrix multiplication order or baking scale, rotation or translation.
function specializeCamera(recipe) {
  const {vertexShader:vertex, uniforms} = recipe;
  if (!uniforms || Object.hasOwn(uniforms,'projectionMatrix') || Object.hasOwn(uniforms,'viewMatrix') ||
      /#(?!\s*(?:ifdef|ifndef|else|endif)\b)|\/\*|\/\//.test(vertex)) return;
  const product = /([=(])(\s*)(projectionMatrix|viewMatrix)\b(?=\s*\*)/g;
  // Reject other uses, including struct members and parameter declarations.
  if (/\b(?:projectionMatrix|viewMatrix)\b/.test(vertex.replace(product,'$1'))) return;
  recipe.vertexShader = vertex.replace(product, (_, op, space, name) => op + space + (name==='projectionMatrix'
    ? 'mat4(projectionMatrix[0].x,0.,0.,0.,0.,projectionMatrix[1].y,0.,0.,0.,0.,projectionMatrix[2].z,0.,projectionMatrix[3].xyz,1.)'
    : 'mat4(vec4(viewMatrix[0].xyz,0.),vec4(viewMatrix[1].xyz,0.),vec4(viewMatrix[2].xyz,0.),vec4(viewMatrix[3].xyz,1.))'));
}

// Keep the application's matrix products in the original order. Only use a
// row-backed model matrix for ordinary vertex reads of the built-in uniform.
// Reject custom bindings, declarations, macros and shared fragment inputs.
export function packModelRows(material, recipe) {
  const vertex = recipe.vertexShader, fragment = recipe.fragmentShader;
  if (!material.isShaderMaterial || material.packModelRows !== true ||
      !/\bmodelMatrix\b/.test(vertex) || Object.keys(material.defines ?? {}).length ||
      /\b(?:afModelRows|modelMatrix)\b|#\s*(?:define|include)/.test(fragment) ||
      /\b(?:afModelRows|transpose)\b|#(?!\s*(?:ifdef|ifndef|else|endif)\b)|\/\*|\/\//.test(vertex) ||
      !recipe.uniforms || Object.hasOwn(recipe.uniforms, 'modelMatrix') || Object.hasOwn(recipe.uniforms, 'afModelRows')) return false;
  // Local declarations, field accesses, function parameters and directives
  // must stay untouched. Allow reads in expressions only.
  if (/\bmodelMatrix\b/.test(vertex.replace(/([=(*+\-\/])\s*\bmodelMatrix\b/g, '$1'))) return false;
  recipe.vertexShader = 'uniform vec4 afModelRows[4];\n' +
    '#define modelMatrix transpose(mat4(afModelRows[0],afModelRows[1],afModelRows[2],afModelRows[3]))\n' + vertex;
  return true;
}

export function createPrograms(renderer,tex){
  const gl=renderer.getContext(),parallel=gl.getExtension('KHR_parallel_shader_compile');
  const shared=new Map(),byMaterial=new WeakMap(),filtered=new WeakMap(),entries=renderer.info.programs;
  function link(vs,fs,name,packedModel){
    const p=gl.createProgram();
    function attach(kind,source){
      const shader=gl.createShader(kind);gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(p,shader);return shader;
    }
    const v=attach(gl.VERTEX_SHADER,vs),f=attach(gl.FRAGMENT_SHADER,fs);
    gl.bindAttribLocation(p,0,'position');gl.linkProgram(p);
    let uniforms;
    const record={program:p,vertexShader:v,fragmentShader:f,name,
      isReady:()=>!!uniforms||!parallel||gl.getProgramParameter(p,parallel.COMPLETION_STATUS_KHR),
      getUniforms(){
        if(uniforms)return uniforms;
        if(!gl.getProgramParameter(p,gl.LINK_STATUS)){
          const err=gl.getShaderInfoLog(v)+' '+gl.getShaderInfoLog(f)+' '+gl.getProgramInfoLog(p);
          renderer.debug.onShaderError?.(gl,p,v,f);
          throw Error('Afterframe shader '+name+': '+err);
        }
        uniforms=reflectGPUInputs(gl,p,tex,packedModel,record.slotIndexed);return uniforms;
      }};
    entries.push(record);return record;
  }
  function prepare(m,o,frame,depth=false,receiveShadow){
    // Hot cache by material version, scene lighting and vertex layout.
    // Untextured stock Basic gets its alpha entirely from opacity. Keep the
    // predicate in the variant key so a cutoff change cannot reuse this path.
    const plain=!depth && m.isMeshBasicMaterial && !m.map && !m.alphaMap &&
      m.opacity===1 && m.alphaTest===0 && !m.transparent;
    const solid=plain || solidSurface(m,depth);
    // These zero crossings select distinct variants even when an application
    // animates a scalar without incrementing the material version.
    const physical=!depth && m.isMeshStandardMaterial;
    // Keep the signed 31-bit variant key and cache both settings when a
    // quality controller switches filtering without changing the material.
    const specularAA=physical && m.specularAA===true && !m.flatShading;
    const cache=specularAA?filtered:byMaterial;
    let variants=cache.get(m);
    // Unmodified lit stages without either alpha source have constant
    // coverage. Separate this from explicit coverage: an extension that
    // changes opacity must not inherit the automatic path or a prepass.
    const automatic=physical && !solid && !m.map && !m.alphaMap &&
      m.opacity===1 && m.alphaTest===0 && !m.transparent && !m.transmission &&
      m.blending===NormalBlending && m.depthTest && m.depthWrite && m.colorWrite && !m.wireframe;
    const omitShadow=physical && m.specializeShadows===true && !!frame.shadow && !(receiveShadow??o.receiveShadow);
    const omitLobes=physical && m.omitZeroLobes===true;
    const bounded=physical && m.boundedLights===true && frame.local.length>0;
    const sharedBRDF=physical && m.sharedBRDF===true && frame.local.length+frame.directional.length>0;
    // The fallback may already be cached for an opacity change. An alpha
    // source or transmission also needs its own shader defines in that case.
    // Keep zero distinct and the combined key inside a signed 31-bit integer.
    // Unlit, depth and explicit shader programs need no additional cache entry.
    const pass=physical&&frame.skyLight===false ? -1-frame.key : frame.key;
    const variant=pass*131072+(m.map?65536:0)+(m.alphaMap?32768:0)+(!depth&&m.transmission>0?16384:0)+
      (automatic?8192:0)+(sharedBRDF?4096:0)+(bounded?2048:0)+(omitLobes?1024:0)+(omitShadow?512:0)+
      (physical&&m.sheen===0?256:0)+(physical&&m.clearcoat===0?128:0)+(solid?64:0)+
      (o.transformBatch?32:0)+(depth?16:0)+(o.isPoints?8:0)+(o.geometry?.attributes.color?4:0)+
      (o.instanceColor?2:0)+(o.isInstancedMesh?1:0);
    if(!variants||variants.version!==m.version||variants.precompose!==m.precomposeCamera||variants.packRows!==m.packModelRows){
      const cameraProducts=m.isShaderMaterial && m.precomposeCamera!==false &&
        /\b(?:projectionMatrix|viewMatrix)\s*\*/.test(m.vertexShader);
      const instances=instanceProducts(m);
      variants={version:m.version,precompose:m.precomposeCamera,packRows:m.packModelRows,cameraProducts,
        instanceProducts:instances,affineParent:instances&&affineParent(m),cache:new Map()};cache.set(m,variants);
    }
    // Keep the wide layout outside the signed variant range without
    // constructing a string for every split draw.
    const sparse=!depth && variants.cameraProducts &&
      m.onBeforeCompile===ShaderMaterial.prototype.onBeforeCompile && sparseCamera(frame.u);
    const layout=o.transformBatch?.capacity>TRANSFORM_SLOTS?4294967296+variant:variant;
    const affine=!depth && o.isInstancedMesh && !o.transformBatch && variants.instanceProducts &&
      m.affineInstances!==false && m.onBeforeCompile===ShaderMaterial.prototype.onBeforeCompile &&
      renderer.vertices?.affineStream?.(o.instanceMatrix);
    const world=affine&&variants.affineParent&&o.matrixWorld?.elements;
    const parent=world&&world[3]===0&&world[7]===0&&world[11]===0&&world[15]===1;
    const key=layout+(sparse?8589934592:0)+(parent?34359738368:affine?17179869184:0);
    const cached=variants.cache.get(key);if(cached)return cached;
    // All depth variants use the same lighting-free layout. Shader warmup
    // and shadow rendering must not diverge with the color target or fog.
    if(depth)frame={local:[],directional:[]};
    const lib=depth?ShaderLib.depth:m.isShaderMaterial?m:ShaderLib.standard;
    const recipe={vertexShader:lib.vertexShader,fragmentShader:lib.fragmentShader,
      uniforms:m.isShaderMaterial?m.uniforms:UniformsUtils.clone(lib.uniforms)};
    m.onBeforeCompile?.(recipe,renderer);
    const composed = !depth && (m.isShaderMaterial || recipe.vertexShader !== lib.vertexShader) && composeCameraPair(m, recipe);
    if (sparse && !composed && !Object.keys(m.defines ?? {}).length) specializeCamera(recipe);
    if(affine)recipe.vertexShader=recipe.vertexShader.replace(/\binstanceMatrix\b/g,'mat4(instanceMatrix)');
    if(parent)recipe.vertexShader=recipe.vertexShader.replace(/\bmodelMatrix\b/g,'mat4(mat4x3(modelMatrix))');
    const packedModel = !depth && !o.transformBatch && packModelRows(m, recipe);
    const stock=physical && stockStages(recipe,m);
    let opaque=false;
    if(automatic && stock){
      recipe.fragmentShader=recipe.fragmentShader.replace(alphaCheck,'');
    }else if(plain){
      // Coverage guarantees never extend to custom chunks, sources or uniforms.
      // This specialization does not opt unlit meshes into a second pass.
      if(stockStages(recipe,m))recipe.fragmentShader=recipe.fragmentShader.replace(alphaCheck,'');
    }else if(solid&&(!depth||recipe.fragmentShader===ShaderLib.depth.fragmentShader)){
      const fragment=recipe.fragmentShader.replace(alphaCheck,'');
      if(fragment!==recipe.fragmentShader&&!/\b(discard|gl_FragDepth)\b/.test(fragment)){
        recipe.fragmentShader=fragment;
        opaque=!depth;
      }
    }
    let defines=features(m,o,frame,depth,omitShadow);
    if(specularAA)defines+='#define AF_SPECULAR_AA 1\n';
    if(stock){
      if(frame.skyLight===false)defines+='#define AF_SKIP_SKY 1\n';
      // Even a single shadowed directional light benefits from rejecting
      // zero incidence before its filter. Extensions may implement backlighting.
      if((frame.shadow&&!omitShadow)||frame.local.length+frame.directional.length>1)defines+='#define AF_STOCK_LIGHTING 1\n';
    }else if(sharedBRDF){
      // Unlike stock lighting, an extension may add backlighting before or
      // after RE_Direct. Only skip the zero-weight reflection inside it.
      defines+='#define AF_SHARED_BRDF 1\n';
    }
    // Opt-in extensions can keep their custom directional response and
    // still reject local lights whose attenuation is exactly zero.
    if((stock&&frame.local.length)||bounded)defines+='#define AF_BOUNDED_LIGHTS 1\n';
    // Custom shaders can opt in to exact zero-weight elimination without
    // assuming their direct response or transform indexing is stock.
    if(stock||omitLobes){
      if(m.sheen===0)defines+='#define AF_SKIP_SHEEN 1\n';
      if(m.clearcoat===0)defines+='#define AF_SKIP_COAT 1\n';
    }
    // Chunk replacements can change slot use even with the same unexpanded
    // source strings. Keep the reflected uniform layout in the shared key.
    const slotIndexed=!!(o.transformBatch && physical && (stock || slotSafeFragment(recipe,m)));
    const id=(slotIndexed?'slots\0':'')+(affine?'affine\0':'')+(packedModel?'rows\0':'')+defines+'\0'+recipe.vertexShader+'\0'+recipe.fragmentShader;
    let program=shared.get(id);
    if(!program){
      const v=stageSource(recipe.vertexShader,defines,true,affine),f=stageSource(recipe.fragmentShader,defines,false);
      program=link(v,f,m.name||m.type,packedModel);
      program.slotIndexed=slotIndexed;
      program.cacheKey=(depth?'depth':m.type)+','+entries.length+','+defines.trim().replaceAll('\n',',');
      shared.set(id,program);
    }
    const result={program,custom:recipe.uniforms,opaque,composed};
    variants.cache.set(key,result);return result;
  }
  function dispose(){
    for(const {program,vertexShader,fragmentShader} of entries){gl.deleteProgram(program);gl.deleteShader(vertexShader);gl.deleteShader(fragmentShader);}
    shared.clear();entries.length=0;
  }
  return {prepare,dispose};
}
