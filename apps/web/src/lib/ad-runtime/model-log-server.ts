import type { Module } from "node:module";
import { resolve } from "node:path";
import type { ModelLogEvent, ModelLogRow, ModelLogScope, ModelTrace } from "./model-log";

type Log = {
	appendModelLog(scope: ModelLogScope, event: ModelLogEvent): void;
	readModelLog(input: Pick<ModelLogScope, "projectId" | "runId"> & { after: number }): { events: ModelLogRow[]; nextAfter: number };
};

export function localModelLog(): Log {
	const nodeModule = process.getBuiltinModule("node:module") as typeof Module;
	return nodeModule.createRequire(resolve(process.cwd(), "package.json"))("../../script/ad-runtime/model-log.mjs");
}

export function modelLogId(value: string | null | undefined) {
	return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value) ? value : undefined;
}

export function modelTraceForRequest(request: Request, scope: Partial<ModelLogScope> & { node: string }): ModelTrace | undefined {
	const projectId = modelLogId(scope.projectId ?? request.headers.get("x-opencut-log-project"));
	const runId = modelLogId(scope.runId ?? request.headers.get("x-opencut-log-run"));
	if (!projectId || !runId) return;
	const taskId = modelLogId(scope.taskId ?? request.headers.get("x-opencut-log-task"));
	const segmentId = modelLogId(scope.segmentId);
	const bound = { ...scope, projectId, runId, taskId, segmentId };
	return (event) => {
		try {
			localModelLog().appendModelLog(bound, event);
		} catch {
			// Diagnostics must not change the model or tool result.
		}
	};
}
