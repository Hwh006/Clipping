import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadVideoPreprocessingRules } from '../../ad-library/video-preprocessing/load-rules.mjs';
import { deepseekCredential } from '../../ad-runtime/ai-settings.mjs';
import {
	buildRule,
	ruleInput,
} from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-rules.mjs';
import {
	indexContext,
	rawIndexResponse,
	videoFrames,
} from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs';

const read = async (name) => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const { product, sku } = await read('catalog.json');
const baselineRules = await read('baseline-rules.json');
const samples = new Map();
const requireWeb = createRequire(new URL('../../../apps/web/package.json', import.meta.url));

// Evaluation variant: append a PTS strip below the source pixels, retaining one image per source frame.
async function addSourceClocks(frames) {
	const sharp = requireWeb('sharp');
	const result = [];
	for (const [index, frame] of frames.entries()) {
		const { width, height } = await sharp(frame.bytes).metadata();
		const strip = Buffer.from(
			`<svg width="${width}" height="32"><rect width="100%" height="100%" fill="#101010"/><text x="9" y="23" font-family="monospace" font-size="20" fill="white">FRAME ${index + 1}   ${frame.atSec.toFixed(6)} s</text></svg>`
		);
		const bytes = await sharp(frame.bytes)
			.extend({ top: 0, left: 0, right: 0, bottom: 32, background: '#101010' })
			.composite([{ input: strip, left: 0, top: height }])
			.png()
			.toBuffer();
		result.push({ ...frame, bytes, mimeType: 'image/png' });
	}
	return result;
}
function fingerprint(frames) {
	const digest = createHash('sha256');
	for (const frame of frames) digest.update(JSON.stringify(frame.atSec)).update(frame.bytes);
	return digest.digest('hex');
}

async function loadSample(vars, signal) {
	if (!process.env.N1_MEDIA_DIR)
		throw Error('Set N1_MEDIA_DIR to an isolated folder containing the named samples.');
	const file = join(process.env.N1_MEDIA_DIR, vars.filename);
	const sourceHash = createHash('sha256')
		.update(await readFile(file))
		.digest('hex');
	if (sourceHash !== vars.sha256) throw Error('Source fingerprint mismatch: ' + vars.filename);
	if (!samples.has(sourceHash)) samples.set(sourceHash, videoFrames(file, 0, vars.durationSec, signal));
	return samples.get(sourceHash);
}

export default class IndexProvider {
	constructor(options) {
		this.config = options.config;
	}
	id() {
		return 'N1-' + this.config.variant + '-' + this.config.modelId;
	}
	async callApi(_prompt, { vars }) {
		const { variant, modelId, providerRef } = this.config;
		const profile = {
			modelId,
			transport: providerRef === 'openai' ? 'codex' : 'api',
			providerRef,
			acceptedMediaTypes: ['video'],
			configured: true,
		};
		const skill =
			variant === 'current'
				? process.env.N1_EXPERIMENTAL_OUTCOME_REVIEW === '1'
					? await read('experimental-outcome-review.json')
					: loadVideoPreprocessingRules()
				: {
						revision: '6:bf91f082984b856fadbe97c7a55f14b5fb34e0762b6ce29c6da19c4ce6a99778',
						rules: baselineRules,
					};
		const rule = buildRule(
			ruleInput('N1-eval', product, sku, vars.uploadCategory, profile, skill.revision, 'clip_index'),
			skill.rules
		);
		const labeled = process.env.N1_CLOCK_LABELS === '1';
		if (process.env.N1_REPLAY_REPORT) {
			const report = JSON.parse(await readFile(process.env.N1_REPLAY_REPORT, 'utf8'));
			const match = report.results.results.find(
				(row) =>
					row.vars.variant === variant &&
					row.response?.metadata?.sourceHash === vars.sha256 &&
					row.vars.uploadCategory === vars.uploadCategory &&
					row.response?.metadata?.modelId === modelId &&
					row.response.metadata.providerRef === providerRef &&
					row.response.metadata.ruleId === rule.ruleId &&
					(row.response.metadata.labeling === 'source-pts-strip') === labeled
			);
			if (typeof match?.response.output !== 'string')
				throw Error('No verified model response for this sample.');
			return {
				output: match.response.output,
				metadata: { ...match.response.metadata, replayOf: report.evalId },
			};
		}
		const signal = AbortSignal.timeout(240_000);
		const sourceFrames = await loadSample(vars, signal);
		const frames = labeled ? await addSourceClocks(sourceFrames) : sourceFrames;
		const context = indexContext({
			asset: { mediaKind: 'video', durationSec: vars.durationSec },
			product,
			sku,
			rule,
			frames,
		});
		const output = await rawIndexResponse({
			frames,
			context,
			profile,
			signal,
			resolveDeepSeekKey: async () => (await deepseekCredential()).key,
		});
		const response = {
			output,
			metadata: {
				modelId,
				providerRef,
				skillRevision: skill.revision,
				ruleId: rule.ruleId,
				sourceHash: vars.sha256,
				frameHash: fingerprint(sourceFrames),
				...(labeled && { modelFrameHash: fingerprint(frames), labeling: 'source-pts-strip' }),
				frameTimesSec: context.frameTimesSec,
			},
		};
		if (process.env.N1_RAW_DIR) {
			await mkdir(process.env.N1_RAW_DIR, { recursive: true });
			// Keep completed candidates when an independent grading call subsequently fails.
			const id =
				[variant, modelId, rule.ruleId, vars.sha256, vars.uploadCategory, labeled ? 'pts' : 'source'].join(
					'-'
				) + '.json';
			await writeFile(join(process.env.N1_RAW_DIR, id), JSON.stringify(response, null, 2) + '\n');
		}
		return response;
	}
}
