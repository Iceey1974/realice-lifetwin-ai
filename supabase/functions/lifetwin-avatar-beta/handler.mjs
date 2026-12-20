// Private proof-of-concept only. No customer photos, public beta access, or persistent image storage.
const MAX_BODY=3_000_000, MAX_IMAGE_BYTES=2_000_000, ORIGIN="https://iceey1974.github.io";
const headers={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const json=(status,data)=>new Response(JSON.stringify(data),{status,headers:{...headers,"Content-Type":"application/json"}});
const error=(status,message)=>json(status,{error:message});
function key(env,name,legacy){try{return JSON.parse(env(name)||"{}").default||env(legacy)}catch{return env(legacy)}}

async function readPhoto(req){
  const reader=req.body?.getReader();if(!reader)throw new Error("Invalid photo request.");
  const decoder=new TextDecoder();let raw="",length=0;
  while(true){
    const {done,value}=await reader.read();if(done)break;
    length+=value.byteLength;
    if(length>MAX_BODY){await reader.cancel();throw new Error("Photo must be under 2 MB.")}
    raw+=decoder.decode(value,{stream:true});
  }
  const body=JSON.parse(raw+decoder.decode());
  if(body.disclosure_acknowledged!==true||body.photo_consent!==true||body.own_or_synthetic_photo!==true)throw new Error("All beta consent checks are required.");
  const photo=body.image_base64;
  if(typeof photo!=="string"||photo.length>Math.ceil(MAX_IMAGE_BYTES/3)*4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(photo))throw new Error("Use a JPEG or PNG under 2 MB.");
  const bytes=atob(photo);
  if(bytes.length>MAX_IMAGE_BYTES)throw new Error("Photo must be under 2 MB.");
  const jpeg=bytes.charCodeAt(0)===255&&bytes.charCodeAt(1)===216&&bytes.charCodeAt(2)===255;
  const png=bytes.startsWith("\x89PNG\r\n\x1a\n");
  if(!jpeg&&!png)throw new Error("Use a JPEG or PNG photo.");
  return photo;
}

export function makeHandler({env,fetcher=fetch,now=Date.now,uuid=()=>crypto.randomUUID()}){
  async function request(url,headers,body,method="POST"){
    const response=await fetcher(url,{method,headers:{...headers,"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error("Provider request failed.");
    return response.json();
  }
  return async req=>{
    if(req.headers.get("origin")&&req.headers.get("origin")!==ORIGIN)return error(403,"Origin not allowed.");
    if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
    if(req.method!=="POST")return error(405,"POST required.");
    if(env("LIFETWIN_AVATAR_ENABLED")!=="true")return error(503,"Private video beta is not enabled.");
    const auth=req.headers.get("authorization");
    if(!auth||!/^Bearer [^\s]+$/i.test(auth))return error(401,"Please log in.");
    const base=env("SUPABASE_URL"),anon=key(env,"SUPABASE_PUBLISHABLE_KEYS","SUPABASE_ANON_KEY");
    const admin=key(env,"SUPABASE_SECRET_KEYS","SUPABASE_SERVICE_ROLE_KEY");
    const allowed=env("LIFETWIN_AVATAR_TEST_UID"),daily=env("DAILY_API_KEY"),lemon=env("LEMONSLICE_API_KEY");
    if(!base||!anon||!admin||!allowed||!daily||!lemon)return error(503,"Private video beta setup is pending.");
    let roomName=null;
    const dailyHeaders={Authorization:"Bearer "+daily};
    try{
      const response=await fetcher(base+"/auth/v1/user",{headers:{authorization:auth,apikey:anon},signal:AbortSignal.timeout(8000)});
      if(!response.ok)return error(401,"Please log in again.");
      const user=await response.json();
      if(user.id!==allowed||!user.email_confirmed_at)return error(403,"This test is restricted to the approved account.");
      if(!req.headers.get("content-type")?.includes("application/json"))return error(415,"JSON required.");
      let photo;
      try{photo=await readPhoto(req)}catch{return error(400,"Select a valid JPEG or PNG under 2 MB and confirm the beta consent notices.")}
      const timestamp=now(), day=new Date(timestamp).toISOString().slice(0,10);
      const adminHeaders={apikey:admin,"Content-Type":"application/json",Prefer:"return=minimal"};
      if(!admin.startsWith("sb_secret_"))adminHeaders.Authorization="Bearer "+admin;
      // A database uniqueness constraint makes the one-attempt-per-UTC-day cap atomic across concurrent requests.
      const reservation=await fetcher(base+"/rest/v1/avatar_beta_reservations",{method:"POST",headers:adminHeaders,body:JSON.stringify({test_day:day,owner_id:user.id}),signal:AbortSignal.timeout(8000)});
      if(reservation.status===409)return error(429,"Today's private video test has already been reserved.");
      if(!reservation.ok)return error(503,"Unable to reserve video time.");
      const expires_at=Math.floor(timestamp/1000)+150;
      roomName="lifetwin-beta-"+uuid();
      const room=await request("https://api.daily.co/v1/rooms",dailyHeaders,{name:roomName,privacy:"private",properties:{exp:expires_at,eject_at_room_exp:true,max_participants:2,enforce_unique_user_ids:true,enable_screenshare:false,enable_chat:false,enable_knocking:false,start_audio_off:true,start_video_off:true}});
      const url=new URL(room.url);
      if(url.protocol!=="https:"||!url.hostname.endsWith(".daily.co")||url.pathname!=="/"+roomName)throw new Error("Invalid room response.");
      const common={room_name:roomName,exp:expires_at,eject_at_token_exp:true,is_owner:false,enable_screenshare:false,enable_recording_ui:false,auto_start_transcription:false};
      const viewer=await request("https://api.daily.co/v1/meeting-tokens",dailyHeaders,{properties:{...common,user_id:"viewer",start_audio_off:true,start_video_off:true,permissions:{canSend:false}}});
      const publisher=await request("https://api.daily.co/v1/meeting-tokens",dailyHeaders,{properties:{...common,user_id:"avatar",start_audio_off:false,start_video_off:false,permissions:{canSend:["audio","video"]}}});
      if(typeof viewer.token!=="string"||typeof publisher.token!=="string")throw new Error("Invalid room token.");
      if(expires_at-Math.floor(now()/1000)<30)throw new Error("Setup took too long.");
      const session=await request("https://lemonslice.com/api/liveai/sessions",{"X-API-Key":lemon},{transport_type:"websocket-daily",agent_image_base64:photo,edit_image:false,aspect_ratio:"2x3",audio_sample_rate:16000,idle_timeout:45,daily_properties:{daily_url:room.url,daily_token:publisher.token}});
      const ws=new URL(session.websocket_address);
      if(ws.protocol!=="wss:"||!session.session_id)throw new Error("Invalid avatar session.");
      return json(200,{room_url:room.url,viewer_token:viewer.token,websocket_address:session.websocket_address,expires_at});
    }catch{
      // Never return provider credentials, image bytes, or raw provider errors.
      if(roomName)try{await fetcher("https://api.daily.co/v1/rooms/"+encodeURIComponent(roomName),{method:"DELETE",headers:dailyHeaders,signal:AbortSignal.timeout(5000)})}catch{}
      return error(502,"Could not start the private video test. No automatic retry.");
    }
  };
}
