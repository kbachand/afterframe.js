import {Color,Vector3,Matrix4} from './math.js';
import {DepthTexture,WebGLRenderTarget} from './appearance.js';
import {LinearFilter} from './constants.js';

const world=(o,p)=>p.setFromMatrixPosition(o.matrixWorld);
const at=new Vector3(),aim=new Vector3();
function lightColor(out,light){return out.copy(light.color).multiplyScalar(light.intensity);}
// A consistent layout for the common pass inputs. Keep each pass independent
// for captures and nested renders. Shader names must not resolve through
// Object.prototype (including "constructor" and "toString").
function PassInputs(ground,sky,ambient,fog,output,renderer,camera,scratch){
  this.afGround=ground;this.afSky=sky;this.afAmbient=ambient;
  this.fogColor=output&&fog?(scratch.fog??=new Color()).copy(fog.color).convertLinearToSRGB():fog?.color;
  this.fogNear=fog?.near;this.fogFar=fog?.far;this.fogDensity=fog?.density;
  this.toneMappingExposure=renderer.toneMappingExposure;
  this.viewMatrix=camera.matrixWorldInverse;this.projectionMatrix=camera.projectionMatrix;
  this.cameraPosition=world(camera,scratch.eye??=new Vector3());
}
PassInputs.prototype=Object.create(null);

export function collectLighting(scene,camera,renderer,visit,scratch={}){
  // The renderer lends these numeric buffers to one active pass. Standalone
  // calls and nested passes own independent storage. Keep light references
  // on the short-lived pass, never in the persistent scratch space.
  const directional=[],local=[];
  const ground=(scratch.ground??=new Color()).setScalar(0);
  const sky=(scratch.sky??=new Color()).setScalar(0);
  const ambient=(scratch.ambient??=new Color()).setScalar(0);
  const view=camera.matrixWorldInverse;
  const probe=scene.environment?.userData?.irradiance;
  // Only a probe or a visible hemisphere contributes to the ground/sky pair.
  // Presence, not intensity, keeps animated lights on a stable program.
  let skyLight=!!probe;
  if(probe){
    const energy=2.30*(scene.environmentIntensity??1);
    ground.copy(probe.base).multiplyScalar(energy);sky.copy(probe.top).multiplyScalar(energy);
  }
  scene.traverseVisible(o=>{
    if(visit)visit(o);
    if(!o.isLight||!o.layers.test(camera.layers))return;
    if(o.isAmbientLight)ambient.add(lightColor(scratch.tint??=new Color(),o));
    else if(o.isHemisphereLight){skyLight=true;ground.add((scratch.tint??=new Color()).copy(o.groundColor).multiplyScalar(o.intensity));sky.add(lightColor(scratch.tint,o));}
    else if(o.isDirectionalLight)directional.push(o);
    else if(o.isSpotLight||o.isPointLight||o.isRectAreaLight)local.push(o);
  });
  if(directional.length>1)directional.sort((a,b)=>Number(b.castShadow)-Number(a.castShadow));
  if(directional.length>6)directional.length=6;
  if(local.length>12){
    local.sort((a,b)=>b.intensity-a.intensity);local.length=12;
  }
  const fog=scene.fog;
  const output=!renderer.getRenderTarget(),tone=!!renderer.toneMapping&&output;
  const shadow=renderer.shadowMap.enabled&&directional[0]?.castShadow?directional[0]:null;
  const u=new PassInputs(ground,sky,ambient,fog,output,renderer,camera,scratch);
  for(let i=0;i<directional.length;i++){
    const l=directional[i], slots=scratch.directional??=[];
    const slot=slots[i]??={direction:new Vector3(),color:new Color(),
      axis:'directionalLights['+i+'].direction',tint:'directionalLights['+i+'].color'};
    u[slot.axis]=world(l,slot.direction).sub(l.target.getWorldPosition(aim)).transformDirection(view);
    u[slot.tint]=lightColor(slot.color,l);
  }
  let finitePoints=false;
  if(local.length){
    const n=4*local.length;
    const pool=scratch.byCount??=[];
    const vectors=pool[local.length]??={pos:new Float32Array(n),color:new Float32Array(n),
      cone:new Float32Array(n),spread:new Float32Array(local.length)};
    const {pos,color,cone,spread}=vectors;
    u.afLamps=pos;u.afEmission=color;u.afCone=cone;u.afSpread=spread;
    for(let i=0;i<local.length;i++){
      const l=local[i],k=4*i;
      world(l,at).applyMatrix4(view).toArray(pos,k);pos[k+3]=l.distance??0;
      lightColor(scratch.tint??=new Color(),l).multiplyScalar(l.isRectAreaLight?l.width*l.height*.35:1).toArray(color,k);
      color[k+3]=l.decay??2;
      cone[k]=cone[k+1]=cone[k+2]=spread[i]=0;cone[k+3]=-1;
      if(l.isSpotLight){
        l.target.getWorldPosition(aim).applyMatrix4(view).sub(at).normalize().toArray(cone,k);
        cone[k+3]=Math.cos(l.angle);spread[i]=Math.max(cone[k+3]+.00001,Math.cos(l.angle*(1-l.penumbra)));
      }else if(l.isPointLight && l.sourceRadius>0 && Number.isFinite(l.sourceRadius)){
        // A point has no cone. Tag its unused slot outside the cosine range.
        // The reflection half-vector subtends half the angular radius.
        cone[k+3]=-2;
        spread[i]=.25*l.sourceRadius*l.sourceRadius;
        finitePoints=true;
      }
    }
  }
  // A supplied comparison target can opt into shader interpolation. Include
  // this in the pass key so warmup and subsequent filter changes stay coherent.
  const atlas=shadow?.shadow.map?.depthTexture;
  const linearShadow=atlas?.compareFunction!=null&&(atlas.minFilter===LinearFilter||atlas.magFilter===LinearFilter);
  const key=directional.length+8*local.length+128*(Number(output)+2*Number(tone)+4*Number(!!shadow)+8*(fog?.isFogExp2?2:fog?1:0)+32*Number(linearShadow));
  return {u,key:key+8192*Number(finitePoints),token:{},output,tone,shadow,linearShadow,skyLight,directional,local,fog,finitePoints};
}
// A stable glass capture uses the same light transforms and linear
// intensities. Keep its own uniform table and token so per-draw inputs
// and output-space fog never leak between passes.
export function captureLighting(frame,camera,renderer,scratch){
  const {directional,local,skyLight,fog,finitePoints,shadow,linearShadow,u:source}=frame;
  const u=new PassInputs(source.afGround,source.afSky,source.afAmbient,fog,false,renderer,camera,scratch);
  for(let i=0;i<directional.length;i++){
    const {axis,tint}=scratch.directional[i];
    u[axis]=source[axis];u[tint]=source[tint];
  }
  if(local.length){
    u.afLamps=source.afLamps;u.afEmission=source.afEmission;
    u.afCone=source.afCone;u.afSpread=source.afSpread;
  }
  const key=frame.key&~(128|256);
  return {u,key,token:{},output:false,tone:false,shadow,linearShadow,skyLight,directional,local,fog,finitePoints};
}
// A cache key certifies only the caster inputs. The renderer owns the
// projection and the lifetime of the actual depth attachment.
function sameProjection(stamp,clip){
  for(let i=0;i<16;i++)if(stamp[i]!==clip[i])return false;
  return true;
}
export function drawShadow(renderer,f,draw,scene){
  const gl=renderer.getContext(),light=f.shadow,shadow=light.shadow,camera=shadow.camera;
  const max=renderer.maxShadow;
  const w=Math.min(max,shadow.mapSize.x),h=Math.min(max,shadow.mapSize.y);
  if(!shadow.map){
    const depthTexture=new DepthTexture(w,h);depthTexture.compareFunction=gl.LEQUAL;
    shadow.map=new WebGLRenderTarget(w,h,{depthTexture});shadow.map.depthOnly=true;shadow.needsUpdate=true;
  }
  if(shadow.map.width!==w||shadow.map.height!==h){shadow.map.setSize(w,h);shadow.needsUpdate=true;}
  const force=shadow.needsUpdate||renderer.shadowMap.needsUpdate;
  const automatic=renderer.shadowMap.autoUpdate&&shadow.autoUpdate;
  const clip=new Matrix4();
  if(force||automatic){
    camera.position.setFromMatrixPosition(light.matrixWorld);
    camera.lookAt(light.target.getWorldPosition(aim));camera.updateProjectionMatrix();camera.updateMatrixWorld();
    clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    const source=shadow.getCacheKey;
    const key=automatic&&source?source(light,scene):null;
    const stamp=key==null?null:renderer.textures.shadowStamp(shadow.map);
    const depth=shadow.map.depthTexture;
    if(force||!stamp||stamp.key!==key||stamp.source!==source||stamp.scene!==scene||
        stamp.light!==light||stamp.depth!==depth||stamp.version!==depth.version||
        stamp.layers!==camera.layers.mask||!sameProjection(stamp.clip,clip.elements)){
      const before=renderer.getRenderTarget();
      try{
        renderer.setRenderTarget(shadow.map);gl.colorMask(false,false,false,false);gl.depthMask(true);gl.clear(gl.DEPTH_BUFFER_BIT);
        draw(camera);
      }finally{gl.colorMask(true,true,true,true);renderer.setRenderTarget(before);}
      if(key!=null)renderer.textures.shadowStamp(shadow.map,{
        key,source,scene,light,depth,version:depth.version,layers:camera.layers.mask,clip:clip.elements.slice()
      });
      shadow.needsUpdate=renderer.shadowMap.needsUpdate=false;
    }
  }else clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  f.u.directionalShadowMap=shadow.map.depthTexture;
  f.u.afShadowClip=clip;
  f.u.afShadowSettings=[shadow.radius/w,shadow.bias,shadow.normalBias/(camera.far-camera.near)];
}

// Homogeneous clip planes. Absolute plane length is retained so the inner
// test needs only one world radius per mesh, even with non-uniform scaling.
export function clipPlanes(camera,scratch={}){
  // A render list or compact view owns its planes. Callers without scratch
  // still get a self-contained snapshot, including during nested rendering.
  const clip=scratch.frustumMatrix??=new Matrix4();
  const planes=scratch.frustumPlanes??=[[],[],[],[],[],[]];
  const a=clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements;
  for(let i=0;i<6;i++){
    const j=i%3,s=i<3?1:-1,p=planes[i];
    const x=a[3]+s*a[j],y=a[7]+s*a[j+4],z=a[11]+s*a[j+8];
    p[0]=x;p[1]=y;p[2]=z;p[3]=a[15]+s*a[j+12];
    // Axis-aligned projections have only one non-zero component per normal.
    p[4]=x===0&&y===0?Math.abs(z):x===0&&z===0?Math.abs(y):y===0&&z===0?Math.abs(x):Math.hypot(x,y,z);
  }
  return planes;
}
export function culled(object,planes){
  if(!object.frustumCulled)return false;
  const bounds=object.isInstancedMesh?object:object.geometry;
  if(!bounds.boundingSphere)bounds.computeBoundingSphere();
  const {center,radius}=bounds.boundingSphere;
  const world=object.matrixWorld;
  // A centered local sphere translates to the last column of an affine
  // world transform, even on rotated, skewed or nonuniformly scaled meshes.
  const p=center.x===0&&center.y===0&&center.z===0&&world.elements[15]===1
    ? at.setFromMatrixPosition(world) : at.copy(center).applyMatrix4(world);
  if(object.isInstanceCell){
    // Project each half-axis onto the plane normal. A flat or tall cluster
    // can lie outside even while its enclosing sphere crosses the plane.
    const e=object.matrixWorld.elements,h=object.halfSize;
    for(const plane of planes){
      const x=plane[0],y=plane[1],z=plane[2],distance=x*p.x+y*p.y+z*p.z+plane[3];
      if(distance>=0)continue;
      const span=Math.abs(x*e[0]+y*e[1]+z*e[2])*h.x+
        Math.abs(x*e[4]+y*e[5]+z*e[6])*h.y+
        Math.abs(x*e[8]+y*e[9]+z*e[10])*h.z;
      if(distance < -span-1e-6*plane[4])return true;
    }
    return false;
  }
  // An interior center proves that a nonempty sphere intersects the
  // frustum. Compute its world radius only at the first outside plane.
  let r;
  for(let i=0;i<planes.length;i++){
    const plane=planes[i];
    const distance=plane[0]*p.x+plane[1]*p.y+plane[2]*p.z+plane[3];
    if(distance>=0&&radius>=0)continue;
    r??=radius*world.getMaxScaleOnAxis();
    if(distance < -r*plane[4])return true;
  }
  return false;
}
