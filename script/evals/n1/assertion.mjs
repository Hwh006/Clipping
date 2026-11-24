import { validateAnalysis } from '../../../../OpenFilm-Ads/packages/openfilm/studio/server/ad/media-analysis.mjs';

export default function check(output, { vars }) {
	try {
		if (typeof output !== 'string') throw Error('需要原始响应文本。');
		const result = JSON.parse(output);
		const current = vars.variant === 'current';
		const durationSec = vars.durationSec;
		const rule = current
			? { indexInstructions: 'V3.1', input: { uploadCategory: vars.uploadCategory } }
			: undefined;
		validateAnalysis(result, { mediaKind: 'video', durationSec }, 'clip_index', rule);
		const segments = result.segments;
		for (const w of vars.actionWindows) {
			if (
				segments.filter(
					(s) =>
						s.usability !== 'unusable' &&
						s.fromSec >= w.startMinSec &&
						s.fromSec <= w.startMaxSec &&
						s.toSec > w.resultSec
				).length !== 1
			)
				throw Error('动作起效至结果的单段不符合标注。');
		}
		if (current)
			for (const c of vars.displayCountChecks) {
				if (segments.find((s) => s.fromSec <= c.atSec && c.atSec < s.toSec)?.displayCount !== c.expected)
					throw Error(c.atSec + ' 秒展示件数不符合标注。');
			}
		return { pass: true, score: 1, reason: '原始格式、源时码和已标注边界均通过。' };
	} catch (error) {
		return { pass: false, score: 0, reason: error.message };
	}
}
