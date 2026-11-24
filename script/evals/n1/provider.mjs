import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { preprocessingSkill } from '../../../skills/registry.mjs';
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
		const signal = AbortSignal.timeout(240_000);
		const frames = await loadSample(vars, signal);
		const profile = {
			modelId,
			transport: providerRef === 'openai' ? 'codex' : 'api',
			providerRef,
			acceptedMediaTypes: ['video'],
			configured: true,
		};
		const skill =
			variant === 'current'
				? preprocessingSkill()
				: {
						revision: '6:bf91f082984b856fadbe97c7a55f14b5fb34e0762b6ce29c6da19c4ce6a99778',
						rules: baselineRules,
					};
		const rule = buildRule(
			ruleInput('N1-eval', product, sku, vars.uploadCategory, profile, skill.revision, 'clip_index'),
			skill.rules
		);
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
		const digest = createHash('sha256');
		for (const frame of frames) digest.update(JSON.stringify(frame.atSec)).update(frame.bytes);
		return {
			output,
			metadata: {
				modelId,
				providerRef,
				skillRevision: skill.revision,
				ruleId: rule.ruleId,
				sourceHash: vars.sha256,
				frameHash: digest.digest('hex'),
				frameTimesSec: context.frameTimesSec,
			},
		};
	}
}
