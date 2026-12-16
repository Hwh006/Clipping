import type { RequestUnderstanding } from "./request-understanding";

type Turn = {
	currentMessageId?: string;
	history?: { role: string; sourceMessageId?: string; text: string }[];
	scope?: string;
	requestUnderstanding?: RequestUnderstanding;
};

// Preserve the original record in the chat. A manuscript identical to the
// current message should not be copied into the same model input four times.
function compactUnderstanding(userMessage: string, value?: RequestUnderstanding) {
	if (!value) return;
	const { rewrite, intent } = value;
	const distinct = (text: string) => text === userMessage ? undefined : text;
	return {
		rewrite: { ...rewrite, original_query: distinct(rewrite.original_query),
			rewritten_query: distinct(rewrite.rewritten_query) },
		intent: intent && { ...intent, tasks: intent.tasks.map(task => ({
			...task, user_request: distinct(task.user_request), rewritten_request: distinct(task.rewritten_request),
		})) },
	};
}

// The operation may have its own ID on worker report turns. Match source IDs
// only: a second "continue" from the user is an independent instruction.
export function projectTurnMessage(userMessage: string, runId: string, turn: Turn) {
	const currentMessageId = turn.currentMessageId ?? runId;
	const present = new Set([currentMessageId, runId]);
	const history = turn.history?.filter(({ sourceMessageId, role }) => {
		if (!sourceMessageId || role !== "user") return true;
		if (present.has(sourceMessageId)) return false;
		present.add(sourceMessageId);
		return true;
	});
	// Older callers can send one JSON line for supplements and one for scope.
	const scope = turn.scope?.split("\n").map((line) => {
		try {
			const part = JSON.parse(line);
			if (!Array.isArray(part?.recentUserMessages)) return line;
			for (const item of part.recentUserMessages) {
				if (present.has(item?.sourceMessageId)) delete item.preview;
			}
			return JSON.stringify(part);
		} catch {
			return line;
		}
	}).join("\n");
	return JSON.stringify({ userMessage, turnContext: { ...turn, currentMessageId, history, scope,
		requestUnderstanding: compactUnderstanding(userMessage, turn.requestUnderstanding) } });
}
