import type {
	AppliedShotSelection,
	AssetMatch,
	CandidateRange,
} from "../../../../../../rust/ad-script/types";
import { api } from "../ad-library/client";

interface SelectionRequest {
	projectId: string;
	queryId: string;
	shotId: string;
	criteriaRevision: number;
	publishRevision: string;
	selected: CandidateRange[];
	assetMatches: AssetMatch[];
	fallback: boolean;
}

type SelectionReceipt =
	| {
			accepted: true;
			selectedIds: string[];
			selected: CandidateRange[];
			rejectedReasons: [];
			selection: AppliedShotSelection;
	  }
	| {
			accepted: false;
			selectedIds: [];
			rejectedReasons: { rangeId?: string; reason: string }[];
	  };

export async function applyShotSelection({
	signal,
	...input
}: SelectionRequest & { signal?: AbortSignal }) {
	const receipt = await api.command<SelectionReceipt>({
		projectId: input.projectId,
		name: "applyShotSelection",
		input,
		signal,
	});
	if (!receipt.accepted)
		throw new Error(
			receipt.rejectedReasons.map(({ reason }) => reason).join("；") ||
				"选段无法写回。",
		);
	return receipt;
}
