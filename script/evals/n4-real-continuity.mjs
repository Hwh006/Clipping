// node script/evals/n4-real-continuity.mjs /path/to/published/ad-library-copy
// All frame inspection stays on this machine. The model process is a local fixed-response fixture.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { runClipSelection } from '../../rust/ad-script/clip-selection.mjs';
import { clipSelectionSkill } from '../../skills/registry.mjs';
const sourceHome=process.argv[2];
if (!sourceHome) throw Error('请提供含指定原片及已发布索引的素材库副本目录。');
const scratch=await mkdtemp(join(tmpdir(),'offline-frame-continuity-'));
const home=join(scratch,'library'),bin=join(scratch,'bin');
const out=fileURLToPath(new URL('../../docs/v3.1/evidence/',import.meta.url));
const toolkit=new URL('../../../OpenFilm-Ads/packages/openfilm/',import.meta.url);
const { chromium }=createRequire(new URL('package.json',toolkit))('playwright-core');
const hash='8e113e8455a310cd3ee04195b8a921fe200977e9c0e9be3a6c0abd5d4ebb1d3f';
const projectId='offline-continuity-eval';
let browser;
try {
  await mkdir(home);await mkdir(bin);
  const disk=new DatabaseSync(resolve(sourceHome,'ad.sqlite'),{readOnly:true});
  const asset=disk.prepare('SELECT * FROM ad_asset WHERE contentHash=? AND publishedRunId IS NOT NULL').get(hash);
  assert.equal(asset?.filename,'IMG_5647.MP4');
  await backup(disk,join(home,'ad.sqlite'));disk.close();
  await cp(join(sourceHome,'library.json'),join(home,'library.json'));
  for(const ref of [asset.mediaRef,join('assets/ad-library/frames',asset.assetId,asset.publishedRunId)]) {
    await cp(join(sourceHome,'media',ref),join(home,'media',ref),{recursive:true});
  }
  const db=new DatabaseSync(join(home,'ad.sqlite'));
  db.prepare('INSERT OR IGNORE INTO opencut_project_asset_exclusion SELECT ?,assetId FROM ad_asset WHERE assetId<>?').run(projectId,asset.assetId);
  const segments=db.prepare('SELECT ordinal,fromSec,toSec,usability FROM ad_clip_index WHERE runId=? ORDER BY ordinal').all(asset.publishedRunId);
  db.close();
  await writeFile(join(bin,'codex'),`#!/usr/bin/env node
const fs=require('node:fs'), prompt=fs.readFileSync(0,'utf8');
const ctx=JSON.parse(prompt.slice(prompt.lastIndexOf('\\n')+1)), c=ctx.candidates[0], images=ctx.images;
const paths=process.argv.flatMap((a,i,s)=>a==='--image'?[s[i+1]]:[]);
if(paths.length!==images.length||paths.some(p=>!fs.readFileSync(p).subarray(0,3).equals(Buffer.from([255,216,255]))))process.exit(2);
const preparation=ctx.shot.visual.includes('保留准备');
let step={assetId:c.assetId,action:'get_frames',times:preparation?[3.5,7.5,10,15]:[7.5,8,10,15],supplement:false,fromSec:null,toSec:null,evidenceIds:[],reason:'实际帧先粗查准备、定位、切开与翻开结果。'};
if(!preparation&&images.length===4) Object.assign(step,{supplement:true,times:[7.8],reason:'7.5 到 8 秒间隔超过 0.3 秒，补查两者之间。'});
else if(images.length) {
  const ids=preparation?[0,1,2,3]:[1,2,3];
  Object.assign(step,{action:'select',times:[],fromSec:images[ids[0]].frameAtSec,toSec:15.5,evidenceIds:ids,
    reason:preparation?'用户要求保留准备，从刀尖靠近开始，保留至鸡身翻开。':'采用可确认切口的 8.005 秒，之前属定位和试探，实际起点可能略早；15.01 秒鸡身翻开。'});
}
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify(step));
`,{mode:0o700});
  await writeFile(home+'.ai-settings.json','{"provider":"codex"}');
  process.env.OPENCUT_AD_HOME=home;process.env.PATH=bin+delimiter+process.env.PATH;
  globalThis.fetch=()=>{throw Error('本机原片验收禁止外部请求')};
  const { handle }=await import('../ad-library/local-library.mjs');
  async function cmd(name,body) {
    const r=await handle(new Request('http://localhost/api/ad-library/command/'+name+'?projectId='+projectId,{method:'POST',headers:{host:'localhost','content-type':'application/json'},body:JSON.stringify(body)}),['command',name]);
    const json=await r.json();assert.equal(r.status,200,json.error);return json;
  }
  const results=[];
  for(const visual of ['只展示实际下剪至鸡身翻开。','保留准备动作，从剪刀靠近至鸡身翻开。']) {
    const body={taskId:'offline',shotId:randomUUID(),targetSkuId:asset.boundSkuId,queryId:randomUUID(),criteriaRevision:1,
      selection:{subtitle:'剪开整鸡。',visual,durationSec:2,tagRequirements:[],subject:'剪刀'}};
    const reply=await cmd('select_shot',body), range=reply.chosenRange;
    assert.equal(reply.status,'selected',reply.reason);assert.equal(reply.selected.length,1);assert.equal(range.sourceOut,15.5);
    const cited=reply.frames.filter(f=>reply.evidenceIds.includes(f.id)).map(f=>f.frameAtSec);
    assert.ok(cited.includes(15.01));assert.ok(cited.every(t=>t>=range.sourceIn&&t<range.sourceOut));
    const spans=segments.filter(s=>s.fromSec<range.sourceOut&&s.toSec>range.sourceIn);
    assert.ok(spans.length>=3);assert.ok(spans.every(s=>reply.frames.some(f=>f.frameAtSec>=s.fromSec&&f.frameAtSec<s.toSec)));
    results.push({body,range,segments:spans,cited,trace:reply.trace,reason:reply.reason,ruleHash:reply.ruleHash});
  }
  assert.equal(results[0].range.sourceIn,8.005);assert.equal(results[1].range.sourceIn,3.501667);
  assert.ok(results[0].trace.some(t=>t.supplement&&t.reads[0].requestedAtSec===7.8));
  const inventory=await cmd('clip_search',{targetSkuId:asset.boundSkuId});
  const sparse=await runClipSelection({shot:{skuId:asset.boundSkuId,subtitle:'剪开整鸡。',visual:'由实际起效剪至鸡身翻开。',tags:[],duration:2},
    candidates:inventory.candidates,productFacts:inventory.productFacts,skill:clipSelectionSkill(),signal:AbortSignal.timeout(30000),
    decide:async({context,frames})=>{
      const base={assetId:asset.assetId,action:'get_frames',times:[7.3,7.81,10,15],supplement:false,reason:'粗查起效及结果'};
      if(!frames.length)return base;
      if(!context.trace.some(t=>t.supplement))return {...base,times:[7.9],supplement:true,reason:'起效前后相隔 0.5 秒，再读中间。'};
      return {...base,action:'select',times:[],fromSec:8.005,toSec:15.5,evidenceIds:[1,2,3],reason:'7.505 秒定位，8.005 秒已有切口。请求 7.9 秒仍得 8.005 秒。受采样精度限制，实际起效可能略早于 8.005 秒。'};
    },
    getFrames:async({times})=>{
      // This case simulates an installed backend limited to its sparse published samples.
      const r=await cmd('get_frames',{assetId:asset.assetId,publishedRunId:asset.publishedRunId,times,skuId:asset.boundSkuId});
      return Promise.all(r.frames.map(async f=>({...f,bytes:await readFile(join(home,'media',new URL(f.frameRef,'http://localhost').searchParams.get('ref')))})));
    }});
  assert.equal(sparse.status,'selected',JSON.stringify({reason:sparse.reason,trace:sparse.trace}));assert.equal(sparse.frames.length,4);
  assert.equal(sparse.trace.filter(t=>t.supplement)[0].reads[0].frameAtSec,8.005);
  const recording=join(out,'n4-chicken-playback.webm');
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();await page.route('**/*',r=>r.abort());
  const original=await readFile(join(home,'media',asset.mediaRef));
  const video=await page.evaluate(async({data,range})=>{
    const v=document.createElement('video');v.muted=true;v.playsInline=true;
    v.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'video/mp4'}));
    document.body.append(v);await new Promise((ok,no)=>{v.onloadedmetadata=ok;v.onerror=no});
    await new Promise(ok=>{v.addEventListener('seeked',ok,{once:true});v.currentTime=range.sourceIn});
    const canvas=document.createElement('canvas');canvas.height=400;canvas.width=Math.round(400*v.videoWidth/v.videoHeight);document.body.append(canvas);
    const g=canvas.getContext('2d'), stream=canvas.captureStream(24), rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp9',videoBitsPerSecond:650000});
    const chunks=[],points=[];rec.ondataavailable=e=>chunks.push(e.data);
    const done=new Promise(res=>{rec.onstop=res});
    function draw(now,m){if(m.mediaTime>=range.sourceOut){v.pause();rec.stop();return}
      g.drawImage(v,0,0,canvas.width,canvas.height);g.fillStyle='rgba(0,0,0,.70)';g.fillRect(0,canvas.height-29,canvas.width,29);
      g.fillStyle='white';g.font='15px monospace';g.fillText('IMG_5647.MP4 '+m.mediaTime.toFixed(3)+' s',6,canvas.height-9);
      points.push(m.mediaTime);v.requestVideoFrameCallback(draw)}
    g.drawImage(v,0,0,canvas.width,canvas.height);rec.start();v.requestVideoFrameCallback(draw);await v.play();await done;
    const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());let b64='';for(let i=0;i<bytes.length;i+=8192)b64+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return {data:btoa(b64),frameCount:points.length,first:points[0],last:points.at(-1),resultFrame:points.find(t=>Math.abs(t-15.01)<.002)};
  },{data:original.toString('base64'),range:results[0].range});
  assert.ok(video.frameCount>80);assert.ok(video.resultFrame);
  const media=Buffer.from(video.data,'base64');await writeFile(recording,media);
  const {data,...playback}=video;
  await writeFile(join(out,'n4-real-continuity.json'),JSON.stringify({source:asset.filename,sha256:hash,model:'本地固定回包，无网络，图像读取真实源文件',results,
    sparseSampleLimit:{fromSec:sparse.fromSec,toSec:sparse.toSec,reason:sparse.reason,trace:sparse.trace},playback,
    recordingSha256:createHash('sha256').update(media).digest('hex')},null,2)+'\n');
  console.log(JSON.stringify({ranges:results.map(r=>[r.range.sourceIn,r.range.sourceOut]),playback}));
} finally {await browser?.close();await rm(scratch,{recursive:true,force:true})}
