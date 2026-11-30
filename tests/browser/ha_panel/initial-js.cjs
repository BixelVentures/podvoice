'use strict';
// The panel's initial JavaScript: podview-panel.js and every chunk it imports statically (transitively), as the
// browser fetches them before the panel can start. Lazy chunks (import("./…")) are not counted.
const fs=require('node:fs');
const path=require('node:path');

function initialJs(dir){
 const seen=new Map();
 const visit=name=>{
  if(seen.has(name))return;
  const code=fs.readFileSync(path.join(dir,name),'utf8');
  seen.set(name,Buffer.byteLength(code));
  // Static imports only: `import … from"./x.js"` and bare `import"./x.js"` (never the dynamic import("./x.js")).
  for(const [,file] of code.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([\w.-]+\.js)["']/g))visit(file);
 };
 visit('podview-panel.js');
 return {files:[...seen.keys()],bytes:[...seen.values()].reduce((a,b)=>a+b,0)};
}
module.exports={initialJs};
if(require.main===module){
 const result=initialJs(path.resolve(__dirname,'../../../custom_components/podvoice/frontend'));
 console.log(JSON.stringify({kb:Math.round(result.bytes/1024),files:result.files}));
}
