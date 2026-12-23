// Local integration smoke test. Requires Playwright and Chromium; no external requests.
const {chromium}=require("playwright"), assert=require("node:assert/strict"), http=require("node:http"), fs=require("node:fs"),path=require("node:path");
const root=path.resolve(__dirname,"..");
const fakeSDK=`window.supabase={createClient(){const session={user:{id:"test-user"},access_token:"test-token"};
return {auth:{getSession:async()=>({data:{session},error:null}),onAuthStateChange(cb){setTimeout(()=>cb("INITIAL_SESSION",session),0)},signOut:async()=>({error:null})},
from(){return {select(){return this},eq(){return this},order:async()=>({data:[],error:null})}}}}}`;
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rN2kAAAAASUVORK5CYII=","base64");
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,"http://localhost");const file=path.join(root,url.pathname==="/"?"/index.html":url.pathname);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return}
 res.setHeader("content-type",file.endsWith(".mjs")?"text/javascript":file.endsWith(".html")?"text/html":"application/octet-stream");res.end(fs.readFileSync(file));
});
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try{
   browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",headless:true,args:["--no-sandbox"]});
   const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
   const page=await context.newPage();const errors=[];let videoRequests=0;page.on("pageerror",e=>errors.push(e.message));
   await page.route("**/*",async route=>{
     const url=route.request().url();
     if(url.startsWith(origin+"/"))return route.continue();
     if(url.includes("@supabase/supabase-js"))return route.fulfill({contentType:"text/javascript",body:fakeSDK});
     if(url.includes("@daily-co/daily-js"))return route.fulfill({contentType:"text/javascript",body:"window.DailyIframe={createCallObject(){throw Error('Unexpected call')}}"});
     if(url.endsWith("/functions/v1/lifetwin-avatar-beta")){
       if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:{"access-control-allow-origin":origin,"access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, apikey, content-type"}});
       videoRequests++;const body=route.request().postDataJSON();
       assert.equal(body.image_base64,png.toString("base64"));assert.equal(body.disclosure_acknowledged,true);
       assert.equal(body.photo_consent,true);assert.equal(body.own_or_synthetic_photo,true);
       return route.fulfill({status:503,contentType:"application/json",headers:{"access-control-allow-origin":origin},body:'{"error":"Disabled"}'});
     }
     return route.abort();
   });
   await page.goto(origin+"/");await page.waitForFunction(()=>document.getElementById("status").textContent.includes("logged in"));
   assert.equal(await page.locator("#avatarBetaPanel").isVisible(),false);
   await page.goto(origin+"/?avatarBeta=1");await page.locator("#avatarBetaPanel").waitFor({state:"visible"});
   await page.waitForFunction(()=>document.getElementById("status").textContent.includes("logged in"));
   assert.equal(await page.locator("#avatarStart").isDisabled(),true);
   await page.locator("#aiAcknowledgment").check();
   await page.locator("#avatarPhoto").setInputFiles({name:"synthetic-test.png",mimeType:"image/png",buffer:png});
   await page.locator("#avatarPreview").waitFor({state:"visible"});
   assert.equal(await page.locator("#avatarStart").isDisabled(),true);
   await page.locator("#avatarOwnPhoto").check();assert.equal(await page.locator("#avatarStart").isDisabled(),true);
   await page.locator("#avatarPhotoConsent").check();assert.equal(await page.locator("#avatarStart").isEnabled(),true);
   await page.locator("#avatarStart").click();await page.waitForFunction(()=>document.getElementById("avatarStatus").textContent.includes("not enabled"));
   assert.equal(videoRequests,1);assert.equal(await page.locator("#avatarVideo").isVisible(),false);
   assert.equal(await page.locator("#avatarSpeak").isDisabled(),true);
   await page.locator("#aiAcknowledgment").uncheck();assert.equal(await page.locator("#avatarStart").isDisabled(),true);
   assert.deepEqual(errors,[]);console.log("Mobile-width browser smoke: hidden by default, gated consent, original bytes, disabled backend error and no unexpected JS errors — passed.");
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve))}
})().catch(e=>{console.error(e);process.exitCode=1});
