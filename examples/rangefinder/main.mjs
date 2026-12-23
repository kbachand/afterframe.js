import * as AF from '../../src/engine/index.js';
import {instrument} from './instrument.mjs';
import {sweep} from './studio.mjs';

const canvas = document.querySelector('canvas');
const still = new URLSearchParams(location.search).has('still');
if (still) document.body.classList.add('still');

function mount(){
  const renderer = new AF.AfterframeRenderer({canvas,antialias:true,limitPixels:true});
  renderer.toneMapping = AF.ACESFilmicToneMapping;
  renderer.toneMappingExposure = .95;
  const scene = new AF.Scene();
  scene.background = new AF.Color(.17,.235,.30);
  const camera = new AF.PerspectiveCamera(22,1,.08,160);
  const controls = new AF.OrbitControls(camera,canvas);
  controls.minDistance=8;
  controls.maxDistance=24;
  controls.minPolarAngle=.18;
  controls.maxPolarAngle=1.47;
  controls.target.set(0,1.54,.43);
  const reset=()=>{
    camera.position.set(-6.2,6.25,12.2);
    controls.update();
  };
  reset();
  const stop={value:2.8};
  const {body,shell}=instrument(stop);
  scene.add(body,sweep(),new AF.HemisphereLight(0xfff7eb,0xb6c5ce,1.14));
  function light(color,strength,x,y,z){
    const source=new AF.DirectionalLight(color,strength);
    source.position.set(x,y,z); scene.add(source);
  }
  light(0xffedda,3.15,-5,8,4);
  light(0xe0eeff,1.42,6,3,6);
  light(0xfff3e2,2.1,3,5,-8);

  let request=null;
  function invalidate(){
    if(request!==null || renderer.lost || document.hidden)return;
    request=requestAnimationFrame(()=>{
      request=null;
      renderer.render(scene,camera);
    });
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h||renderer.lost)return;
    renderer.setDrawingBufferSize(w,h,Math.min(devicePixelRatio,renderer.profile.compact?1.25:2));
    camera.aspect=w/h;
    camera.zoom=Math.min(still ? 1.08 : .90,camera.aspect/1.46);
    camera.updateProjectionMatrix();
    invalidate();
  }
  const size=new ResizeObserver(resize);
  size.observe(canvas);
  const listeners=new AbortController(),options={signal:listeners.signal};
  controls.addEventListener('change',invalidate);
  const input=document.querySelector('input'), output=document.querySelector('output');
  input.addEventListener('input',()=>{
    stop.value=[1.4,2,2.8,4,5.6,8,11,16][input.valueAsNumber];
    output.value='ƒ/'+stop.value;
    invalidate();
  },options);
  const paints=document.querySelectorAll('nav button');
  for(const button of paints) button.addEventListener('click',()=>{
    for(const item of paints)item.setAttribute('aria-pressed',String(item===button));
    shell.color.set(button.style.getPropertyValue('--paint').trim());
    invalidate();
  },options);
  document.querySelector('#reset').addEventListener('click',reset,options);
  canvas.addEventListener('webglcontextrestored',resize,options);
  document.addEventListener('visibilitychange',invalidate,options);
  window.addEventListener('pagehide',event=>{
    if(event.persisted)return;
    listeners.abort(); size.disconnect(); cancelAnimationFrame(request);
    controls.removeEventListener('change',invalidate); controls.dispose();
    const resources=new Set();
    scene.traverse(mesh=>{
      if(mesh.geometry)resources.add(mesh.geometry);
      if(mesh.material)resources.add(mesh.material);
      if(mesh.material?.map)resources.add(mesh.material.map);
    });
    resources.forEach(resource=>resource.dispose());
    renderer.dispose();
  },options);
  resize();
}

try { mount(); }
catch(error) {
  document.querySelector('main').textContent='The rangefinder requires WebGL 2.';
  console.error(error);
}
