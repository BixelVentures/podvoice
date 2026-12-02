'use strict';
// Shared test-only environment; never imported by the shipped application.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const root=path.resolve(__dirname,'../..');
const runtimeRoot=path.resolve(process.env.PODVIEW_TEST_RUNTIME_ROOT||root);
const python=process.env.PODVIEW_TEST_PYTHON||'python3';
let artifacts;
function pythonEnv(extra={}){
 const search=[path.join(runtimeRoot,'podvoice'),runtimeRoot,path.join(runtimeRoot,'tests')];
 if(process.env.PODVIEW_TEST_EXTRA_PYTHONPATH)search.push(process.env.PODVIEW_TEST_EXTRA_PYTHONPATH);
 return {...process.env,...extra,PYTHONPATH:search.join(path.delimiter)};
}
function browserOptions(){
 const options={headless:true};
 const requested=process.env.PODVIEW_TEST_CHROMIUM;
 if(requested){if(!fs.existsSync(requested))throw new Error('PODVIEW_TEST_CHROMIUM does not exist');options.executablePath=requested;}
 else if(process.platform==='darwin'){
  const mac='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if(fs.existsSync(mac))options.executablePath=mac;
 }
 return options;
}
// WebKit for the wall-iPad journeys. PODVIEW_TEST_WEBKIT_ENDPOINT=ws://… uses one served by `playwright run-server`
// (CI runs it in Playwright's own image, which carries WebKit's system libraries, instead of installing them with apt
// on every run); `exposeNetwork` routes that browser's 127.0.0.1 to this machine, where the journey's server runs.
function webkit(){
 const {webkit:engine}=require('playwright'),endpoint=process.env.PODVIEW_TEST_WEBKIT_ENDPOINT;
 return endpoint?engine.connect(endpoint,{exposeNetwork:'<loopback>'}):engine.launch({headless:true});
}
function artifactDir(){
 if(!artifacts){
  if(process.env.PODVIEW_TEST_ARTIFACT_DIR){artifacts=path.resolve(process.env.PODVIEW_TEST_ARTIFACT_DIR);fs.mkdirSync(artifacts,{recursive:true});}
  else artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'podview-actual-proof-'));
 }
 return artifacts;
}
// Actual touch events, including the native range/scroll gesture. These helpers
// never set product input values or dispatch synthetic DOM input/change events.
async function touchDrag(page,from,to,{via,beforeRelease}={}){
 const session=await page.context().newCDPSession(page);let released=false;
 const point=({x,y})=>[{x,y,id:1,radiusX:6,radiusY:6,force:1}];
 try{
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(from)});
  let start=from;
  for(const end of [...(via?[via]:[]),to]){
   for(let step=1;step<=5;step++){
    await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point({x:start.x+(end.x-start.x)*step/5,y:start.y+(end.y-start.y)*step/5})});
    await new Promise(resolve=>setTimeout(resolve,8));
   }
   start=end;
  }
  if(beforeRelease)await beforeRelease();
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});released=true;
 }finally{if(!released)try{await session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});}catch{}await session.detach();}
}
async function touchRange(page,locator,value,{thumbSize,beforeRelease}={}){
 await locator.scrollIntoViewIfNeeded();
 const box=await locator.boundingBox();
 const range=await locator.evaluate(input=>({min:Number(input.min||0),max:Number(input.max||100),value:Number(input.value),thumb:parseFloat(getComputedStyle(input).getPropertyValue('--pv-volume-thumb-size'))||16,disabled:input.disabled,type:input.type}));
 if(!box||range.type!=='range'||range.disabled||!Number.isFinite(value)||value<range.min||value>range.max||range.max<=range.min)throw Error('touch range unavailable');
 const inset=Math.min((thumbSize??range.thumb)/2,box.width/4),x=v=>box.x+inset+(v-range.min)/(range.max-range.min)*(box.width-2*inset),y=box.y+box.height/2;
 const from={x:x(range.value),y},to={x:x(value),y};
 // A small adjustment still has to cross the browser's touch-drag threshold.
 // Move out and back within the same held gesture, as a finger would.
 const via=Math.abs(to.x-from.x)<18?{x:Math.max(box.x+inset,Math.min(box.x+box.width-inset,from.x+(to.x<from.x?-24:24))),y}:undefined;
 await touchDrag(page,from,to,{via,beforeRelease});
}
async function touchScroll(page,locator,{dy=400}={}){
 await locator.scrollIntoViewIfNeeded();const box=await locator.boundingBox();if(!box)throw Error('touch scroll unavailable');
 const distance=Math.min(Math.abs(dy),box.height*0.6),x=box.x+box.width/2,y=box.y+box.height/2;
 await touchDrag(page,{x,y:y+Math.sign(dy)*distance/2},{x,y:y-Math.sign(dy)*distance/2});
 let previous=await locator.evaluate(element=>element.scrollTop),stable=0;
 for(let attempt=0;attempt<30&&stable<3;attempt++){
  await new Promise(resolve=>setTimeout(resolve,50));const current=await locator.evaluate(element=>element.scrollTop);
  stable=Math.abs(current-previous)<0.5?stable+1:0;previous=current;
 }
}
// A finger taps what it sees, on a list at rest. Playwright's tap scrolls its target into view right before the
// touch, and the panel (tap.ts, as iOS) takes a touch on a list that scrolled in the last 100 ms as stopping the list,
// never as a tap. Every Locator.tap on this page runs Playwright's checks first (a trial tap: visible, enabled,
// stable, not covered, scrolled into view), waits until nothing has scrolled for RESTING_MS and the target stands
// still (at most 3 s), then touches the target's middle. RESTING_MS is three times the panel's 100 ms: a fold opening
// around a target the trial scrolled into view unscrolls it frame by frame, and a shared runner can skip 200 ms
// between two frames. Call it once for the page.
const RESTING_MS=300;
async function restingTaps(page){
 const proto=Object.getPrototypeOf(page.locator('html'));
 if(proto.__pvResting)return;
 proto.__pvResting=true;
 const tap=proto.tap;
 const same=(a,b)=>a&&b&&['x','y','width','height'].every(key=>Math.abs(a[key]-b[key])<0.5);
 proto.tap=async function(options={}){
  if(options.force||options.position||options.trial||options.modifiers)return tap.call(this,options);
  // The target's own window hears every scroll from here on (HA writes the panel's iframe itself: no init script).
  await this.evaluate(node=>{const win=node.ownerDocument.defaultView;if(win.__pvScrolls)return;win.__pvScrolls=true;
   win.addEventListener('scroll',()=>{win.__pvScrolledAt=win.performance.now();},{capture:true,passive:true});},
  undefined,options.timeout===undefined?{}:{timeout:options.timeout});
  await tap.call(this,{...options,trial:true});
  let box=await this.boundingBox();
  for(let waited=0;waited<3000;waited+=50){
   await new Promise(resolve=>setTimeout(resolve,50));
   const ago=await this.evaluate(node=>{const win=node.ownerDocument.defaultView;
    return win.performance.now()-(win.__pvScrolledAt??-1e9);});
   const next=await this.boundingBox();
   if(ago>=RESTING_MS&&same(box,next))break;
   box=next;
  }
  if(!box)return tap.call(this,options);
  await this.page().touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
 };
}
module.exports={root,runtimeRoot,python,pythonEnv,browserOptions,webkit,artifactDir,touchDrag,touchRange,
 touchScroll,restingTaps};
