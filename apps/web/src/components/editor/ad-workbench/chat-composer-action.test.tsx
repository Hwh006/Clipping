import { strict as assert } from "node:assert";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatComposerAction, chatComposerMode } from "./chat-composer-action";

test("the current chat has one primary action, including mixed running and waiting projects", () => {
	for (const [running, waiting, pause] of [[false, false, false], [true, false, true], [true, true, false], [false, true, false]]) {
		const mode = chatComposerMode({ runningHere: running, awaitingReply: waiting });
		const html = renderToStaticMarkup(<ChatComposerAction mode={mode} canSend onPause={() => {}} />);
		assert.equal(html.match(/<button /g)?.length, 1);
		assert.equal(html.includes('type="submit"'), !pause);
		assert.equal(html.includes('aria-label="暂停本对话的所有任务"'), pause);
		assert.equal(html.includes('aria-label="发送消息"'), !pause);
	}
});
