import {EventDispatcher} from './events.js';
import {Vector3,Quaternion} from './math.js';

// Maintain the camera in target-relative spherical coordinates. Each update
// imports authored camera motion before applying remaining user momentum.
export class OrbitControls extends EventDispatcher {
  constructor(object,element){
    super();Object.assign(this,{object,domElement:element,target:new Vector3(),enabled:true,enableDamping:false,
      dampingFactor:.05,enablePan:true,enableRotate:true,enableZoom:true,rotateSpeed:1,zoomSpeed:1,minDistance:0,maxDistance:Infinity,
      minPolarAngle:0,maxPolarAngle:Math.PI,minAzimuthAngle:-Infinity,maxAzimuthAngle:Infinity,maxTargetRadius:Infinity,
      dx:0,dy:0,zoom:1,offset:new Vector3(),last:new Vector3(),rotation:new Quaternion()});
    const pointers=new Map(),abort=this.abort=new AbortController();
    const listen=(event,handler)=>element?.addEventListener?.(event,handler,{signal:abort.signal,passive:false});
    if(element?.style){this.touchAction=element.style.touchAction;element.style.touchAction='none';}
    const separation=()=>{const [a,b]=pointers.values();return b?Math.hypot(a.x-b.x,a.y-b.y):0;};
    listen('pointerdown',e=>{
      if(!this.enabled||e.button>0)return;
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});element.setPointerCapture?.(e.pointerId);
      if(pointers.size===1)this.dispatchEvent({type:'start'});
    });
    listen('pointermove',e=>{
      const p=pointers.get(e.pointerId);if(!this.enabled||!p)return;
      const d=separation(),dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;
      if(pointers.size>1){const next=separation();if(next&&d&&this.enableZoom)this.zoom*=d/next;}
      else if(this.enableRotate){const scale=2*Math.PI*this.rotateSpeed/Math.max(1,element.clientHeight);this.dx-=dx*scale;this.dy-=dy*scale;}
      this.update();
    });
    const end=e=>{if(pointers.delete(e.pointerId)&&!pointers.size)this.dispatchEvent({type:'end'});};
    listen('pointerup',end);listen('pointercancel',end);listen('lostpointercapture',end);
    listen('wheel',e=>{if(!this.enabled||!this.enableZoom)return;
      e.preventDefault();this.dispatchEvent({type:'start'});
      this.zoom*=Math.exp(Math.max(-.5,Math.min(.5,e.deltaY*(e.deltaMode===1?.016:e.deltaMode===2?.2:.001)*this.zoomSpeed)));
      this.update();this.dispatchEvent({type:'end'});
    });
    this.update();
  }
  getPolarAngle(){return this.polar;}
  getAzimuthalAngle(){return this.azimuth;}
  getDistance(){return this.object.position.distanceTo(this.target);}
  update(){
    const camera=this.object,o=this.offset.subVectors(camera.position,this.target),r=o.length(),f=this.enableDamping?this.dampingFactor:1;
    const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
    if(Number.isFinite(this.maxTargetRadius)&&this.target.length()>this.maxTargetRadius)this.target.setLength(this.maxTargetRadius);
    this.polar=clamp(Math.acos(clamp(r?o.y/r:0,-1,1))+this.dy*f,Math.max(this.minPolarAngle,1e-6),Math.min(Math.PI-1e-6,this.maxPolarAngle));
    this.azimuth=clamp(Math.atan2(o.x,o.z)+this.dx*f,this.minAzimuthAngle,this.maxAzimuthAngle);
    this.dx*=1-f;this.dy*=1-f;
    camera.position.copy(this.target).add(o.setFromSphericalCoords(clamp(r*this.zoom,this.minDistance,this.maxDistance),this.polar,this.azimuth));
    this.zoom=1;camera.lookAt(this.target);
    if(this.last.distanceToSquared(camera.position)<1e-8&&1-Math.abs(this.rotation.dot(camera.quaternion))<1e-9)return false;
    this.last.copy(camera.position);this.rotation.copy(camera.quaternion);this.dispatchEvent({type:'change'});return true;
  }
  dispose(){this.abort.abort();if(this.domElement?.style)this.domElement.style.touchAction=this.touchAction;}
}
