type Turn = {
	currentMessageId?: string;
	history?: { role: string; sourceMessageId?: string; text: string }[];
	scope?: string;
};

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
	return JSON.stringify({ userMessage, turnContext: { ...turn, currentMessageId, history, scope } });
}
