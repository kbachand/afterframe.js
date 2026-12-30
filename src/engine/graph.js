import {Vector2,Vector3,Quaternion,Euler,Matrix3,Matrix4,Color,Ray,Sphere,Box3} from './math.js';
import {BufferGeometry, InstancedBufferAttribute} from './geometry.js';
import {EventDispatcher} from './events.js';
import {MeshBasicMaterial} from './appearance.js';

const axes=[new Vector3(1,0,0),new Vector3(0,1,0),new Vector3(0,0,1)];

// Manual transforms can be edited through matrix.elements, without an API
// call. A manual node keeps one snapshot of whichever matrix drives its world.
function manualChanged(node, matrix) {
  const previous = node._manualElements ??= new Float64Array(16);
  const values = matrix.elements;
  let changed = false;
  for (let i = 0; i < 16; i++) {
    if (previous[i] !== values[i]) {
      previous[i] = values[i];
      changed = true;
    }
  }
  return changed;
}

function refreshTransform(node, force) {
  const local = node.matrixAutoUpdate, world = node.matrixWorldAutoUpdate;
  const mode = (local ? 1 : 0) | (world ? 2 : 0);
  const switched = node._transformMode !== mode;
  if (local) {
    const last = node._poseSnapshot;
    const p = node.position, q = node.quaternion, s = node.scale;
    if (switched || p.x !== last.px || p.y !== last.py || p.z !== last.pz ||
        q.x !== last.qx || q.y !== last.qy || q.z !== last.qz || q.w !== last.qw ||
        s.x !== last.sx || s.y !== last.sy || s.z !== last.sz) node.updateMatrix();
  }
  if (switched) node._transformMode = mode;
  const manual = mode !== 3 && manualChanged(node, world ? node.matrix : node.matrixWorld);
  // A targeted world-space query can refresh a parent without walking its
  // other descendants. Compare revisions on their next visit, too.
  if (force || node.matrixWorldNeedsUpdate || switched || manual ||
      (world && node._parentRevision !== (node.parent ? node.parent._worldRevision : 0))) node.syncWorld();
}

class Layers {
  mask=1;
  set(layer){this.mask=1<<layer;}
  enable(layer){this.mask|=1<<layer;}
  disable(layer){this.mask&=~(1<<layer);}
  test(other){return (this.mask&other.mask)!==0;}
}
export class Object3D extends EventDispatcher {
  constructor(){
    super();
    this.type='Object3D';this.isObject3D=true;this.name='';this.parent=null;this.children=[];
    this.position=new Vector3();this.scale=new Vector3(1,1,1);this.up=new Vector3(0,1,0);
    this.rotation=new Euler();this.quaternion=new Quaternion();
    this.rotation._onChange(()=>this.quaternion.setFromEuler(this.rotation,false));
    this.quaternion._onChange(()=>this.rotation.setFromQuaternion(this.quaternion,undefined,false));
    this.matrix=new Matrix4();this.matrixWorld=new Matrix4();this.modelViewMatrix=new Matrix4();this.normalMatrix=new Matrix3();
    this.matrixAutoUpdate=true;this.matrixWorldAutoUpdate=true;this.matrixWorldNeedsUpdate=false;
    this._transformMode=-1;this._worldRevision=0;this._parentRevision=-1;this._manualElements=null;
    // Keep the ten comparisons on a single object shape even when a tree
    // mixes lights, cameras, meshes and nodes with application properties.
    this._poseSnapshot={px:0,py:0,pz:0,qx:0,qy:0,qz:0,qw:1,sx:1,sy:1,sz:1};
    this.visible=true;this.castShadow=false;this.receiveShadow=false;this.layers=new Layers();
    this.renderOrder=0;this.frustumCulled=true;this.userData={};
  }
  add(...nodes){for(const child of nodes){if(!child?.isObject3D||child===this)continue;
    child.removeFromParent();child.parent=this;child._parentRevision=-1;this.children.push(child);child.dispatchEvent({type:'added'});}return this;}
  remove(...nodes){for(const child of nodes){const i=this.children.indexOf(child);if(i<0)continue;
    this.children.splice(i,1);child.parent=null;child._parentRevision=-1;child.dispatchEvent({type:'removed'});}return this;}
  removeFromParent(){this.parent?.remove(this);return this;}
  clear(){for(const node of this.children){node.parent=null;node._parentRevision=-1;node.dispatchEvent({type:'removed'});}this.children.length=0;return this;}
  traverse(fn){
    fn(this);
    const children=this.children;
    for(let i=0;i<children.length;i++)children[i].traverse(fn);
  }
  traverseVisible(fn){
    if(!this.visible)return;
    fn(this);
    const children=this.children;
    for(let i=0;i<children.length;i++)children[i].traverseVisible(fn);
  }
  getObjectByProperty(key,value){if(this[key]===value)return this;for(const c of this.children){const hit=c.getObjectByProperty(key,value);if(hit)return hit;}}
  getObjectByName(name){return this.getObjectByProperty('name',name);}
  updateMatrix(){
    const p=this.position,q=this.quaternion,s=this.scale;
    this.matrix.compose(p,q,s);
    const last=this._poseSnapshot;
    last.px=p.x;last.py=p.y;last.pz=p.z;
    last.qx=q.x;last.qy=q.y;last.qz=q.z;last.qw=q.w;
    last.sx=s.x;last.sy=s.y;last.sz=s.z;
    this.matrixWorldNeedsUpdate=true;
  }
  updateMatrixWorld(force=false){
    refreshTransform(this,force);
    const children=this.children;
    for(let i=0;i<children.length;i++)children[i].updateMatrixWorld(force);
  }
  syncWorld(){
    if(this.matrixWorldAutoUpdate){
      if(this.parent)this.matrixWorld.multiplyMatrices(this.parent.matrixWorld,this.matrix);
      else this.matrixWorld.copy(this.matrix);
    }
    this.matrixWorldNeedsUpdate=false;
    this._parentRevision=this.parent?this.parent._worldRevision:0;
    this._worldRevision++;
    if(this.isCamera)this.matrixWorldInverse.copy(this.matrixWorld).invert();
  }
  updateWorldMatrix(parents,children){
    if(parents)this.parent?.updateWorldMatrix(true,false);
    refreshTransform(this,false);
    if(children)for(let i=0;i<this.children.length;i++)this.children[i].updateWorldMatrix(false,true);
  }
  localToWorld(p){this.updateWorldMatrix(true,false);return p.applyMatrix4(this.matrixWorld);}
  worldToLocal(p){this.updateWorldMatrix(true,false);return p.applyMatrix4(new Matrix4().copy(this.matrixWorld).invert());}
  getWorldPosition(out){this.updateWorldMatrix(true,false);return out.setFromMatrixPosition(this.matrixWorld);}
  getWorldQuaternion(out){this.updateWorldMatrix(true,false);this.matrixWorld.decompose(new Vector3(),out,new Vector3());return out;}
  getWorldDirection(out){this.updateWorldMatrix(true,false);return out.setFromMatrixColumn(this.matrixWorld,2).normalize().multiplyScalar(this.isCamera?-1:1);}
  lookAt(x,y,z){
    const p=typeof x==='number'?new Vector3(x,y,z):x,eye=this.getWorldPosition(new Vector3());
    const m=new Matrix4();if(this.isCamera||this.isLight)m.lookAt(eye,p,this.up);else m.lookAt(p,eye,this.up);
    this.quaternion.setFromRotationMatrix(m);
    if(this.parent)this.quaternion.premultiply(this.parent.getWorldQuaternion(new Quaternion()).invert());
  }
  rotateOnAxis(axis,a){this.quaternion.multiply(new Quaternion().setFromAxisAngle(axis,a));return this;}
  rotateX(a){return this.rotateOnAxis(axes[0],a);}
  rotateY(a){return this.rotateOnAxis(axes[1],a);}
  rotateZ(a){return this.rotateOnAxis(axes[2],a);}
  translateOnAxis(axis,n){this.position.addScaledVector(axis.clone().applyQuaternion(this.quaternion),n);return this;}
  translateX(n){return this.translateOnAxis(axes[0],n);}
  translateY(n){return this.translateOnAxis(axes[1],n);}
  translateZ(n){return this.translateOnAxis(axes[2],n);}
  applyMatrix4(m){if(this.matrixAutoUpdate)this.updateMatrix();this.matrix.premultiply(m);this.matrix.decompose(this.position,this.quaternion,this.scale);return this;}
  applyQuaternion(q){this.quaternion.premultiply(q);return this;}
  copy(node,recursive=true){
    this._transformMode=-1;
    for(const k of ['name','visible','castShadow','receiveShadow','renderOrder','matrixAutoUpdate','matrixWorldAutoUpdate','frustumCulled','matrixWorldNeedsUpdate'])this[k]=node[k];
    for(const k of ['up','position','quaternion','scale','matrix','matrixWorld'])this[k].copy(node[k]);
    this.layers.mask=node.layers.mask; this.userData={...node.userData};
    if(node.geometry){this.geometry=node.geometry;this.material=Array.isArray(node.material)?node.material.slice():node.material;}
    if(node.isScene)for(const k of ['environment','background','fog','backgroundIntensity','environmentIntensity','overrideMaterial'])this[k]=node[k];
    if(recursive)for(const c of node.children)this.add(c.clone());return this;
  }
  clone(recursive=true){return new this.constructor().copy(this,recursive);}
  onBeforeRender(){}
  onAfterRender(){}
}
export class Group extends Object3D {isGroup=true;type='Group';}
export class Scene extends Object3D {isScene=true;type='Scene';background=null;environment=null;fog=null;overrideMaterial=null;environmentIntensity=1;backgroundIntensity=1;}
export class Mesh extends Object3D {
  constructor(geometry=new BufferGeometry(),material=new MeshBasicMaterial()){
    super();this.type='Mesh';this.isMesh=true;this.geometry=geometry;this.material=material;
  }
}
export class Points extends Mesh {isMesh=false;type='Points';isPoints=true;}
export class Line extends Mesh {isMesh=false;type='Line';isLine=true;}
export class InstancedMesh extends Mesh {
  constructor(g,m,n=0){
    super(g,m);this.type='InstancedMesh';this.isInstancedMesh=true;this.count=n;
    this.instanceMatrix=new InstancedBufferAttribute(new Float32Array(16*n),16);
    this.instanceColor=null;this.boundingBox=null;this.boundingSphere=null;
    const a=this.instanceMatrix.array;for(let i=0;i<a.length;i+=16)a[i]=a[i+5]=a[i+10]=a[i+15]=1;
  }
  getMatrixAt(i,out){return out.fromArray(this.instanceMatrix.array,i*16);}
  setMatrixAt(i,m){m.toArray(this.instanceMatrix.array,i*16);}
  setColorAt(i,c){this.instanceColor??=new InstancedBufferAttribute(new Float32Array(this.instanceMatrix.count*3).fill(1),3);c.toArray(this.instanceColor.array,i*3);}
  getColorAt(i,out){return out.fromArray(this.instanceColor.array,i*3);}
  computeBoundingBox(){
    const m=new Matrix4(),b=new Box3();
    if(!this.geometry.boundingBox)this.geometry.computeBoundingBox();
    this.boundingBox=new Box3();
    for(let i=0;i<this.count;i++){this.getMatrixAt(i,m);this.boundingBox.union(b.copy(this.geometry.boundingBox).applyMatrix4(m));}
  }
  computeBoundingSphere(){
    if(!this.geometry.boundingSphere)this.geometry.computeBoundingSphere();
    const m=new Matrix4(),s=new Sphere();this.boundingSphere=new Sphere();
    for(let i=0;i<this.count;i++){this.getMatrixAt(i,m);this.boundingSphere.union(s.copy(this.geometry.boundingSphere).applyMatrix4(m));}
  }
  *computeBoundingSphereSteps(){
    const geometry=this.geometry;
    if(!geometry.boundingSphere)yield* geometry.computeBoundingSphereSteps();
    const source=geometry.boundingSphere;
    if(!source||geometry!==this.geometry)return;
    const {count,instanceMatrix:attribute,boundingSphere:previous}=this;
    const {version,array}=attribute;
    const m=new Matrix4(),s=new Sphere(),bounds=new Sphere();
    for(let i=0;i<count;i++){
      if(i&&!(i&511)){
        yield;
        if(this.geometry!==geometry||geometry.boundingSphere!==source||this.count!==count||
           this.instanceMatrix!==attribute||attribute.array!==array||attribute.version!==version||
           this.boundingSphere!==previous)return;
      }
      this.getMatrixAt(i,m);
      bounds.union(s.copy(source).applyMatrix4(m));
    }
    this.boundingSphere=bounds;
  }
  copy(node,recursive){super.copy(node,recursive);this.count=node.count;this.instanceMatrix=node.instanceMatrix.clone();this.instanceColor=node.instanceColor?.clone()??null;return this;}
  dispose(){this.dispatchEvent({type:'dispose'});}
}

class Camera extends Object3D {
  isCamera=true;matrixWorldInverse=new Matrix4();projectionMatrix=new Matrix4();projectionMatrixInverse=new Matrix4();zoom=1;
  copy(node,recursive){super.copy(node,recursive);for(const k of ['zoom','fov','aspect','near','far','left','right','bottom','top'])this[k]=node[k];this.updateProjectionMatrix();this.matrixWorldInverse.copy(node.matrixWorldInverse);return this;}
}
export class PerspectiveCamera extends Camera {
  constructor(fov=50,aspect=1,near=.1,far=2000){super();Object.assign(this,{isPerspectiveCamera:true,type:'PerspectiveCamera',fov,aspect,near,far});this.updateProjectionMatrix();}
  getEffectiveFOV(){return Math.atan(Math.tan(Math.PI*this.fov/360)/this.zoom)*360/Math.PI;}
  updateProjectionMatrix(){const {fov,aspect,near:n,far:f,zoom}=this,t=zoom/Math.tan(fov*Math.PI/360);
    this.projectionMatrix.set(t/aspect,0,0,0,0,t,0,0,0,0,(f+n)/(n-f),2*f*n/(n-f),0,0,-1,0);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();}
}
export class OrthographicCamera extends Camera {
  constructor(left=-1,right=1,top=1,bottom=-1,near=.1,far=2000){super();Object.assign(this,{isOrthographicCamera:true,type:'OrthographicCamera',left,right,top,bottom,near,far});this.updateProjectionMatrix();}
  updateProjectionMatrix(){const {left:l,right:r,top:t,bottom:b,near:n,far:f,zoom:z}=this;
    this.projectionMatrix.set(2*z/(r-l),0,0,-(r+l)*z/(r-l),0,2*z/(t-b),0,-(t+b)*z/(t-b),0,0,2/(n-f),(n+f)/(n-f),0,0,0,1);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();}
}
class Light extends Object3D {
  constructor(type,color,intensity=1){super();this.isLight=this['is'+type]=true;this.type=type;this.color=new Color(color??0xffffff);this.intensity=intensity;}
  shadows(camera){this.shadow={camera,mapSize:new Vector2(512,512),bias:0,normalBias:0,radius:1,map:null,autoUpdate:true,needsUpdate:false,dispose(){this.map?.dispose();}};}
  dispose(){this.shadow?.dispose();}
}
export class DirectionalLight extends Light {
  constructor(c,i){super('DirectionalLight',c,i);this.target=new Object3D();this.position.y=1;this.shadows(new OrthographicCamera(-5,5,5,-5,.5,500));}
}
export class PointLight extends Light {
  constructor(c,i,distance=0,decay=2){super('PointLight',c,i);this.distance=distance;this.decay=decay;this.sourceRadius=0;this.shadows(new PerspectiveCamera(90,1,.5,500));}
  copy(node,recursive){
    super.copy(node,recursive);
    this.color.copy(node.color);
    this.intensity=node.intensity;this.distance=node.distance;this.decay=node.decay;
    this.sourceRadius=node.sourceRadius;
    return this;
  }
}
export class SpotLight extends PointLight {
  constructor(c,i,d,a=Math.PI/3,p=0,e=2){super(c,i,d,e);this.type='SpotLight';this.isSpotLight=true;this.isPointLight=false;this.target=new Object3D();this.angle=a;this.penumbra=p;this.position.y=1;}
}
export class RectAreaLight extends Light {
  constructor(c,i,width=10,height=10){super('RectAreaLight',c,i);this.width=width;this.height=height;}
}
export class AmbientLight extends Light {constructor(c,i){super('AmbientLight',c,i);}}
export class HemisphereLight extends Light {constructor(c,ground,i){super('HemisphereLight',c,i);this.position.y=1;this.groundColor=new Color(ground??0xffffff);}}
export class Fog {constructor(c,near=1,far=1000){this.isFog=true;this.color=new Color(c);this.near=near;this.far=far;}}
export class FogExp2 {constructor(c,density=.00025){this.isFogExp2=true;this.color=new Color(c);this.density=density;}}

export class Raycaster {
  constructor(origin,direction,near=0,far=Infinity){this.ray=new Ray(origin,direction);this.near=near;this.far=far;this.layers=new Layers();}
  set(origin,direction){this.ray.set(origin,direction);}
  setFromCamera(p,camera){
    camera.updateWorldMatrix(true,false);
    this.ray.origin.setFromMatrixPosition(camera.matrixWorld);
    this.ray.direction.set(p.x,p.y,.5).unproject(camera).sub(this.ray.origin).normalize();
  }
  intersectObject(object,recursive=true,hits=[]){return this.intersectObjects([object],recursive,hits);}
  intersectObjects(objects,recursive=true,hits=[]){
    const inv=new Matrix4(),m=new Matrix4(),world=new Matrix4(),bound=new Sphere(),ray=new Ray();
    const a=new Vector3(),b=new Vector3(),c=new Vector3(),p=new Vector3();
    const test=node=>{
      if(!node.isMesh||!node.layers.test(this.layers))return;
      const g=node.geometry,attr=g.attributes.position;if(!attr)return;
      const index=g.index?.array;
      if(!g.boundingSphere)g.computeBoundingSphere();
      for(let i=0;i<(node.isInstancedMesh?node.count:1);i++){
        if(node.isInstancedMesh){node.getMatrixAt(i,m);world.multiplyMatrices(node.matrixWorld,m);}else world.copy(node.matrixWorld);
        if(!this.ray.intersectsSphere(bound.copy(g.boundingSphere).applyMatrix4(world)))continue;
        ray.copy(this.ray).applyMatrix4(inv.copy(world).invert());
        const first=g.drawRange?.start??0,end=Math.min(index?.length??attr.count,first+(g.drawRange?.count??Infinity));
        for(let j=first;j+2<end;j+=3){
          a.fromBufferAttribute(attr,index?.[j]??j);b.fromBufferAttribute(attr,index?.[j+1]??j+1);c.fromBufferAttribute(attr,index?.[j+2]??j+2);
          if(!ray.intersectTriangle(a,b,c,false,p))continue;
          p.applyMatrix4(world);const distance=p.distanceTo(this.ray.origin);if(distance<this.near||distance>this.far)continue;
          hits.push({distance,point:p.clone(),object:node,faceIndex:j/3,instanceId:node.isInstancedMesh?i:undefined});
        }
      }
    };
    for(const o of objects){if(recursive)o.traverse(test);else test(o);}return hits.sort((a,b)=>a.distance-b.distance);
  }
}
