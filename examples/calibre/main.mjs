import * as A from '../../src/engine/index.js';
import {studio} from './surfaces.mjs';
import {movement} from './movement.mjs';

const $=s=>document.querySelector(s);
const canvas=$('canvas');
const still=new URLSearchParams(location.search).has('still');
document.body.classList.toggle('still',still);
const motion=matchMedia('(prefers-reduced-motion: reduce)');

function mount() {
  const renderer=new A.AfterframeRenderer({canvas,antialias:true,powerPreference:'high-performance'});
  renderer.toneMapping=A.ACESFilmicToneMapping;
  renderer.toneMappingExposure=.95;
  const scene=new A.Scene();
  scene.background=new A.Color(0x101924);
  const camera=new A.PerspectiveCamera(29,1,.1,60);
  const controls=new A.OrbitControls(camera,canvas,{onInput:wake});
  Object.assign(controls,{enablePan:false,minPolarAngle:.85,maxPolarAngle:2.53,
    minAzimuthAngle:-1.04,maxAzimuthAngle:1.22,minDistance:3.3,maxDistance:20,rotateSpeed:.36});
  const compact=renderer.profile.compact;
  const surface=studio(Math.min(renderer.capabilities.maxTextureSize,compact?2048:3072));
  const tick=movement(scene,surface);
  let frame=0,clock=0,last=0,travel,playing=!motion.matches&&!still,shot=0;
  const goal=new A.Vector3(),offset=new A.Vector3(),start=new A.Vector3(),origin=new A.Vector3();
  function view(i,animate=true){
    shot=i;
    for(const b of document.querySelectorAll('[data-shot]')) b.setAttribute('aria-pressed',Number(b.dataset.shot)===i);
    const scale=Math.max(1,1.085/camera.aspect);
    if(i===0){
      goal.set(.22,0,0);
      offset.set(3.8,-4.3,10.9);
    }else if(i===1){
      goal.set(0,-1.02,0);
      offset.set(-.85,-1.05,4.12);
    }else{
      goal.set(2.55,0,0);
      offset.set(3.62,-1.12,2.7);
    }
    offset.multiplyScalar(scale).add(goal);
    start.copy(camera.position);
    origin.copy(controls.target);
    travel=animate&&!motion.matches?performance.now():null;
    if(travel===null){
      camera.position.copy(offset);
      controls.target.copy(goal);
    }
    wake();
  }
  function wake(){
    if(!frame&&!document.hidden&&!renderer.lost)frame=requestAnimationFrame(draw);
  }
  function draw(t) {
    frame=0;
    if(playing&&last)clock+=Math.min(.08,(t-last)*.001);
    last=t;
    if(travel!==null){
      const u=Math.max(0,Math.min(1,(t-travel)/980)),s=u*u*u*(10+u*(-15+6*u));
      camera.position.copy(start).lerp(offset,s);
      controls.target.copy(origin).lerp(goal,s);
      if(u===1)travel=null;
    }
    controls.update();
    tick(clock);
    renderer.render(scene,camera);
    if(playing||travel!==null)wake();
  }
  function size(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
    // Supersample even on 1x displays. The browser's multisampled default
    // framebuffer resolves silhouette coverage before the CSS downsample.
    const scale=Math.min(3,Math.max(2,devicePixelRatio));
    const ceiling=compact?2400000:7200000;
    renderer.setDrawingBufferSize(w,h,Math.min(scale,Math.sqrt(ceiling/(w*h))));
    view(shot,false);
  }
  controls.addEventListener('start',()=>{travel=null;wake();});
  for(const b of document.querySelectorAll('[data-shot]')) b.onclick=()=>view(Number(b.dataset.shot));
  for(const b of document.querySelectorAll('[data-color]')) b.onclick=()=>{
    for(const option of document.querySelectorAll('[data-color]')) option.setAttribute('aria-pressed',b===option);
    surface.dialColor.value.set(parseInt(b.dataset.color,16));
    $('output').textContent=b.getAttribute('aria-label');
    wake();
  };
  $('#light').oninput=e=>{surface.lamp.value=e.target.valueAsNumber*.01;wake();};
  $('#reset').onclick=()=>{surface.lamp.value=0;$('#light').value=0;view(0);};
  function play(enabled){
    playing=enabled;
    last=0;
    $('#pause').textContent=enabled?'Pause movement':'Run movement';
    wake();
  }
  $('#pause').onclick=()=>play(!playing);
  motion.addEventListener('change',()=>{if(motion.matches){play(false);view(shot,false);}});
  document.addEventListener('visibilitychange',()=>{last=0;wake();});
  canvas.addEventListener('webglcontextrestored',()=>{last=0;wake();});
  canvas.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-'].includes(e.key))return;
    e.preventDefault();
    travel=null;
    controls.dx=e.key==='ArrowLeft'?-.09:e.key==='ArrowRight'?.09:0;
    controls.dy=e.key==='ArrowUp'?-.09:e.key==='ArrowDown'?.09:0;
    controls.zoom=e.key==='+'?.9:e.key==='-'?1.1:1;
    wake();
  });
  document.querySelector('[data-color]').click();
  play(playing);
  size();
  new ResizeObserver(size).observe(canvas);
}

try{mount();}
catch(error){canvas.hidden=true;$('#fallback').hidden=false;console.error(error);}
