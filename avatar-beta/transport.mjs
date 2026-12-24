// Experimental transport. Inject the Daily SDK and an authenticated session creator.
export function pcm16(mono) {
  const bytes = new Uint8Array(mono.length * 2), view = new DataView(bytes.buffer);
  for (let i=0;i<mono.length;i++) {
    const value = Number.isFinite(mono[i]) ? Math.max(-1,Math.min(1,mono[i])) : 0;
    view.setInt16(i*2, Math.round(value < 0 ? value*32768 : value*32767), true);
  }
  return bytes;
}

export function audioFrames(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length%2) throw new Error("Expected PCM16 audio.");
  const frames=[];
  for(let offset=0;offset<bytes.length;offset+=3200){
    const section=bytes.subarray(offset,offset+3200);
    frames.push({command:"audio",audio:btoa(String.fromCharCode(...section)),sampleRate:16000,encoding:"PCM16"});
  }
  frames.push({command:"audio_end"});
  return frames;
}

export async function decodeSpeech(blob) {
  if (!blob || blob.size > 8*1024*1024) throw new Error("Speech audio exceeds the beta limit.");
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) throw new Error("Audio conversion is unavailable on this browser.");
  const decoder = new Offline(1,1,16000);
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  if (!(decoded.duration > 0) || decoded.duration > 45) throw new Error("Please use a shorter reply.");
  const mono = new Offline(1, Math.ceil(decoded.duration*16000), 16000);
  const source=mono.createBufferSource();source.buffer=decoded;source.connect(mono.destination);source.start(0);
  const rendered=await mono.startRendering();
  return pcm16(rendered.getChannelData(0));
}

export class AvatarAudioSocket {
  constructor(socket, {onFinished=()=>{},onError=()=>{}}={}) {
    this.socket=socket;this.playing=false;this.closed=false;
    socket.addEventListener("message", ev=>{
      let message;try{message=JSON.parse(ev.data)}catch{return}
      if (!this.closed&&message.command==="playback_finished"&&this.playing) {this.playing=false;onFinished(message)}
    });
    socket.addEventListener("close",()=>{if(!this.closed){this.closed=true;this.playing=false;onError("Video connection closed.")}});
    socket.addEventListener("error",()=>{if(!this.closed){this.stop();onError("Video connection failed.")}});
  }
  send(bytes) {
    if(this.closed||this.socket.readyState!==1)throw new Error("Video is not connected.");
    if(this.playing)throw new Error("Wait for the current reply to finish.");
    if(bytes.length>45*16000*2)throw new Error("Please use a shorter reply.");
    const frames=audioFrames(bytes);
    this.playing=true;
    try{
      for(const frame of frames){
        if(this.socket.bufferedAmount>4*1024*1024)throw new Error("Connection is too slow.");
        this.socket.send(JSON.stringify(frame));
      }
    }catch(error){this.stop();throw error}
  }
  interrupt() {
    if(!this.closed&&this.playing&&this.socket.readyState===1){
      // Wait for playback_finished before accepting the next turn.
      this.socket.send(JSON.stringify({command:"interrupt"}));
    }
  }
  stop(){
    if(this.closed)return;
    this.closed=true;this.playing=false;
    try{if(this.socket.readyState===1)this.socket.send(JSON.stringify({command:"terminate"}))}
    finally{this.socket.close()}
  }
}

export class AvatarVideoSession {
  constructor({Daily,media,onStatus=()=>{},onFinished=()=>{},Socket=WebSocket}){
    this.Daily=Daily;this.media=media;this.onStatus=onStatus;this.onFinished=onFinished;this.Socket=Socket;
    this.closed=false;this.started=false;this.call=null;this.socket=null;this.transport=null;this.timer=null;
    this.tracks=new Map();this.remote=null;
  }
  async start(credentials){
    if(this.started||this.closed)throw new Error("Start a fresh video session.");
    this.started=true;
    const {room_url,viewer_token,websocket_address,expires_at}=credentials;
    const room=new URL(room_url), ws=new URL(websocket_address);
    if(room.protocol!=="https:"||!room.hostname.endsWith(".daily.co")||ws.protocol!=="wss:"||!viewer_token)throw new Error("Invalid video credentials.");
    const remaining=Number(expires_at)*1000-Date.now();
    if(!(remaining>0&&remaining<=180000))throw new Error("Video session expired.");
    this.timer=setTimeout(()=>this.stop("Video test ended."),remaining);
    try{
      // Connect the control channel first, so room or playback failures can explicitly terminate the vendor session.
      this.socket=new this.Socket(websocket_address);
      this.transport=new AvatarAudioSocket(this.socket,{onFinished:this.onFinished,onError:message=>this.stop(message)});
      await new Promise((resolve,reject)=>{
        const socket=this.socket;
        const timeout=setTimeout(()=>reject(new Error("Video connection timed out.")),12000);
        socket.addEventListener("open",()=>{clearTimeout(timeout);resolve()},{once:true});
        for(const event of ["error","close"])socket.addEventListener(event,()=>{clearTimeout(timeout);reject(new Error("Video connection failed."))},{once:true});
      });
      if(this.closed)throw new Error("Video session closed.");
      this.call=this.Daily.createCallObject({subscribeToTracksAutomatically:true});
      this.call.on("track-started",({participant,track,type})=>{
        if(this.closed||participant?.local||!participant||!["audio","video"].includes(type))return;
        if(this.remote&&this.remote!==participant.session_id)return;
        this.remote=participant.session_id;this.tracks.set(type,track);
        this.media.srcObject=new MediaStream([...this.tracks.values()]);
        this.media.play().catch(()=>this.onStatus("Tap the video play control to hear and see the avatar."));
      });
      this.call.on("track-stopped",({participant,type,track})=>{
        if(participant?.session_id!==this.remote||this.tracks.get(type)!==track)return;
        this.tracks.delete(type);this.media.srcObject=this.tracks.size?new MediaStream([...this.tracks.values()]):null;
      });
      this.call.on("participant-left",({participant})=>{if(participant?.session_id===this.remote)this.stop("Avatar left the video room.")});
      this.call.on("error",event=>{
        // Daily has safe error categories for connection, token, and room failures.
        // Never show URLs, tokens, or raw provider payloads.
        const kind=typeof event?.error?.type==="string"?event.error.type:"unknown";
        const stage=kind==="connection-error"&&typeof event?.error?.details?.on==="string"?event.error.details.on:"";
        const known=new Set(["connection-error","not-allowed","no-room","exp-room","exp-token","nbf-room","nbf-token","meeting-full","end-of-life","ejected"]);
        const category=known.has(kind)?kind:"unknown";
        void this.stop("Daily video connection failed ("+category+(stage?", "+stage:"")+").");
      });
      this.call.on("left-meeting",()=>this.stop("Video room ended."));
      await this.call.join({url:room_url,token:viewer_token,startAudioOff:true,startVideoOff:true});
      if(this.closed)throw new Error("Video session closed.");
      this.onStatus("Video room connected; wait for the avatar stream.");
    }catch(e){await this.stop("Video could not connect.");throw e}
  }
  async speak(blob){
    if(this.closed||!this.transport||this.tracks.get("video")?.readyState!=="live"||this.tracks.get("audio")?.readyState!=="live")throw new Error("Wait for the avatar audio and video.");
    const bytes=await decodeSpeech(blob);
    if(this.closed)throw new Error("Video session ended.");
    this.transport.send(bytes);
  }
  async stop(message="Video stopped."){
    if(this.closed)return;
    this.closed=true;clearTimeout(this.timer);this.onStatus(message);
    try{this.transport?.stop()}catch{}
    this.tracks.clear();this.media.pause();this.media.srcObject=null;
    if(this.call){try{await this.call.leave()}catch{}try{await this.call.destroy()}catch{}this.call=null}
  }
}
