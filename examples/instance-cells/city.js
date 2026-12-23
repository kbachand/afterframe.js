import {
  BoxGeometry, Color, Group, InstancedMesh, Matrix4, PerspectiveCamera,
  Quaternion, Scene, Vector3, partitionInstances
} from '../../src/engine/index.js';
import {planPassResolution} from '../../src/capabilities.mjs';
import {architecture,beaconGlow,createHarbor} from './harbor.js';
import {buildQuays} from './quays.js';
import {buildCrossing} from './bridge.js';

export function createCity() {
  let seed = 229;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296);
  const scene=new Scene(), camera=new PerspectiveCamera(46,1,.06,400);
  const mirror=new PerspectiveCamera(),target=new Vector3(),harbor=createHarbor();
  const cube=new BoxGeometry(),batch=new Group(),cells=new Group(),sources=[];
  const towers=[],stone=[],lamps=[];
  const up=new Vector3(0,1,0);
  const place=(list,center,angle,size,color)=>list.push([new Matrix4().compose(center,angle,size),color]);
  function box(x,y,z,w,h,d,color,lit=false,yaw=0) {
    place(lit?lamps:stone,new Vector3(x,y,z),new Quaternion().setFromAxisAngle(up,yaw),new Vector3(w,h,d),color);
  }
  function beam(a,b,thickness,color,lit=false){
    const start=new Vector3(...a),end=new Vector3(...b),delta=end.clone().sub(start);
    const scale=new Vector3(thickness,delta.length(),thickness);
    place(lit?lamps:stone,start.lerp(end,.5),new Quaternion().setFromUnitVectors(up,delta.normalize()),scale,color);
  }
  buildCrossing({box,beam});
  buildQuays({box,beam});
  const finishes=[0x294256,0x42617a,0x587082,0x594c51,0x455469,0x748893,0x947861];
  function tower(x,z,w,h,d,signature=false){
    const color=finishes[Math.floor(random()*finishes.length)];
    const tier=h>3.1?.72:1;
    const stack=h>3.1?2:1;
    for(let i=0;i<stack;i++){
      const y=i?h*tier:0,high=i?h*(1-tier):h*tier,s=i?.81:1;
      place(towers,new Vector3(x,.05+y+high*.5,z),new Quaternion(),new Vector3(w*s,high,d*s),color);
      box(x,.057+y+high,z,w*s+.015,.021,d*s+.015,0x67737b);
      if(h>2.5)box(x,.032+y+high,z,w*s+.005,.009,d*s+.005,signature?0xffc084:0x7394a9,true);
    }
    box(x,h+.111,z,w*.57,.089,d*.52,0x4b5663);
    if(h>3.7){
      const aerial=signature?.91:.18+.32*random();
      box(x,h+.154+.5*aerial,z,.018,aerial,.018,0x808c9b);
      box(x,h+.17+aerial,z,.022,.024,.022,0xff4932,true);
      if(signature){
        box(x,h+.32,z,.23,.38,.24,0xb6bcc2);
        for(const side of [-1,1])box(x+side*.18,h+.204,z+.11,.012,.21,.012,0xffdfad,true);
      }
    }
  }
  // The outer districts step back from the channel mouth. The avenue
  // carries the bridge traffic into town on a descending viaduct.
  function approach(sign){
    for(let i=0;i<14;i++){
      const x=sign*(5.61+.425*i),y=.641-i*.041;
      box(x,y,0,.425,.055,.641,0x3f474f);
      for(const edge of [-1,1]){
        box(x,y+.037,.304*edge,.425,.029,.024,0xb7ab9d);
        box(x,y+.031,.218*edge,.425,.004,.008,0xe8dbc0);
        box(x,y+.029,edge*.015,.257,.001,.006,0xffc27b,true);
      }
      if(!(i%2))box(x,y*.5,0,.076,y-.025,.45,0x757574);
    }
    for(let i=0;i<50;i++){
      const x=sign*(5.38+i*.59);
      for(const edge of [-1,1]){
        const z=.47*edge;
        box(x,.191,z,.012,.283,.012,0x394153);
        box(x,.334,z,.034,.023,.038,0xffc45b,true);
      }
    }
  }
  let buildings=0;
  for(const sign of [-1,1]){
    approach(sign);
    // Stepped shoreline behind the built-up waterfront.
    for(let i=0;i<10;i++){
      const x=sign*(3.125+i*3.5);
      box(x,-.102,-42.71,3.51,.24,6.24+Math.sin(5*i)*.4,0x35455b);
    }
    for(let j=-29;j<21;j++)for(let i=0;i<22;i++){
      const x=sign*(5.85+i*1.325),z=1.36*j+.63;
      if(j===0||j===-1||i%7===6||j%8===6)continue;
      const cluster=Math.exp(-.024*((Math.abs(x)-10)**2+(z+(sign>0?6:11))**2));
      const height=.38+random()**2*(2.35+cluster*5.6);
      const h=i===0?Math.min(height,1.31):height;
      tower(x,z,.66+.52*random(),h,.72+.46*random(),h>4.6&&random()>.55);
      buildings++;
    }
  }
  // Distant headlands on either side of the channel.
  for(let j=0;j<3;j++)for(let i=-26;i<=26;i++){
    if(Math.abs(i)<3)continue;
    const h=.35+random()**2*3.1;
    tower(i*1.25,-41.84-j*1.44,.71+.4*random(),h,.89);
    buildings++;
  }
  const tint=new Color();
  for(const [list,kind] of [[towers,'TOWER'],[stone,'MASONRY'],[lamps,'BEACON']]){
    // All paths submit the same stable order at depth ties, including
    // subpixel cables and trim in the reduced-size reflection buffer.
    const cellKey=([matrix])=>{
      const e=matrix.elements;
      return Math.floor(Math.fround(e[12])/6)*10000+
        Math.floor(Math.fround(e[13])/6)*100+Math.floor(Math.fround(e[14])/6);
    };
    list.sort((a,b)=>cellKey(a)-cellKey(b));
    const mesh=new InstancedMesh(cube,architecture(kind),list.length);
    mesh.renderOrder=sources.length*1000;
    list.forEach(([matrix,color],i)=>{
      mesh.setMatrixAt(i,matrix);
      mesh.setColorAt(i,tint.set(color));
    });
    sources.push(mesh);batch.add(mesh);
    const chunks=partitionInstances(mesh,{cellSize:6,displacement:0});
    chunks.children.forEach((cell,i)=>{cell.renderOrder=mesh.renderOrder+i;});
    cells.add(chunks);
  }
  const glows=beaconGlow(lamps);
  scene.add(batch,cells,harbor.surface,glows);
  function frame(view,aspect){
    const whole=view==='wide',district=view==='crossing';
    const distance=Math.max(1,1.37/aspect);
    camera.aspect=aspect;
    camera.fov=whole?50:district?48:43;
    if(whole){
      const scale=Math.max(1,1.16/aspect);
      camera.position.set(85*scale,63*scale,19*scale);
      target.set(0,0,-7);
    }else if(district){
      camera.position.set(-2.4,3.42,5.6*distance);
      target.set(5.1,1.8,-4.8);
    }else{
      camera.position.set(1.75,2.03,11.55*distance);
      target.set(-.48,1.63,-4.5);
    }
    camera.lookAt(target);camera.updateProjectionMatrix();
    mirror.copy(camera);
    mirror.position.y=-camera.position.y;
    mirror.lookAt(target.x,-target.y,target.z);
    mirror.updateProjectionMatrix();
  }
  // Allocate both sets of visible buffers only on request. Reusing
  // each camera's own view avoids repacking the mirrored city for the eye.
  const packed=new Map();
  function selectPacked(activeCamera){
    let pass=packed.get(activeCamera);
    if(!pass){
      const group=new Group(), views=cells.children.map(field=>field.createView({refine:true}));
      for(const view of views)group.add(view.mesh);
      scene.add(group);
      pass={group,views};
      packed.set(activeCamera,pass);
    }
    for(const entry of packed.values())entry.group.visible=entry===pass;
    for(const view of pass.views)view.update(activeCamera);
  }
  function draw(renderer,method=cells.visible?'cells':'batch'){
    batch.visible=method==='batch';
    cells.visible=method==='cells';
    // Even hidden groups normally update their descendants' transforms.
    if(cells.visible && !cells.parent)scene.add(cells);
    else if(!cells.visible)cells.removeFromParent();
    for(const entry of packed.values())entry.group.visible=false;
    const gl=renderer.getContext();
    const width=Math.max(1,Math.round(gl.drawingBufferWidth*.72));
    const height=Math.max(1,Math.round(gl.drawingBufferHeight*.72));
    harbor.target.setSize(width,height);
    const film=planPassResolution(renderer.profile,gl.drawingBufferWidth,gl.drawingBufferHeight,
      renderer.profile.compact?1.25:1.75,{hdr:false,glow:false});
    harbor.film.setSize(film.width,film.height);
    const previous=renderer.getRenderTarget();
    // Lens scatter is applied once at the eye. Only the physical emitters
    // belong in the mirrored image.
    glows.visible=harbor.surface.visible=false;
    let calls=0,triangles=0;
    const drawPass=(subject,camera)=>{
      if(method==='packed' && subject===scene)selectPacked(camera);
      renderer.render(subject,camera);
      calls+=renderer.info.render.calls;
      triangles+=renderer.info.render.triangles;
    };
    try{
      renderer.setRenderTarget(harbor.target);
      drawPass(scene,mirror);
      glows.visible=harbor.surface.visible=true;
      renderer.setRenderTarget(harbor.film);
      drawPass(scene,camera);
    }finally{
      renderer.setRenderTarget(previous);
      glows.visible=harbor.surface.visible=true;
    }
    drawPass(harbor.output,camera);
    return {calls,triangles};
  }
  function dispose(){
    for(const {group,views} of packed.values()){
      for(const view of views)view.dispose();
      group.removeFromParent();
    }
    packed.clear();
    for(const group of [...cells.children])group.dispose();
    for(const mesh of sources){mesh.dispose();mesh.material.dispose();}
    glows.dispose();glows.geometry.dispose();glows.material.dispose();
    cube.dispose();harbor.dispose();
  }
  return {scene,camera,batch,cells,buildings,frame,draw,dispose};
}
