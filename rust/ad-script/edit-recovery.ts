import type { ProjectObjectRef } from "./project-facts";

export interface EditWorkerBaseline {
	version: ProjectObjectRef;
	workingRevision: string;
}

export function editRecoveryOutcome({
	savedVersions, unverifiedWrites, executionFinished, originalTargetCurrent, serverInactive,
}: {
	savedVersions: number;
	unverifiedWrites: boolean;
	executionFinished: boolean;
	originalTargetCurrent: boolean;
	serverInactive: boolean;
}) {
	if (unverifiedWrites) return "unknown-write";
	if (savedVersions) return executionFinished ? "saved" : "saved-prefix";
	if (!originalTargetCurrent) return "target-changed";
	if (!serverInactive) return "startup-unknown";
	return "restart";
}
