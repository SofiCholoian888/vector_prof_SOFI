// This is an explicitly invoked public smoke script, not a Node unit test.
if (process.env.NODE_TEST_CONTEXT) {
  console.log("public-design-smoke.mjs: run explicitly in the public design workflow");
  process.exit(0);
}
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

// Public read-only baseline; no diagnostic submission, accounts, secrets or AI.
const origin = "https://vector-app.up.railway.app";
const dir = "test-results/public-design";
await mkdir(dir,{recursive:true});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
const viewports = [
  { width: 1920, height: 1080 }, { width: 1440, height: 900 },
  { width: 1366, height: 768 }, { width: 1280, height: 720 },
  { width: 1024, height: 768 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 360, height: 800 },
];
const results=[];
try {
  for(const viewport of viewports){
    const page=await browser.newPage({viewport});
    const errors=[];
    let status;
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(new URL(r.url()).origin===origin && r.status()>=500)errors.push("HTTP "+r.status()+" "+new URL(r.url()).pathname)});
    await page.route("**/*",route=>{
      const r=route.request(),u=new URL(r.url());
      return u.origin===origin && ["GET","HEAD"].includes(r.method())?route.continue():route.abort();
    });
    await page.addInitScript(()=>{
      window.__vectorMetrics={lcp:null,cls:0};
      try{new PerformanceObserver(list=>{const e=list.getEntries().at(-1);if(e)window.__vectorMetrics.lcp=e.startTime}).observe({type:"largest-contentful-paint",buffered:true})}catch{}
      try{new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.__vectorMetrics.cls+=e.value}).observe({type:"layout-shift",buffered:true})}catch{}
    });
    try {
      const response=await page.goto(origin,{waitUntil:"load",timeout:45000});
      status = response?.status();
      if (!response?.ok()) {
        await page.screenshot({path:dir+"/unavailable-"+viewport.width+".png",fullPage:true,animations:"disabled",timeout:10000});
        results.push({viewport,status,errors,ok:false});
        continue;
      }
      await page.locator("main > .hero h1").waitFor({state:"visible"});
      await page.waitForTimeout(1000);
      const measured=await page.evaluate(()=>({metrics:window.__vectorMetrics,scroll:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth,heading:document.querySelector("main h1")?.textContent,imageLoaded:[...document.querySelectorAll(".hero-image img")].some(i=>i.complete&&i.naturalWidth>0)}));
      await page.screenshot({path:dir+"/home-"+viewport.width+".png",fullPage:true,animations:"disabled",timeout:30000});
      results.push({viewport,status:response?.status(),...measured,errors,ok:response?.ok()&&measured.imageLoaded&&measured.scroll<=measured.viewport+1&&!errors.length});
    }catch(e){results.push({viewport,status,ok:false,error:String(e),errors})}finally{await page.close()}
  }
}finally{await browser.close()}
await writeFile(dir+"/report.json",JSON.stringify({origin,recordedAt:new Date().toISOString(),workflowSha:process.env.GITHUB_SHA??null,notes:"Public deployed baseline, not proof of workflow SHA. Lab LCP and cumulative shifts observed during this run; not field CWV or INP.",results},null,2));
const failed = results.filter(result => !result.ok);
if (failed.length) {
  console.error("Public design failures:", failed.map(result => ({
    viewport: result.viewport, status: result.status, error: result.error, pageErrors: result.errors,
  })));
  process.exitCode = 1;
}
