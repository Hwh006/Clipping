import {
	nextPiExecutionAttempt,
	piAttemptKey,
	PiAttemptError,
	requireActivePiExecutionAttempt,
	settlePiExecutionAttempt,
	type PiAttemptClaim,
	type PiExecutionAttempt,
} from "../../../../../../rust/ad-script/pi-recovery";
import { storyboardDatabase } from "./task-store";

export { PiAttemptError, type PiExecutionAttempt };

type TaskScope = Pick<PiExecutionAttempt, "projectId" | "productionId">;

async function updateAttempt(scope: TaskScope, update: (previous: PiExecutionAttempt | undefined) => PiExecutionAttempt | undefined) {
	const db = await storyboardDatabase();
	return new Promise<PiExecutionAttempt | undefined>((resolve, reject) => {
		const tx = db.transaction("storyboardWrites", "readwrite");
		const store = tx.objectStore("storyboardWrites");
		const key = piAttemptKey(scope);
		const request = store.get(key);
		let next: PiExecutionAttempt | undefined;
		let reason: unknown;
		request.onsuccess = () => {
			try {
				next = update(request.result);
				if (next) store.put(next, key);
			} catch (error) {
				reason = error;
				tx.abort();
			}
		};
		tx.oncomplete = () => resolve(next);
		tx.onabort = () => reject(reason ?? tx.error ?? new Error("保存制作任务的执行轮次失败。"));
	});
}

export async function claimPiAttempt(claim: PiAttemptClaim): Promise<PiExecutionAttempt> {
	return (await updateAttempt(claim, (previous) => nextPiExecutionAttempt(previous, claim)))!;
}

export async function pausePiAttempt(attempt: PiExecutionAttempt) {
	return Boolean(await updateAttempt(attempt, (current) => settlePiExecutionAttempt(current, attempt, "paused")));
}

export async function finishPiAttempt(attempt: PiExecutionAttempt) {
	return Boolean(await updateAttempt(attempt, (current) => settlePiExecutionAttempt(current, attempt, "finished")));
}

export async function readPiAttempt(scope: TaskScope): Promise<PiExecutionAttempt | undefined> {
	const db = await storyboardDatabase();
	return new Promise((resolve, reject) => {
		const request = db.transaction("storyboardWrites").objectStore("storyboardWrites").get(piAttemptKey(scope));
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export async function assertPiAttemptActive({ attempt, signal, currentProjectId }: {
	attempt: PiExecutionAttempt;
	signal?: AbortSignal;
	/** Supply the editor's live target for native writes, including recovered writes. */
	currentProjectId?: () => string | undefined;
}) {
	signal?.throwIfAborted();
	const current = await readPiAttempt(attempt);
	signal?.throwIfAborted();
	requireActivePiExecutionAttempt(current, attempt);
	if (currentProjectId && currentProjectId() !== attempt.projectId)
		throw new PiAttemptError("PROJECT_CHANGED", "目标工程已切换，请打开原工程后继续。");
}
