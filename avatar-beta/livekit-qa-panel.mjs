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
 notice=$("lkQaStatus"),video=$("savedAvatarVideo"),audio=$("lkQaAudio"),idle=$("avatarIdle"),viewport=$("avatarViewport");
 let active=null, generation=0, stopping=false, checking=false, checkedUser=null;
 const allowed=()=>location.origin===STAGING_ORIGIN;
 const eligible=()=>{const s=getState();return allowed()&&s.signedIn&&!!s.user&&s.acknowledged&&!s.hidden&&!s.busy&&consent.checked&&usage.checked&&voice.checked};
 const report=message=>{if(notice.textContent!==message)notice.textContent=message;};
 const mediaSummary=a=>[
   a.joined?"room connected":"room not connected",
   a.worker?"worker ready":"waiting for worker",
   a.videoTrack?"video track received":"waiting for video track",
   a.firstFrame?"first frame decoded":"waiting for first frame",
   a.audioTrack?"audio track received":"waiting for audio track",
   a.room?.canPlaybackAudio?"sound enabled":a.soundAuthorized?"sound unlock requested":"sound not confirmed",
   a.voiceStage==="sent"?"greeting sent":a.voiceStage==="sending"?"sending greeting":a.voiceStage==="requesting"?"generating greeting":"greeting not sent"
 ].join(" · ");
 function waiting(a){
  if(!valid(a)||!a.joined)return;
  const detail=mediaSummary(a)+(a.videoPlaybackBlocked&&!a.firstFrame?" · video playback blocked; tap the video play control":"")+(a.soundError?" · sound unlock failed; tap Enable sound or stop":"");
  if(a.voiceStage==="requesting")report("Generating the one fixed Tatiana greeting. "+detail);
  else if(a.voiceStage==="sending")report("Sending the fixed greeting to the verified worker. "+detail);
  else if(a.voiceStage==="sent")report((a.room.canPlaybackAudio?"Greeting sent. Watch and listen for lip-sync. ":"Greeting sent. Tap Enable sound to hear Tatiana. ")+detail);
  else if(a.worker&&a.videoTrack&&!a.room.canPlaybackAudio&&!a.soundAuthorized)report("Tap Enable sound to continue the one-time greeting. "+detail);
  else report("Waiting for private avatar media. "+detail);
 }
 function valid(a){return a===active&&a.generation===generation&&eligible()&&getState().user===a.user;}
 function sync(){
  const state=getState();
  if(!state.signedIn||state.user!==checkedUser)checkedUser=null;
  check.disabled=checking||stopping||!!active||!allowed()||!state.signedIn||!state.user||state.hidden||state.busy;
  start.disabled=checking||stopping||!!active||!eligible()||checkedUser!==state.user;
  stopButton.disabled=!active||stopping;sound.disabled=!active?.joined||stopping;
  if(active&&!valid(active)&&!stopping)void stop("Video test ended because consent, account, or page changed.");
  else if(active?.joined&&!stopping){
   markFrame(active,active.videoTrack);
   waiting(active);void sendGreeting(active);
  }
 }
 async function stop(message="Video test stopped."){
  if(stopping)return;stopping=true;
  generation++;const a=active;const detail=a?.joined?mediaSummary(a):"";active=null;
  if(a){a.voiceAbort?.abort();clearTimeout(a.timer);try{a.videoCleanup?.();a.videoTrack?.detach(video);a.audioTrack?.detach(audio)}catch{}
   try{await a.room?.disconnect()}catch{}}
  video.pause();audio.pause();video.srcObject=null;audio.srcObject=null;video.hidden=true;video.style.opacity="1";idle.hidden=false;
  idle.textContent="Avatar video is not connected yet.";
  consent.checked=false;usage.checked=false;voice.checked=false;
  stopping=false;onVideoChange(false);report(detail?message+" Last test: "+detail+".":message);sync();
 }
 async function sendGreeting(a){
  // The authorized worker may require speech before the provider sends its first
  // rendered frame or audio track. Neither is a prerequisite for sending speech.
  // Still require an actual subscribed video track from the exact avatar, the
  // nonce-bound worker ready packet, authenticated room, all consents and sound
  // permission (or a successful explicit user sound-unlock gesture).
  if(!valid(a)||a.sent||!a.joined||!a.worker||!a.videoTrack||(!a.room.canPlaybackAudio&&!a.soundAuthorized))return;
  a.voiceAbort=new AbortController();a.sent=true;a.voiceStage="requesting";a.bridgeFailureStage=null;waiting(a);
  try{
   const {data:s,error:sessionError}=await client.auth.getSession();
   if(sessionError||s?.session?.user?.id!==a.user||!valid(a))throw Error("Staging login no longer valid.");
   waiting(a);
   a.bridgeFailureStage="request";
   const response=await fetch("https://tpvufknvndmmueggwqqb.supabase.co/functions/v1/lifetwin-voice-beta",{
    method:"POST",headers:{Authorization:"Bearer "+s.session.access_token,apikey:"sb_publishable_P-EJPAhE1KCF-2bwMpagUA_ws3MFRuR","Content-Type":"application/json"},
    body:JSON.stringify({text:GREETING,voice_mode:"standard",disclosure_acknowledged:true,voice_consent:true}),
    signal:a.voiceAbort.signal
   });
   if(!response.ok||!response.headers.get("content-type")?.startsWith("audio/"))throw Error("Existing staging voice could not produce audio.");
   const data=await response.blob();
   if(!data.size||data.size>2*1024*1024)throw Error("Invalid audio size.");
   if(!valid(a))return;
   a.bridgeFailureStage="decode";
   const bytes=await decodeSpeech(data);
   if(!valid(a))return;
   a.bridgeFailureStage="publish";
   a.voiceStage="sending";waiting(a);
   for(const packet of speechPackets(bytes)){
    if(!valid(a))return;
    await a.room.localParticipant.publishData(packet,{reliable:true,topic:AUDIO_TOPIC,destinationIdentities:[a.worker]});
   }
   if(valid(a)){a.voiceStage="sent";waiting(a);}
  }catch{if(valid(a))await stop("Tatiana voice bridge failed at "+(a.bridgeFailureStage==="request"?"voice request":a.bridgeFailureStage==="decode"?"audio decoding":a.bridgeFailureStage==="publish"?"LiveKit packet delivery":"session verification")+"; video stopped. No automatic retry.");}
 }
 function markFrame(a,track){
  if(!track||!valid(a)||track!==a.videoTrack||video.readyState<2||!video.videoWidth||!video.videoHeight)return;
  if(!a.firstFrame){a.firstFrame=true;a.videoPlaybackBlocked=false;waiting(a);}
 }
 function attachVideo(a,track){
  a.videoCleanup?.();a.videoTrack?.detach(video);a.videoTrack=track;a.firstFrame=false;a.videoPlaybackBlocked=false;
  // Keep the short QA preview visible from subscription onward, including
  // while the user is reading the controls or waiting for a decoded frame.
  video.hidden=false;video.style.opacity="1";idle.hidden=true;
  video.muted=true;video.autoplay=true;video.playsInline=true;
  const check=()=>markFrame(a,track);
  for(const event of ["loadeddata","playing","resize","timeupdate"])video.addEventListener(event,check);
  let frameId;
  if(typeof video.requestVideoFrameCallback==="function")frameId=video.requestVideoFrameCallback(check);
  a.videoCleanup=()=>{
   for(const event of ["loadeddata","playing","resize","timeupdate"])video.removeEventListener(event,check);
   if(frameId!==undefined)video.cancelVideoFrameCallback?.(frameId);
  };
  track.attach(video);check();
  video.play().then(check).catch(()=>{if(valid(a)&&track===a.videoTrack){a.videoPlaybackBlocked=true;waiting(a);}});
  waiting(a);void sendGreeting(a);
 }
 async function begin(){
  sync();if(start.disabled)return;
  let credentials;
  const a={generation:++generation,user:getState().user,room:null,firstFrame:false,worker:null,sent:false,joined:false,videoTrack:null,audioTrack:null,soundAuthorized:false,voiceStage:"idle",videoCleanup:null,videoPlaybackBlocked:false,soundError:false};
  active=a;
  a.timer=setTimeout(()=>{if(active===a)void stop("Private test time limit reached.")},100000);
  onBeforeStart();onVideoChange(true);sync();report("Checking staging login and loading video library.");
  // Bring the test-specific viewport into view once, on the Start button gesture.
  try{viewport?.scrollIntoView?.({block:"center",behavior:"auto"});}catch{}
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
   // Do not let element visibility pause the only video stream during this bounded test.
   const room=a.room=new Room({adaptiveStream:false});sync();
   room.on(RoomEvent.TrackSubscribed,(track,_pub,participant)=>{
    if(!valid(a)||participant?.identity!==AVATAR)return;
    if(track.kind===Track.Kind.Video){
     try{attachVideo(a,track);}catch{if(valid(a))void stop("Avatar video attachment failed; no automatic retry.");}
    }else if(track.kind===Track.Kind.Audio){
     try{a.audioTrack?.detach(audio);a.audioTrack=track;track.attach(audio);}catch{if(valid(a))void stop("Avatar audio attachment failed; no automatic retry.");return;}
     audio.play().catch(()=>{if(valid(a))waiting(a);});
     waiting(a);void sendGreeting(a);
    }
   });
   room.on(RoomEvent.DataReceived,(payload,participant,_kind,topic,_encryptionType,senderIdentity)=>{
    // Some SDK callbacks supply an identity separately. Resolve it only to a
    // known remote participant, and still require the nonce-bound ready packet.
    const sender=participant??(senderIdentity?room.remoteParticipants?.get(senderIdentity):null);
    if(!valid(a)||topic!==READY_TOPIC||!sender?.identity||sender.identity===AVATAR||a.worker)return;
    if(new TextDecoder().decode(payload)!=="ready:"+credentials.qa_nonce)return;
    a.worker=sender.identity;waiting(a);void sendGreeting(a);
   });
   room.on(RoomEvent.AudioPlaybackStatusChanged,()=>{if(valid(a)){waiting(a);void sendGreeting(a)}});
   room.on(RoomEvent.TrackSubscriptionFailed,(_sid,participant)=>{
    if(valid(a)&&participant?.identity===AVATAR)void stop("Avatar track subscription failed; no automatic retry.");
   });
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
   a.joined=true;sync();waiting(a);
   try{await room.startAudio()}catch{}
   if(valid(a)){waiting(a);void sendGreeting(a);}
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
 sound.addEventListener("click",()=>{
  const a=active;if(!a?.room||!a.joined||!valid(a))return;
  // Invoke startAudio synchronously from the explicit tap. If playback is
  // blocked until the provider publishes audio, a successful unlock gesture
  // is sufficient to request the approved greeting once.
  a.soundError=false;
  void a.room.startAudio().then(()=>{
   if(valid(a)){a.soundAuthorized=true;waiting(a);void sendGreeting(a);}
  }).catch(()=>{if(valid(a)){a.soundError=true;waiting(a);}});
 });
 for(const e of [consent,usage,voice])e.addEventListener("change",sync);
 document.addEventListener("visibilitychange",()=>{if(document.hidden&&active)void stop("Video stopped because you left the page.")});
 window.addEventListener("pagehide",()=>{if(active)void stop("Video stopped on page exit.")});
 client.auth.onAuthStateChange((_event,session)=>{if(session?.user?.id!==checkedUser)checkedUser=null;if(active&&session?.user?.id!==active.user)void stop("Video stopped because login changed.");sync();});
 const timer=setInterval(sync,500);
 window.addEventListener("pagehide",()=>clearInterval(timer),{once:true});
 if(!allowed())report("This LiveKit test is only available on the approved staging host.");sync();
}
