import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const videoPreprocessingRulesVersion = "10";

function readResource(relative) {
	try {
		return readFileSync(new URL(relative, import.meta.url), "utf8");
	} catch (cause) {
		throw new Error(`无法读取视频预处理规则资源「${relative}」。`, { cause });
	}
}

export function loadVideoPreprocessingRules() {
	const source = readResource("rules.json");
	let rules;
	try {
		rules = JSON.parse(source);
	} catch (cause) {
		throw new Error("视频预处理工作流的规则资源格式无效。", { cause });
	}
	const fields = ["操作演示", "产品展示"];
	const evidence = ["outcomeEvidence", "repetitionCall", "subjectClarity"];
	if (![rules?.indexInstructions, rules?.tagging, ...fields.map((field) => rules?.segmentation?.[field]),
		...evidence.map((field) => rules?.descriptionEvidence?.[field]),
	].every((value) => typeof value === "string" && value.trim())) {
		throw new Error("视频预处理工作流的分段、打标或描述证据规则不完整。");
	}
	const derivation = readResource("references/derivation.md");
	const cases = readResource("references/cases.md");
	if (!derivation.trim() || !cases.trim()) {
		throw new Error("视频预处理工作流的派生模板或案例库为空。");
	}
	const fingerprint = createHash("sha256")
		.update(source + derivation + cases)
		.digest("hex");
	return { revision: `${videoPreprocessingRulesVersion}:${fingerprint}`, rules, derivation, cases };
}
