import {AvatarVideoSession} from "./transport.mjs";

const DAILY_URL="https://cdn.jsdelivr.net/npm/@daily-co/daily-js@0.96.0/dist/daily.js";
const MAX_IMAGE_BYTES=2_000_000;

export const eligible = state => !!state.signedIn && !!state.acknowledged && !state.hidden;
export const sameScope = (a,b) => eligible(b)&&a.user===b.user&&a.epoch===b.epoch;
export const validPhoto = file => !!file&&file.size>0&&file.size<=MAX_IMAGE_BYTES&&["image/jpeg","image/png"].includes(file.type);
export async function originalBase64(file){
  if(!validPhoto(file))throw new Error("Select a JPEG or PNG under 2 MB.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(bytes.length!==file.size)throw new Error("Photo could not be read.");
  let binary="";
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}

let dailyLoad=null;
function loadDaily(){
  if(globalThis.DailyIframe?.createCallObject)return Promise.resolve(globalThis.DailyIframe);
  if(dailyLoad)return dailyLoad;
  dailyLoad=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    const timer=setTimeout(()=>{script.remove();reject(new Error("Video library did not load."))},15000);
    script.src=DAILY_URL;script.async=true;script.referrerPolicy="no-referrer";
    script.onload=()=>{clearTimeout(timer);const sdk=globalThis.DailyIframe;
      if(!sdk?.createCallObject){script.remove();reject(new Error("Video library is unavailable."));return}
      resolve(sdk);
    };
    script.onerror=()=>{clearTimeout(timer);script.remove();reject(new Error("Video library could not load."))};
    document.head.append(script);
  }).catch(error=>{dailyLoad=null;throw error});
  return dailyLoad;
}

// If an HTTP start completes after consent was revoked, connect only to issue termination.
export async function terminateUnclaimed(credentials,Socket=globalThis.WebSocket){
  try{
    const url=new URL(credentials.websocket_address);
    if(url.protocol!=="wss:")return;
    const socket=new Socket(url.href);
    await new Promise(resolve=>{
      const timer=setTimeout(()=>{try{socket.close()}catch{}resolve()},5000);
      const finish=()=>{clearTimeout(timer);resolve()};
      socket.addEventListener("open",()=>{try{socket.send(JSON.stringify({command:"terminate"}))}catch{}finally{socket.close();finish()}},{once:true});
      socket.addEventListener("error",finish,{once:true});
      socket.addEventListener("close",finish,{once:true});
    });
  }catch{}
}

export function installAvatarPanel({root,getState,requestSession,requestAudio,onChange=()=>{},prepare=()=>{},
  loadSDK=loadDaily,Session=AvatarVideoSession,terminate=terminateUnclaimed}){
  const get=id=>root.querySelector("#"+id);
  const photo=get("avatarPhoto"),consent=get("avatarPhotoConsent"),own=get("avatarOwnPhoto"),
    voice=get("avatarVoiceConsent"),start=get("avatarStart"),speak=get("avatarSpeak"),stopButton=get("avatarStop"),
    status=get("avatarStatus"),video=get("avatarVideo"),preview=get("avatarPreview");
  let state="idle",generation=0,session=null,scope=null,audioAbort=null,previewURL=null,previewGeneration=0,previewValid=false;
  const active=()=>state!=="idle";
  const blocking=()=>["starting","speaking","stopping"].includes(state);
  function setStatus(text){status.textContent=text}
  function change(next){state=next;sync();onChange()}
  function sync(){
    const current=getState();
    if(active()&&state!=="stopping"&&(session?.closed||!sameScope(scope,current)||!consent.checked||!own.checked)){
      void stop("Video session ended.");return;
    }
    const ready=eligible(current);
    start.disabled=active()||!ready||!current.normalIdle||!previewValid||!consent.checked||!own.checked;
    speak.disabled=state!=="ready"||!ready||!voice.checked||!current.reply||current.reply.length>1200||!current.normalIdle||session?.tracks?.get("video")?.readyState!=="live"||session?.tracks?.get("audio")?.readyState!=="live";
    stopButton.disabled=!active()||state==="stopping";
    photo.disabled=active();own.disabled=active();consent.disabled=active();voice.disabled=state==="speaking"||state==="stopping";
    if(!ready&&!active())setStatus("Sign in and acknowledge the conversation AI notice first.");
  }
  async function stop(message="Video stopped."){
    if(!active()||state==="stopping")return;
    const old=state;
    generation++;audioAbort?.abort();audioAbort=null;
    change("stopping");setStatus(message);voice.checked=false;consent.checked=false;own.checked=false;
    const oldSession=session;session=null;
    if(oldSession)await oldSession.stop(message).catch(()=>{});
    video.hidden=true;
    // An in-flight start will terminate any credentials it receives before unlocking.
    if(old!=="starting"){scope=null;change("idle");setStatus(message)}
  }
  async function updatePreview(){
    const token=++previewGeneration;previewValid=false;consent.checked=false;own.checked=false;voice.checked=false;
    if(previewURL)URL.revokeObjectURL(previewURL);previewURL=null;preview.hidden=true;preview.removeAttribute("src");
    if(active())await stop("Photo changed. Start a new session.");
    const f=photo.files?.[0];
    if(!validPhoto(f)){setStatus(f?"Use a JPEG or PNG under 2 MB.":"Choose a test photo.");sync();return}
    const url=URL.createObjectURL(f);previewURL=url;
    const testImage=new Image();testImage.src=url;
    try{await testImage.decode()}catch{if(token===previewGeneration){setStatus("That image could not be opened.");sync()}return}
    if(token!==previewGeneration)return;
    previewValid=true;preview.src=url;preview.hidden=false;setStatus("Original image preview (not a generated video).");sync();
  }
  async function begin(){
    sync();if(start.disabled)return;
    const initial={...getState()},file=photo.files[0],token=++generation;
    scope=initial;change("starting");setStatus("Preparing private video test…");
    try{
      prepare();
      const sdk=await loadSDK();
      if(token!==generation||!sameScope(initial,getState()))return;
      const image_base64=await originalBase64(file);
      if(token!==generation||!sameScope(initial,getState())||!consent.checked||!own.checked)return;
      setStatus("Requesting a short video session…");
      const credentials=await requestSession({image_base64,disclosure_acknowledged:true,photo_consent:true,own_or_synthetic_photo:true});
      if(token!==generation||!sameScope(initial,getState())||!consent.checked||!own.checked){await terminate(credentials);return}
      const instance=new Session({Daily:sdk,media:video,onStatus:message=>{
        if(token!==generation)return;
        setStatus(message);
        if(instance.closed&&state!=="stopping")void stop(message);
        else sync();
      },onFinished:()=>{
        if(token===generation&&state==="speaking"){voice.checked=false;change("ready");setStatus("Reply finished. Send another text message or stop video.")}
      }});
      session=instance;
      video.hidden=false;
      await instance.start(credentials);
      if(token!==generation)return;
      change("ready");setStatus("Video connected. Wait for the avatar stream, then play your latest reply.");
    }catch(error){
      if(token===generation){if(session){const old=session;session=null;await old.stop().catch(()=>{})}
        setStatus(error instanceof Error?error.message:"Unable to start the private video test.");}
    }finally{
      if(state==="starting"||state==="stopping"){
        session=null;scope=null;video.hidden=true;change("idle");
      }
    }
  }
  async function playReply(){
    sync();if(speak.disabled)return;
    const token=generation,reply=getState().reply,instance=session;
    change("speaking");setStatus("Generating Tatiana test audio for video…");const controller=new AbortController();audioAbort=controller;
    try{
      const blob=await requestAudio(reply,controller.signal);
      if(token!==generation||!sameScope(scope,getState())||!voice.checked||instance!==session)return;
      setStatus("Sending reply to avatar…");await instance.speak(blob);
      // The transport's playback_finished callback controls the next reply.
    }catch(error){
      if(token===generation){setStatus(error instanceof Error?error.message:"Could not play the video reply.");voice.checked=false;change("ready")}
    }finally{if(audioAbort===controller)audioAbort=null}
  }
  photo.addEventListener("change",updatePreview);
  for(const box of [consent,own,voice])box.addEventListener("change",sync);
  start.addEventListener("click",begin);speak.addEventListener("click",playReply);
  stopButton.addEventListener("click",()=>void stop());
  video.addEventListener("loadedmetadata",sync);video.addEventListener("playing",sync);
  // Audio and video tracks may arrive separately after loadedmetadata.
  const interval=setInterval(sync,500);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)void stop("Video stopped because you left the page.");});
  window.addEventListener("pagehide",()=>{clearInterval(interval);void stop("Video stopped.");if(previewURL)URL.revokeObjectURL(previewURL)});
  root.hidden=false;sync();
  return {active,blocking,sync,stop};
}
