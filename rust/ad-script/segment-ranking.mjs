const normalizeSearchText = (text) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

const relatedTagTerms = [
	["悬挂", "挂放", "挂回", "挂置", "挂稳"],
	["磁吸", "吸附", "贴附"],
	["装入", "套入", "收进", "收入", "套内"],
	["拆下", "取下", "拆卸"],
];

export function rankSegmentCandidates(candidates, terms, tags) {
	const wantedTerms = [...new Set(terms.map(normalizeSearchText))];
	const wantedTags = [...new Set(tags.map(normalizeSearchText))];
	const score = (matchedTerms, matchedTags, relatedTags) =>
		matchedTerms.length * 2 + matchedTags.length * 3 + relatedTags.length;
	return candidates.map((candidate) => {
		const name = normalizeSearchText(candidate.sourceName ?? "");
		const assetId = normalizeSearchText(candidate.assetId ?? "");
		const sourceTerms = wantedTerms.filter(term => term === name || term === assetId);
		const summary = normalizeSearchText(candidate.summary);
		const summaryTerms = wantedTerms.filter((term) => summary.includes(term));
		const ranges = candidate.ranges.map((range) => {
			const description = normalizeSearchText(range.description);
			const actualTags = new Set(range.tags.map(normalizeSearchText));
			const matchedTerms = wantedTerms.filter((term) => description.includes(term));
			const matchedTags = wantedTags.filter((tag) => actualTags.has(tag));
			const relatedTags = wantedTags.flatMap((tag) => {
				if (actualTags.has(tag)) return [];
				const match = [...actualTags].find((actual) => relatedTagTerms.some(
					(words) => words.some((word) => tag.includes(word)) && words.some((word) => actual.includes(word)),
				));
				return match ? [{ query: tag, indexed: match }] : [];
			});
			return { ...range, ranking: { matchedTerms, matchedTags, relatedTags, ...(sourceTerms.length && { sourceTerms }), score: score(matchedTerms, matchedTags, relatedTags) + sourceTerms.length } };
		}).sort((a, b) => b.ranking.score - a.ranking.score || a.sourceIn - b.sourceIn);
		const segmentTerms = [...new Set(ranges.flatMap(({ ranking }) => ranking.matchedTerms))];
		const matchedTerms = [...new Set([...summaryTerms, ...segmentTerms])];
		const matchedTags = [...new Set(ranges.flatMap(({ ranking }) => ranking.matchedTags))];
		const relatedTags = [...new Map(ranges.flatMap(({ ranking }) =>
			ranking.relatedTags.map((match) => [match.query, match]),
		)).values()].filter(({ query }) => !matchedTags.includes(query));
		return { ...candidate, ranges, ranking: { summaryTerms, segmentTerms, matchedTags, relatedTags, ...(sourceTerms.length && { sourceTerms }), score: score(matchedTerms, matchedTags, relatedTags) + sourceTerms.length } };
	}).sort((a, b) => Number(Boolean(b.ranking.sourceTerms)) - Number(Boolean(a.ranking.sourceTerms)) || b.ranking.score - a.ranking.score);
}
