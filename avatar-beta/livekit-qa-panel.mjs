import {GREETING, speechPackets, AUDIO_TOPIC, READY_TOPIC, decodeSpeech} from "./bridge-packets.mjs";

const AVATAR="lemonslice-avatar-agent";
const SDK="./vendor/livekit-client-2.26.2.umd.min.js";
const STAGING_ORIGIN="https://realicestaging26.pages.dev";
const QA_SERVER="wss://realice-avatar-qa-sk6qz2rr.livekit.cloud";
let loading;
function loadSDK(){
 if(globalThis.LivekitClient?.Room)return Promise.resolve(globalThis.LivekitClient);
 if(loading)return loading;
 loading=new Promise((resolve,reject)=>{
  const script=document.createElement("script");script.src=SDK;script.referrerPolicy="no-referrer";
  const timeout=setTimeout(()=>{script.remove();reject(Error("Video library timed out."))},15000);
  script.onload=()=>{clearTimeout(timeout);globalThis.LivekitClient?.Room?resolve(globalThis.LivekitClient):reject(Error("Video library unavailable."))};
  script.onerror=()=>{clearTimeout(timeout);reject(Error("Video library unavailable."))};
  document.head.append(script);
 }).catch(e=>{loading=null;throw e});
 return loading;
}
export function parsePrivateBundle(text){
 let b;try{b=JSON.parse(text)}catch{throw Error("Invalid private test bundle.")}
 if(!b||typeof b.server_url!=="string"||typeof b.participant_token!=="string"||
    typeof b.qa_nonce!=="string"||!/^[0-9a-f]{32}$/.test(b.qa_nonce)||
    b.participant_token.length>10000||!/^[-_\w]+\.[-_\w]+\.[-_\w]+$/.test(b.participant_token))throw Error("Invalid private test bundle.");
 let u;try{u=new URL(b.server_url)}catch{throw Error("Invalid private test server.")}
 if(u.protocol!=="wss:"||u.origin!==QA_SERVER||u.username||u.password||u.search||u.hash||u.pathname!=="/")throw Error("Invalid private test server.");
 return b;
}
export function mountLiveKitQA({client,root,getState,onBeforeStart=()=>{},onVideoChange=()=>{}}){
 const $=id=>root.querySelector("#"+id);
 const check=$("lkQaCheck"),start=$("lkQaStart"),stopButton=$("lkQaStop"),
 sound=$("lkQaSound"),consent=$("lkQaConsent"),usage=$("lkQaUsage"),voice=$("lkQaVoice"),
 notice=$("lkQaStatus"),video=$("savedAvatarVideo"),audio=$("lkQaAudio"),idle=$("avatarIdle");
 let active=null, generation=0, stopping=false, checking=false, checkedUser=null;
 const allowed=()=>location.origin===STAGING_ORIGIN;
 const eligible=()=>{const s=getState();return allowed()&&s.signedIn&&!!s.user&&s.acknowledged&&!s.hidden&&!s.busy&&consent.checked&&usage.checked&&voice.checked};
 const report=message=>notice.textContent=message;
 function valid(a){return a===active&&a.generation===generation&&eligible()&&getState().user===a.user;}
 function sync(){
  const state=getState();
  if(!state.signedIn||state.user!==checkedUser)checkedUser=null;
  check.disabled=checking||stopping||!!active||!allowed()||!state.signedIn||!state.user||state.hidden||state.busy;
  start.disabled=checking||stopping||!!active||!eligible()||checkedUser!==state.user;
  stopButton.disabled=!active||stopping;sound.disabled=!active?.room;
  if(active&&!valid(active)&&!stopping)void stop("Video test ended because consent, account, or page changed.");
 }
 async function stop(message="Video test stopped."){
  if(stopping)return;stopping=true;
  generation++;const a=active;active=null;
  if(a){clearTimeout(a.timer);try{a.videoTrack?.detach(video);a.audioTrack?.detach(audio)}catch{}
   try{await a.room?.disconnect()}catch{}}
  video.pause();audio.pause();video.srcObject=null;audio.srcObject=null;video.hidden=true;video.style.opacity="1";idle.hidden=false;
  idle.textContent="Avatar video is not connected yet.";
  consent.checked=false;usage.checked=false;voice.checked=false;
  stopping=false;onVideoChange(false);report(message);sync();
 }
 async function sendGreeting(a){
  if(!valid(a)||a.sent||!a.joined||!a.firstFrame||!a.worker||!a.audioTrack||!a.room.canPlaybackAudio)return;
  a.sent=true;
  try{
   const {data:s,error:sessionError}=await client.auth.getSession();
   if(sessionError||s?.session?.user?.id!==a.user||!valid(a))throw Error("Staging login no longer valid.");
   report("Generating one fixed test greeting using the existing Tatiana voice.");
   const {data,error}=await client.functions.invoke("lifetwin-voice-beta",{
    headers:{Authorization:"Bearer "+s.session.access_token},
    body:{text:GREETING,voice_mode:"standard",disclosure_acknowledged:true,voice_consent:true}
   });
   if(error||!(data instanceof Blob)||!data.type.startsWith("audio/"))throw Error("Existing staging voice could not produce audio.");
   if(!valid(a))return;
   const bytes=await decodeSpeech(data);
   if(!valid(a))return;
   for(const packet of speechPackets(bytes)){
    if(!valid(a))return;
    await a.room.localParticipant.publishData(packet,{reliable:true,topic:AUDIO_TOPIC,destinationIdentities:[a.worker]});
   }
   if(valid(a))report("Test greeting sent to the avatar; watch and listen for lip-sync.");
  }catch{if(valid(a))await stop("Tatiana voice bridge failed; video stopped. No automatic retry.");}
 }
 function markFrame(a,track){
  if(!valid(a)||track!==a.videoTrack||video.readyState<2||!video.videoWidth)return;
  a.firstFrame=true;video.hidden=false;video.style.opacity="1";idle.hidden=true;void sendGreeting(a);
 }
 async function begin(){
  sync();if(start.disabled)return;
  let credentials;
  const a={generation:++generation,user:getState().user,room:null,firstFrame:false,worker:null,sent:false,joined:false,videoTrack:null,audioTrack:null};
  active=a;
  a.timer=setTimeout(()=>{if(active===a)void stop("Private test time limit reached.")},100000);
  onBeforeStart();onVideoChange(true);sync();report("Checking staging login and loading video library.");
  try{
   if(!valid(a))return;
   const {data,error}=await client.auth.getSession();
   if(error||data?.session?.user?.id!==a.user||!valid(a))throw Error("Staging login required.");
   const {Room,RoomEvent,Track}=await loadSDK();if(!valid(a))return;
   // Obtain only a 90-second room-specific pass, using the existing authenticated staging account.
   const minted=await client.functions.invoke("realice-tatiana-qa-token",{
     headers:{Authorization:"Bearer "+data.session.access_token},
     body:{action:"issue",disclosure_acknowledged:true,avatar_consent:true,
       voice_consent:true,usage_approved:true}
   });
   if(minted.error||!valid(a))throw Error("Private QA permit was unavailable.");
   credentials=parsePrivateBundle(JSON.stringify(minted.data));
   if(!valid(a))return;
   const room=a.room=new Room({adaptiveStream:true});sync();
   room.on(RoomEvent.TrackSubscribed,(track,_pub,participant)=>{
    if(!valid(a)||participant.identity!==AVATAR)return;
    if(track.kind===Track.Kind.Video){
     a.videoTrack?.detach(video);a.videoTrack=track;a.firstFrame=false;
     video.hidden=false;video.style.opacity="0";video.muted=true;video.autoplay=true;track.attach(video);
     const check=()=>markFrame(a,track);
     if(typeof video.requestVideoFrameCallback==="function"){
       video.requestVideoFrameCallback(check);
       video.play().catch(()=>{if(valid(a))void stop("Video playback blocked; test stopped.");});
     }else{
       video.addEventListener("loadeddata",check,{once:true});
       video.play().then(check).catch(()=>{if(valid(a))void stop("Video playback blocked; test stopped.");});
     }
    }else if(track.kind===Track.Kind.Audio){
     a.audioTrack?.detach(audio);a.audioTrack=track;track.attach(audio);
     audio.play().catch(()=>report("Tap Enable sound, then wait for Tatiana."));
     void sendGreeting(a);
    }
   });
   room.on(RoomEvent.DataReceived,(payload,participant,_kind,topic)=>{
    if(!valid(a)||topic!==READY_TOPIC||!participant||participant.identity===AVATAR||a.worker)return;
    if(new TextDecoder().decode(payload)!=="ready:"+credentials.qa_nonce)return;
    a.worker=participant.identity;void sendGreeting(a);
   });
   room.on(RoomEvent.AudioPlaybackStatusChanged,()=>{if(valid(a))void sendGreeting(a)});
   room.on(RoomEvent.TrackUnsubscribed,(track,_publication,participant)=>{
    if(valid(a)&&participant.identity===AVATAR&&(track===a.audioTrack||track===a.videoTrack))void stop("Avatar media disconnected.");
   });
   room.on(RoomEvent.ParticipantDisconnected,participant=>{
    if(valid(a)&&(participant.identity===AVATAR||participant.identity===a.worker))void stop("Private test ended.");
   });
   room.on(RoomEvent.Disconnected,()=>{if(valid(a))void stop("Private test room disconnected.")});
   room.on(RoomEvent.Reconnecting,()=>{if(valid(a))void stop("Connection interrupted. Video stopped without retry.")});
   report("Connecting to the private LiveKit room. Waiting for Tatiana's first frame.");
   await room.connect(credentials.server_url,credentials.participant_token);
   // Never send the token to Supabase or store it. Clear the local reference.
   credentials.participant_token="";
   if(!valid(a)){await room.disconnect();return}
   if(!/^realice-bridge-qa-[0-9a-f]{32}$/.test(room.name))throw Error("Wrong test room.");
   a.joined=true;
   try{await room.startAudio()}catch{}
   if(valid(a))void sendGreeting(a);
  }catch{if(active===a)await stop("Private LiveKit connection failed. No automatic retry.")}
  finally{if(credentials)credentials.participant_token=""}
 }
 check.addEventListener("click",async()=>{
  sync();if(check.disabled)return;
  checking=true;checkedUser=null;sync();report("Checking the secure staging connection. No video or credits.");
  const user=getState().user;
  try{
   const {data,error}=await client.auth.getSession();
   if(error||data?.session?.user?.id!==user||getState().user!==user)throw Error("Staging login required");
   const verified=await client.functions.invoke("realice-tatiana-qa-token",{
      headers:{Authorization:"Bearer "+data.session.access_token},body:{action:"check"}
   });
   if(verified.error||verified.data?.connected!==true||verified.data?.video_started!==false||getState().user!==user)
     throw Error("Read-only check rejected");
   checkedUser=user;report("Secure staging connection verified. Video has not started.");
  }catch{report("Staging connection check failed. No video or credits used.");}
  finally{checking=false;sync();}
 });
 start.addEventListener("click",()=>void begin());
 stopButton.addEventListener("click",()=>void stop());
 sound.addEventListener("click",()=>{const a=active;if(a?.room&&valid(a))void a.room.startAudio().then(()=>sendGreeting(a)).catch(()=>report("Unable to enable sound."))});
 for(const e of [consent,usage,voice])e.addEventListener("change",sync);
 document.addEventListener("visibilitychange",()=>{if(document.hidden&&active)void stop("Video stopped because you left the page.")});
 window.addEventListener("pagehide",()=>{if(active)void stop("Video stopped on page exit.")});
 client.auth.onAuthStateChange((_event,session)=>{if(session?.user?.id!==checkedUser)checkedUser=null;if(active&&session?.user?.id!==active.user)void stop("Video stopped because login changed.");sync();});
 const timer=setInterval(sync,500);
 window.addEventListener("pagehide",()=>clearInterval(timer),{once:true});
 if(!allowed())report("This LiveKit test is only available on the approved staging host.");sync();
}
