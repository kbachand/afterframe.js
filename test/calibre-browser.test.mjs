import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';

const root=process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if(root)test('Calibre holds its drawing resolution across motion, inspection, pause and phone layout',{timeout:90000},async()=>{
  const {chromium,webkit,firefox}=createRequire(resolve(root,'package.json'))('playwright');
  const name=process.env.AFTERFRAME_BROWSER??'chromium';
  const engine={edge:chromium,chromium,webkit,firefox}[name];
  const browser=await engine.launch(name==='edge'?{channel:'msedge'}:{});
  try{
    const page=await browser.newPage({viewport:{width:1024,height:650},reducedMotion:'reduce'});
    const errors=[],origin='http://127.0.0.1:4179';
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin||!/^\/(examples\/calibre\/(index\.html|\w+\.mjs)|src\/(engine\/)?[\w-]+\.m?js)$/.test(url.pathname))return route.abort();
      const body=await readFile(new URL('..'+url.pathname,import.meta.url));
      return route.fulfill({body,contentType:url.pathname.endsWith('.html')?'text/html':'text/javascript'});
    });
    await page.goto(origin+'/examples/calibre/index.html');
    const canvas=page.locator('canvas');
    const check=async()=>{
      const actual=await canvas.evaluate(async c=>{
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const gl=c.getContext('webgl2');
        return [gl.getError(),gl.drawingBufferWidth>=c.clientWidth*2,
          gl.drawingBufferHeight>=c.clientHeight*2,document.documentElement.scrollWidth<=innerWidth];
      });
      assert.deepEqual(actual,[0,true,true,true]);
    };
    assert.deepEqual(errors,[]);
    assert.equal(await page.locator('#pause').innerText(),'Run movement');
    await check();
    const portrait=await canvas.screenshot();
    await page.locator('#pause').click();
    await check();
    await page.locator('#pause').click();
    await check();
    const second=await canvas.screenshot();
    assert.notDeepEqual(second,portrait);
    await page.waitForTimeout(120);
    assert.ok(second.equals(await canvas.screenshot()));
    for(const shot of ['Movement','Crown','Portrait']){
      await page.getByRole('button',{name:shot,exact:true}).click();
      await check();
      if(shot!=='Portrait')assert.ok(!second.equals(await canvas.screenshot()));
    }
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Malachite'}).click();
    assert.equal(await page.locator('output').innerText(),'Malachite');
    await check();
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
