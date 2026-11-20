import { readFile, writeFile } from "node:fs/promises";
const cases = JSON.parse(
	await readFile(new URL("./intent-cases.json", import.meta.url), "utf8"),
);
const directory = new URL("../../docs/v0.2/evidence/runtime/", import.meta.url);
const scores = {},
	durations = [],
	unexpected = [],
	incorrect = [],
	repairs = [];
let clarifications = 0,
	targetClarifications = 0,
	falseClarifications = 0,
	changedProjects = 0;
for (const sample of cases) {
	const row = JSON.parse(
		await readFile(new URL(sample.id + ".json", directory), "utf8"),
	);
	const score = (scores[sample.intent] ??= { correct: 0, total: 0 });
	score.total++;
	if (row.actualIntent === sample.intent) score.correct++;
	else incorrect.push(sample.id);
	if (sample.clarify) {
		targetClarifications++;
		if (row.actualClarification) clarifications++;
	}
	if (row.actualClarification && !sample.clarify) falseClarifications++;
	if (!row.projectUnchanged) changedProjects++;
	for (const call of row.tools) {
		if (!sample.allowedTools.includes(call.name) || call.status !== "completed")
			unexpected.push({ sample: sample.id, ...call });
		else durations.push(call.ms);
	}
	if (sample.injectMalformedFirstRound)
		repairs.push({
			id: sample.id,
			recovered:
				row.used.modelRounds > 1 &&
				row.state === "completed" &&
				row.events.some((e) => e.summary === "决策需要修正"),
		});
}
durations.sort((a, b) => a - b);
const quantile = (q) =>
	durations.length ? durations[Math.ceil(durations.length * q) - 1] : null;
const summary = {
	scores,
	clarifications,
	targetClarifications,
	falseClarifications,
	unexpected,
	incorrect,
	changedProjects,
	repairs,
	hostReadMs: {
		n: durations.length,
		median: quantile(0.5),
		p95: quantile(0.95),
	},
};
await writeFile(
	new URL("scores.json", directory),
	JSON.stringify(summary, null, 2) + "\n",
);
console.log(JSON.stringify(summary, null, 2));
