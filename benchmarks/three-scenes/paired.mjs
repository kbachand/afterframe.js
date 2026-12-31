import {check,frame,prepare} from './workload.mjs';

// Never compare measurements from different poses. Keep both queries until
// both are ready. A disjoint reading on either context invalidates the pair.
export async function timePairs(arms,queries,nextFrame=frame,pairsPerFrame=1) {
  const pending=[],samples=[],dropped={disjoint:0,incomplete:0,invalid:0};
  const forward=[0,1],reverse=[1,0];
  const pixel=new Uint8Array(4);
  const release=pair=>arms.forEach(({gl},i)=>gl.deleteQuery(pair.handles[i]));
  const disjoint=()=>{
    let seen=false;
    // Reading both flags resets both disjoint intervals, even on a loss.
    for (const {gl,ext} of arms) if (gl.getParameter(ext.GPU_DISJOINT_EXT)) seen=true;
    return seen;
  };
  disjoint();
  try {
    for (let start=0;start<queries+30*pairsPerFrame && (start<queries||pending.length);start+=pairsPerFrame) {
      await nextFrame();
      if (start<queries) {
        // Prime both queues after the animation-frame wait.
        for (const i of start%2?reverse:forward) {
          const {gl,engine}=arms[i];
          engine.pose(start+queries);
          engine.draw();
          gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        }
      }
      for (let step=start;step<Math.min(start+pairsPerFrame,queries);step++) {
        const order=step%2?reverse:forward;
        for (const i of order) arms[i].engine.pose(step);
        const handles=arms.map(({gl})=>gl.createQuery());
        pending.push({step,first:arms[order[0]].name,handles});
        for (const i of order) {
          const {gl,ext,engine}=arms[i];
          gl.beginQuery(ext.TIME_ELAPSED_EXT,handles[i]);
          engine.draw();
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          // Serialize the contexts outside the measured intervals. Otherwise
          // another context can occupy the GPU between the two timestamps.
          gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        }
      }
      // WebGL exposes query results only on a later turn.
      let count=0;
      while (count<pending.length && arms.every(({gl},i)=>
        gl.getQueryParameter(pending[count].handles[i],gl.QUERY_RESULT_AVAILABLE))) count++;
      if (disjoint()) {
        dropped.disjoint+=pending.length;
        for (const pair of pending) release(pair);
        pending.length=0;
        continue;
      }
      for (const pair of pending.splice(0,count)) {
        const sample={step:pair.step,first:pair.first};
        arms.forEach(({gl,name},i)=>{
          sample[name]=gl.getQueryParameter(pair.handles[i],gl.QUERY_RESULT);
        });
        release(pair);
        if (arms.every(({name})=>Number.isFinite(sample[name]) && sample[name]>0)) samples.push(sample);
        else dropped.invalid++;
      }
    }
    dropped.incomplete=pending.length;
    return {createdFirst:arms[0].name,samples,dropped};
  } finally {
    for (const pair of pending) release(pair);
  }
}

export async function runPaired(round,mode,options) {
  const arms=[],names=round%2?['afterframe','three']:['three','afterframe'];
  try {
    for (const name of names) {
      const canvas=document.createElement('canvas');
      // Both surfaces stay visible at identical CSS and drawing-buffer sizes.
      canvas.style.cssText='float:left;width:50%;height:auto';
      document.body.append(canvas);
      const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,stencil:false,premultipliedAlpha:false});
      if (!gl || !crossOriginIsolated) throw Error('Requires WebGL 2 and an isolated page');
      const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (!ext) throw Error('Paired GPU timing requires EXT_disjoint_timer_query_webgl2 on both contexts');
      const engine=await prepare(name,mode,gl,options);
      arms.push({name,gl,ext,engine});
      if (gl.drawingBufferWidth!==options.width || gl.drawingBufferHeight!==options.height ||
          devicePixelRatio!==1 || gl.getParameter(gl.SAMPLES)) throw Error('Framebuffer mismatch');
    }
    const renderer=arms[0].gl.getParameter(arms[0].gl.RENDERER);
    const warm=async count=>{
      for (let i=0;i<count;i++) {
        await frame();
        for (let j=0;j<2;j++) {
          const {engine}=arms[(i+j)%2];
          engine.pose(i);
          engine.draw();
        }
      }
    };
    await warm(3);
    let images;
    for (const {gl,engine} of arms) {
      if (gl.getParameter(gl.RENDERER)!==renderer) throw Error('Renderer mismatch');
      const checks=[];
      for (const step of [0,37,89]) checks.push(await check(gl,engine,mode,step));
      if (new Set(checks.map(x=>x.hash)).size!==3) throw Error('Expected a moving scene');
      images??=checks;
      if (JSON.stringify(images)!==JSON.stringify(checks)) throw Error(mode+' differs in draw counts, coverage, uploads or RGBA');
    }
    await warm(options.warmup);
    const gpu=await timePairs(arms,options.queries,frame,options.pairsPerFrame);
    for (const {gl} of arms) {
      if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('Lost context or WebGL error');
    }
    return {renderer,images,gpu};
  } finally {
    for (const {engine} of arms) engine.dispose();
  }
}
