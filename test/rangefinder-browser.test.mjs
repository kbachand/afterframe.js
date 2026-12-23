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
        return {hash,error:gl.getError()};
      });
      assert.deepEqual(errors,[]);
      assert.equal(image.error,0);
      return image.hash;
    }
    const initial=await capture();
    await page.getByRole('button',{name:'Petrol'}).click();
    const finish=await capture();
    assert.notEqual(finish,initial);
    await page.locator('input').press('Home');
    assert.equal(await page.textContent('output'),'ƒ/1.4');
    assert.notEqual(await capture(),finish);
    await page.locator('input').press('ArrowRight');
    await page.locator('input').press('ArrowRight');
    await page.getByRole('button',{name:'Vermilion'}).click();
    assert.equal(await capture(),initial);
  }finally{await browser.close();}
});
