import {EventDispatcher} from './events.js';
import {Vector3,Quaternion} from './math.js';

const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));

// Compose clamped displacements without sampling a camera that may still be
// moving. Shifting the interval as well as the sum preserves a reversal away
// from a stop, even when both movements land before the same rendered frame.
class AxisInput {
  constructor(){this.reset();}
  reset(){this.delta=0;this.min=-Infinity;this.max=Infinity;}
  add(delta,min,max){
    this.delta+=delta;
    this.min=clamp(this.min+delta,min,max);
    this.max=clamp(this.max+delta,min,max);
  }
  apply(value){return clamp(value+this.delta,this.min,this.max);}
}

class FrameInput {
  constructor(wake){
    this.wake=wake;
    this.yaw=new AxisInput();
    this.pitch=new AxisInput();
    this.reset();
  }
  reset(){
    this.pending=false;
    this.height=this.radius=undefined;
    this.yaw.reset();this.pitch.reset();
  }
  signal(){
    if(this.pending)return;
    this.pending=true;
    this.wake();
  }
  rotate(controls,dx,dy){
    if(!dx&&!dy)return;
    this.height??=Math.max(1,controls.domElement.clientHeight);
    const scale=2*Math.PI*controls.rotateSpeed/this.height;
    this.yaw.add(-dx*scale,controls.minAzimuthAngle,controls.maxAzimuthAngle);
    this.pitch.add(-dy*scale,Math.max(controls.minPolarAngle,1e-6),Math.min(Math.PI-1e-6,controls.maxPolarAngle));
    this.signal();
  }
  zoom(controls,ratio){
    if(ratio===1||!Number.isFinite(ratio)||ratio<=0)return;
    const radius=this.radius??controls.getDistance();
    this.radius=clamp(radius*ratio,controls.minDistance,controls.maxDistance);
    this.signal();
  }
}

// With onInput, the owner wakes its existing frame loop and calls update()
// before drawing. Direct input follows the pointer one-to-one, independent
// of event frequency. The default mode keeps immediate updates and damping.
export class OrbitControls extends EventDispatcher {
  constructor(object,element,{onInput}={}){
    super();Object.assign(this,{object,domElement:element,target:new Vector3(),enabled:true,enableDamping:false,
      dampingFactor:.05,enablePan:true,enableRotate:true,enableZoom:true,rotateSpeed:1,zoomSpeed:1,minDistance:0,maxDistance:Infinity,
      minPolarAngle:0,maxPolarAngle:Math.PI,minAzimuthAngle:-Infinity,maxAzimuthAngle:Infinity,maxTargetRadius:Infinity,
      dx:0,dy:0,zoom:1,offset:new Vector3(),last:new Vector3(),rotation:new Quaternion()});
    const input=this.input=typeof onInput==='function'?new FrameInput(onInput):null;
    const pointers=new Map(),abort=this.abort=new AbortController();
    const listen=(event,handler)=>element?.addEventListener?.(event,handler,{signal:abort.signal,passive:false});
    if(element?.style){this.touchAction=element.style.touchAction;element.style.touchAction='none';}
    // Resolve the pinch pair only when fingers enter or leave the gesture.
    let a,b;
    function refreshPair(){
      const points=pointers.values();
      a=points.next().value;b=points.next().value;
    }
    const separation=()=>Math.hypot(a.x-b.x,a.y-b.y);
    listen('pointerdown',e=>{
      if(!this.enabled||e.button>0)return;
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});refreshPair();element.setPointerCapture?.(e.pointerId);
      if(pointers.size===1)this.dispatchEvent({type:'start'});
    });
    listen('pointermove',e=>{
      const p=pointers.get(e.pointerId);if(!this.enabled||!p)return;
      const d=b?separation():0,dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;
      if(b){
        const next=separation();
        if(next&&d&&this.enableZoom){
          if(input)input.zoom(this,d/next);
          else this.zoom*=d/next;
        }
      }else if(this.enableRotate){
        if(input)input.rotate(this,dx,dy);
        else{const scale=2*Math.PI*this.rotateSpeed/Math.max(1,element.clientHeight);this.dx-=dx*scale;this.dy-=dy*scale;}
      }
      if(!input)this.update();
    });
    const end=e=>{
      if(!pointers.delete(e.pointerId))return;
      refreshPair();
      if(!pointers.size)this.dispatchEvent({type:'end'});
    };
    listen('pointerup',end);listen('pointercancel',end);listen('lostpointercapture',end);
    listen('wheel',e=>{if(!this.enabled||!this.enableZoom)return;
      e.preventDefault();this.dispatchEvent({type:'start'});
      const ratio=Math.exp(clamp(e.deltaY*(e.deltaMode===1?.016:e.deltaMode===2?.2:.001)*this.zoomSpeed,-.5,.5));
      if(input)input.zoom(this,ratio);
      else{this.zoom*=ratio;this.update();}
      this.dispatchEvent({type:'end'});
    });
    this.update();
  }
  getPolarAngle(){return this.polar;}
  getAzimuthalAngle(){return this.azimuth;}
  getDistance(){return this.object.position.distanceTo(this.target);}
  update(){
    const camera=this.object,o=this.offset.subVectors(camera.position,this.target),r=o.length(),f=this.enableDamping?this.dampingFactor:1;
    if(Number.isFinite(this.maxTargetRadius)&&this.target.length()>this.maxTargetRadius)this.target.setLength(this.maxTargetRadius);
    let polar=Math.acos(clamp(r?o.y/r:0,-1,1))+this.dy*f,azimuth=Math.atan2(o.x,o.z)+this.dx*f,radius=r*this.zoom;
    const input=this.input;
    if(input?.pending){
      if(this.enabled){
        polar=input.pitch.apply(polar);
        azimuth=input.yaw.apply(azimuth);
        radius=input.radius??radius;
      }
      input.reset();
    }
    this.polar=clamp(polar,Math.max(this.minPolarAngle,1e-6),Math.min(Math.PI-1e-6,this.maxPolarAngle));
    this.azimuth=clamp(azimuth,this.minAzimuthAngle,this.maxAzimuthAngle);
    this.dx*=1-f;this.dy*=1-f;
    camera.position.copy(this.target).add(o.setFromSphericalCoords(clamp(radius,this.minDistance,this.maxDistance),this.polar,this.azimuth));
    this.zoom=1;camera.lookAt(this.target);
    if(this.last.distanceToSquared(camera.position)<1e-8&&1-Math.abs(this.rotation.dot(camera.quaternion))<1e-9)return false;
    this.last.copy(camera.position);this.rotation.copy(camera.quaternion);this.dispatchEvent({type:'change'});return true;
  }
  dispose(){
    this.abort.abort();
    this.input=null;
    if(this.domElement?.style)this.domElement.style.touchAction=this.touchAction;
  }
}
