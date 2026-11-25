// node script/evals/n4-codex-real.mjs chicken|hook-action|hook-display|count|static|part [--attempt=4] [--cases=case1,case2] [--model=gpt-5.6-sol]
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { openCatalog } from "../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs";
import { initializeHome } from "../ad-library/seed.mjs";
const group = process.argv[2],
	targets = {
		chicken: [0, "操作演示"],
		"hook-action": [1, "操作演示"],
		"hook-display": [2, "产品展示"],
		count: [3, "产品展示"],
		static: [2, "产品展示"],
		part: [null, "产品展示"],
	};
assert.ok(Object.hasOwn(targets, group));
const attempt =
	process.argv.find((a) => a.startsWith("--attempt="))?.slice(10) ?? "1";
assert.match(attempt, /^[1-9][0-9]*$/);
const runName = attempt === "1" ? group : group + "-attempt" + attempt;
const filterArg = process.argv.find((a) => a.startsWith("--cases="))?.slice(8);
const selectedCases = filterArg?.split(",");
const indexOnly = process.argv.includes("--index-only");
const model = process.argv.find((a) => a.startsWith("--model="))?.slice(8) ?? "gpt-5.6-luna";
assert.ok(["gpt-5.6-luna", "gpt-5.6-sol"].includes(model));
const out = process.env.N4_EVIDENCE_DIR || fileURLToPath(
	new URL("../../docs/v3.1/evidence/n4-codex/", import.meta.url),
);
const toolkit = fileURLToPath(
	new URL(
		"../../../OpenFilm-Ads/packages/openfilm/.dev/tools/bin/",
		import.meta.url,
	),
);
const scratch = await mkdtemp(join(tmpdir(), "codex-n4-" + group + "-")),
	home = join(scratch, "library");
const rawDir = join(out, "raw");
await mkdir(rawDir, { recursive: true });
const [sampleIndex, category] = targets[group];
const sample = sampleIndex === null ? {
	filename: "IMG_8372.MOV",
	sha256: "387b3d1787d72cdf9fc516fd13fa37946b0822db6f2380b114ba036377885f49",
	durationSec: 11.028345,
	uploadCategory: category,
} : JSON.parse(
	await readFile(new URL("./n1/samples.json", import.meta.url)),
)[sampleIndex].vars;
const { product, sku } = JSON.parse(
	await readFile(new URL("./n1/catalog.json", import.meta.url)),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const clock = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const skillVersion = async (name) => {
	const file = new URL("../../skills/" + name + "/SKILL.md", import.meta.url);
	return (await readFile(file, "utf8")).match(/^version: (\d+)$/m)[1];
};
const skillVersions = {
	N1: await skillVersion("video-preprocessing"),
	N4: await skillVersion("clip-selection"),
};
const trace = {
	group,
	attempt,
	skillVersions,
	category,
	provider: "Codex CLI",
	model,
	sample,
	sourcedProduct: product.productId,
	skuId: sku.skuId,
	startedAt: new Date().toISOString(),
	cases: [],
};
const save = () =>
	writeFile(
		join(out, runName + ".json"),
		JSON.stringify(trace, null, 2) + "\n",
	);
const bodies = {
	chicken: [
		[
			"whole",
			"一剪剪开整鸡。",
			"从剪刀实际起效剪开鸡身，到鸡身被连续剪开、分开的可见结果。",
		],
		[
			"centerline",
			"沿中线剪开整鸡。",
			"必须看清沿鸡身中线剪开，且能辨认两侧打开；仅看到附近下剪不够。",
		],
		["bone", "剪断鸡骨。", "必须看到可辨认的鸡骨被剪断和清楚的断口。"],
	],
	"hook-action": [
		[
			"return",
			"用完把剪刀挂回。",
			"从实际挂回起效到松手后稳稳挂住，含可见结果。",
		],
	],
	"hook-display": [
		["show", "三把剪刀整齐并排。", "只要能清楚看见三把并列陈列的静态结果。"],
		["return", "把剪刀挂回。", "须看到剪刀移动归位并挂上，再松手。"],
	],
	count: [
		[
			"single",
			"看这一件剪刀。",
			"画面只能出现一件剪刀商品，包装或商品部件不能认成多件。",
		],
		[
			"multiple",
			"不同款式并排。",
			"同一画面需要清楚可见至少两件独立剪刀商品。",
		],
		["multiple-no-tags", "几把不同款式同框。", "需要多件商品同时入镜。"],
	],
	static: [
		["result", "三把剪刀仍挂得整齐。", "只需要静态陈列的结果。"],
		[
			"motion-only",
			"把剪刀挂回去。",
			"必须看到拿起、向挂位移动、归位及松手的动作。",
		],
	],
	part: [
		["exposed-blades", "看露出后的剪刃。", "剪刀和粉色刀套已分开，清楚展示展开的两支金属剪刃及转轴，不能用刀套仍挡住剪刃的画面。"],
	],
};
try {
	const live =
		process.env.N4_SOURCE_HOME ||
		join(homedir(), "Library/Application Support/OpenCut/AdLibrary");
	const db = new DatabaseSync(join(live, "ad.sqlite"), { readOnly: true });
	const original = db
		.prepare(
			"SELECT filename,mediaRef FROM ad_asset WHERE filename=? AND contentHash=? LIMIT 1",
		)
		.get(sample.filename, sample.sha256);
	db.close();
	assert.ok(original);
	const source = join(live, "media", original.mediaRef);
	const originalBytes = await readFile(source);
	assert.equal(digest(originalBytes), sample.sha256);
	await initializeHome(home, join(scratch, "no-fixture"), false);
	const c = openCatalog(home);
	c.db
		.prepare(
			"INSERT INTO product(productId,name,basicInfo,functions,uses,problemsSolved,sellingPoints,revision) VALUES(?,?,?,?,?,?,?,?)",
		)
		.run(
			product.productId,
			product.name,
			product.basicInfo,
			product.functions,
			product.uses,
			product.problemsSolved,
			product.sellingPoints,
			product.revision,
		);
	c.db
		.prepare(
			"INSERT INTO sku(skuId,productId,name,description,revision) VALUES(?,?,?,?,?)",
		)
		.run(sku.skuId, product.productId, sku.name, sku.description, sku.revision);
	c.close();
	let bytes = originalBytes,
		name = sample.filename;
	if (group === "static") {
		name = "IMG_1886-static-tail.mp4";
		const path = join(scratch, name);
		execFileSync(join(toolkit, "ffmpeg"), [
			"-v",
			"error",
			"-i",
			source,
			"-ss",
			"5.508333",
			"-to",
			"6.583333",
			"-map",
			"0:v:0",
			"-an",
			"-c:v",
			"libx264",
			"-crf",
			"18",
			path,
		]);
		bytes = await readFile(path);
		trace.derivation = {
			sourceFrom: 5.508333,
			sourceTo: 6.583333,
			sha256: digest(bytes),
		};
	}
	const realCli = execFileSync("/usr/bin/which", ["codex"], {
		encoding: "utf8",
	}).trim();
	assert.ok(realCli.startsWith("/"));
	const bin = join(scratch, "bin");
	await mkdir(bin);
	// Capture the production CLI input and unmodified last message. Only the delegated Codex executable can receive the approved frame data.
	await writeFile(
		join(bin, "codex"),
		`#!/usr/bin/env node
const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const args=process.argv.slice(2);if(args[0]!=='exec'||!args.includes('--ignore-user-config')||!args.includes('--output-last-message'))process.exit(91);
const stdin=fs.readFileSync(0),p=stdin.toString(),context=JSON.parse(p.slice(p.lastIndexOf('\\n')+1));
const files=args.flatMap((a,i)=>a==='--image'?[args[i+1]]:[]);const raw={model:args[args.indexOf('--model')+1],at:new Date().toISOString(),instructionsSha256:hash(p.slice(0,p.lastIndexOf('\\n'))),context,images:files.map(f=>({sha256:hash(fs.readFileSync(f)),bytes:fs.statSync(f).size}))};
if(raw.model!==process.env.OPENCUT_AD_CODEX_MEDIA_MODEL)process.exit(92);
const target=path.join(process.env.N4_RAW_DIR,process.env.N4_CASE+'-'+Date.now()+'.json');
try {cp.execFileSync(process.env.N4_REAL_CLI,args,{input:stdin,stdio:['pipe','ignore','pipe'],timeout:178000,maxBuffer:8<<20});raw.response=fs.readFileSync(args[args.indexOf('--output-last-message')+1],'utf8');}
catch(e){raw.error='Codex exit '+(e.status??e.code);process.exitCode=e.status||1;}
fs.writeFileSync(target,JSON.stringify(raw,null,2)+'\\n');\n`,
		{ mode: 0o700 },
	);
	process.env.OPENCUT_AD_HOME = home;
	process.env.N4_REAL_CLI = realCli;
	process.env.N4_RAW_DIR = rawDir;
	process.env.N4_CASE = runName + "-n1";
	process.env.PATH = bin + delimiter + process.env.PATH;
	process.env.OPENCUT_AD_CODEX_MEDIA_MODEL = model;
	await writeFile(home + ".ai-settings.json", '{"provider":"codex"}');
	const { handle } = await import("../ad-library/local-library.mjs");
	const projectId = "codex-" + group;
	const req = async (parts, query, body, contentType) => {
		const link =
			"http://localhost/api/ad-library/" +
			parts.join("/") +
			"?" +
			new URLSearchParams({ ...query, projectId });
		const r = await handle(
			new Request(link, {
				method: "POST",
				headers: { host: "localhost", "content-type": contentType },
				body,
			}),
			parts,
		);
		const j = await r.json();
		if (!r.ok) throw Error(JSON.stringify(j));
		return j;
	};
	const cmd = (op, body) =>
		req(["command", op], {}, JSON.stringify(body), "application/json");
	const uploaded = await req(
		["upload"],
		{ name, uploadCategory: category },
		bytes,
		"video/mp4",
	);
	const job = await cmd("bindAsset", {
		assetId: uploaded.assetId,
		skuId: sku.skuId,
		expectedBindingRevision: uploaded.bindingRevision,
		requestId: randomUUID(),
	});
	let progress = job;
	for (
		let i = 0;
		i < 130 && ["queued", "running"].includes(progress.status);
		i++
	) {
		await clock(2000);
		progress = await cmd("job_status", { jobRef: job.jobRef });
	}
	trace.indexJob = progress;
	await save();
	assert.equal(progress.status, "completed", JSON.stringify(progress));
	const index = await cmd("clip_search", { targetSkuId: sku.skuId });
	assert.equal(index.candidates.length, 1);
	assert.equal(index.candidates[0].assetId, uploaded.assetId);
	trace.index = {
		runId: index.candidates[0].publishedRunId,
		sourceFingerprint: digest(bytes),
		candidate: index.candidates[0],
		productFacts: index.productFacts,
	};
	await save();
	const cases = indexOnly ? [] : [...bodies[group]];
	if (group === "static" && !indexOnly) {
		const upstream = JSON.parse(
			await readFile(join(out, "ac78-upstream.json"), "utf8"),
		);
		const deduplicated = Number(attempt) >= 3;
		const rows = deduplicated
			? upstream.hostReplayAfterPunctuationFix.rows
			: upstream.shots;
		const shot = rows.find((r) => r.id === upstream.targetShotId);
		assert.ok(shot);
		trace.upstream = {
			file: "ac78-upstream.json",
			path: deduplicated ? "hostReplayAfterPunctuationFix.rows" : "shots",
			shotId: shot.id,
		};
		cases.push(["ac78", shot.subtitle, shot.visual, shot]);
	}
	if (selectedCases)
		assert.ok(selectedCases.every((id) => cases.some((c) => c[0] === id)));
	for (const [caseId, subtitle, visual, upstream] of cases) {
		if (selectedCases && !selectedCases.includes(caseId)) continue;
		process.env.N4_CASE = runName + "-" + caseId;
		const catalogTags = [
			...new Set(index.candidates[0].ranges.flatMap((r) => r.tags ?? [])),
		];
		const countTag =
			caseId === "single"
				? catalogTags.find((t) => t.startsWith("展示对象/"))
				: caseId === "multiple"
					? catalogTags.find((t) => t.startsWith("结果展示/"))
					: undefined;
		const tags = upstream?.tags ?? (countTag ? [countTag] : []);
		const input = {
			taskId: "N4-" + group,
			shotId: upstream?.id ?? caseId,
			queryId: randomUUID(),
			criteriaRevision: 1,
			targetSkuId: sku.skuId,
			selection: {
				subtitle,
				visual,
				subject: upstream?.subject ?? "剪刀",
				tagRequirements: tags,
				durationSec: upstream?.duration ?? 2,
			},
		};
		const receipt = await cmd("select_shot", input);
		trace.cases.push({ caseId, input, receipt });
		await save();
		console.log(
			JSON.stringify({
				group,
				caseId,
				status: receipt.status,
				range: receipt.chosenRange && [
					receipt.chosenRange.sourceIn,
					receipt.chosenRange.sourceOut,
				],
				frames: receipt.frames.length,
			}),
		);
	}
} catch (error) {
	trace.error = error.message;
	await save();
	throw error;
} finally {
	await rm(scratch, { force: true, recursive: true });
}
