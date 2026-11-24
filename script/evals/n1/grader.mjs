import { analyzeLunaWithCodex } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/luna-codex.mjs';
import { object } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/luna-schema.mjs';

const outputSchema = object({
	pass: { type: 'boolean' },
	score: { type: 'number' },
	reason: { type: 'string' },
});
export default class RubricProvider {
	constructor(options) {
		this.modelId = options.config.modelId;
	}
	id() {
		return 'N1-rubric-' + this.modelId;
	}
	async callApi(prompt) {
		const output = await analyzeLunaWithCodex({
			modelId: this.modelId,
			frames: [],
			prompt,
			outputSchema,
			rawOutput: true,
			proxy: process.env.OPENCUT_AD_SCRIPT_PROXY,
			signal: AbortSignal.timeout(180_000),
		});
		return { output };
	}
}
