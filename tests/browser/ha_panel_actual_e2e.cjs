'use strict';
// PodView as a Home Assistant panel, in WebKit (Safari's engine) at the wall iPad's 1180×820 with touch.
// The built panel (custom_components/podvoice/frontend) is loaded the way HA loads it: an iframe written with only a
// loader, registerIframe, the safe-area insets on the iframe's root, then `hass` on every change. `hass` is the fake
// in podview/src/lib/ha/ha-fixture.ts (bundled here with esbuild).
// 1. Hjem shows the HA area, its tiles and the room's PodConnect speaker; the safe-area inset reaches the stage.
// 2. Every tap answers at once: a lamp's switch and the speaker's play/pause show the wish within 100 ms, HA's state
//    confirms it; nothing is inert but the stack's hidden screens (G7 #19), Ro and Chad's panel waiting unseen, and no
//    dialog is open.
// 3. A tap mid-transition wins (Lys, then Tilbage at once, ends on Hjem with only Hjem shown).
// 4. The page re-reads HA after sleep (visibilitychange/pageshow).
// 5. Bounded mounting: only Hjem, the current and the previous screen are mounted; a screen's first visit builds it
//    (a cold mount), the second finds it warm. Both transitions are measured.
// 6. A screen that throws while rendering shows »Prøv igen«; the rest keeps working, and the tap recovers it.
// 7. The loader: HA busy (the bundle answers 503 twice) delays the panel, it never fails it.
// 8. A reload while HA is disconnected: the cards are marked last known and a tap says »Ikke sendt«; the link
//    coming back clears it.
// 9. The parity screens: Find musik (one queue, AI-valgt, Humør, search), »Afspil på« (pull down to close),
//    Radio (P1 first, starter → needle, Stop in the player and on Ro),
//    Robot (rooms, settings, recipes, journal), Bil (hero, history, wake warning, the integration's confirmation
//    step), Svar from the topbar with a live answer and »1 nyt svar«, Ro with its music button and the full-screen
//    timer alarm; each tap answers
//    and no dialog, inert or modal is left behind.
// 10. Frames: every screen transition (push and back) is sampled with requestAnimationFrame from the release;
//    a frame interval over 25 ms (1.5 vsyncs at 60 Hz) is a dropped frame. All numbers are printed (also > 17.5 and
//    > 20 ms, as the on-device meter counts them); PANEL_MAX_DROPPED (default 0) bounds the dropped frames.
// 3b. No swipe back: a drag from the column's left edge stays on the screen; »Tilbage« goes back.
// 11. Reduced motion: a transition is a short cross-fade; nothing slides.
// 12. No lock: Ro tapped mid-fade, Ro/Hjem/Ro in a second, a tap mid-push: never an invisible target (by touch).
// Run `npm run build` first (the journey uses the committed build output).
const playwright=require('playwright');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const env=require('./podview_actual_env.cjs');
const {findMusicSteps}=require('./ha_panel/find-music-steps.cjs');
const {robotSteps,vehicleSteps}=require('./ha_panel/robot-vehicle-steps.cjs');
const {recipeAddSteps}=require('./ha_panel/recipe-add-steps.cjs');
const {answerSteps}=require('./ha_panel/answer-steps.cjs');
const root=path.resolve(__dirname,'../..');
const esbuild=require(path.join(root,'node_modules/esbuild'));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const maxDropped=Number(process.env.PANEL_MAX_DROPPED??0);
const TYPES={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
 '.woff2':'font/woff2','.webp':'image/webp','.png':'image/png','.json':'application/json'};

async function serve(state){
 const fixture=esbuild.buildSync({entryPoints:[path.join(root,'podview/src/lib/ha/ha-fixture.ts')],bundle:true,
  format:'esm',write:false,target:'safari16'}).outputFiles[0].text;
 const server=http.createServer(async(request,response)=>{
  const url=new URL(request.url,'http://localhost');let file=null;
  if(url.pathname==='/ha_panel/fixture.js'){response.writeHead(200,{'Content-Type':'text/javascript'});
   response.end(fixture);return;}
  // HA serves the bundle under a digest of all its files (panel.py): /podvoice_static/frontend/<digest>/...
  const versioned=/^\/podvoice_static\/frontend\/[0-9a-f]{12}\/(.+)$/.exec(url.pathname);
  if(versioned?.[1]==='podview-panel.js'&&state.failBundle>0){state.failBundle--;state.failed++;
   response.writeHead(503);response.end();return;}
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

// rAF deltas inside the panel's document from now until `ms` after the next pointerup.
const startSampling=frame=>frame.evaluate(()=>{
 const run={deltas:[],up:null,last:null,done:false};window.frameRun=run;
 addEventListener('pointerup',()=>{run.up=performance.now();},{capture:true,once:true});
 const tick=ts=>{if(run.done)return;if(run.up!==null&&run.last!==null&&ts>=run.up)run.deltas.push(ts-run.last);
  run.last=ts;if(run.up!==null&&ts-run.up>900){run.done=true;return;}requestAnimationFrame(tick);};
 requestAnimationFrame(tick);
});
// PANEL_FRAMES_EACH=1 prints each transition as it is measured (a run that fails later still shows its frames).
const collect=async frame=>{await frame.waitForFunction(()=>window.frameRun.done,null,{timeout:5000});
 const r=await frame.evaluate(()=>{const d=window.frameRun.deltas,sorted=[...d].sort((a,b)=>a-b);
  return {frames:d.length,over17:d.filter(x=>x>17.5).length,over20:d.filter(x=>x>20).length,
   dropped:d.filter(x=>x>25).length,
   over34:d.filter(x=>x>34).length,maxFrameMs:Math.round((sorted.at(-1)??0)*10)/10,
   firstMs:Math.round((d[0]??0)*10)/10,
   firstMaxMs:Math.round(Math.max(0,...d.slice(0,4))*10)/10};});
 return r;};

(async()=>{let server,browser;try{
 const state={failBundle:2,failed:0};
 server=await serve(state);const base=`http://127.0.0.1:${server.address().port}`;
 browser=await env.webkit();
 const context=await browser.newContext({hasTouch:true,viewport:{width:1180,height:820}});
 // The wall clock starts on a fixed afternoon and runs on from there: Ro has its day look (its music card is hidden
 // 21-07 Copenhagen) whenever the journey runs. Only Date moves: Playwright's context.clock would also take over
 // timers, requestAnimationFrame and performance, which the frame measurements and motion here must keep real.
 await context.addInitScript(start=>{
  const Real=Date,offset=start-Real.now();
  globalThis.Date=class extends Real{
   constructor(...args){if(args.length)super(...args);else super(Real.now()+offset);}
   static now(){return Real.now()+offset;}
  };
 },Date.parse('2026-11-19T16:24:00+01:00'));
 // »Vertikal hop« (owner, 30 Nov): the player's column keeps its layout from its first frame (the web font and the
 // data arriving never move it). Every frame for 2.5 s from the moment it is drawn: each piece's place and height.
 // A run of words in a line (GlideText) has its font's own height, which the web font changes; its line is measured.
 // A piece in an endless loop (the lights drifting behind the cover while it plays, 2.1.102) is motion, not layout.
 await context.addInitScript(()=>{if(window===window.top)return;const run={frames:[],from:null};window.playerRun=run;
  const looping=n=>n.getAnimations().some(a=>a.effect?.getTiming().iterations===Infinity);
  const tick=ts=>{const aside=document.querySelector('[aria-label="Rummets musik"]');
   if(aside){run.from??=ts;run.frames.push([...aside.querySelectorAll('*')].filter(n=>(!n.children.length||
    n.tagName==='BUTTON')&&!looping(n)).map(n=>{const box=(getComputedStyle(n).display==='inline'?n.parentElement:n)
     .getBoundingClientRect();return [box.top,box.height];}));}
   if(run.from===null||ts-run.from<2500)requestAnimationFrame(tick);else run.done=true;};requestAnimationFrame(tick);});
 // The fixture's Spotify covers (fixtures/music.ts, https as the panel requires) are answered here: the journey
 // never reaches the network.
 const PIXEL=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
 await context.route('https://i.scdn.co/**',route=>route.fulfill({status:200,contentType:'image/gif',body:PIXEL}));
 // Opskrifter's photos are the recipe sources' own (cdn.sanity.io, the bloggers' sites): never the network either.
 await context.route(url=>url.protocol==='https:'&&url.hostname!=='i.scdn.co',route=>
  route.request().resourceType()==='image'?route.fulfill({status:200,contentType:'image/gif',body:PIXEL}):route.continue());
 // Ro's shared album: the integration's authenticated view (/api/podvoice/photos/<id>?…&authSig=…) answers with the
 // cached photo; here the panel's own photo stands in for each.
 const PHOTO=await fs.readFile(path.join(root,'podview/public/ambient.webp'));
 const photoReads=[];
 await context.route(url=>url.pathname.startsWith('/api/podvoice/photos/'),route=>{
  photoReads.push(new URL(route.request().url()).pathname);
  return route.fulfill({status:200,contentType:'image/webp',body:PHOTO,
   headers:{'Cache-Control':'private, max-age=31536000, immutable',ETag:'"photo"'}});
 });
 const page=await context.newPage(),errors=[];
 await env.restingTaps(page);
 page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
 page.on('response',response=>{if(response.status()>=400)errors.push(`${response.status()} ${response.url()}`);});
 await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
 const frame=await (await page.waitForSelector('iframe')).contentFrame();
 const panel=page.frameLocator('iframe');
 // Ro opens Hjem with a tap or an upward swipe starting above the iPad's home gesture.
 const swipeUp=async(x=600,from=560,to=160)=>{await page.mouse.move(x,from);await page.mouse.down();
  for(let i=1;i<=10;i++)await page.mouse.move(x,from+((to-from)*i)/10);await page.mouse.up();};
 // 7. The bundle failed twice (HA busy); the loader retried with backoff instead of giving up.
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor({timeout:15000});
 assert.equal(state.failed,2,'the bundle import failed twice before it loaded');
 errors.splice(0,errors.length,...errors.filter(text=>!/503|Failed to load resource|Importing a module|could not load/i.test(text)));
 await frame.waitForFunction(()=>document.fonts.status==='loaded');
 {await frame.waitForFunction(()=>window.playerRun?.done,null,{timeout:10000});
  const frames=await frame.evaluate(()=>window.playerRun.frames);
  const moved=frames.slice(1).flatMap((boxes,i)=>boxes.length!==frames[i].length?[`frame ${i+1}: pieces came or went`]
   :boxes.flatMap((box,at)=>Math.max(Math.abs(box[0]-frames[i][at][0]),Math.abs(box[1]-frames[i][at][1]))>0.5
    ?[`frame ${i+1}: piece ${at} ${frames[i][at].map(v=>v.toFixed(1))} → ${box.map(v=>v.toFixed(1))}`]:[]));
  assert.deepEqual(moved.slice(0,5),[],'the player keeps its layout from its first frame');}

 // 1. HA data and the safe area.
 await panel.getByRole('button',{name:/^Vis kø · Holocene af Bon Iver/}).waitFor();
 // The full first three rows still meet the player. Row four lives below the fold in Hjem's own scroll area.
 await panel.getByRole('article',{name:'Køkkenalrum: Spiller'}).waitFor();
 const safeTop=await frame.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--pv-safe-top'));
 assert.equal(parseFloat(safeTop),24,'HA safe-area inset reaches the stage');
 const homeGeometry=()=>frame.evaluate(()=>{
  const rect=node=>{
   const {x,y,width,height}=node.getBoundingClientRect();
   return [x,y,width,height].map(Math.round);
  };
  const scroller=document.querySelector('[data-screen="home"]');
  return {
   top:rect(document.querySelector('nav[aria-label="Visning"] button'))[1],
   player:rect(document.querySelector('aside[aria-label="Rummets musik"] article')),
   tiles:Object.fromEntries([...scroller.querySelectorAll('#home-view [id^="home-"]')].map(tile=>[tile.id,rect(tile)])),
   offset:scroller.scrollTop,
  };
 });
 const fit=await homeGeometry();
 assert.deepEqual(fit.tiles,{
  'home-weather':[24,104,360,456],'home-robot':[400,104,360,220],
  'home-lights':[400,340,172,220],'home-vehicle':[588,340,172,220],
  'home-music':[24,576,360,456],'home-tasks':[400,576,172,220],'home-recipes':[588,576,172,220],
  'home-timers':[400,812,172,220],'home-radio':[588,812,172,220],
 },'Hjem has four fixed rows with a large music tile and no extra Svar tile');
 assert.deepEqual([fit.top,fit.player,fit.offset],[24,[784,104,372,692],0],'safe area and player stay aligned');
 // Hjem and Find musik share one set of suggestions for the current day part.
 await panel.getByRole('button',{name:/^Musik, Forslag/}).waitFor({timeout:3000});
 await panel.locator('#home-view').getByRole('button',{name:'Åbn Rainy Jazz',exact:true}).waitFor({timeout:3000});
 await panel.locator('#home-view').getByRole('button',{name:'Afspil Rainy Jazz',exact:true}).waitFor({timeout:3000});
 assert.equal(await page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='music_picks').length),1);
 await panel.locator('#home-timers').scrollIntoViewIfNeeded();
 const lower=await homeGeometry();
 assert.deepEqual([lower.top,lower.player],[fit.top,fit.player],'only the left column scrolls');
 assert.deepEqual([lower.offset,lower.tiles['home-timers'][1],lower.tiles['home-radio'][1]],[236,576,576]);
 await panel.locator('[data-screen="home"]').evaluate(node=>{node.scrollTop=0;});
 assert.deepEqual((await homeGeometry()).tiles,fit.tiles,'all tiles return to their original places');
 const css=await frame.evaluate(()=>[...document.styleSheets].some(sheet=>sheet.href?.includes('/0123456789ab/podview-panel.css')));
 assert(css,'the stylesheet is linked with the module\'s version');

 const results=new Proxy({},{set(all,name,r){all[name]=r;
  if(process.env.PANEL_FRAMES_EACH)console.log(`  frames ${String(name)} ${JSON.stringify(r)}`);return true;}});
 // A finger rests ~100 ms on a control before it lifts; the panel builds a screen that is not mounted yet as the
 // finger lands (data-opens prewarm), so `hold` presses first and measures from the release, as the wall does.
 // Without `hold` the tap is instant (press and release together): the worst case for a cold mount. Results whose
 // name ends in »(instant)« are printed but not counted against PANEL_MAX_DROPPED.
 // The resting finger is a synthetic pointerdown (its own pointerId); the tap's touch is another pointer, so the
 // resting one is lifted (pointercancel) after it: the wall never keeps a finger down that has left (svar-present.tsx,
 // tap.ts).
 const rest=async locator=>{
  await locator.dispatchEvent('pointerdown',{bubbles:true,pointerType:'touch',isPrimary:true,pointerId:41});
  await sleep(100);};
 const lift=()=>frame.evaluate(()=>{window.dispatchEvent(new PointerEvent('pointercancel',{pointerId:41,
  pointerType:'touch'}));});
 const transition=async(name,locator,back=true,{hold=false,tap=()=>locator.tap()}={})=>{
  await sleep(300);
  if(hold)await rest(locator);
  await startSampling(frame);await tap();if(hold)await lift();
  results[`${name} push`]=await collect(frame);
  if(!back)return;
  await sleep(300);await startSampling(frame);await panel.getByRole('button',{name:'Tilbage'}).tap();
  results[`${name} back`]=await collect(frame);
  await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 };
 const mounted=()=>frame.evaluate(()=>[...document.querySelectorAll('[data-screen]')].map(node=>node.dataset.screen));

 // 2. Lys: the wish within 100 ms of the tap, HA's state confirms it. The first visit builds Lys (cold mount).
 assert.deepEqual(await mounted(),['home'],'only Hjem is mounted at start');
 await transition('Lys (cold)',panel.getByRole('button',{name:/^Lys/}),false,{hold:true});
 // The lamp fold is closed whenever Lys opens (owner decision, 27 Nov).
 await panel.getByRole('button',{name:/^Lamper/,expanded:false}).tap();
 const lamp=panel.getByRole('switch',{name:/Køkkenø/});
 // A finger taps the lamp's row: the label around the switch's (visually hidden) checkbox.
 const row=control=>control.locator('xpath=ancestor::label[1]');
 assert.equal(await lamp.isChecked(),false);
 // The switch is a native checkbox (role=switch) in the row's label; the row shows the wish as data-selected.
 const wishLatency=await (async()=>{
  const pending=frame.evaluate(()=>new Promise(resolve=>{
   const input=[...document.querySelectorAll('[role=switch]')]
    .find(el=>el.getAttribute('aria-label')==='Tænd Køkkenø');
   const row=input.closest('label');
   let up=null;addEventListener('pointerup',()=>{up=performance.now();},{capture:true,once:true});
   // A tap the row never shows fails here, not at the job's timeout.
   setTimeout(()=>{resolve(Infinity);},5000);
   new MutationObserver((_,observer)=>{if(input.checked&&row.hasAttribute('data-selected')){observer.disconnect();
    resolve(performance.now()-(up??performance.now()));}}).observe(row,{attributes:true});}));
  await row(lamp).tap();return pending;})();
 assert(wishLatency<100,`lamp wish shown ${wishLatency} ms after the release`);
 await page.waitForFunction(()=>window.fakeHass.hass.states['light.kokken_o'].state==='on');
 await panel.getByRole('switch',{name:'Sluk Køkkenø'}).waitFor();
 // L1: a tap on a room card chooses the room and never switches it; its switch powers the room's Hue group.
 const calls=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>['light','scene'].includes(c.domain))
  .map(c=>`${c.service} ${c.entityId}`));
 const before=(await calls()).length;
 await panel.locator('[data-room-id="stue"] button').first().tap();
 await panel.getByRole('region',{name:'Stue'}).waitFor();
 assert.equal((await calls()).length,before,'choosing a room switches nothing');
 await row(panel.getByRole('switch',{name:'Sluk alle lys i Stue'})).tap();
 await page.waitForFunction(()=>window.fakeHass.hass.states['light.stue_lampe'].state==='off');
 assert.deepEqual((await calls()).slice(before),['turn_off light.stue_stue'],'the room switch is its group');
 // A Hue scene: chosen at once, run once, and Hue's scene select confirms it.
 await panel.locator('[data-room-id="kokken"] button').first().tap();
 const scene=panel.getByRole('group',{name:'Scener i Køkkenalrum'}).getByRole('button',{name:/^Læs/});
 await scene.tap();
 assert.equal(await scene.getAttribute('aria-pressed'),'true');
 await page.waitForFunction(()=>window.fakeHass.hass.states['select.kokkenalrum_kokkenalrum_scene'].state==='Læs');
 assert.deepEqual((await calls()).slice(before+1),['turn_on scene.kokkenalrum_kokkenalrum_laes']);
 assert.equal(await frame.evaluate(()=>document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center])):not([data-rest][data-place=waiting]):not(:has(>[data-voice-panel])),dialog[open]').length),0);
 await sleep(300);await startSampling(frame);await panel.getByRole('button',{name:'Tilbage'}).tap();
 results['Lys back']=await collect(frame);
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();

 // Musik: pause in the room's player, shown at once; the next tap is never blocked.
 const aside=panel.getByRole('complementary',{name:'Rummets musik'});
 // The wish is measured in the page, from the finger's release to the key's new name (state, not the test
 // runner's round trip to a remote browser).
 const keyLatency=async(from,to,player=aside)=>{
  const pending=player.evaluate((box,to)=>new Promise(resolve=>{
   let up=null;addEventListener('pointerup',()=>{up=performance.now();},{capture:true,once:true});
   // A tap the row never shows fails here, not at the job's timeout.
   setTimeout(()=>{resolve(Infinity);},5000);
   new MutationObserver((_,observer)=>{if(box.querySelector(`button[aria-label="${to}"]`)){observer.disconnect();
    resolve(performance.now()-(up??performance.now()));}}).observe(box,{subtree:true,attributes:true,childList:true});
  }),to);
  await player.getByRole('button',{name:from,exact:true}).tap();
  const ms=await pending;
  assert(ms<100,`${to} shown ${ms} ms after the release`);
 };
 await keyLatency('Pause','Afspil');
 await keyLatency('Afspil','Pause');
 await page.waitForFunction(()=>window.fakeHass.calls.filter(c=>c.domain==='media_player').length===2);

 // Pligter: the same room, same session, same two explicit taps while the board is open.
 const mini=panel.locator('[data-topbar="right"] #mini-player');
 const checkMini=async where=>{
  await mini.waitFor({timeout:1500});
  assert.deepEqual(await mini.evaluate(node=>{
   const box=node.getBoundingClientRect(),svar=document.querySelector('#open-history').getBoundingClientRect();
   return [box.height,svar.height,box.top-svar.top];
  }),[48,48,0],where+' has one compact player aligned with Svar');
  assert.equal(await aside.count(),0,where+' never exposes both players');
 };
 assert.equal(await mini.count(),0,'Hjem keeps its large player');
 const chores=panel.locator('#home-tasks');
 await chores.getByText('5 tilbage',{exact:true}).waitFor({timeout:3000});
 await panel.locator('#home-radio').scrollIntoViewIfNeeded();
 // The tile is already visible. WebKit's trial tap can scroll Hjem to the top before the actual touch.
 // Check the target in place and touch its centre without letting Playwright reposition the row under test.
 await transition('Pligter (cold)',chores,false,{hold:true,tap:async()=>{
  const tile=await chores.boundingBox();
  assert(tile&&await chores.isEnabled());
  assert.equal((await homeGeometry()).offset,lower.offset,'Hjem is on the scrolled row before entering Pligter');
  assert(await chores.evaluate(node=>{
   const {x,y,width,height}=node.getBoundingClientRect();
   return node.contains(node.ownerDocument.elementFromPoint(x+width/2,y+height/2));
  }),'Pligter receives the touch');
  await page.touchscreen.tap(tile.x+tile.width/2,tile.y+tile.height/2);
 }});
 await checkMini('Pligter');
 await mini.getByRole('button',{name:/^Åbn afspiller · Holocene/}).waitFor();
 const playerCalls=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>c.domain==='media_player')
  .map(c=>[c.service,c.entityId]));
 const sentBefore=(await playerCalls()).length;
 for(const [from,to,state] of [['Pause','Afspil','paused'],['Afspil','Pause','playing']]){
  await keyLatency(from,to,mini);
  await page.waitForFunction(s=>window.fakeHass.hass.states['media_player.kokkenalrum'].state===s,state,{timeout:2000});
 }
 // The same queue from the topbar, the player's cover and Ro, with Back to the actual starting screen.
 const music=panel.locator('[data-screen="find"][data-place="center"] #find-view');
 const checkQueue=async()=>{
  await music.getByRole('radio',{name:'Kø',exact:true,checked:true}).waitFor({timeout:2000});
  await music.getByRole('group',{name:'Kø',exact:true}).waitFor({timeout:2000});
  assert.equal(await panel.locator('#queue').count(),1);
  assert.equal(await panel.locator('[data-screen="music"]').count(),0);
  assert(await music.getByRole('searchbox').isVisible());
 };
 const miniOpen=mini.getByRole('button',{name:/^Åbn afspiller/});
 await transition('Pligter → Kø',miniOpen,false,{hold:true});
 await checkQueue();
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.locator('[data-screen="tasks"][data-place="center"]').waitFor();
 await checkMini('Pligter');
 const day=panel.locator('#tasks-day');
 assert.deepEqual(await day.locator('[data-person]').evaluateAll(nodes=>nodes.map(n=>n.dataset.person)),
  ['Ida','Emil','Oscar','Alma'],'family order on the shared wall');
 const completed=day.getByRole('button',{name:'Klar · Dæk bord'});
 await completed.tap();
 await day.locator('[aria-label="Klar · Dæk bord"][aria-pressed="true"]').waitFor({timeout:1500});
 const taskRail=panel.locator('#tasks-rail');
 const dayBounds=await taskRail.locator('[aria-label="Vælg dag"]').boundingBox();
 await panel.getByText('Uge',{exact:true}).tap();
 const week=panel.locator('#tasks-week');
 await week.waitFor();
 const weekDates=taskRail.getByRole('group',{name:'Åbn dag'});
 assert.deepEqual(await weekDates.boundingBox(),dayBounds,'the date rail stays in place');
 const weekGrid=await panel.locator('#tasks-view').evaluate(root=>{
  const centers=row=>[...row.querySelectorAll('button')].map(button=>{
   const {x,width}=button.getBoundingClientRect();
   return x+width/2;
  });
  return {dates:centers(root.querySelector('#tasks-rail [aria-label="Åbn dag"]')),
   controls:root.querySelector('[data-view-selector="tasks"]').getBoundingClientRect().x,
   rows:[...root.querySelectorAll('#tasks-week [data-person]')].map(row=>({
    name:row.dataset.person,y:row.getBoundingClientRect().y,cells:centers(row),
    label:row.querySelector('h3').parentElement.parentElement.getBoundingClientRect().x
   }))};
 });
 assert.equal(weekGrid.dates.length,7);
 assert.deepEqual(weekGrid.rows.map(row=>row.name),['Ida','Emil','Oscar','Alma']);
 weekGrid.rows.forEach(({y,cells,label},i)=>{
  if(i)assert(y>weekGrid.rows[i-1].y,'each person has their own horizontal row');
  assert(Math.abs(label-weekGrid.controls)<1,'family names align with the controls at right');
  assert.equal(cells.length,7);
  cells.forEach((x,d)=>assert(Math.abs(x-weekGrid.dates[d])<1,'each day aligns with its heading'));
 });
 assert.equal(await week.locator('[data-person] [aria-current="date"]').count(),4);
 assert.equal(await weekDates.locator('[aria-current="date"]').textContent(),'I dag');
 assert(await week.evaluate(n=>n.scrollWidth<=n.clientWidth&&n.scrollHeight<=n.clientHeight),'all seven days fit');
 await panel.locator('#tasks-week [aria-label^="Oscar · Lørdag"]').tap();
 await day.locator('[data-person="Oscar"][data-selected="true"]').waitFor({timeout:1500});
 assert.equal(await panel.locator('#tasks-rail [aria-current="date"]').textContent(),'I dag');
 await panel.getByRole('button',{name:'Ny pligt'}).tap();
 const sheet=panel.getByRole('dialog');
 const other=sheet.getByLabel('Skriv en anden pligt');
 await other.fill('Pak sportstaske');
 await other.press('Enter');
 await sheet.getByText('Tilføjet · Pak sportstaske').waitFor({timeout:2000});
 await sheet.getByRole('button',{name:'Luk'}).tap();
 await day.getByRole('button',{name:'Åbn pligt · Pak sportstaske · Oscar'}).waitFor({timeout:2000});
 assert.deepEqual(await page.evaluate(()=>window.fakeHass.ws.filter(m=>m.type==='podvoice/tasks_change')
  .map(m=>m.op)),['update','add'],'a tap issues one write, even as HA pushes the board');
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await chores.getByText('4 tilbage',{exact:true}).waitFor({timeout:1500});
 await aside.getByRole('button',{name:'Pause'}).waitFor({timeout:1500});
 assert.deepEqual((await playerCalls()).slice(sentBefore),[
  ['media_pause','media_player.kokkenalrum'],['media_play','media_player.kokkenalrum'],
 ],'the two explicit taps are the only changes to the room');
 assert.equal((await homeGeometry()).offset,lower.offset,'Hjem remembers the scrolled row');
 assert.equal(await mini.count(),0,'Hjem has one player again');
 await panel.locator('[data-screen="home"]').evaluate(node=>{node.scrollTop=0;});

 // The other screens: the first visit is a cold mount, the next one finds the screen warm (the previous screen).
 for(const [name,tile] of [['Musik',/^Vis kø/],['Vejr',/^Vejr, Let skyet/],['Timer',/^Timer/]]){
  await transition(`${name} (cold)`,panel.getByRole('button',{name:tile}),true,{hold:true});
  await transition(`${name} (warm)`,panel.getByRole('button',{name:tile}));
 }
 // The worst case: Vejr let go (Lys is now previous) and opened by an instant tap, no prewarm.
 await transition('Lys (cold again)',panel.getByRole('button',{name:/^Lys/}),true,{hold:true});
 await transition('Vejr (instant)',panel.getByRole('button',{name:/^Vejr, Let skyet/}));
 // 5. Bounded: Hjem and the previous screen (Vejr) only.
 assert.deepEqual(await mounted(),['home','weather']);

 // 9. Parity screens.
 const noLock=async where=>assert.deepEqual(await frame.evaluate(()=>
  [...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center])):not([data-rest][data-place=waiting]):not(:has(>[data-voice-panel])),dialog[open]')]
   .map(node=>`${node.tagName}#${node.id}.${node.className}`)),[],`nothing inert after ${where}`);
 // The queue plays a row once; the room sheet (its »Afspil på«) opens from the player's room key and
 // closes on taps.
 await panel.getByRole('button',{name:/^Vis kø/}).first().tap();
 await checkQueue();
 await music.getByRole('button',{name:/^Afspil 2 · /}).waitFor();await sleep(400);
 // Only the Find musik column scrolls. Search, the view selector and the stage stay put.
 const stageAt=()=>frame.evaluate(()=>({
  top:Math.round(document.querySelector('[data-screen="find"]').getBoundingClientRect().top),
  search:Math.round(document.querySelector('#find-view input').getBoundingClientRect().top),
  group:Math.round(document.querySelector('#find-view [data-view-selector]').getBoundingClientRect().top),
  body:Math.round(document.body.getBoundingClientRect().top),
  scrolled:[...document.querySelectorAll('*')].filter(n=>(n.scrollTop||n.scrollLeft)&&!n.closest('[data-pv-scroll]'))
   .map(n=>`${n.tagName}#${n.id}:${n.scrollTop}`)}));
 const stageBefore=await stageAt();
 await frame.evaluate(()=>{const rows=document.querySelectorAll('#queue [data-row]');
  rows[rows.length-1]?.scrollIntoView({block:'end'});});
 await sleep(200);
 assert.deepEqual(await stageAt(),stageBefore,'the stage stays put when the queue scrolls');
 await frame.evaluate(()=>{document.querySelector('[data-screen=find]').scrollTop=0;});
 await sleep(200);
 // G7 #4: frame by frame from the tap until the list settles: no row goes current → not current → current (row 1
 // keeps its mark until the speaker confirms), and no song is shown twice at once (the chosen row itself moves up).
 await frame.evaluate(()=>{window.queueTrace=[];const t0=performance.now();const tick=ts=>{
  window.queueTrace.push([...document.querySelectorAll('#queue [data-current]')].map(row=>({
   title:row.querySelector('span.truncate')?.textContent??'',current:row.getAttribute('data-current')==='true',
   mark:row.getAttribute('data-mark'),seen:Number(getComputedStyle(row.parentElement).opacity)>0.05,
   key:row.getAttribute('data-row'),top:row.parentElement.getBoundingClientRect().top,t:ts})));
  if(performance.now()-t0<2200)requestAnimationFrame(tick);};requestAnimationFrame(tick);});
 // A row further down (the three rows above it leave together, as when the owner picks row 10 of 12).
 await music.getByRole('button',{name:/^Afspil 4 · /}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.filter(c=>c.service==='music_queue_play').length===1);
 await sleep(2400);
 assert.deepEqual(await stageAt(),stageBefore,'the stage stays put after a queue row is tapped');
 {const trace=await frame.evaluate(()=>window.queueTrace);
  const row1=[];for(const rows of trace){const first=rows.find(row=>row.current&&row.seen);
   const key=first?`${first.title}|${first.mark}`:'none';if(row1.at(-1)!==key)row1.push(key);}
  assert.equal(row1.length,2,`row 1 changes once, from the old song to the chosen one: ${row1.join(' → ')}`);
  assert(row1.every(key=>/\|(playing|paused)$/.test(key)),`row 1 always has its mark: ${row1.join(' → ')}`);
  const twice=trace.flatMap((rows,index)=>{const seen=rows.filter(row=>row.seen).map(row=>row.title);
   return seen.filter((title,at)=>seen.indexOf(title)!==at).map(title=>`${index}:${title}`);});
  assert.deepEqual(twice,[],'no song is shown twice in any frame');
  // »Blødere … elegant« (owner, 30 Nov): the rows that stay (their place, not the press look) move once, as one
  // block, one way, on one spring: a row never moves, stops and moves again (a second reflow), never turns back, and
  // once it slows no two frames step a quarter and two pixels beyond any of the three pairs before (per 16.7 ms; two
  // frames at a time, as a sample can land before or after the frame's own move).
  // From the speaker's confirmation (the chosen row is row 1): before it, nothing in the list moves by design.
  const chosen=trace.at(-1).find(row=>row.current)?.key;
  const from=trace.findIndex(rows=>rows.some(row=>row.key===chosen&&row.current));
  const stay=[...new Set(trace.at(-1).map(row=>row.key))];
  for(const key of stay){
   const path=trace.slice(Math.max(0,from-1)).map(rows=>rows.find(row=>row.key===key)).filter(Boolean);
   const steps=path.slice(1).map((at,i)=>(at.top-path[i].top)*16.7/Math.max(1,at.t-path[i].t));
   const moving=steps.map((step,i)=>Math.abs(step)>0.05?i:-1).filter(i=>i>=0);
   if(!moving.length)continue;
   const still=steps.slice(moving[0],moving.at(-1)+1).filter(step=>Math.abs(step)<=0.05).length;
   assert(still<=2,`queue row ${key} moves, stops and moves again (${still} still frames inside its move)`);
   assert(moving.every(i=>Math.sign(steps[i])===Math.sign(steps[moving[0]])),`queue row ${key} turns back`);
   // A reflow mid-move (the list measured again) stalls a frame and the row leaps: no frame over two vsyncs. A frame
   // time is judged where vsync is steady (the Mac, the wall): a shared runner's long frames count against
   // PANEL_MAX_DROPPED like the transitions' own.
   const stalls=moving.filter(i=>path[i+1].t-path[i].t>34).map(i=>Math.round(path[i+1].t-path[i].t));
   assert(stalls.length<=maxDropped,`queue row ${key} stalls mid-move: ${stalls.join(', ')} ms`);
   const pairs=steps.map((step,i)=>Math.abs(step)+Math.abs(steps[i-1]??0)),peak=pairs.indexOf(Math.max(...pairs));
   pairs.forEach((pair,i)=>{const before=Math.max(...pairs.slice(Math.max(0,i-3),i));
    assert(i<=peak||pair<=before*1.25+2,`queue row ${key} steps ${pair.toFixed(1)} px in two frames after `+
     `${before.toFixed(1)} px`);});}}
 await sleep(300);await startSampling(frame);
 const roomKey=panel.getByRole('complementary',{name:'Rummets musik'}).getByRole('button',{name:/^Højttaler: /});
 await roomKey.tap();
 results['Afspil på open']=await collect(frame);
 await panel.getByRole('dialog',{name:'Afspil på'}).getByRole('group',{name:'Højttalere'}).waitFor();
 // One list (owner, 27 Nov): only speakers, each named by its room; no rooms to choose in the sheet.
 assert.equal(await panel.getByRole('dialog',{name:'Afspil på'}).getByRole('radio').count(),0,'»Afspil på« has no rooms');
 assert.equal(await panel.getByRole('dialog',{name:'Afspil på'}).getByRole('group').count(),1,'»Afspil på« is one list');
 await panel.getByRole('dialog',{name:'Afspil på'}).getByRole('button',{name:'Luk'}).tap();
 await noLock('Afspil på');
 // Pull to close: a finger on the sheet's title drags it down; a short slow pull springs back, a long one closes it.
 const pull=async(distance,pause)=>{
  await roomKey.tap();
  const sheet=panel.getByRole('dialog',{name:'Afspil på'});
  await sheet.waitFor();await sleep(600);
  const title=await sheet.getByRole('heading',{name:'Afspil på'}).boundingBox();
  const x=title.x+title.width/2,y=title.y+title.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  for(let i=1;i<=8;i++){await page.mouse.move(x,y+distance*i/8);if(pause)await sleep(pause);}
  await page.mouse.up();return sheet;};
 const held=await pull(40,60);
 await sleep(700);
 assert(await held.isVisible(),'a short slow pull springs the sheet back');
 await held.getByRole('button',{name:'Luk'}).tap();
 await held.waitFor({state:'detached'});
 const thrown=await pull(260,0);
 await thrown.waitFor({state:'detached',timeout:2000});
 await noLock('Afspil på pulled');
 // The speaker key mutes (A-Player): the cross shows at once, the level goes to 0, a second tap brings it back.
 const aside2=panel.getByRole('complementary',{name:'Rummets musik'});
 await aside2.getByRole('button',{name:'Slå lyd fra'}).tap();
 await aside2.getByRole('button',{name:'Slå lyd til'}).waitFor({timeout:100});
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='volume_set'&&c.data.volume_level===0));
 await aside2.getByRole('button',{name:'Slå lyd til'}).tap();
 await aside2.getByRole('button',{name:'Slå lyd fra'}).waitFor({timeout:1000});
 assert.equal(await page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='music_picks').length),1,
  'opening the queue adds no AI calls');
 // The tile still opens Lyt nu after a direct queue visit.
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 await transition('Find musik (cold)',panel.locator('#home-view').getByRole('button',{name:/^Musik, /}).locator('[data-widget-title]'),false,
  {hold:true});
 await panel.locator('#find-view').getByRole('button',{name:/^Afspil /}).first().waitFor();
 // Find musik: »AI-valgt« with its reason, Humør, search (tests/browser/ha_panel/find-music-steps.cjs).
 await findMusicSteps(page,{sleep,assert});
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await transition('Radio (cold)',panel.locator('#home-view').getByRole('button',{name:/^Radio, /}),false,{hold:true});
 // Radio (A-Radio): the stations read P1 first; a tile starts its station (»starter« at once, the needle on the
 // scale once the speaker plays it); Stop is the player's (the radio plays through it).
 const radioView=panel.locator('#radio-view');
 assert.deepEqual(await radioView.getByRole('group',{name:'Stationer'}).getByRole('button')
  .evaluateAll(tiles=>tiles.map(tile=>tile.getAttribute('data-station'))),
 ['p1','p3','p4-ostjylland','p6-beat','p8-jazz'],'the stations read P1 first (owner, 25 Nov)');
 // Every phase the hero passes through, from the tap on (the fake speaker confirms fast).
 await frame.evaluate(()=>{const hero=document.querySelector('#radio-view [data-radio-phase]');window.radioPhases=[];
  new MutationObserver(()=>window.radioPhases.push(hero.getAttribute('data-radio-phase')))
   .observe(hero,{attributes:true,attributeFilter:['data-radio-phase']});});
 await radioView.getByRole('button',{name:/^P3/}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='radio_command'&&c.data.action==='start'));
 await frame.waitForSelector('#radio-view [data-radio-phase=spiller] [data-needle]');
 assert.deepEqual((await frame.evaluate(()=>window.radioPhases)).slice(0,2),['starter','spiller'],
  'the hero shows »Starter P3…« before the speaker confirms');
 await aside.getByText('DIREKTE',{exact:false}).first().waitFor();
 await aside.getByRole('button',{name:'Stop'}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='radio_command'&&c.data.action==='stop'));
 // After Stop the station stays (»Stoppet«, as a paused song), without the needle; the player's Afspil restarts it.
 await frame.waitForSelector('#radio-view [data-radio-phase=stoppet]');
 assert.equal(await frame.locator('#radio-view [data-needle]').count(),0,'no needle once the radio stops');
 await radioView.getByRole('img',{name:'Stationsskala, valgt P3'}).waitFor();
 await aside.getByRole('button',{name:'Afspil'}).waitFor({timeout:300});
 // Ro's radio card: P1 plays; on Foto-Ro the music card has »Stop radio«, and Ro stays.
 await radioView.getByRole('button',{name:/^P1 /}).tap();
 await frame.waitForSelector('#radio-view [data-radio-phase=spiller]');
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Timer (A-Timer, Timer-Alarm): a preset fills the draft, »Start timer« starts it, the face counts down with
 // ±1 min; the bridge finishes it, the full-screen alarm covers the page with »+1 min«, which stops the alarm and
 // starts one minute (T1, T3). Every tap answers; nothing is left inert.
 const timerCalls=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='timer_command_v2')
  .map(c=>c.data.action));
 await panel.locator('#home-timers').tap();
 const timersView=panel.locator('#timers-view');
 await timersView.getByRole('button',{name:'3 min'}).tap();
 assert.equal(await timersView.getByRole('status',{name:'Valgt tid'}).textContent(),'3:00');
 await timersView.getByRole('button',{name:'Start timer'}).tap();
 const face=timersView.getByRole('article',{name:/^Timer · /});
 await face.getByText(/^Færdig kl\. /).waitFor();
 await face.getByRole('button',{name:'1 minut mere'}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='timer_command_v2'&&c.data.action==='adjust'));
 await page.evaluate(()=>window.fakeHass.finishTimers());
 const alarm=panel.getByRole('alertdialog',{name:'Tiden er gået'});
 await alarm.waitFor();
 assert.match(await alarm.locator('#timer-alert-kicker').textContent(),/^Timer · \d+ min · ringede \d\d\.\d\d$/);
 await alarm.getByRole('button',{name:'1 minut mere'}).tap();
 await alarm.waitFor({state:'detached',timeout:3000});
 assert.deepEqual((await timerCalls()).slice(-2),['acknowledge_finished','start']);
 await timersView.getByRole('article',{name:/^Timer · 1:00|^Timer · 0:5/}).waitFor();
 await timersView.getByRole('button',{name:'Annuller timer'}).tap();
 await timersView.getByRole('form',{name:'Ny timer'}).waitFor();
 await noLock('Timer');
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 await panel.getByRole('button',{name:'Radio, P1'}).waitFor();
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 await panel.locator('[data-rest-player=radio]').getByRole('button',{name:'Stop radio'}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.filter(c=>c.service==='radio_command'&&c.data.action==='stop')
  .length===2);
 await frame.waitForSelector('#photo-view',{state:'visible'});
 // The photo opens home directly. The bottom edge stays with iPadOS.
 await panel.getByText('Tryk for at åbne',{exact:true}).waitFor();
 await sleep(500);await page.touchscreen.tap(600,420);
 await frame.waitForSelector('#photo-view',{state:'hidden'});
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Robot: a command from the integration's admitted actions, sent once (the robot is cleaning).
 await page.evaluate(()=>{window.fakeHass.patch('vacuum.qrevo','cleaning');});
 await transition('Robot (cold)',panel.locator('#home-robot'),false,{hold:true});
 const robotAction=panel.locator('#robot-view [data-action-id]').first();
 await robotAction.tap();
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='robot_command'));
 await noLock('Robot');
 // Rooms, settings, recipes and the journal (tests/browser/ha_panel/robot-vehicle-steps.cjs).
 await robotSteps(page,{sleep,assert});
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Opskrifter (O1, O4, O7): the catalogue is there in the first frame (read when the page started), a recipe opens,
 // starts, ticks its first step, shows »Fortsæt« over the catalogue and ends with »Afslut opskrift«.
 const recipeReads=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='recipes_snapshot').length);
 const readsBefore=await recipeReads();
 assert.ok(readsBefore>=1,'the catalogue is read when the page starts');
 await transition('Opskrifter (cold)',panel.locator('#home-recipes'),false,{hold:true});
 const recipes=panel.locator('#recipes-view');
 await checkMini('Opskrifter');
 assert.equal(await recipes.getByRole('list',{name:'Alle opskrifter'}).getByRole('button').count(),8,
  'the catalogue in the first frame');
 // Katalog and Udforsk share a stable segment while the left side of the toolbar changes.
 const recipeViews=recipes.getByRole('radiogroup',{name:'Visning'});
 const udforsk=recipeViews.getByRole('radio',{name:'Udforsk'});
 const katalogKey=recipeViews.getByRole('radio',{name:'Katalog'});
 assert.equal(await katalogKey.getAttribute('aria-checked'),'true');
 assert.equal(await udforsk.getAttribute('aria-checked'),'false');
 const rightEdge=async()=>{const box=await udforsk.boundingBox();return Math.round(box.x+box.width);};
 const anchored=await rightEdge();
 await udforsk.tap();
 await recipes.getByRole('group',{name:'Udforsk opskrifter'}).waitFor();
 assert.equal(await udforsk.getAttribute('aria-checked'),'true');
 assert.equal(await katalogKey.getAttribute('aria-checked'),'false');
 await page.waitForTimeout(700);
 assert.equal(await rightEdge(),anchored,'Udforsk keeps its right edge');
 const katalogBox=await katalogKey.boundingBox();
 assert.ok(katalogBox.x+katalogBox.width<anchored-80,'Katalog stands to the left of Udforsk');
 await katalogKey.tap();
 await recipes.getByRole('list',{name:'Alle opskrifter'}).waitFor();
 assert.equal(await katalogKey.getAttribute('aria-checked'),'true');
 // The catalogue is in the screen's ScrollArea: its press look waits 100 ms and a scroll never presses (tap.ts).
 assert.ok(await recipes.getByRole('button',{name:/^Burgerboller/}).evaluate(node=>!!node.closest('[data-pv-scroll]')),
  'the recipe cards sit in a ScrollArea');
 await transition('Opskrift (cold)',recipes.getByRole('button',{name:/^Burgerboller/}),false,{hold:true});
 const recipe=panel.locator('#recipe-view');
 await checkMini('Opskrift');
 await recipe.getByRole('button',{name:'Start opskrift'}).tap();
 await recipe.getByText('Trin 1 af 5',{exact:true}).waitFor({timeout:300});
 // A step is marked done by a tap on its circle (A-Opskrift).
 await recipe.getByRole('button',{name:'Markér trin 1 færdigt'}).tap();
 await recipe.getByText('Trin 2 af 5',{exact:true}).waitFor({timeout:300});
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await recipes.getByRole('button',{name:/^Fortsæt Burgerboller, Trin 2 af 5/}).tap();
 // Every step done, »Afslut opskrift« ends it.
 for(const step of [2,3,4,5])await recipe.getByRole('button',{name:`Markér trin ${step} færdigt`}).tap();
 await recipe.getByRole('button',{name:'Afslut opskrift'}).tap();
 await recipe.getByRole('button',{name:'Start opskrift'}).waitFor({timeout:300});
 await noLock('Opskrifter');
 assert.equal(await recipeReads(),readsBefore,'opening Opskrifter reads nothing: the catalogue was read at start');
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Bil: a finger holds the keys that open the car (vehicleSteps); VoiceOver and a keyboard press them and are asked the
 // integration's question, and the token is sent once.
 await transition('Bil (cold)',panel.locator('#home-vehicle'),false,{hold:true});
 await panel.locator('#vehicle-view section[aria-label="Bilens status"] [data-car-key=door]').press('Enter');
 const ask=panel.getByRole('alertdialog',{name:'Lås bilen op?'});
 await ask.waitFor();
 // The alarm rings over the open question: it covers all of it, its one tap stops it, and the question still stands.
 const unlocks=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='vehicle_command').length);
 const unlocksBefore=await unlocks();
 await page.evaluate(()=>window.fakeHass.hass.callService('podvoice','timer_command_v2',
  {action:'start',seconds:760,name:'Pasta'},undefined,false,true));
 await page.evaluate(()=>window.fakeHass.finishTimers());
 await alarm.waitFor();await sleep(500);
 const unlock=await ask.getByRole('button',{name:'Lås op'}).boundingBox();
 await page.touchscreen.tap(unlock.x+unlock.width/2,unlock.y+unlock.height/2);await sleep(300);
 assert.equal(await unlocks(),unlocksBefore,'a tap on the alarm never reaches the sheet under it');
 await alarm.getByRole('button',{name:'Stop alarm'}).tap();
 await alarm.waitFor({state:'detached',timeout:3000});
 await ask.getByRole('button',{name:'Lås op'}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.some(c=>c.service==='vehicle_command'&&c.data.confirmation));
 await sleep(400);
 await noLock('Bil');
 // The hero's dot car filled to the battery, »Seneste hændelser«, and lock sent at once (no confirmation).
 await vehicleSteps(page,{sleep,assert});
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Svar from the topbar.
 await transition('Svar (cold)',panel.getByRole('button',{name:'Se tidligere svar'}),true,{hold:true});
 await transition('Svar (warm)',panel.getByRole('button',{name:'Se tidligere svar'}));
 // Svar live: GPT-Live gives an answer while an older one is read: it is pushed (never polled), counted in
 // »↑ 1 nyt svar«, and the key jumps to it.
 await panel.getByRole('button',{name:'Se tidligere svar'}).tap();
 const svar=panel.locator('#answers-view');
 const historyList=svar.getByRole('region',{name:'Tidligere svar'});
 const checkAnswerPanel=async()=>{
  await panel.locator('#panel-mini-player').waitFor();
  assert.equal(await panel.locator('#chad-panel-action').count(),1);
  assert.equal(await mini.count(),0,'Chad owns the only compact player');
  assert.equal(await aside.count(),0,'the large player is hidden while reading');
 };
 await historyList.waitFor();
 await checkAnswerPanel();
 assert.equal(await svar.getByRole('searchbox').count(),0,'history opens directly on the day groups');
 const morning=svar.getByRole('button',{name:/En rolig morgen/});
 await morning.waitFor();
 const historyRows=historyList.locator('[data-answer-row]');
 assert.equal(await historyRows.count(),2,'both saved conversations are visible');
 const checkReading=async()=>{
  await panel.locator('#open-talk').waitFor();
  await checkMini('Tidligere svar');
  assert.equal(await panel.locator('#chad-panel-action').count(),0);
 };
 await page.evaluate(()=>{window.fakeHass.patch('media_player.kokkenalrum','playing',
  {media_title:'Holocene',media_artist:'Bon Iver',podconnect_source:'spotify',supported_features:1|4|16|32|16384});});
 await morning.tap();
 await svar.locator('[data-answer-card]').waitFor();
 await checkReading();
 await svar.getByRole('button',{name:'Fuld skærm'}).tap();
 await checkMini('Svar i fuld skærm');
 await panel.locator('#open-talk').waitFor();
 await panel.locator('#open-history').tap();
 await historyList.waitFor();
 assert.equal(await historyRows.count(),2,'return to all saved conversations');
 // One conversation, two questions. Follow the selected answer through full screen and back.
 await page.evaluate(()=>{window.addonAnswers.followUp=true;window.fakeHass.pushAll('podvoice/answers_subscribe');});
 await historyList.getByRole('button',{name:/Månen.*2 svar/}).tap();
 const sessions=svar.locator('[data-answer-turn]');
 await sessions.nth(1).waitFor();
 assert.equal(await sessions.count(),2,'one row per conversation');
 const cards=svar.locator('[data-answer-card]:visible');
 await cards.first().getByText(/Afstanden varierer/).first().waitFor();
 await cards.nth(1).getByText(/Lyset fra Månen/).first().waitFor();
 assert.equal(await cards.count(),2);
 assert.match(await svar.locator('[data-answer-turn][aria-current=true]').innerText(),/Månen/);
 await sessions.filter({hasText:/En rolig morgen/}).tap();
 await cards.first().getByText(/En rolig morgen/).first().waitFor();
 assert.equal(await cards.count(),1);
 await sessions.filter({hasText:/Månen/}).tap();
 await cards.nth(1).getByText(/Lyset fra Månen/).first().waitFor();
 const feed=svar.locator('[data-answer-session]');
 assert.equal(await feed.evaluate(n=>n.querySelectorAll('article[data-answer-card]').length),2);
 await checkReading();
 await feed.evaluate(n=>{n.scrollTop=n.scrollHeight;});
 await sleep(350);
 const currentCard=cards.nth(1);
  await currentCard.getByRole('button',{name:'Fuld skærm'}).tap();
 await panel.locator('#open-talk').waitFor();
 assert.equal(await sessions.first().evaluate(node=>!!node.closest('[inert][aria-hidden=true]')),true);
 await cards.first().getByText(/Lyset fra Månen/).first().waitFor();
 assert.equal(await svar.getByText(/Forrige spørgsmål|Næste spørgsmål/).count(),0);
 await panel.locator('#open-history').tap();
 await historyList.waitFor();
 assert.equal(await historyRows.count(),2,'the follow-up does not create another history row');
 await page.evaluate(()=>{window.addonAnswers.followUp=false;window.fakeHass.pushAll('podvoice/answers_subscribe');});
 await morning.tap();
 await svar.locator('[data-answer-card]').waitFor();
 await checkReading();
 await page.evaluate(()=>{window.addonAnswers.live=true;window.fakeHass.pushAll('podvoice/answers_subscribe');});
 const newer=svar.getByRole('button',{name:'Vis nyeste svar · 1 nyt svar'});
 await newer.waitFor({timeout:300});
 // The key enters with a spring (motion/react); a finger meets it once it stands.
 // It is the topmost element under its own centre (nothing covers it), and the finger lands there.
 await frame.waitForFunction(()=>{const key=document.querySelector('button[aria-label^="Vis nyeste svar"]');
  if(!key||key.getAnimations().length||getComputedStyle(key.parentElement).opacity!=='1')return false;
  const r=key.getBoundingClientRect();
  return key.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});
 await sleep(300);await startSampling(frame);await newer.tap();
 results['Svar nyt svar']=await collect(frame);
 await panel.locator('#answers-view[data-live=true]').waitFor({timeout:300});
 await newer.waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='answers_snapshot').length),0,
  'Svar is pushed, never read with a service call');
 assert.equal(await page.evaluate(()=>window.fakeHass.calls.filter(c=>c.service==='radio_state').length),0,
  'Radio is pushed, never polled');
 await noLock('Svar');
 // The Svar key follows the add-on's voice phase (sensor.podvoice_voice_phase) within 100 ms of HA's state, while
 // the add-on builds the answer the card waits in its own places (»bygges«), and the answer fills them.
 for(const [value,state] of [['listening','lytter'],['thinking','taenker'],['answering','svarer'],['rest','hvile']]){
  const at=await page.evaluate(v=>{window.fakeHass.patch('sensor.podvoice_voice_phase',v,{rooms:{kokken:v}});
   return performance.now();},value);
  await panel.locator(`#open-history[data-svar-state=${state}]`).waitFor({timeout:300});
  const took=await page.evaluate(start=>performance.now()-start,at);
  assert.ok(took<300,`the Svar key shows ${value} at once (${took.toFixed(0)} ms)`);
 }
 await page.evaluate(()=>{window.addonAnswers.pending=true;window.fakeHass.pushAll('podvoice/answers_subscribe');});
 // Reading the newest (the live one, chosen above) keeps it: »bygges« shows only when nothing older is read.
 await svar.locator('[data-answer-card]').first().waitFor();
 await page.evaluate(()=>{window.addonAnswers.pending=false;window.fakeHass.pushAll('podvoice/answers_subscribe');});
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await historyList.waitFor();
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // A new answer while away from Svar opens Svar by itself once the wall is quiet; the key never gets a dot (owner
 // 2 Dec: no unread state). The live answer read above is already seen: the add-on's next turn is a new answer.
 await sleep(50);
 await page.evaluate(()=>{window.addonAnswers.liveTurn=2;
  window.fakeHass.pushAll('podvoice/answers_subscribe');});
 await frame.waitForSelector('[data-screen="answers"][data-place="center"]',{timeout:3000});
 await panel.locator('#answers-view[data-live=true]').waitFor();
 await checkAnswerPanel();
 assert.equal(await panel.locator('#open-history [data-svar-dot]').count(),0,'the Svar key has no unread dot');
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 // Ro's music button: the room's track with play/pause (the wish at once, Ro stays); the card wakes to Musik.
 // (Radio's Stop above left the speaker idle; the room's speaker plays a track again.)
 await page.evaluate(()=>{window.fakeHass.patch('media_player.kokkenalrum','playing',
  {media_title:'Holocene',media_artist:'Bon Iver',podconnect_source:'spotify',supported_features:1|4|16|32|16384});});
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 const restPlayer=panel.locator('[data-rest-player]');
 await restPlayer.waitFor();
 const restKey=restPlayer.getByRole('button',{name:/^(Pause|Afspil)$/});
 const restLabel=await restKey.getAttribute('aria-label');
 await restKey.tap();
 await restPlayer.getByRole('button',{name:restLabel==='Pause'?'Afspil':'Pause'}).waitFor({timeout:100});
 await frame.waitForSelector('#photo-view',{state:'visible'});
 // The finger rests on the card first (as `transition` holds): Musik is built as it lands.
 const restOpen=restPlayer.getByRole('button',{name:/^Åbn Musik/});
 await sleep(300);
 await rest(restOpen);
 await startSampling(frame);await restOpen.tap();await lift();
 results['Ro → Musik']=await collect(frame);
 await checkQueue();
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 await noLock('Ro musik');
 // Owner, 30 Nov: a tap on the player card that is not one of its controls (here its title) opens the queue, from
 // Hjem and from another screen, while the room plays and while it is paused.
 {const card=panel.getByRole('complementary',{name:'Rummets musik'}).locator('article').first();
  const onScreen=screen=>frame.waitForSelector(`[data-screen="${screen}"][data-place="center"]`,{timeout:3000});
  for(const state of ['playing','paused']){
   await page.evaluate(s=>{window.fakeHass.patch('media_player.kokkenalrum',s,{});},state);
   await card.locator('span.text-2xl').last().waitFor();await sleep(300);
   await card.locator('span.text-2xl').last().tap();
   await checkQueue();
   await panel.getByRole('button',{name:'Tilbage'}).tap();
   await onScreen('home');await sleep(300);
   await panel.getByRole('button',{name:/^Vejr, Let skyet/}).tap();
   await onScreen('weather');await sleep(300);
   const sent=()=>page.evaluate(()=>window.fakeHass.calls.filter(c=>c.domain==='media_player').length);
   const before=await sent();
   await card.locator('span.text-2xl').last().tap();
   await checkQueue();
   assert.equal(await sent(),before,`a card tap (${state}) sends no player command`);
   await panel.getByRole('button',{name:'Tilbage'}).tap();await onScreen('weather');
   await panel.getByRole('button',{name:'Tilbage'}).tap();await onScreen('home');await sleep(300);
  }
  await page.evaluate(()=>{window.fakeHass.patch('media_player.kokkenalrum','playing',{});});
  await noLock('player card taps');}
 // Ro from the topbar, a swipe up opens Hjem.
 await sleep(300);await startSampling(frame);await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 results['Ro in']=await collect(frame);
 await frame.waitForSelector('#photo-view',{state:'visible'});
 // The carousel is the shared album (podvoice.photos): the newest photo first, its image from the integration's
 // signed view (never an Apple URL), loaded, and the next photo already fetched.
 await frame.waitForFunction(()=>{const img=document.querySelector('[data-photo] img:not([aria-hidden])');
  return img&&img.complete&&img.naturalWidth>0;});
 const album=await frame.evaluate(()=>({shown:document.querySelector('[data-photo]').getAttribute('data-photo'),
  src:document.querySelector('[data-photo] img:not([aria-hidden])').getAttribute('src')}));
 assert.equal(album.shown,'A-4','Ro shows the newest photo of the album first');
 assert.match(album.src,/^\/api\/podvoice\/photos\/A-4\?.*authSig=/,'the photo comes from the signed view');
 assert(await page.evaluate(()=>window.fakeHass.calls.some(c=>c.service==='photos')),'Ro read the album as it opened');
 assert(photoReads.length>=2&&photoReads.some(read=>read!=='/api/podvoice/photos/A-4'),
  `the next photo is fetched ahead: ${JSON.stringify(photoReads)}`);
 await sleep(300);await startSampling(frame);await swipeUp();
 results['Ro out']=await collect(frame);
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 await noLock('Ro');
 // »En hak til sidst« (owner, 30 Nov): a finger's swipe up (16 ms a move, not a throw), Hjem's scale sampled each
 // frame from the release. Once it slows, no two frames step a quarter and two pixels beyond the two before, and
 // while Hjem is still scaled it never creeps by less than half a pixel in two frames (WebKit draws scaled text off
 // the pixel grid; a creep that ends steps every glyph back onto it at rest). Steps are per 16.7 ms, at Hjem's edge
 // (590 px), two frames at a time (a sample can land before or after the frame's own move).
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 await frame.waitForSelector('#photo-view',{state:'visible'});await sleep(800);
 await frame.evaluate(()=>{const run={scales:[],up:null};window.liftRun=run;
  addEventListener('pointerup',()=>{run.up=performance.now();},{capture:true,once:true});
  const stage=document.querySelector('main').parentElement;
  const tick=ts=>{if(run.up!==null){const tf=getComputedStyle(stage).transform;
    run.scales.push([ts,tf==='none'?1:Number(/matrix\(([^,]+)/.exec(tf)[1])]);}
   if(run.up===null||ts-run.up<1000)requestAnimationFrame(tick);else run.done=true;};requestAnimationFrame(tick);});
 await page.mouse.move(600,560);await page.mouse.down();
 for(let i=1;i<=18;i++){await page.mouse.move(600,560-(300*i)/18);await sleep(16);}
 await page.mouse.up();
 await frame.waitForFunction(()=>window.liftRun.done,null,{timeout:5000});
 {const scales=await frame.evaluate(()=>window.liftRun.scales);
  const steps=scales.slice(1).map(([t,s],i)=>Math.abs(s-scales[i][1])*590*16.7/Math.max(1,t-scales[i][0]));
  // The end of the move: from its fastest frame on (before it the spring takes up the finger's speed).
  const pairs=steps.map((step,i)=>step+(steps[i-1]??0)),peak=pairs.indexOf(Math.max(...pairs));
  pairs.forEach((pair,i)=>assert(i<=peak||pair<=pairs[i-1]*1.25+2,
   `Hjem steps ${pair.toFixed(2)} px in two frames after ${pairs[i-1]?.toFixed(2)} at frame ${i+1} of Ro's exit`));
  pairs.forEach((pair,i)=>{if(i&&scales[i-1][1]<1&&scales[i+1][1]<1)assert(pair>=0.5,
   `Hjem creeps ${pair.toFixed(3)} px in two frames at frame ${i+1} before it is itself (a step at rest follows)`);});
  assert.equal(scales.at(-1)[1],1,'Hjem is itself after Ro');}
 await frame.waitForSelector('[data-rest]',{state:'detached'});
 // Ro's photos swiped sideways (owner, 30 Nov: it »hakker«): both neighbours are decoded and on the page before the
 // finger comes, so the swipe mounts no photo and draws no backdrop until it has landed.
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 await frame.waitForFunction(()=>document.querySelectorAll('[data-photo] img').length===3,null,{timeout:5000});
 await sleep(500);
 await frame.evaluate(()=>{const run={mounted:[],down:null};window.pageRun=run;
  addEventListener('pointerdown',()=>{run.down=performance.now();},{capture:true,once:true});
  run.observer=new MutationObserver(list=>{for(const change of list)for(const node of change.addedNodes)
   // A photo comes as a slide (its <img> and backdrop <canvas> inside).
   for(const added of [node,...(node.querySelectorAll?.('img,canvas')??[])])
    if(/^(IMG|CANVAS)$/.test(added.nodeName))run.mounted.push([performance.now(),added.nodeName]);});
  run.observer.observe(document.querySelector('[data-photo]'),{subtree:true,childList:true});});
 await startSampling(frame);
 await page.mouse.move(900,420);await page.mouse.down();
 for(let i=1;i<=20;i++){await page.mouse.move(900-25*i,420);await sleep(16);}
 await page.mouse.up();
 results['Ro photo swipe']=await collect(frame);
 {const {mounted,up}=await frame.evaluate(()=>{window.pageRun.observer.disconnect();
   return {mounted:window.pageRun.mounted,up:window.frameRun.up};});
  assert.deepEqual(mounted.filter(([t])=>t<up+300),[],'a photo swipe mounts nothing until it has landed');}
 await swipeUp();await frame.waitForSelector('[data-rest]',{state:'detached'});

 // 12. No lock (2.1.55: an invisible Ro at z 900 took every tap). By touch, as the Companion app delivers taps:
 // every interrupted path ends with the eye's screen taking the taps, and no invisible layer is ever a target.
 const invisibleTargets=()=>frame.evaluate(()=>{const out=[];
  for(const [x,y] of [[200,300],[600,500],[950,400],[100,40],[1100,40]]){
   const hit=document.elementFromPoint(x,y);let opacity=1;
   for(let at=hit;at;at=at.parentElement)opacity*=Number(getComputedStyle(at).opacity);
   if(hit&&opacity<0.05)out.push(`${x},${y} ${hit.tagName}#${hit.id} ${opacity.toFixed(3)}`);}
  return out;});
 // Ro is gone once its exit ends: a swipe's exit springs on from the finger's velocity, and a synthetic swipe is
 // thrown far faster than a finger, so the end of the exit (Ro detached) is waited for, never a fixed time.
 const homeTakes=async where=>{await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
  await frame.waitForSelector('[data-rest]',{state:'detached'})
   .catch(()=>{throw new Error(`Ro is gone after ${where}`);});
  await sleep(700);assert.deepEqual(await invisibleTargets(),[],`no invisible target after ${where}`);
  await noLock(where);};
 // Ro, then a swipe up mid-fade: it opens Hjem, and from that moment Ro takes nothing.
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();await sleep(40);await swipeUp();
 await sleep(30);assert.deepEqual(await invisibleTargets(),[],'mid-fade swipe');
 await homeTakes('Ro, swipe mid-fade');
 // Ro, a swipe that is let go low (it springs back): Ro is shown and takes the taps, never half-way over Hjem.
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 await frame.waitForSelector('#photo-view',{state:'visible'});await sleep(500);
 await page.mouse.move(600,560);await page.mouse.down();await page.mouse.move(600,540,{steps:4});await sleep(200);
 await page.mouse.move(600,520,{steps:6});await sleep(200);await page.mouse.up();await sleep(700);
 assert.deepEqual(await invisibleTargets(),[],'Ro sprung back');
 assert.equal(await frame.evaluate(()=>{const ro=document.querySelector('#photo-view');
  return ro&&getComputedStyle(ro).transform;}),'none','Ro springs back to where it rests');
 await swipeUp();await homeTakes('Ro, a low swipe, then a swipe up');
 // Ro, Hjem, Ro, Hjem, Ro within a second: the last Ro is the one shown, and a tap wakes it.
 for(let i=0;i<2;i++){await panel.getByRole('button',{name:'Gå til Ro'}).tap();await sleep(120);await swipeUp();
  await sleep(80);}
 await panel.getByRole('button',{name:'Gå til Ro'}).tap();
 await frame.waitForSelector('#photo-view',{state:'visible'});await sleep(500);
 assert.deepEqual(await invisibleTargets(),[],'Ro shown');
 await swipeUp();await homeTakes('Ro, Hjem, Ro within a second');
 // A push, a tap on the column mid-push, then Tilbage: no screen is an invisible target at any point.
 // Mid-push is a state, not a time: the new back key has begun to show (it answers a tap from the start, »only the
 // new key answers«) while the Ro key is still leaving; then nothing else under the finger is invisible.
 await panel.getByRole('button',{name:/^Lys/}).tap();
 await frame.waitForFunction(()=>{const hit=document.elementFromPoint(100,40);
  if(!hit?.closest('[data-topbar=back]')||!document.querySelector('[data-navigation=rest]'))return false;
  let shown=1;for(let at=hit;at;at=at.parentElement)shown*=Number(getComputedStyle(at).opacity);
  return shown>=0.05;});
 assert.deepEqual(await invisibleTargets(),[],'mid-push');
 await panel.getByRole('button',{name:'Tilbage'}).tap();await homeTakes('push, tap mid-push, back');
 assert.deepEqual(await frame.evaluate(()=>window.__podviewLocks??[]),[],'the lock watchdog saw no lock');

 // 3. Last tap wins mid-transition.
 await panel.getByRole('button',{name:/^Lys/}).tap();
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 await sleep(700);
 // Exactly one screen is shown; the mounted others are invisible and inert (G7 #19), the shown one never is.
 assert.deepEqual(await frame.evaluate(()=>[...document.querySelectorAll('[data-screen]')]
  .filter(node=>Number(getComputedStyle(node).opacity)>0.01).map(node=>node.dataset.screen)),['home']);
 assert.deepEqual(await frame.evaluate(()=>[...document.querySelectorAll('[data-screen]')]
  .filter(node=>!node.hasAttribute('aria-hidden')).map(node=>node.dataset.screen)),['home']);
 assert.deepEqual(await frame.evaluate(()=>[...document.querySelectorAll('[data-screen]')]
  .filter(node=>!node.inert).map(node=>node.dataset.screen)),['home']);

 // 3b. No swipe back: a drag from the screen column's left edge leaves Lys where it is; »Tilbage« goes back.
 await panel.getByRole('button',{name:/^Lys/}).tap();
 await panel.getByRole('button',{name:/^Lamper/,expanded:false}).tap();
 await panel.getByRole('switch',{name:/Køkkenø/}).waitFor();
 await sleep(700);
 // The drags below start on Lys's scene tiles and lamp rows: a drag is never a press, so nothing is switched.
 const lightCalls=()=>page.evaluate(()=>window.fakeHass.calls
  .filter(c=>['light','scene'].includes(c.domain)).length);
 const pressesBefore=await lightCalls();
 const column=await panel.getByRole('region',{name:'Hjemmet'}).boundingBox();
 const centred=()=>frame.evaluate(()=>document.querySelector('[data-screen][data-place="center"]')?.dataset.screen);
 const shift=id=>frame.evaluate(id=>new DOMMatrixReadOnly(getComputedStyle(
  document.querySelector(`[data-screen="${id}"]`)).transform).m41,id);
 {const y=column.y+column.height/2;await page.mouse.move(column.x+8,y);await page.mouse.down();
  for(let i=1;i<=12;i++)await page.mouse.move(column.x+8+512*i/12,y);await page.mouse.up();}
 await sleep(700);
 assert.equal(await centred(),'lights','a drag from the left edge is no swipe back');
 assert.equal(await shift('lights'),0,'and Lys rests in place');
 await sleep(300);await startSampling(frame);
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 results['Tilbage (Lys)']=await collect(frame);
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 assert.equal(await centred(),'home','Tilbage goes back to Hjem');
 await sleep(700);
 assert.equal(await shift('home'),0,'Hjem rests in place');

 assert.equal(await page.evaluate(()=>window.fakeHass.calls.filter(c=>['light','scene'].includes(c.domain)).length),
  pressesBefore,'no drag across Lys switched a lamp or ran a scene');
 // 4. Sleep and wake: HA's state changed while hidden; the page shows it after visibilitychange.
 await page.evaluate(()=>{window.fakeHass.patch('light.kokken_o','on');window.fakeHass.patch('light.kokken_loft','off');});
 await frame.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await panel.getByRole('button',{name:/Lys.*1 af 2 tændt/}).waitFor();

 // 6. A render error in Lys (a light whose colour modes cannot be read) stays inside Lys.
 await panel.getByRole('button',{name:/^Lys/}).tap();
 await panel.getByRole('button',{name:/^Lamper/}).waitFor();
 await page.evaluate(()=>{const modes=['onoff'];modes.some=()=>{throw new Error('journey: unreadable colour modes');};
  window.fakeHass.patch('light.kokken_o',null,{supported_color_modes:modes});});
 await panel.getByText('Skærmen kunne ikke vises').waitFor();
 await panel.getByRole('complementary',{name:'Rummets musik'}).getByRole('button',{name:/Pause|Afspil/}).waitFor();
 await page.evaluate(()=>{window.fakeHass.patch('light.kokken_o',null,{supported_color_modes:['onoff']});});
 await panel.getByRole('button',{name:'Prøv igen'}).tap();
 await panel.getByRole('button',{name:/^Lamper/}).waitFor();
 assert(await page.evaluate(()=>window.fakeHass.ws.some(m=>m.type==='podvoice/panel_report'&&m.kind==='boundary')),
  'the render error reached HA\'s log');
 errors.splice(0,errors.length,...errors.filter(text=>!/journey: unreadable colour modes/.test(text)));
 await panel.getByRole('button',{name:'Tilbage'}).tap();
 await panel.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();

 // Companion can suspend the host mid-push. Model a dropped paint batch, with only the
 // outer document receiving the lifecycle events. After resume the next push must work too.
 await frame.waitForFunction(()=>document.querySelector('[data-screen=home][data-place=center]')?.getAnimations().length===0);
 await frame.evaluate(()=>{
  const raf=window.requestAnimationFrame,pending=new Set(),host=parent.document;
  window.requestAnimationFrame=cb=>{
   const id=raf.call(window,t=>{pending.delete(id);cb(t);});
   pending.add(id);
   return id;
  };
  const observer=new MutationObserver(()=>{
   if(!document.querySelector('[data-screen=lights][data-place=center]'))return;
   observer.disconnect();
   window.requestAnimationFrame=raf;
   for(const id of pending)cancelAnimationFrame(id);
   Object.defineProperty(host,'visibilityState',{configurable:true,value:'hidden'});
   host.dispatchEvent(new parent.Event('visibilitychange'));
   window.droppedOnHide=pending.size;
  });
  observer.observe(document.documentElement,{childList:true,attributes:true,subtree:true});
 });
 await panel.locator('#home-lights').tap();
 await frame.waitForFunction(()=>window.droppedOnHide!==undefined);
 assert(await frame.evaluate(()=>{
  delete parent.document.visibilityState;
  parent.document.dispatchEvent(new parent.Event('visibilitychange'));
  return window.droppedOnHide>0;
 }),'dropped a paint request on the way into Lys');
 for(let turn=0;turn<2;turn++){
  if(turn)await panel.locator('#home-lights').tap();
  await panel.getByRole('button',{name:/^Lamper/}).tap();
  await panel.getByRole('button',{name:'Tilbage'}).tap();
  await panel.locator('#home-lights').waitFor();
 }

 // 8. Reload while HA is disconnected (HA also tears a hidden panel down after 5 min: a cold start).
 state.failBundle=0;
 await page.goto(base+'/ha_panel/host.html?connected=0&area=stue',{waitUntil:'load'});
 const cold=page.frameLocator('iframe');
 await cold.getByRole('heading',{level:1,name:'Stue'}).waitFor();
 // G7 #1: offline never adds a row. The last row remains reachable with the same scroll distance.
 await cold.getByText('Forbinder til Home Assistant …').waitFor();
 assert.equal(await cold.getByText(/Sidst kendt/).count(),0,'never »Sidst kendt«');
 await cold.locator('#home-timers').scrollIntoViewIfNeeded();
 assert.deepEqual(await cold.locator('#home-timers').evaluate(node=>[
  node.closest('[data-screen]').scrollTop,Math.round(node.getBoundingClientRect().bottom),
 ]),[236,796],'the whole bottom row is reachable offline');
 assert.equal(await cold.locator('[data-svar-state]').getAttribute('data-svar-state'),'offline',
  'the Svar key says »Forbinder til Home Assistant …« without the link (G7 #5)');
 await cold.getByRole('button',{name:/^Lys/}).tap();
 // Stue has three lamps (two of them unplugged): its fold starts closed.
 await cold.getByRole('button',{name:/^Lamper/}).tap();
 await row(cold.getByRole('switch',{name:/Stuelampe/})).tap();
 await cold.getByText('Ikke sendt – ingen forbindelse').waitFor({timeout:300});
 assert.equal(await cold.getByText(/Ikke bekræftet/).count(),0);
 assert.equal(await page.evaluate(()=>window.fakeHass.calls.length),0,'nothing was sent without a link');
 await page.evaluate(()=>{window.fakeHass.setConnected(true);});
 await cold.getByText('Forbinder til Home Assistant …').waitFor({state:'detached'});
 // What the wall runs is readable in Skærm og enhed (the clock opens it).
 await cold.getByRole('button',{name:/Skærm og enhed$/}).tap();
 // »Om skærmen« is a fold, closed when the sheet opens.
 const about=cold.getByRole('button',{name:'Om skærmen'});
 assert.equal(await about.getAttribute('aria-expanded'),'false','Om skærmen starts closed');
 await about.tap();
 await cold.getByText(/PodVoice 0\.1\.\d+ · build \d+\.\d+\.\d+ · 0123456789ab/).waitFor();
 // Fotoalbum: the album's name and »N billeder · opdateret hh.mm«; »Hent nu« reads the album at once.
 const albumRow=cold.locator('[data-photo-album]');
 await albumRow.getByText('HA podview').waitFor();
 await albumRow.getByText(/^4 billeder · opdateret \d\d\.\d\d$/).waitFor();
 await albumRow.getByRole('button',{name:'Hent nu'}).tap();
 await page.waitForFunction(()=>window.fakeHass.calls.filter(c=>c.service==='photos_refresh').length===1);
 // One line under the title: what »Hent nu« found takes the count's place.
 await albumRow.getByText('Ingen nye billeder').waitFor();
 // Natskærm dims the wall's screen from Home Assistant (the wall is in kiosk mode); its row pushes its own view,
 // and »Tilbage« in the sheet's header returns.
 await cold.getByRole('button',{name:'Natskærm, 21.00–07.00 · 10 %'}).tap();
 const nightView=cold.getByRole('dialog',{name:'Natskærm'});
 await nightView.getByRole('button',{name:'Fra en halv time senere'}).waitFor();
 await nightView.getByRole('slider',{name:'Lysstyrke om natten'}).waitFor();
 await nightView.getByRole('button',{name:'Tilbage'}).tap();
 await cold.getByRole('dialog',{name:'Skærm og enhed'}).getByText('21.00–07.00 · 10 %').waitFor();
 await page.keyboard.press('Escape');
 await cold.getByRole('dialog',{name:'Skærm og enhed'}).waitFor({state:'detached'});

 // Opskrifter's »Tilføj opskrift« sheet on a fresh load (tests/browser/ha_panel/recipe-add-steps.cjs): saved, a
 // duplicate, refusals and their retries, the add-on down, a slow import closed mid-way, »Opsæt iPhone«, the geometry.
 await recipeAddSteps(page,base,{sleep,assert});

 // »Nye svar« on a fresh load (tests/browser/ha_panel/answer-steps.cjs): Chad stands in one place on every form of
 // answer, and nothing lies under him or under a key.
 await answerSteps(page,base,{sleep,assert});

 // The queue uses Find musik's one scrollport. The toolbar stays fixed and the last song must be
 // completely visible above the bottom fade, level with the player even when the queue is full.
 await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
 await page.evaluate(()=>{
  const items=Array.from({length:20},(_,i)=>({id:String(i+1).padStart(24,'a'),order:i+1,
   uri:'spotify:track:'+String(i+100).padStart(22,'0'),title:'Nummer '+(i+1),artist:'Test'}));
  window.fakeHass.handle('podvoice.music_queue',()=>({response:{ok:true,status:'ready',items,selectable:true}}));
  window.fakeHass.patch('media_player.kokkenalrum','playing',{media_title:'Start',
   media_content_id:'spotify:track:0000000000000000000999'});
 });
 const longQueue=page.frameLocator('iframe');
 await longQueue.getByRole('button',{name:/^Vis kø/}).first().tap();
 const lastSong=longQueue.locator('#queue button[data-current="false"]').nth(19);
 await lastSong.waitFor();
 const initialHeight=await lastSong.evaluate(song=>song.closest('#queue').scrollHeight);
 await sleep(800);
 assert.equal(await lastSong.evaluate(song=>song.closest('#queue').scrollHeight),initialHeight,
  'incoming rows do not grow under a finger after the buttons appear');
 const geometry=()=>lastSong.evaluate(song=>{
  const queue=song.closest('#queue'),screen=queue.closest('[data-screen="find"]');
  const box=screen.getBoundingClientRect(),row=song.getBoundingClientRect();
  const player=document.querySelector('aside[aria-label="Rummets musik"] article').getBoundingClientRect();
  const toolbar=screen.querySelector('[data-view-selector]').getBoundingClientRect();
  return {heading:toolbar.top,search:screen.querySelector('input').getBoundingClientRect().top,
   bottom:box.bottom,player:player.bottom,outer:screen.scrollTop,inner:queue.scrollTop,
   visible:row.bottom<=box.bottom+1&&row.top>=toolbar.bottom-1};
 });
 const startQueue=await geometry();
 assert(Math.abs(startQueue.bottom-startQueue.player)<1,'the queue viewport ends level with the player');
 assert(!startQueue.visible,'the last song starts below the fold');
 await lastSong.evaluate(song=>song.scrollIntoView({block:'end'}));
 await sleep(200);
 const endQueue=await geometry();
 assert(endQueue.visible&&endQueue.outer>0,'the last song is reached by scrolling Find musik');
 assert.equal(endQueue.inner,0,'no nested scroll in the queue');
 assert(Math.abs(startQueue.heading-endQueue.heading)<1,'the queue selector stays put');
 assert(Math.abs(startQueue.search-endQueue.search)<1,'search stays put');
 assert(Math.abs(endQueue.bottom-endQueue.player)<1,'the scrolled queue stays aligned');

 // 11. Reduced motion (the system setting, read when the page starts): a push is a short cross-fade, nothing slides.
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(base+'/ha_panel/host.html',{waitUntil:'load'});
 const calm=page.frameLocator('iframe');
 await calm.getByRole('heading',{level:1,name:'Køkkenalrum'}).waitFor();
 const still=await (await page.waitForSelector('iframe')).contentFrame();
 await sleep(500);
 await still.evaluate(()=>{const run={poses:[],up:null};window.reducedRun=run;
  addEventListener('pointerup',()=>{run.up=performance.now();},{capture:true,once:true});
  const pose=id=>{const node=document.querySelector(`[data-screen="${id}"]`);
   return node?[getComputedStyle(node).transform,Number(getComputedStyle(node).opacity)]:null;};
  const tick=ts=>{if(run.up!==null)run.poses.push({at:ts-run.up,home:pose('home'),lights:pose('lights')});
   if(run.up===null||ts-run.up<600)requestAnimationFrame(tick);else run.done=true;};requestAnimationFrame(tick);});
 await calm.getByRole('button',{name:/^Lys/}).tap();
 await still.waitForFunction(()=>window.reducedRun.done,null,{timeout:5000});
 const poses=await still.evaluate(()=>window.reducedRun.poses);
 assert(poses.every(({home,lights})=>[home,lights].every(pose=>!pose||pose[0]==='none')),'nothing slides');
 assert(poses.filter(({at})=>at>=250).every(({lights})=>lights?.[1]===1),'Lys is shown within 250 ms');
 assert(poses.filter(({at})=>at>=250).every(({home})=>home[1]<0.01),'Hjem is gone within 250 ms');

 assert.deepEqual(errors,[]);
 console.log('Frames (WebKit, 1180×820, touch):');
 for(const [name,r] of Object.entries(results))
  console.log(`  ${name.padEnd(22)} frames ${String(r.frames).padStart(3)}  >17.5ms ${r.over17}  >20ms ${r.over20}`+
   `  dropped(>25ms) ${r.dropped}  >34ms ${r.over34}  max ${r.maxFrameMs} ms  first4 max ${r.firstMaxMs} ms`);
 const dropped=Object.entries(results).filter(([name])=>!name.includes('(instant)'))
  .reduce((sum,[,r])=>sum+r.dropped,0);
 assert(dropped<=maxDropped,`${dropped} dropped frames (> 25 ms) over all transitions`);
 console.log('ha_panel_actual_e2e: ok');
}catch(error){
 // An empty document isolates the browser's own cadence. Never subtract its intervals from the result.
 if(browser&&/dropped frames|stalls mid-move/.test(error.message)){
  const options={hasTouch:true,viewport:{width:1180,height:820}};
  const idle=await browser.newPage(options).then(blank=>blank.evaluate(()=>new Promise(resolve=>{
   const times=[];
   const finish=()=>{
    const sorted=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b);
    resolve({frames:sorted.length,over25:sorted.filter(x=>x>25).length,
     medianMs:sorted[Math.floor(sorted.length/2)]??null});
   };
   const timer=setTimeout(finish,3000);
   requestAnimationFrame(function sample(t){
    times.push(t);
    if(times.length<31)requestAnimationFrame(sample);
    else{clearTimeout(timer);finish();}
   });
  }))).catch(()=>'unavailable');
  console.log('  Blank WebKit page (diagnostic only):',idle);
 }
 console.error(error);process.exitCode=1;
}
finally{await browser?.close();server?.close();}})();
