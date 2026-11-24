import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifiedSelection } from '../ad-library/verified-selection.mjs';
import { validateContinuousRange } from '../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/selection-rules.mjs';

const origin = process.env.OPENCUT_AD_ORIGIN || 'http://127.0.0.1:3111';
if (new URL(origin).hostname !== '127.0.0.1') throw Error('请指定隔离的本地工作台。');
const toolkit = new URL('../../../OpenFilm-Ads/packages/openfilm/',import.meta.url);
const { chromium } = createRequire(new URL('package.json',toolkit))('playwright-core');
const ffmpeg = fileURLToPath(new URL('.dev/tools/bin/ffmpeg',toolkit));
const scratch = await mkdtemp(join(tmpdir(),'n4-browser-'));
const output = fileURLToPath(new URL('../../docs/v3.1/evidence/',import.meta.url));
const db = new DatabaseSync(':memory:');
const trace = { sample:'本机生成的 6 秒测试图；真实 Chrome 与 IndexedDB，SQLite 选段校验，模拟模型与素材 API', checks:[], errors:[] };
let browser;
let page;
try {
  const path=join(scratch,'test.mp4');
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=20','-t','6','-pix_fmt','yuv420p','-c:v','libx264',path]);
  const video=await readFile(path);
  const frame=execFileSync(ffmpeg,['-v','error','-ss','2','-i',path,'-frames:v','1','-c:v','mjpeg','-f','image2pipe','-']);
  const fingerprint=createHash('sha256').update(video).digest('hex');
  const sku={id:'sku',name:'测试规格'}, product={id:'product',name:'测试图',skus:[sku],status:'active'};
  const assetId='published-asset', original='v1', taskId='test-script', shotId='single', queryId='query';
  let publication=original;
  const sourceUrl='/api/ad-library/media?ref=generated', source={assetId,skuId:sku.id,sourceName:'test.mp4',sourceUrl,fingerprint,durationSec:6};
  const ranges=()=>[[0,1.5],[1.5,3.5],[4,6]].map(([fromSec,toSec],i)=>({
    segmentId:publication+'-'+i,assetId,publishRevision:publication,usability:'usable',fromSec,toSec,sourceFingerprint:fingerprint }));
  const clips=()=>ranges().map(r=>({id:r.segmentId, productId:product.id,skuId:sku.id,label:'测试图',tags:[],sourceName:source.sourceName,
    sourceAssetId:assetId,sourceUrl,sourceFingerprint:fingerprint,sourceDuration:6,previewUrl:'',publishRevision:publication,outputKind:'clip_index',
    sourceIn:r.fromSec,sourceOut:r.toSec}));
  const lib=verifiedSelection({db,skill:()=> 'fixture',validateContinuousRange,
    current:(_p,clip)=>clip.publishRevision===publication,
    browse: async()=>({candidates:[{assetId,sourceName:source.sourceName,durationSec:6,publishedRunId:publication,
      ranges:ranges().map(r=>({rangeId:r.segmentId,sourceIn:r.fromSec,sourceOut:r.toSec,description:'测试图案',tags:[]}))}],matches:ranges(),
      publishRevision:publication,unprocessedAssetIds:[],coverage:{searchedAssetIds:[assetId]}}),
    getFrames: async({times})=>times.map(t=>({requestedAtSec:t,frameAtSec:t,frameRef:'/api/ad-library/image?sec='+t,bytes:frame})),
    model:async({frames,context})=>frames.length
      ? context.shot.subtitle.includes('刻字') ? {action:'missing',reason:'未见背面的刻字。'}
        : {action:'select',assetId,reason:'已读取起点和结果',fromSec:1,toSec:3.3,evidenceIds:[0,1,2]}
      : {action:'get_frames',assetId,reason:'读取起点、过程、结果',times:[1,2,3],supplement:false}});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:940}});
  page=await context.newPage();
  page.setDefaultTimeout(16000);
  page.on('pageerror',e=>trace.errors.push(e.message));
  const rejects=[];
  const selections=[];
  let failFirst=true;
  let delayResult;
  await page.context().route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin && !['data:','blob:'].includes(url.protocol)) return route.abort();
    if(!url.pathname.startsWith('/api/ad-library/')) return route.continue();
    const name=url.pathname.split('/').at(-1), project=url.searchParams.get('projectId');
    const body=req.postDataJSON();
    if (name==='listAssets') return route.fulfill({json:{assets:[]}});
    if (name==='listProducts')return route.fulfill({json:[product]});
    if (name==='getMediaProfile')return route.fulfill({json:{}});
    if (name==='catalog') return route.fulfill({json:{products:[product],sources:[source],clips:clips()}});
    if (name==='get_frames') {
      if (body.publishedRunId!==publication) return route.fulfill({status:409,json:{error:'素材索引已更新，请重新查片。'}});
      return route.fulfill({json:{assetId,publishedRunId:publication,frames:body.times.map(t=>({requestedAtSec:t,frameAtSec:t,frameRef:'/api/ad-library/image?sec='+t}))}});
    }
    if (name==='image') return route.fulfill({contentType:'image/jpeg',body:frame});
    if (name==='media') {
      const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers().range??'');
      const start=range?Number(range[1]):0, end=range?.[2]?Math.min(Number(range[2]),video.length-1):video.length-1;
      const headers={'Accept-Ranges':'bytes','Content-Length':String(end-start+1)};
      if(range) headers['Content-Range']='bytes '+start+'-'+end+'/'+video.length;
      return route.fulfill({status:range?206:200,headers,contentType:'video/mp4',body:video.subarray(start,end+1)});
    }
    if (name==='clip_inspect') {
      try { return await route.fulfill({json:await lib.inspect(project,body,new AbortController().signal)}); }
      catch(e) { rejects.push(e.message); return route.fulfill({status:e.status||422,json:{error:e.message}}); }
    }
    if(name==='select_shot') {
      if(failFirst && body.selection.subtitle.includes('刻字')) {failFirst=false; selections.push({shotId:body.shotId,status:'error',reason:'隔离测试模拟读取超时'});
        return route.fulfill({status:503,json:{error:'隔离测试模拟读取超时'}});}
      const r=await lib.select(project,body,new AbortController().signal,{modelId:'fixture'});
      selections.push({shotId:r.shotId,queryId:r.queryId,status:r.status,reason:r.reason,frames:r.frames.map(f=>f.frameAtSec),range:r.chosenRange});
      if(delayResult && body.selection.subtitle===delayResult.subtitle) {
        const hold=delayResult;delayResult=undefined;hold.ready(r);await hold.resume;
      }
      return route.fulfill({json:r});
    }
    return route.fulfill({status:404,json:{error:'不支持的测试操作 '+name}});
  });
  await page.addInitScript(()=>{localStorage.setItem('hasSeenOnboarding','true');localStorage.setItem('opencut-storage-persist-dismissed','true')});
  await page.goto(origin+'/projects',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'创建第一个项目'}).click();
  await page.getByText('请开始对话',{exact:true}).waitFor();
  const projectId=new URL(page.url()).pathname.split('/').at(-1);
  const body={taskId,shotId,queryId,criteriaRevision:1,targetSkuId:sku.id,selection:{durationSec:1.5,subtitle:'测试图案',visual:'图案连续可辨',tagRequirements:[]}};
  const receipt=await lib.select(projectId,body,new AbortController().signal,{modelId:'fixture'});
  assert.equal(receipt.status,'selected');
  const [clip]=clips();
  const shot={id:shotId,productId:product.id,skuId:sku.id,conditionsProtocol:'v3.1',section:'展示',duration:1.5,transition:0,subject:'无',
    visual:'图案连续可辨',action:'',shotSize:'',camera:'',subtitle:'测试图案',voiceover:'测试图案',tags:[],keywords:[],catalogTags:true,gap:'',
    candidateIds:[clip.id],selectedIds:[clip.id],chosenRange:receipt.chosenRange,candidateRanges:receipt.selected,
    search:{protocol:'v3.1',criteriaRevision:1,queryId,status:'hit',selectionOutcome:'selected',
      frames:receipt.frames,modelId:'fixture',ruleHash:receipt.ruleHash,trace:receipt.trace,searchedAssetIds:[assetId],pendingAssetIds:[]},
    selection:{protocol:'v3.1',taskId,source:'skill',queryId,criteriaRevision:1,publishRevision:original,decidedAt:Date.now()}};
  const draft={id:taskId,projectId,revision:1,updatedAt:Date.now(),productId:product.id,productName:product.name,skuId:sku.id,skuName:sku.name,
    query:'测试图案',focus:'外观展示',focusSuggested:false,method:'模拟模型',engine:'local',clips:{[clip.id]:clip},failures:{},shots:[shot]};
  const record=(value)=>page.evaluate(({value,taskId})=>new Promise((ok,no)=>{
    const req=indexedDB.open('opencut-ad-storyboards');
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('tasks',value?'readwrite':'readonly'),store=tx.objectStore('tasks');
      const item=value?store.put(value):store.get(taskId);tx.oncomplete=()=>{db.close();ok(item.result)};tx.onerror=()=>no(tx.error)};
  }),{value,taskId});
  await record(draft);
  await page.evaluate(({projectId,taskId})=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('opencut-ad-conversations');
    open.onsuccess=()=>{const db=open.result, tx=db.transaction('chats','readwrite');
      tx.objectStore('chats').put({id:'script-review',projectId,projectIds:[projectId],selectedProjectId:projectId,
        bindings:{[projectId]:{projectId,draftId:taskId}},updated:Date.now(),title:'选段验收',
        messages:[{id:'review',projectId,runId:'script-review-run',intent:'script_generate',role:'assistant',state:'done',text:'请核对分镜。',taskId}]});
      tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)};
  }),{projectId,taskId});
  const href=origin+'/editor/'+projectId+'?storyboard='+taskId;
  const ensureBoard=async tab=>{
    const board=tab.getByRole('dialog',{name:'分镜脚本',exact:true});
    if(!await board.isVisible()) await tab.getByRole('button',{name:'查看分镜脚本',exact:true}).click();
    await board.waitFor();
  };
  const open=async()=>{await page.goto(href,{waitUntil:'networkidle'});await ensureBoard(page);await page.getByRole('button',{name:'查看片段'}).first().click()};
  const inspector=page.getByRole('dialog',{name:/已选片段/}), out=inspector.getByRole('slider',{name:'出点'}), player=inspector.locator('video');
  const change=value=>out.fill(String(value));
  const stored=async()=> (await record()).shots[0].chosenRange;
  await open();
  assert.equal(Number(await out.inputValue()),3.3);
  const readFrame=()=>player.evaluate(async v=>{
    const shown=new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('实际播放器未显示结果帧，当前时码 '+v.currentTime)),8000);
      const inspect=(_now,meta)=>{
        if(Math.abs(meta.mediaTime-3)>0.001) return v.requestVideoFrameCallback(inspect);
        clearTimeout(timeout);v.pause();resolve({mediaTime:meta.mediaTime,width:meta.width,height:meta.height});
      };
      v.requestVideoFrameCallback(inspect);
    });
    void v.play();return shown;
  });
  async function resultFrame(reopen=open) {
    try {return await readFrame()}
    catch(e) {
      if(!/Execution context was destroyed/.test(e.message)) throw e;
      await reopen();return readFrame();
    }
  }
  const endpoint=await resultFrame();
  assert.ok(endpoint.mediaTime>=2.95&&endpoint.mediaTime<=3.05);
  assert.ok(endpoint.width>0);
  assert.ok(await player.evaluate(v=>v.videoWidth>0));
  await change(3.1);
  await page.keyboard.press('Escape');
  assert.equal((await stored()).sourceOut,3.3);
  await page.getByRole('button',{name:'查看片段'}).first().click();
  await change(3.2);
  await inspector.getByRole('button',{name:'保存选段'}).click();await inspector.waitFor({state:'hidden'});
  assert.equal((await stored()).sourceOut,3.2);
  await open();assert.equal(Number(await out.inputValue()),3.2);
  const refreshedFrame=await resultFrame();
  assert.ok(refreshedFrame.mediaTime<3.2);
  await player.evaluate(v=>v.play());
  await page.waitForFunction(()=>{const v=document.querySelector('[role=dialog] video');return v?.paused&&Math.abs(v.currentTime-3.2)<0.02});
  trace.checks.push({scenario:'取消、跨段调节、刷新',initial:[1,3.3],saved:[1,3.2],decodedResultFrame:endpoint,refreshedFrame,
    refreshedStoppedAt:await player.evaluate(v=>v.currentTime)});
  await change(4.4);
  await inspector.getByRole('button',{name:'保存选段'}).click();
  await page.waitForTimeout(150);assert.ok(rejects.some(t=>/断档/.test(t)));assert.equal((await stored()).sourceOut,3.2);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'生成',exact:true}).click();
  const v1=page.getByRole('button',{name:'查看分镜脚本 V1'});
  await v1.waitFor({timeout:45000});
  const version=()=>page.evaluate(({projectId,taskId})=>new Promise((resolve,reject)=>{
    const open=indexedDB.open('opencut-ad-storyboards');
    open.onsuccess=()=>{const db=open.result;const read=db.transaction('storyboardWrites').objectStore('storyboardWrites').get(['version',projectId,taskId,1]);
      read.onsuccess=()=>{db.close();resolve(read.result)};read.onerror=()=>reject(read.error)};
  }),{projectId,taskId});
  const published=await version();
  assert.equal(published.task.shots[0].chosenRange.publishedRunId,'v1');
  publication='v2';await open();assert.equal(Number(await out.inputValue()),3.2);
  await player.evaluate(async v=>{await v.play();v.pause()});
  assert.ok(await player.evaluate(v=>v.videoWidth>0));
  await change(3.05);
  await inspector.getByRole('button',{name:'保存选段'}).click();
  await page.waitForTimeout(150);assert.ok(rejects.some(t=>/索引、绑定或项目可见范围已改变/.test(t)));
  assert.equal((await stored()).publishedRunId,'v1');assert.equal((await stored()).sourceOut,3.2);
  trace.checks.push({scenario:'拒绝跨断档；索引更新后原选段照常播放，过期手调被拒绝',rejects,retained:await stored()});
  await mkdir(output,{recursive:true});
  await page.screenshot({path:join(output,'n4-saved-range.png')});
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'分镜脚本',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
  await v1.click();
  const historical=page.getByRole('dialog',{name:'分镜脚本 V1'});
  await historical.getByRole('button',{name:'查看片段'}).click();
  assert.equal(Number(await out.inputValue()),3.2);
  const historicalFrame=await resultFrame();
  await page.keyboard.press('Escape');
  await historical.getByRole('button',{name:'以此版本编辑'}).click();
  await page.getByLabel('第 1 镜字幕').fill('请看中间的图案。');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await page.waitForFunction(()=>document.body.innerText.includes('未生成新版本'));
  const revised=await record(),archived=await version();
  assert.equal(revised.shots[0].chosenRange.publishedRunId,'v2');
  assert.deepEqual(archived,published);
  trace.checks.push({scenario:'先生成 V1、发布 v2 索引、旧卡回看、基于旧版改字幕后单镜新查',
    archive:{number:archived.version.number,revision:archived.version.revision,range:archived.task.shots[0].chosenRange,frames:archived.task.shots[0].search.frames.map(f=>f.frameAtSec)},
    historicalFrame, revised:{revision:revised.revision,subtitle:revised.shots[0].subtitle,range:revised.shots[0].chosenRange},queries:[...selections]});
  selections.length=0;
  console.log('历史 V1 原帧与 v2 编辑、查询已核对');
  const manuscript='检查背面的刻字。\n\n看中间的图案。';
  const input={adoptedCopy:{source:'user',text:manuscript,retain:['看中间的图案。']},catalog:{products:[product],clips:clips()},engine:'local',
    query:'按原稿制作。',skuId:sku.id,productId:product.id,projectId};
  const planned=JSON.parse(execFileSync('bun',['-e',
    "import {draftStoryboard} from './apps/web/src/lib/ad-script/index.ts'; console.log(JSON.stringify(await draftStoryboard(await Bun.stdin.json())))"],
    {input:JSON.stringify(input),cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8'}));
  await record({...draft,...planned,updatedAt:Date.now(),revision:revised.revision,versions:revised.versions,failures:{}});
  await page.goto(href,{waitUntil:'networkidle'});
  await ensureBoard(page);
  const table=page.getByRole('table',{name:'分镜脚本'}), rows=table.locator('tbody tr');
  await table.waitFor();
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(),['时间 / 节奏','字幕','产品规格','标签','片段']);
  assert.deepEqual(await table.locator('.ad-subtitle').allTextContents(),manuscript.split('\n').filter(Boolean));
  await rows.nth(0).getByRole('button',{name:'重新查片'}).click();
  await rows.nth(0).getByText(/查询失败.*隔离测试模拟读取超时/).waitFor();
  await rows.nth(0).getByRole('button',{name:'重试查询'}).click();
  await rows.nth(0).getByText(/缺少画面.*未见背面的刻字/).waitFor();
  await rows.nth(1).getByRole('button',{name:'重新查片'}).click();
  await rows.nth(1).getByRole('button',{name:'查看片段'}).waitFor();
  const savedDraft=await record();
  assert.equal(savedDraft.shots[1].chosenRange.sourceOut,3.3);
  assert.equal(savedDraft.shots[0].chosenRange,undefined);
  assert.deepEqual(selections.map(r=>r.status),['error','missing','selected']);
  trace.checks.push({scenario:'分行原稿、查片失败可重试、实拍证据缺失待补、另一镜继续',manuscript,
    subtitles:savedDraft.shots.map(s=>s.subtitle),selections:[...selections],headers:await table.getByRole('columnheader').allTextContents()});
  await writeFile(join(output,'n4-browser.json'),JSON.stringify(trace,null,2)+'\n');
  console.log('两镜独立状态已核对');
  await page.screenshot({path:join(output,'n4-script-table.png')});
  const other=await page.context().newPage();
  await other.goto(href,{waitUntil:'networkidle'});
  await ensureBoard(other);
  const otherBoard=other.getByRole('dialog',{name:/分镜脚本/});
  await otherBoard.getByRole('button',{name:'编辑',exact:true}).click();
  const oldReady=Promise.withResolvers(), sendLate=Promise.withResolvers();
  delayResult={subtitle:savedDraft.shots[0].subtitle,ready:oldReady.resolve,resume:sendLate.promise};
  await rows.first().getByRole('button',{name:'重新查片'}).click();
  const oldReply=await Promise.race([oldReady.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('旧结果未进入延迟回包点：'+JSON.stringify(selections))),10000))]);
  try {
    publication='v3';
    const beforeEdit=selections.length;
    await otherBoard.getByLabel('第 1 镜字幕').fill('只看图案。');
    await otherBoard.getByRole('button',{name:'保存',exact:true}).click();
    await otherBoard.getByText('分镜脚本 · 未生成新版本',{exact:true}).waitFor();
    const current=await record(), nextShot=current.shots[0];
    assert.equal(nextShot.subtitle,'只看图案。');
    assert.ok(nextShot.chosenRange);
    assert.equal(nextShot.chosenRange.publishedRunId,'v3');
    assert.equal(current.shots[1].chosenRange.publishedRunId,'v2');
    assert.ok(nextShot.search.criteriaRevision>oldReply.criteriaRevision);
    assert.deepEqual(current.shots[1],savedDraft.shots[1]);
    const reselected=selections.slice(beforeEdit);
    assert.deepEqual(reselected.map(r=>r.shotId),[nextShot.id]);
    sendLate.resolve();
    await page.getByText(/分镜已在另一处更新/).first().waitFor();
    assert.deepEqual(await record(),current);
    const history=db.prepare('SELECT queryId,criteriaRevision,input,receipt FROM opencut_verified_shot WHERE taskId=? AND shotId=? ORDER BY rowid')
      .all(taskId,nextShot.id).map(r=>({queryId:r.queryId,revision:r.criteriaRevision,subtitle:JSON.parse(r.input).subtitle,status:JSON.parse(r.receipt).status}));
    trace.checks.push({scenario:'两窗口同镜竞争，旧回复延迟送达后修订与另一镜均保持',prior:{queryId:oldReply.queryId,revision:oldReply.criteriaRevision,status:oldReply.status},
      current:{queryId:nextShot.search.queryId,revision:nextShot.search.criteriaRevision,subtitle:nextShot.subtitle,taskRevision:current.revision,
        range:nextShot.chosenRange},untouched:{shotId:current.shots[1].id,before:savedDraft.shots[1].chosenRange,after:current.shots[1].chosenRange},
      reselected,history});
  } finally {sendLate.resolve();await other.close()}
  assert.deepEqual(trace.errors,[]);
  await writeFile(join(output,'n4-browser.json'),JSON.stringify(trace,null,2)+'\n');
  console.log(JSON.stringify(trace));
} catch(err) {
  console.error({url:page?.url(),visible:(await page?.locator('body').innerText())?.slice(-1800),errors:trace.errors});throw err;
} finally {await browser?.close();db.close();await rm(scratch,{recursive:true,force:true})}
