import { sameProductionMemoryAnswer, sameProductionMemoryScope, validProductionMemoryAnswer,
	type ProductionMemoryAnswer, type ProductionMemoryAnswerInput, type ProductionMemoryConflict,
	type ProductionMemoryScope } from "../../../../../../rust/ad-script/production-memory-conflict";
import { readProjectMemory } from "./project-memory-store";
import { semanticRunKey, type SemanticRun } from "./semantic-ledger";
import { storyboardDatabase } from "./task-store";

export type { ProductionMemoryAnswerInput, ProductionMemoryConflict };

const stale = { status: "stale" as const, reason: "原问题、任务或项目记忆修订已变化，请重新核对。" };
type AnswerReceipt = typeof stale | { status: "accepted"; answer: ProductionMemoryAnswer };

function answerKey(scope: ProductionMemoryScope, questionId: string) {
	return ["production-memory-answer", scope.projectId, scope.taskId, scope.operationId, questionId];
}

async function currentRequirement(projectId: string, id: string) {
	return (await readProjectMemory(projectId, { id })).memory ?? null;
}

export async function recordProductionMemoryAnswer(run: ProductionMemoryScope, answer: ProductionMemoryAnswerInput): Promise<AnswerReceipt> {
	const current = await currentRequirement(run.projectId, answer.memoryRef.id);
	if (!current) return stale;
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const runRequest = store.get(semanticRunKey(run));
		const key = answerKey(run, answer.questionId);
		const answerRequest = store.get(key);
		let result: AnswerReceipt = stale;
		answerRequest.onsuccess = () => {
			const stored: SemanticRun | undefined = runRequest.result;
			const conflict = stored?.memoryConflict;
			if (!sameProductionMemoryScope(run, stored) || !conflict || !validProductionMemoryAnswer({ scope: run, conflict, answer, current })) return;
			const previous: ProductionMemoryAnswer | undefined = conflict.answer ?? answerRequest.result;
			if (previous && sameProductionMemoryAnswer(previous, answer)) {
				result = { status: "accepted", answer: previous };
				return;
			}
			if (conflict.answer || previous && validProductionMemoryAnswer({ scope: run, conflict, answer: previous, current })) return;
			const recorded: ProductionMemoryAnswer = { ...answer, recordedAt: Date.now(), requirement: current };
			store.put(recorded, key);
			result = { status: "accepted", answer: recorded };
		};
		tx.oncomplete = () => resolve(result);
		tx.onabort = () => reject(tx.error);
	});
}

export async function readProductionMemoryAnswer(run: ProductionMemoryScope, conflict: ProductionMemoryConflict) {
	const db = await storyboardDatabase();
	const answer = await new Promise<ProductionMemoryAnswer | undefined>((resolve, reject) => {
		const request = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(answerKey(run, conflict.questionId));
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	if (!answer) return;
	const current = await currentRequirement(run.projectId, answer.memoryRef.id);
	if (current && validProductionMemoryAnswer({ scope: run, conflict, answer, current })) return { answer, current };
}

export function productionMemoryWait(memoryConflict: ProductionMemoryConflict) {
	return { semanticWaiting: true, text: memoryConflict.prompt, memoryConflict };
}
