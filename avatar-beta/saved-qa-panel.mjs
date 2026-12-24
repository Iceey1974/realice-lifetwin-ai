import {AvatarVideoSession} from "./transport.mjs";
import {terminateUnclaimed} from "./panel.mjs";

const DAILY_SDK="https://cdn.jsdelivr.net/npm/@daily-co/daily-js@0.96.0/dist/daily.js";
let sdkLoading=null;
async function loadDaily(){
  if(window.DailyIframe?.createCallObject)return window.DailyIframe;
  if(sdkLoading)return sdkLoading;
  sdkLoading=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src=DAILY_SDK;
    script.async=true;
    script.referrerPolicy="no-referrer";
    const timeout=setTimeout(()=>{script.remove();reject(new Error("Daily video library timed out."));},15000);
    script.onload=()=>{clearTimeout(timeout);if(window.DailyIframe?.createCallObject)resolve(window.DailyIframe);else reject(new Error("Daily video library did not initialize."))};
    script.onerror=()=>{clearTimeout(timeout);reject(new Error("Daily video library failed to load."))};
    document.head.append(script);
  }).catch(e=>{sdkLoading=null;throw e});
  return sdkLoading;
}
export function mountSavedAvatarQA({client,root,getState,onVideoChange=()=>{},onBeforeStart=()=>{}}){
  const $=id=>root.querySelector("#"+id);
  const check=$("savedAvatarCheck"),networkCheck=$("savedAvatarNetworkCheck"),networkStatus=$("savedAvatarNetworkStatus"),start=$("savedAvatarStart"),stopBtn=$("savedAvatarStop"),
    speak=$("savedAvatarSpeak"),notice=$("savedAvatarStatus"),consent=$("savedAvatarConsent"),
    usage=$("savedAvatarUsage"),voiceConsent=$("savedAvatarVoiceConsent"),
    media=$("savedAvatarVideo"),idle=$("avatarIdle");
  let state="idle",checkReadyUntil=0,instance=null,generation=0,audioAbort=null,checkBusy=false,networkBusy=false,checkUser=null;
  let scope=null;
  const report=message=>notice.textContent=message;
  const eligible=()=>{const s=getState();return !!s.signedIn&&!!s.user&&!!s.acknowledged&&!s.hidden&&!s.busy;};
  const active=()=>["starting","ready","speaking","stopping"].includes(state);
  function sync(){
    const s=getState();
    const ok=eligible();
    check.disabled=checkBusy||networkBusy||active()||!ok;
    networkCheck.disabled=networkBusy||checkBusy||active();
    start.disabled=active()||checkBusy||networkBusy||!ok||Date.now()>checkReadyUntil||checkUser!==s.user||!consent.checked||!usage.checked;
    stopBtn.disabled=!active()||state==="stopping";
    speak.disabled=state!=="ready"||!ok||!voiceConsent.checked||!s.reply||s.reply.length>1200||instance?.closed||instance?.tracks?.get("audio")?.readyState!=="live"||instance?.tracks?.get("video")?.readyState!=="live";
    if(active()&&state!=="stopping"&&scope&&(s.user!==scope.user||!s.signedIn||!s.acknowledged||s.hidden||!consent.checked||!usage.checked))void stop("Video ended because the account, consent, or page changed.");
  }
  async function authorized(){
    const s=getState();
    if(!s.signedIn||!s.acknowledged||s.hidden||!s.user)throw Error("Log in and acknowledge the AI notice.");
    const {data,error}=await client.auth.getSession();
    if(error||!data?.session||data.session.user?.id!==s.user)throw Error("The staging login is no longer valid.");
    return data.session;
  }
  async function invoke(body){
    const {data,error}=await client.functions.invoke("lifetwin-cloudflare-avatar-qa",{body});
    if(error){
      let message=error.message||"Video backend check failed.";
      try{const detail=await error.context?.clone().json();if(typeof detail?.error==="string")message=detail.error}catch{}
      throw Error(message);
    }
    if(!data||typeof data!=="object")throw Error("Unexpected video backend response.");
    return data;
  }
  async function checkSetup(){
    if(check.disabled)return;
    checkBusy=true;sync();report("Checking Daily and LemonSlice setup without starting a call...");
    try{
      const session=await authorized();
      const result=await invoke({action:"check"});
      if(result.ready!==true)throw Error("Video services did not confirm readiness.");
      if(session.user.id!==getState().user)throw Error("Account changed; check again.");
      checkReadyUntil=Date.now()+120000;checkUser=session.user.id;
      report("Video service check passed. No video session started. Review the notices before starting a short paid test.");
    }catch(e){checkReadyUntil=0;checkUser=null;report("Video service check: "+(e?.message||"Unable to verify."));}
    finally{checkBusy=false;sync();}
  }
  function resetMedia(){
    media.hidden=true;idle.hidden=false;
    media.pause();media.srcObject=null;
  }
  async function stop(message="Video stopped."){
    if(!active()||state==="stopping")return;
    generation++;
    const old=instance;instance=null;
    audioAbort?.abort();audioAbort=null;state="stopping";onVideoChange(true);sync();
    if(old)try{await old.stop(message)}catch{}
    resetMedia();
    state="idle";scope=null;
    voiceConsent.checked=false;consent.checked=false;usage.checked=false;
    onVideoChange(false);sync();report(message);
  }
  async function begin(){
    sync();if(start.disabled)return;
    const token=++generation,original=getState();
    scope={user:original.user};state="starting";onBeforeStart();onVideoChange(true);
    report("Loading video library before requesting any paid session...");sync();
    try{
      const sdk=await loadDaily();
      if(token!==generation||!eligible()||getState().user!==scope.user||!consent.checked||!usage.checked)return;
      await authorized();
      if(token!==generation)return;
      report("Creating one short private avatar session; provider credits may be used.");
      const credentials=await invoke({action:"start",disclosure_acknowledged:true,avatar_consent:true,usage_approved:true});
      if(token!==generation||getState().user!==scope.user||!consent.checked||!usage.checked||document.hidden){
        await terminateUnclaimed(credentials);return;
      }
      const videoSession=new AvatarVideoSession({Daily:sdk,media,onStatus:message=>{
        if(token!==generation)return;
        report(message);
        if(videoSession.closed&&state!=="stopping")void stop(message);
      },onFinished:()=>{if(token===generation&&state==="speaking"){state="ready";voiceConsent.checked=false;report("Avatar finished speaking. You may send another test reply or stop.");sync();}}});
      instance=videoSession;
      media.hidden=false;idle.hidden=true;
      await videoSession.start(credentials);
      if(token!==generation)return;
      state="ready";report("Video room connected. Wait for the avatar picture and sound, or press Stop.");sync();
    }catch(e){
      if(token===generation)await stop("Video test could not start: "+(e?.message||"Unknown error."));
    }finally{
      if(token===generation&&state==="starting")await stop("Video test did not complete.");
    }
  }
  async function speakReply(){
    sync();if(speak.disabled)return;
    const token=generation,reply=getState().reply,activeSession=instance;
    state="speaking";report("Generating a short Tatiana reply; ElevenLabs voice credits may be used.");sync();
    const controller=new AbortController();audioAbort=controller;
    try{
      await authorized();
      const {data,error}=await client.functions.invoke("lifetwin-voice-beta",{
        body:{text:reply,voice_mode:"standard",disclosure_acknowledged:true,voice_consent:true}
      });
      if(error)throw Error(error.message||"Tatiana voice service failed.");
      if(!(data instanceof Blob)||!data.type.startsWith("audio/"))throw Error("Unexpected voice audio response.");
      if(token!==generation||activeSession!==instance||!voiceConsent.checked)return;
      report("Sending Tatiana's reply to the avatar...");
      await activeSession.speak(data);
      if(token!==generation)return;
      report("Tatiana is speaking through the avatar.");
    }catch(e){if(token===generation){state="ready";report("Tatiana video reply failed: "+(e?.message||"Unknown error."));}}
    finally{if(audioAbort===controller)audioAbort=null;sync();}
  }
  async function checkPhoneNetwork(){
    if(networkCheck.disabled)return;
    networkBusy=true;sync();
    networkStatus.textContent="Checking the phone's WebSocket connection to Daily (no room or video)...";
    let probe=null;
    try{
      const sdk=await loadDaily();
      probe=sdk.createCallObject();
      if(typeof probe.testWebsocketConnectivity!=="function")throw Error("This Daily library does not support the browser connection check.");
      const result=await probe.testWebsocketConnectivity();
      const outcome=result?.result;
      if(outcome==="passed")networkStatus.textContent="Phone-to-Daily WebSocket check passed. This does not prove a video room can join; no paid video started.";
      else if(outcome==="warning")networkStatus.textContent="Phone-to-Daily check WARNING: some regions could not connect. No paid video started.";
      else if(outcome==="failed")networkStatus.textContent="Phone-to-Daily check FAILED: the phone could not establish WebSocket connections. No paid video started.";
      else networkStatus.textContent="Phone-to-Daily check "+(outcome==="aborted"?"was cancelled.":"was inconclusive.")+" No paid video started.";
    }catch(e){networkStatus.textContent="Phone-to-Daily check could not complete: "+(e?.message||"Unknown error.")+" No paid video started.";}
    finally{if(probe)try{await probe.destroy()}catch{}networkBusy=false;sync();}
  }
  networkCheck.addEventListener("click",checkPhoneNetwork);
  check.addEventListener("click",checkSetup);
  start.addEventListener("click",begin);
  stopBtn.addEventListener("click",()=>void stop());
  speak.addEventListener("click",speakReply);
  for(const el of [consent,usage,voiceConsent])el.addEventListener("change",sync);
  client.auth.onAuthStateChange((_event,session)=>{if(active()&&session?.user?.id!==scope?.user)void stop("Video stopped because login changed.");});
  document.addEventListener("visibilitychange",()=>{if(document.hidden)void stop("Video stopped because you left the page.");});
  window.addEventListener("pagehide",()=>{void stop("Video stopped on page exit.");});
  const interval=setInterval(sync,1000);
  window.addEventListener("pagehide",()=>clearInterval(interval),{once:true});
  sync();
  return {sync,active,stop};
}