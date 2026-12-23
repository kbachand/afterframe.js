import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';

const root=process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if(root)test('the AF / 35 finish and aperture change the WebGL image independently', {timeout:60000},async()=>{
  const {chromium,webkit,firefox}=createRequire(resolve(root,'package.json'))('playwright');
  const name=process.env.AFTERFRAME_BROWSER??'chromium';
  const engine={edge:chromium,chromium,webkit,firefox}[name];
  const browser=await engine.launch(name==='edge'?{channel:'msedge'}:{});
  try{
    const page=await browser.newPage({viewport:{width:900,height:570}});
    const errors=[], origin='http://127.0.0.1:4186';
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin||!/^\/(examples\/rangefinder\/(index\.html|\w+\.mjs)|src\/(engine\/)?[\w-]+\.m?js)$/.test(url.pathname))return route.abort();
      const body=await readFile(new URL('..'+url.pathname,import.meta.url));
      return route.fulfill({body,contentType:url.pathname.endsWith('.html')?'text/html':'text/javascript'});
    });
    // Retain the test buffer between frames to inspect pixels without UI overlays.
    await page.addInitScript(()=>{
      const get=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,options){
        return get.call(this,type,type==='webgl2'?{...options,preserveDrawingBuffer:true}:options);
      };
    });
    await page.goto(origin+'/examples/rangefinder/index.html');
    async function capture(){
      const image=await page.evaluate(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const gl=document.querySelector('canvas').getContext('webgl2');
        const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,rgba=new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        let hash=2166136261;
        for(const byte of rgba)hash=Math.imul(hash^byte,16777619);
        // The fixed front view keeps these patches entirely inside the
        // leather and the iris. Measure local contrast before averaging.
        function patch(x,y){
          let pixels=2166136261,contrast=0;
          for(let j=y;j<y+38;j++)for(let i=x;i<x+48;i++){
            const index=4*(j*w+i);
            for(let c=0;c<3;c++){
              const k=index+c;
              pixels=Math.imul(pixels^rgba[k],16777619);
              contrast+=Math.abs(rgba[k]-rgba[k+4]);
            }
          }
          return {pixels,contrast:contrast/(48*38*3)};
        }
        return {hash,grip:patch(260,188),glass:patch(550,210),error:gl.getError()};
      });
      assert.deepEqual(errors,[]);
      assert.equal(image.error,0);
      return image;
    }
    const initial=await capture();
    await page.getByRole('button',{name:'Petrol'}).click();
    const finish=await capture();
    assert.ok(initial.grip.contrast>1,'the vermilion grip should have visible grain');
    assert.notEqual(finish.grip.pixels,initial.grip.pixels);
    assert.equal(finish.glass.pixels,initial.glass.pixels);
    await page.getByRole('button',{name:'Graphite'}).click();
    const graphite=await capture();
    assert.notEqual(graphite.grip.pixels,finish.grip.pixels);
    assert.equal(graphite.glass.pixels,initial.glass.pixels);
    await page.locator('input').press('Home');
    assert.equal(await page.textContent('output'),'ƒ/1.4');
    const open=await capture();
    assert.notEqual(open.glass.pixels,graphite.glass.pixels);
    assert.equal(open.grip.pixels,graphite.grip.pixels);
    await page.locator('input').press('ArrowRight');
    await page.locator('input').press('ArrowRight');
    await page.getByRole('button',{name:'Vermilion'}).click();
    assert.deepEqual(await capture(),initial);
  }finally{await browser.close();}
});
