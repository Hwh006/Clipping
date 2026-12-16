import { strict as assert } from "node:assert";
import { test } from "node:test";
import { editorPrompt, projectPrompt, projectTools } from "./project-tools";

const execute = async () => ({ status: "completed" as const, value: null });
const main = projectTools(execute);
const editor = projectTools(execute, true);

function checkOptions(
	tools: typeof main,
	name: string,
	field: string,
	instructions: string,
) {
	const tool = tools.find((entry) => entry.name === name);
	assert.ok(tool);
	const schema = tool.parameters as { properties: Record<string, { anyOf: { const: string }[] }> };
	const options = schema.properties[field].anyOf;
	assert.ok(options.length);
	for (const option of options) {
		assert.ok(instructions.includes(option.const), `${name}.${field} lacks guidance for ${option.const}`);
	}
}

test("project prompts cover the declared dispatch, edit and resume options for their respective roles", () => {
	checkOptions(main, "task_handoff", "action", projectPrompt);
	checkOptions(main, "task_handoff", "capability", projectPrompt);
	checkOptions(editor, "project_edit", "action", editorPrompt);
	checkOptions(editor, "project_edit", "mode", editorPrompt);
	const controls = main.find((tool) => tool.name === "worker_control")!.description;
	checkOptions(main, "worker_control", "resumeMode", controls);
	assert.match(controls, /retryWrite=true/);
	assert.match(controls, /rollingTasks/);
});

test("project prompts stay within the tools actually callable in each session", () => {
	for (const [tools, other, prompt] of [[main, editor, projectPrompt], [editor, main, editorPrompt]] as const) {
		const available = new Set(tools.map((tool) => tool.name));
		for (const name of ["rule_list", "rule_read", "project_clarify"]) {
			assert.ok(available.has(name));
			assert.ok(prompt.includes(name));
		}
		assert.match(prompt, /next.*version.*offset/);
		assert.match(prompt, /expired/);
		for (const { name } of other) {
			if (!available.has(name)) assert.ok(!prompt.includes(name), name);
		}
		assert.doesNotMatch([prompt, ...tools.map((tool) => tool.description)].join("\n"), /委托 N4|N3 局部复核/);
	}
});
