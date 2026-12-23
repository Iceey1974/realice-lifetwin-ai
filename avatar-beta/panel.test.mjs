import {test} from "node:test";
import assert from "node:assert/strict";
import {eligible,sameScope,validPhoto,originalBase64,terminateUnclaimed} from "./panel.mjs";
test("Require signed-in visible acknowledged session with unchanged account and profile",()=>{
 const state={signedIn:true,acknowledged:true,hidden:false,user:"u",epoch:1};
 assert.equal(eligible(state),true);assert.equal(sameScope(state,{...state}),true);
 for(const change of [{signedIn:false},{acknowledged:false},{hidden:true},{user:"different"},{epoch:2}])assert.equal(sameScope(state,{...state,...change}),false);
});
test("Upload only valid-sized JPEG or PNG; preserve source bytes",async()=>{
 const file=new File([Uint8Array.of(255,216,255,0,2,3,128)],"selfie.jpg",{type:"image/jpeg"});
 assert.equal(validPhoto(file),true);
 assert.deepEqual([...Uint8Array.from(atob(await originalBase64(file)),c=>c.charCodeAt(0))],[255,216,255,0,2,3,128]);
 for(const wrong of [new File([],"x.jpg",{type:"image/jpeg"}),new File(["x"],"x.svg",{type:"image/svg+xml"}),new File([new Uint8Array(2_000_001)],"x.png",{type:"image/png"})]){
  assert.equal(validPhoto(wrong),false);await assert.rejects(originalBase64(wrong));
 }
});
test("Canceling a pending start explicitly terminates the unclaimed session",async()=>{
 let fake;
 class Socket extends EventTarget{
   sent=[];closed=false;
   constructor(){super();fake=this;queueMicrotask(()=>this.dispatchEvent(new Event("open")))}
   send(data){this.sent.push(JSON.parse(data))}
   close(){this.closed=true;this.dispatchEvent(new Event("close"))}
 }
 await terminateUnclaimed({websocket_address:"wss://mock.invalid/session"},Socket);
 assert.deepEqual(fake.sent,[{command:"terminate"}]);assert.equal(fake.closed,true);
});

test("Mocked UI keeps live video disabled until consent and guards playback lifecycle",async()=>{
 const {installAvatarPanel}=await import("./panel.mjs");
 class Element {
   disabled=false;hidden=true;checked=false;files=[];textContent="";listeners={};
   addEventListener(name,fn){(this.listeners[name]??=[]).push(fn)}
   async fire(name){await Promise.all((this.listeners[name]??[]).map(fn=>fn({})))}
   removeAttribute(name){delete this[name]}
 }
 const elements=Object.fromEntries(["avatarPhoto","avatarPhotoConsent","avatarOwnPhoto","avatarVoiceConsent","avatarStart","avatarSpeak","avatarStop","avatarStatus","avatarVideo","avatarPreview"].map(id=>[id,new Element()]));
 const doc=new Element(),win=new Element();doc.hidden=false;
 const old={document:globalThis.document,window:globalThis.window,Image:globalThis.Image};
 globalThis.document=doc;globalThis.window=win;globalThis.Image=class{async decode(){}};
 let state={signedIn:true,acknowledged:false,hidden:false,user:"u",epoch:1,normalIdle:true,reply:"Hello!"};
 let requested=0,played=0,stopped=0,latest;
 class Session {
   constructor(args){this.args=args;this.tracks=new Map([["video",{readyState:"live"}],["audio",{readyState:"live"}]]);latest=this}
   async start(){}
   async speak(){played++}
   async stop(){this.closed=true;stopped++}
 }
 try{
   const panel=installAvatarPanel({root:{hidden:true,querySelector:id=>elements[id.slice(1)]},getState:()=>state,prepare:()=>{},
      loadSDK:async()=>({}),Session,requestSession:async body=>{requested++;assert.equal(body.own_or_synthetic_photo,true);return {}},
      requestAudio:async()=>new Blob(["audio"]),onChange:()=>{}});
   const el=id=>elements[id];
   assert.equal(el("avatarStart").disabled,true);
   state.acknowledged=true;panel.sync();
   el("avatarPhoto").files=[new File(["test"],"synthetic.png",{type:"image/png"})];await el("avatarPhoto").fire("change");
   assert.equal(el("avatarStart").disabled,true);
   el("avatarOwnPhoto").checked=true;el("avatarPhotoConsent").checked=true;await el("avatarPhotoConsent").fire("change");
   assert.equal(el("avatarStart").disabled,false);await el("avatarStart").fire("click");
   assert.equal(requested,1);assert.equal(panel.active(),true);assert.equal(el("avatarSpeak").disabled,true);
   el("avatarVoiceConsent").checked=true;await el("avatarVoiceConsent").fire("change");assert.equal(el("avatarSpeak").disabled,false);
   await el("avatarSpeak").fire("click");assert.equal(played,1);assert.equal(panel.blocking(),true);assert.equal(el("avatarSpeak").disabled,true);
   latest.args.onFinished();assert.equal(panel.blocking(),false);assert.equal(el("avatarSpeak").disabled,true);
   state.epoch++;panel.sync();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(stopped,1);assert.equal(panel.active(),false);
 }finally{await win.fire("pagehide");Object.assign(globalThis,old)}
});
