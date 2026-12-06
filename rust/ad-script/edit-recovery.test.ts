import { expect, test } from "bun:test";
import { editRecoveryOutcome } from "./edit-recovery";

const ready = { savedVersions: 0, unverifiedWrites: false, executionFinished: false,
	originalTargetCurrent: true, serverInactive: true };

test("an interrupted compound edit reuses its saved versions without restarting", () => {
	expect(editRecoveryOutcome({ ...ready, savedVersions: 2 })).toBe("saved-prefix");
	expect(editRecoveryOutcome({ ...ready, savedVersions: 2, unverifiedWrites: true })).toBe("unknown-write");
	expect(editRecoveryOutcome({ ...ready, savedVersions: 2, executionFinished: true })).toBe("saved");
});

test("restart requires an unchanged target, no write and an inactive server execution", () => {
	expect(editRecoveryOutcome({ ...ready, unverifiedWrites: true })).toBe("unknown-write");
	expect(editRecoveryOutcome({ ...ready, originalTargetCurrent: false })).toBe("target-changed");
	expect(editRecoveryOutcome({ ...ready, serverInactive: false })).toBe("startup-unknown");
	expect(editRecoveryOutcome(ready)).toBe("restart");
});
