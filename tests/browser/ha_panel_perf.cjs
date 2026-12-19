'use strict';
// The wall's cold start within its budget, and its reloads never nesting Home Assistant (the wall iPad's freeze, 30 Nov).
// 1. Initial JavaScript: podview-panel.js and every chunk it imports statically stay under INITIAL_JS_KB.
// 2. A cold start in Chromium with the CPU slowed PERF_CPU_RATE× (an iPad's WKWebView is far weaker than a runner):
//    the requests in the first 10 s, the HA calls before the warm-up (Hjem's own reads only), the long tasks' total
//    and the largest one stay under their budgets; Ro's photo is not fetched at the start; the page never reloads.
// 3. A drag on the topbar, the player or Hjem never moves the panel's page or HA's around it.
//    Only the scrollable content under the finger moves, including Hjem's own list.
// 4. A reload (here: HA says the wall runs an old bundle, after the two-minute start) reloads HA's own page in WebKit,
//    never the panel's iframe: HA writes that iframe (document.write), so its own reload would load all of Home
//    Assistant into it, a page in a page. After it, one panel iframe and one fake HA, no iframe inside the panel; a
//    second reload within 10 minutes is refused.
// Run `npm run build` first (the budget is the committed build output).
const playwright=require('playwright');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const env=require('./podview_actual_env.cjs');
const {initialJs}=require('./ha_panel/initial-js.cjs');
const root=path.resolve(__dirname,'../..');
const esbuild=require(path.join(root,'node_modules/esbuild'));

const BUDGET={
 INITIAL_JS_KB:Number(process.env.PERF_INITIAL_JS_KB??1320),
 // Every HTTP request in the first 10 s: host, fixture, loader, bundle, its chunks, stylesheet, fonts, covers and the
 // lazy screens' chunks the warm-up fetches.
 REQUESTS:Number(process.env.PERF_REQUESTS??24),
 // HA service calls and websocket messages before the warm-up starts (Hjem's own reads).
 START_HA_CALLS:Number(process.env.PERF_START_HA_CALLS??20),
 LONG_TASK_MS:Number(process.env.PERF_LONG_TASK_MS??4000),
 MAX_LONG_TASK_MS:Number(process.env.PERF_MAX_LONG_TASK_MS??2000),
};
const CPU_RATE=Number(process.env.PERF_CPU_RATE??4);
const WINDOW_MS=10_000;
const TYPES={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
 '.woff2':'font/woff2','.webp':'image/webp','.png':'image/png','.wav':'audio/wav'};

async function serve(){
 const fixture=esbuild.buildSync({entryPoints:[path.join(root,'podview/src/lib/ha/ha-fixture.ts')],bundle:true,
  format:'esm',write:false,target:'safari16'}).outputFiles[0].text;
 const server=http.createServer(async(request,response)=>{
  const url=new URL(request.url,'http://localhost');let file=null;
  if(url.pathname==='/ha_panel/fixture.js'){response.writeHead(200,{'Content-Type':'text/javascript'});
   response.end(fixture);return;}
  const versioned=/^\/podvoice_static\/frontend\/[0-9a-f]{12}\/(.+)$/.exec(url.pathname);
  if(versioned)file=path.join(root,'custom_components/podvoice/frontend',versioned[1]);
  else if(url.pathname.startsWith('/ha_panel/'))file=path.join(__dirname,'ha_panel',url.pathname.slice(10));
  try{
   if(!file||!path.resolve(file).startsWith(root))throw Error('outside');
   const body=await fs.readFile(file);
   response.writeHead(200,{'Content-Type':TYPES[path.extname(file)]??'application/octet-stream'});response.end(body);
  }catch{response.writeHead(404);response.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return server;
}

async function context(browser){
 const ctx=await browser.newContext({viewport:{width:1180,height:820},hasTouch:true,timezoneId:'Europe/Copenhagen',
  locale:'da-DK'});
 const PIXEL=Buffer.from('R0lGODlhAQABAAAAACw=','base64');
 await ctx.route(url=>url.protocol==='https:',route=>route.request().resourceType()==='image'
  ?route.fulfill({status:200,contentType:'image/gif',body:PIXEL}):route.abort());
 const PHOTO=await fs.readFile(path.join(root,'podview/public/ambient.webp'));
 await ctx.route(url=>url.pathname.startsWith('/api/podvoice/photos/'),route=>
  route.fulfill({status:200,contentType:'image/webp',body:PHOTO}));
 return ctx;
}

async function coldStart(base){
 const browser=await playwright.chromium.launch(env.browserOptions());
 try{
  const ctx=await context(browser);const page=await ctx.newPage();
  const cdp=await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:CPU_RATE});
  const started=Date.now(),requests=[];let frameNavigations=0;
  page.on('request',request=>requests.push({url:request.url(),at:Date.now()-started}));
  page.on('framenavigated',frame=>{if(frame!==page.mainFrame())frameNavigations++;});
  await page.addInitScript(()=>{
   window.__longTasks=[];
   new PerformanceObserver(list=>{for(const entry of list.getEntries())window.__longTasks.push(entry.duration);})
    .observe({type:'longtask',buffered:true});
  });
  await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
  const frame=await (await page.waitForSelector('iframe')).contentFrame();
  await frame.waitForSelector('#home-view',{timeout:30_000});
  // Hjem's own reads: the HA calls up to the warm-up's first step (prefetch.tsx waits 1.5 s after the link).
  const startCalls=await page.evaluate(()=>window.fakeHass.calls.length+window.fakeHass.ws.length);
  await page.waitForTimeout(Math.max(0,WINDOW_MS-(Date.now()-started)));
  const tasks=await page.evaluate(()=>window.__longTasks);
  const within=requests.filter(request=>request.at<WINDOW_MS);
  return {requests:within.length,photos:within.filter(r=>r.url.includes('/api/podvoice/photos/')).length,
   startCalls,longTaskMs:Math.round(tasks.reduce((a,b)=>a+b,0)),maxLongTaskMs:Math.round(Math.max(0,...tasks)),
   longTasks:tasks.length,frameNavigations,urls:within.map(r=>r.url)};
 }finally{await browser.close();}
}

// A finger dragged on the topbar, the player and Hjem moves nothing (no page scroll, no rubber band, no pull to
// refresh, in the panel's page or HA's around it); a ScrollArea with more content scrolls.
async function fixedStage(base){
 const browser=await playwright.chromium.launch(env.browserOptions());
 try{
  const ctx=await context(browser);const page=await ctx.newPage();
  await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
  const frame=await (await page.waitForSelector('iframe')).contentFrame();
  await frame.waitForSelector('#home-view',{timeout:30_000});
  const where=()=>frame.evaluate(()=>{
   const outer=window.parent.document,inner=document;
   return {outer:outer.scrollingElement.scrollTop,inner:inner.scrollingElement.scrollTop,
    body:Math.round(inner.body.getBoundingClientRect().top),
    nav:Math.round(inner.querySelector('nav[aria-label="Visning"]').getBoundingClientRect().top),
    homePort:Math.round(inner.querySelector('[data-screen="home"][data-pv-scroll]').getBoundingClientRect().top),
    hostOverflow:getComputedStyle(outer.body).overflow,hostOverscroll:getComputedStyle(outer.documentElement)
     .overscrollBehaviorY};
  });
  const home=frame.locator('[data-screen="home"][data-pv-scroll]');
  const homeTop=()=>home.evaluate(node=>node.scrollTop);
  const before=await where(),homeStart=await homeTop();
  const drags=[['the topbar',{x:590,y:60},{x:590,y:500}],['the player',{x:990,y:300},{x:990,y:760}],
   ['Hjem',{x:360,y:300},{x:360,y:780}]];
  const moved=[];
  async function drag(name,from,to){
   await env.touchDrag(page,from,to);await page.waitForTimeout(150);
   const now=await where();
   if(JSON.stringify(now)!==JSON.stringify(before))moved.push(`${name}: ${JSON.stringify(now)}`);
  }
  for(const [name,from,to] of drags){
   await drag(name,from,to);
   assert.equal(await homeTop(),homeStart,`${name} must not move Hjem's list`);
  }
  await drag('Hjem upwards',{x:360,y:700},{x:360,y:120});
  const homeEnd=await homeTop();
  assert(homeEnd>homeStart,"an upward drag scrolls Hjem's overflowing list inside the fixed stage");
  // A screen with more content than it shows scrolls under the finger (the screen is the kit's ScrollArea).
  let scrollable=false,scrolled=null;
  for(const id of ['robot','vehicle','lights']){
   await frame.locator(`[data-screen="home"] [data-opens="${id}"]`).first().tap();
   const list=frame.locator(`[data-screen="${id}"][data-pv-scroll]`);
   await list.waitFor({timeout:10_000});await page.waitForTimeout(800);
   scrollable=await list.evaluate(node=>node.scrollHeight>node.clientHeight+1);
   if(scrollable){await env.touchScroll(page,list,{dy:300});scrolled=await list.evaluate(node=>node.scrollTop);break;}
   await frame.getByRole('button',{name:'Tilbage'}).tap();await page.waitForTimeout(800);
  }
  return {before,moved,homeStart,homeEnd,scrollable,scrolled};
 }finally{await browser.close();}
}

async function reloads(base){
 const browser=await env.webkit();
 try{
  const ctx=await context(browser);const page=await ctx.newPage();
  await page.clock.install();
  const tops=[];
  page.on('framenavigated',frame=>{if(frame===page.mainFrame())tops.push(frame.url());});
  await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
  let frame=await (await page.waitForSelector('iframe')).contentFrame();
  await frame.waitForSelector('#home-view',{timeout:30_000});
  const before=tops.length;
  // An update was installed: HA expects another bundle. Nobody touches the wall; the beats ask every minute.
  await page.evaluate(()=>{window.fakeHass.expectedBundle='fedcba987654';});
  await page.clock.fastForward(4*60_000);
  await page.waitForTimeout(1000);
  await page.waitForLoadState('load');
  frame=await (await page.waitForSelector('iframe')).contentFrame();
  // The old iframe reload never shows Hjem again here: HA's page loaded inside the iframe, with its own iframe.
  await frame.waitForSelector('#home-view',{timeout:20_000}).catch(()=>undefined);
  const shape=await page.evaluate(()=>({frames:document.querySelectorAll('iframe').length,
   nested:document.querySelector('iframe').contentDocument.querySelectorAll('iframe').length,
   inner:document.querySelector('iframe').contentWindow.location.pathname,
   fakes:typeof document.querySelector('iframe').contentWindow.fakeHass}));
  const reloaded=tops.length-before;
  // Again stale at once: refused for 10 minutes (and never within two minutes of the start).
  await page.evaluate(()=>{window.fakeHass.expectedBundle='0123456789ff';});
  await page.clock.fastForward(4*60_000);
  await page.waitForTimeout(500);
  return {reloaded,again:tops.length-before-reloaded,...shape};
 }finally{await browser.close();}
}

(async()=>{
 const js=initialJs(path.join(root,'custom_components/podvoice/frontend'));
 const initialKb=Math.round(js.bytes/1024);
 console.log(`initial JS ${String(initialKb)} KB in ${String(js.files.length)} files (budget ${String(BUDGET.INITIAL_JS_KB)} KB)`);
 const server=await serve();const base=`http://127.0.0.1:${String(server.address().port)}`;
 try{
  const cold=await coldStart(base);
  console.log(`cold start at ${String(CPU_RATE)}x CPU: ${JSON.stringify({...cold,urls:undefined})}`);
  const stage=await fixedStage(base);
  console.log(`fixed stage: ${JSON.stringify(stage)}`);
  const reload=await reloads(base);
  console.log(`reload: ${JSON.stringify(reload)}`);
  assert(initialKb<=BUDGET.INITIAL_JS_KB,`initial JS ${String(initialKb)} KB over ${String(BUDGET.INITIAL_JS_KB)} KB`);
  assert(cold.requests<=BUDGET.REQUESTS,`${String(cold.requests)} requests in 10 s: ${cold.urls.join('\n')}`);
  assert(cold.startCalls<=BUDGET.START_HA_CALLS,`${String(cold.startCalls)} HA calls before the warm-up`);
  assert(cold.longTaskMs<=BUDGET.LONG_TASK_MS,`long tasks ${String(cold.longTaskMs)} ms in 10 s`);
  assert(cold.maxLongTaskMs<=BUDGET.MAX_LONG_TASK_MS,`a long task of ${String(cold.maxLongTaskMs)} ms`);
  // Ro's photos wait for Ro, but for one: a first photo Ro has never shown is read once when the album arrives, only
  // for its tone and small blurred copy, so Ro never opens on the ink (owner 2 Dec, Rest.tsx PhotosPrefetch).
  assert(cold.photos<=1,`Ro's photos are not fetched at the start (but the opening one, once): ${String(cold.photos)}`);
  assert.equal(cold.frameNavigations,1,'the panel\'s iframe is written once, never reloaded');
  assert.deepEqual(stage.moved,[],'a drag outside the lists moves nothing');
  assert.deepEqual([stage.before.hostOverflow,stage.before.hostOverscroll],['hidden','none'],
   'HA\'s page around the panel neither scrolls nor overscrolls');
  assert(stage.scrollable&&stage.scrolled>0,'a screen with more content scrolls under the finger');
  assert.equal(reload.reloaded,1,'a stale bundle reloads HA\'s page once');
  assert.deepEqual([reload.frames,reload.nested,reload.fakes],[1,0,'undefined'],
   'after the reload: one panel iframe, nothing nested in it, one HA');
  assert.equal(reload.again,0,'a second reload within 10 minutes is refused');
  console.log('PASS ha_panel_perf');
 }finally{server.close();}
})().catch(error=>{console.error(error);process.exit(1);});
