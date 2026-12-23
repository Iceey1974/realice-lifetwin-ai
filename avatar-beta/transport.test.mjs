import {test} from "node:test";
import assert from "node:assert/strict";
import {pcm16,audioFrames,AvatarAudioSocket} from "./transport.mjs";
class FakeSocket extends EventTarget {
  readyState=1;bufferedAmount=0;sent=[];
  send(data){this.sent.push(JSON.parse(data))}
  close(){this.readyState=3;this.dispatchEvent(new Event("close"))}
  event(data){this.dispatchEvent(new MessageEvent("message",{data:JSON.stringify(data)}))}
}
test("PCM output is signed little endian and clips invalid samples",()=>{
  assert.deepEqual([...pcm16([-2,-1,0,1,2,NaN])],[0,128,0,128,0,0,255,127,255,127,0,0]);
});
test("Frames use PCM16 at 16 kHz, 100 ms chunks and end marker",()=>{
  const frames=audioFrames(new Uint8Array(6402));
  assert.deepEqual(frames.map(f=>f.command),["audio","audio","audio","audio_end"]);
  assert.deepEqual(frames.slice(0,-1).map(f=>atob(f.audio).length),[3200,3200,2]);
  assert.equal(frames[0].sampleRate,16000);assert.equal(frames[0].encoding,"PCM16");
  assert.throws(()=>audioFrames(new Uint8Array(1)));
});
test("Wait for actual playback completion; interrupt and terminate explicitly",()=>{
  const socket=new FakeSocket();let completed=0;
  const transport=new AvatarAudioSocket(socket,{onFinished:()=>completed++});
  transport.send(Uint8Array.of(1,2));assert.throws(()=>transport.send(Uint8Array.of(1,2)));
  transport.interrupt();assert.equal(socket.sent.at(-1).command,"interrupt");
  assert.throws(()=>transport.send(Uint8Array.of(1,2)));
  socket.event({command:"playback_finished",interrupted:true});assert.equal(completed,1);
  transport.send(Uint8Array.of(3,4));transport.stop();transport.stop();
  assert.equal(socket.sent.filter(x=>x.command==="terminate").length,1);
  assert.throws(()=>transport.send(Uint8Array.of(1,2)));
});
test("Backpressure closes the connection instead of queuing indefinitely",()=>{
  const socket=new FakeSocket();socket.bufferedAmount=5*1024*1024;
  const transport=new AvatarAudioSocket(socket);
  assert.throws(()=>transport.send(Uint8Array.of(1,2)),/too slow/);
  assert.equal(socket.sent.at(-1).command,"terminate");assert.equal(socket.readyState,3);
});
