import { runCodexStructured } from '../../ad-library/engine/luna-codex.mjs';
import { object } from '../../ad-library/engine/luna-schema.mjs';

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
		const output = await runCodexStructured({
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
