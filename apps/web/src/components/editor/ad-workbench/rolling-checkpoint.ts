import { toast } from "sonner";
import { PiAttemptError, type PiExecutionAttempt } from "../../../../../../rust/ad-script/pi-recovery";
import { saveSemanticRun, type SemanticRun } from "./semantic-ledger";

// Only the latest complete snapshot needs another write. The ledger checks ownership in the same transaction.
const pending = new Map<string, { snapshot: SemanticRun; failures: number; timer?: ReturnType<typeof setTimeout> }>();

export async function saveRollingRun({ run, attempt }: { run: SemanticRun; attempt?: PiExecutionAttempt }) {
	const key = JSON.stringify([run.projectId, run.operationId, attempt?.ownerId, attempt?.sequence]);
	const older = pending.get(key);
	if (older?.timer) clearTimeout(older.timer);
	const entry: NonNullable<ReturnType<typeof pending.get>> = { snapshot: structuredClone(run), failures: older?.failures ?? 0 };
	pending.set(key, entry);
	async function flush(retrying: boolean) {
		try {
			if (pending.get(key) !== entry) return;
			await saveSemanticRun(entry.snapshot, attempt, retrying ? "checkpoint-retry" : "active");
			if (pending.get(key) === entry) pending.delete(key);
		} catch (error) {
			if (pending.get(key) !== entry) return;
			if (error instanceof PiAttemptError) {
				pending.delete(key);
				if (!retrying) throw error;
				return;
			}
			entry.failures++;
			if (entry.failures === 3) {
				console.error("广告剪辑任务检查点持续保存失败", key, error);
				toast.error("剪辑进度尚未保存，正在后台重试。请暂时保留此页面。");
			}
			entry.timer = setTimeout(() => void flush(true), Math.min(30_000, 500 * 2 ** entry.failures));
		}
	}
	await flush(false);
}
