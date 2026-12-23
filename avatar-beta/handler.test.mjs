import {test} from "node:test";
import assert from "node:assert/strict";
import {makeHandler} from "../supabase/functions/lifetwin-avatar-beta/handler.mjs";
const valid={disclosure_acknowledged:true,photo_consent:true,own_or_synthetic_photo:true,image_base64:btoa("\xff\xd8\xfffake")};
const envs={LIFETWIN_AVATAR_ENABLED:"true",SUPABASE_URL:"https://test.invalid",SUPABASE_ANON_KEY:"anon",SUPABASE_SERVICE_ROLE_KEY:"admin",LIFETWIN_AVATAR_TEST_UID:"tester",DAILY_API_KEY:"daily-secret",LEMONSLICE_API_KEY:"ls-secret"};
function setup({env={},user="tester",quota=201,failAvatar=false}={}){
  const calls=[];let token=0;
  const fetcher=async(url,options)=>{
    const body=options.body?JSON.parse(options.body):null;calls.push({url,options,body});
    const res=(data,status=200)=>new Response(JSON.stringify(data),{status});
    if(url.endsWith("/auth/v1/user"))return res({id:user,email_confirmed_at:"confirmed"});
    if(url.endsWith("/avatar_beta_reservations"))return res({},quota);
    if(url.endsWith("/rooms"))return res({url:"https://sample.daily.co/lifetwin-beta-id"});
    if(url.endsWith("/meeting-tokens"))return res({token:++token===1?"viewer-token":"publisher-token"});
    if(url.endsWith("/sessions"))return failAvatar?res({},500):res({session_id:"session",websocket_address:"wss://test.invalid/socket"});
    if(options.method==="DELETE")return res({});
    throw new Error("Unexpected request.");
  };
  return {calls,handler:makeHandler({env:n=>({...envs,...env})[n],fetcher,now:()=>1800000000000,uuid:()=>"id"})};
}
function req(body=valid){return new Request("https://test.invalid",{method:"POST",headers:{authorization:"Bearer test-token","content-type":"application/json"},body:JSON.stringify(body)})}
test("Disabled by default; no network requests",async()=>{
  const {handler,calls}=setup({env:{LIFETWIN_AVATAR_ENABLED:"false"}});
  assert.equal((await handler(req())).status,503);assert.equal(calls.length,0);
});
test("Only the verified allowlisted account can start a session",async()=>{
  const {handler,calls}=setup({user:"other"});assert.equal((await handler(req())).status,403);assert.equal(calls.length,1);
});
test("Explicit consent required before quota or vendor calls",async()=>{
  const {handler,calls}=setup();assert.equal((await handler(req({...valid,photo_consent:false}))).status,400);assert.equal(calls.length,1);
});
test("Quota reservation failure prevents all paid vendor calls",async()=>{
  const {handler,calls}=setup({quota:409});assert.equal((await handler(req())).status,429);assert.equal(calls.length,2);
});
test("Resp. exposes only viewer credentials; private expiring room, original image and no camera or mic permission",async()=>{
  const {handler,calls}=setup();const response=await handler(req());assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(Object.keys(data).sort(),["expires_at","room_url","viewer_token","websocket_address"]);
  assert.equal(data.viewer_token,"viewer-token");assert.equal(data.expires_at,1800000150);
  const room=calls[2].body;assert.equal(room.privacy,"private");assert.equal(room.properties.eject_at_room_exp,true);
  assert.equal(room.properties.max_participants,2);
  assert.equal(calls[3].body.properties.permissions.canSend,false);
  assert.equal(calls[5].body.edit_image,false);assert.equal(calls[5].body.agent_image_base64,valid.image_base64);
  assert.equal(calls[5].body.daily_properties.daily_token,"publisher-token");
  assert.equal(calls[5].body.idle_timeout,45);
  assert.ok(!JSON.stringify(data).includes("secret"));
});
test("Failed avatar start attempts private room cleanup without leaking upstream errors",async()=>{
  const {handler,calls}=setup({failAvatar:true});const response=await handler(req());
  assert.equal(response.status,502);assert.equal(calls.at(-1).options.method,"DELETE");
  assert.ok(!JSON.stringify(await response.json()).includes("secret"));
});
