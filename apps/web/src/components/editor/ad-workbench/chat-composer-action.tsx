import { ArrowUp, Pause } from "lucide-react";
import { Button } from "@/components/ui/button";

export function chatComposerMode({ runningHere, awaitingReply }: { runningHere: boolean; awaitingReply: boolean }) {
	return runningHere && !awaitingReply ? "pause" : "send";
}

export function ChatComposerAction({ mode, canSend, onPause }: {
	mode: ReturnType<typeof chatComposerMode>;
	canSend: boolean;
	onPause: () => void;
}) {
	return mode === "pause"
		? <Button type="button" size="icon" variant="secondary" title="暂停本对话的所有任务"
			aria-label="暂停本对话的所有任务" onClick={onPause}><Pause size={12} /></Button>
		: <Button type="submit" size="icon" title="发送消息" aria-label="发送消息" disabled={!canSend}><ArrowUp /></Button>;
}
