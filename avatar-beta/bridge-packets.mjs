export const GREETING = "Hey Reenie! This is your AI avatar video and voice test. Can you see me clearly?";
export const AUDIO_TOPIC="realice.qa.audio.v1",READY_TOPIC="realice.qa.ready.v1";
export const MAX_BYTES=15*16000*2;
function packet(kind,value,bytes=new Uint8Array()){
  const p=new Uint8Array(5+bytes.length);
  p[0]=kind;new DataView(p.buffer).setUint32(1,value,false);p.set(bytes,5);return p;
}
export function* speechPackets(bytes){
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2||bytes.length>MAX_BYTES)throw Error("Invalid or overlong test speech.");
  yield packet(0,bytes.length);
  let seq=0;
  for(let i=0;i<bytes.length;i+=6400)yield packet(1,seq++,bytes.subarray(i,i+6400));
  yield packet(2,seq);
}

// Same 16 kHz mono conversion strategy as the existing staging Daily test.
export function pcm16(mono){
 const bytes=new Uint8Array(mono.length*2),view=new DataView(bytes.buffer);
 for(let i=0;i<mono.length;i++){
  const v=Number.isFinite(mono[i])?Math.max(-1,Math.min(1,mono[i])):0;
  view.setInt16(i*2,Math.round(v<0?v*32768:v*32767),true);
 }
 return bytes;
}
export async function decodeSpeech(blob){
 if(!blob||blob.size>2*1024*1024)throw Error("Test speech response exceeds the limit.");
 const Offline=globalThis.OfflineAudioContext||globalThis.webkitOfflineAudioContext;
 if(!Offline)throw Error("This browser cannot convert test audio.");
 const decoder=new Offline(1,1,16000),decoded=await decoder.decodeAudioData(await blob.arrayBuffer());
 if(!(decoded.duration>0)||decoded.duration>15)throw Error("Test greeting must be under 15 seconds.");
 const mono=new Offline(1,Math.ceil(decoded.duration*16000),16000);
 const source=mono.createBufferSource();source.buffer=decoded;source.connect(mono.destination);source.start(0);
 const rendered=await mono.startRendering();return pcm16(rendered.getChannelData(0));
}
