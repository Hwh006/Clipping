import type { DeliveryRef } from "../../../../../../rust/ad-script/project-turn";
import { readSemanticVersion } from "./semantic-ledger";

export async function verifiedDelivery(ref: DeliveryRef) {
	const version = await readSemanticVersion(ref);
	if (!version || version.sceneId !== ref.sceneId || version.operationId !== ref.operationId ||
		version.arrangement.taskId !== ref.taskId || version.arrangement.projectId !== ref.projectId)
		throw new Error("前置成片未能按其项目、任务及发布记录读回。");
	return version;
}
