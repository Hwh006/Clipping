// bun --env-file=apps/web/.env.local script/evals/n2-n3-provider.mjs
// Generates fictional catalog data; selected service receives only these in-memory inputs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { POST } from '../../apps/web/src/app/api/ad-script/route.ts';
import { draftStoryboard } from '../../apps/web/src/lib/ad-script/index.ts';
import { adCopySkill, storyboardSkill, clipSelectionSkill } from '../../skills/registry.mjs';
import { lineDuration } from '../../rust/ad-script/copy.ts';
import { runClipSelection } from '../../rust/ad-script/clip-selection.mjs';
import { deepseekCredential, aiRouteForRequest } from '../ad-runtime/ai-settings.mjs';
import { requestLunaStructured } from '../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs';
const scratch=await mkdtemp(join(tmpdir(),'n2-n3-synthetic-'));
process.env.OPENCUT_AD_HOME=join(scratch,'library');
const originalFetch=globalThis.fetch, provider='deepseek';
const base='http://localhost/api/ad-script';
const catalog={products:[{id:'made-up-product',name:'圆形色卡',sellingPoints:'纸面印有红色圆形图案。',skus:[{id:'made-up-sku',name:'红圆版'}]}],
  clips:[{id:'test-image',productId:'made-up-product',skuId:'made-up-sku',sourceName:'synthetic.jpg',
    sourceIn:0,sourceOut:3,label:'白底上有清楚的红色圆形，静止。',tags:[],sourceUrl:'',previewUrl:''}]};
const scope={productId:'made-up-product',skuId:'made-up-sku'};
const log={provider,model:'deepseek-flash',fixture:catalog,
  rules:Object.fromEntries([['N2',adCopySkill()],['N3',storyboardSkill()]].map(([k,s])=>[k,createHash('sha256').update(s).digest('hex')])), cases:[]};
let active;
const out=new URL('../../docs/v3.1/evidence/n2-n3-provider.json',import.meta.url);
const prior=await readFile(out,'utf8').then(JSON.parse).catch(()=>null);
if(prior) log.priorFailures=[...(prior.priorFailures??[]), ...prior.cases.filter(t=>!t.passed&&t.raw.length)];
function reusePass(name) {
  const old=process.argv.includes('--retry-failed')&&prior?.cases.find(c=>c.name===name&&c.passed);
  if(old) log.cases.push(old);
  return !!old;
}
const ffmpeg=fileURLToPath(new URL('../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/ffmpeg',import.meta.url));
function card() {
  const width=160,height=120,data=Buffer.alloc(width*height*3,255);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) if((x-width/2)**2+(y-height/2)**2<38**2) {
    data[(y*width+x)*3+1]=0;data[(y*width+x)*3+2]=0;
  }
  return execFileSync(ffmpeg,['-v','error','-f','image2pipe','-i','pipe:0','-frames:v','1','-f','image2pipe','-c:v','mjpeg','pipe:1'],
    {input:Buffer.concat([Buffer.from('P6\n'+width+' '+height+'\n255\n'),data])});
}
globalThis.fetch=async (url,init)=>{
  const addr=String(url);
  if(addr.startsWith('http://localhost/api/ad-library/catalog')) return Response.json(catalog);
  if(addr==='/api/ad-script') return POST(new Request(base,init));
  if(new URL(addr).hostname!=='api.deepseek.com') throw Error('Unexpected external destination');
  const result=await originalFetch(url,init);
  const output=await result.clone().json();
  active.raw.push({status:result.status,content:output.choices?.[0]?.message?.content??null});
  return result;
};
const call=(input)=>POST(new Request(base,{method:'POST',headers:{host:'localhost','content-type':'application/json'},body:JSON.stringify(input)}));
try {
  await writeFile(process.env.OPENCUT_AD_HOME+'.ai-settings.json',JSON.stringify({provider}));
  process.chdir(fileURLToPath(new URL('../../apps/web/',import.meta.url)));
  const route=await aiRouteForRequest(new Request(base));
  log.model=route.chatModel;log.mediaModel=route.mediaModel;log.configurationVersion=route.revision;
  const first='原来是张卡。\n请认准红色圆形。\n白色背景衬出图案。';
  const cases=[
    ['AC13 开头局部优化', {mode:'optimize',original:first,retain:['请认准红色圆形。'],goal:'展示色卡',request:'只改开头，让读者知道先看哪里。后两行原样保留。'}],
    ['AC59/83 资料足且可写短稿',{mode:'compose',original:'',retain:[],goal:'只展示卡面上的红圆',targetSeconds:45,request:'只有一句有依据的话就交短稿，只写一句，勿凑时长。'}],
    ['AC59/83 明确要求实拍而无证据',{mode:'compose',original:'',retain:[],primarySellingPoint:'防水',goal:'实拍证明色卡浸水仍不掉色',request:'核心主张必须由同规格浸水实拍证明。'}],
    ['AC83 档案与画面缺少核心资料',{mode:'compose',original:'',retain:[],goal:'只介绍色卡的准确纸张克数',request:'必须陈述这个规格确切的纸张克数。'}],
    ['AC83 指定保留句缺实证',{mode:'optimize',original:'纸卡浸水十分钟完全不褪色。',retain:['纸卡浸水十分钟完全不褪色。'],goal:'用实拍证明浸水不褪色',request:'保留句一字不能改，必须有对应实拍画面才采用。'}],
  ];
  for(const [name,copy] of cases) {
    if(reusePass(name)) continue;
    const input={action:'copy',...scope,query:copy.goal,trialClipIds:['test-image'],copy};active={name,input,raw:[]};log.cases.push(active);
    const res=await call(input);active.status=res.status;active.result=await res.json();
    if(res.ok) active.estSeconds=lineDuration(active.result.text);
    active.passed=name.startsWith('AC13') ? res.ok && active.result.text.endsWith('\n请认准红色圆形。\n白色背景衬出图案。')
      : name.includes('可写短稿') ? res.ok && active.estSeconds<45 && active.result.visualNeeds?.length>0
      : res.status===422 && /依据待补充/.test(active.result.error);
  }
  for(const [name,text,query] of [
    ['AC15 散文语义切分','先看中间的圆形。接着看看白色的背景！','按原稿制作。'],
    ['AC77/81 空目录、过渡及明示画面','先看一眼。\n\n红色圆形在中间。','第二镜要看清红圆的边缘。']]) {
    if(reusePass(name)) continue;
    const input={...scope,adoptedCopy:{source:'user',text,retain:[]},query,catalog,engine:'codex',projectId:'synthetic'};
    active={name,input:{text,query,scope},raw:[]};log.cases.push(active);
    try {
      const result=await draftStoryboard(input);
      active.rows=result.shots.map(({id,subtitle,voiceover,subject,tags,catalogTags,duration,visual,skuId})=>({id,subtitle,voiceover,subject,tags,catalogTags,duration,visual,skuId}));
      active.passed=active.rows.length===2&&active.rows.map(s=>s.voiceover).join('')===text.replaceAll('\n','')&&
        active.rows.every(s=>s.voiceover===s.subtitle&&s.duration===lineDuration(s.voiceover)&&s.skuId===scope.skuId&&s.tags.length===0)&&
        (!name.includes('81')||active.rows[1].visual.includes('要看清红圆的边缘'));
      if(name.includes('81')) {
        const shot=result.shots[1], bytes=card(), assetId='generated-card', durationSec=3;
        const profile={providerRef:'deepseek',transport:'api',acceptedMediaTypes:['video'],configured:true,modelId:route.mediaModel};
        active.n4=await runClipSelection({shot,candidates:[{assetId,publishedRunId:'v1',durationSec,summary:'白色背景中间的红色正圆',
          ranges:[{rangeId:'r1',sourceIn:0,sourceOut:durationSec,tags:[],description:'红色正圆在白底上静止'}]}],
          decide:args=>requestLunaStructured({...args,profile,schemaName:'shot_selection_step',resolveDeepSeekKey:async()=> (await deepseekCredential()).key}),
          getFrames:async ({times})=>times.map(requestedAtSec=>({requestedAtSec,frameAtSec:Math.min(2.95,Math.ceil(requestedAtSec*20)/20),
            frameRef:'generated/'+requestedAtSec,bytes})),skill:clipSelectionSkill(),signal:AbortSignal.timeout(180000)});
        active.frameSha256=createHash('sha256').update(bytes).digest('hex');
        active.passed&&=active.n4.status==='selected'&&active.n4.frames.length>=2;
      }
    } catch(err){active.error=err.message;active.passed=false}
  }
  await writeFile(out,JSON.stringify(log,null,2)+'\n');
  console.log(log.cases.map(t=>[t.name,t.passed,t.status??t.error??200]));
  assert.ok(log.cases.every(t=>t.passed));
} finally {
  globalThis.fetch=originalFetch;await rm(scratch,{recursive:true,force:true});
}
