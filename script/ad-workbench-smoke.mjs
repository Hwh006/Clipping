// Run with the existing kitchen-scissors fixture and the local OpenCut server.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ||
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome", headless: true });
async function checkWorkbench() {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const page = await context.newPage();
	const fatal = [];
	page.on("pageerror", (e) => fatal.push(String(e)));
	await page.goto(
		(process.env.OPENCUT_AD_ORIGIN || "http://127.0.0.1:3101") + "/projects",
		{ waitUntil: "domcontentloaded" },
	);
	for (const title of ["暂不", "关闭"]) {
		const btn = page.getByRole("button", { name: title, exact: true }).last();
		if (await btn.isVisible()) await btn.click();
	}
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**", { waitUntil: "commit" });
	await page.getByText("请开始对话", { exact: true }).waitFor();
	const bar = page.getByRole("banner", { name: "项目栏" });
	const firstProjectUrl = page.url();
	const nameButton = bar.getByTitle("修改项目名称");
	const nameInput = bar.getByRole("textbox", { name: "项目名称" });
	await nameButton.click();
	await nameInput.fill("验收项目 A");
	await nameInput.press("Enter");
	await bar
		.getByRole("button", { name: "修改项目名称，当前为验收项目 A" })
		.waitFor();
	for (const [draft, key] of [
		["取消这次修改", "Escape"],
		["  ", "Enter"],
	]) {
		await nameButton.click();
		await nameInput.fill(draft);
		await nameInput.press(key);
		await bar
			.getByRole("button", { name: "修改项目名称，当前为验收项目 A" })
			.waitFor();
	}
	await nameButton.click();
	await nameInput.fill("工作台验收");
	await bar.getByRole("button", { name: "新建项目", exact: true }).click();
	await page.waitForURL(
		(url) =>
			url.href !== firstProjectUrl && url.pathname.startsWith("/editor/"),
		{ waitUntil: "commit" },
	);
	await bar
		.getByRole("button", { name: "修改项目名称，当前为新建项目" })
		.waitFor();
	await page.goto(firstProjectUrl, { waitUntil: "domcontentloaded" });
	await bar
		.getByRole("button", { name: "修改项目名称，当前为工作台验收" })
		.waitFor();
	// The timeline and its resize handle stay inside the editing column, left of the full-height conversation.
	const sidebar = page.getByRole("complementary", { name: "剪辑 Agent 对话" });
	const divider = page.getByRole("separator", { name: "调整时间线高度" });
	const before = await sidebar.boundingBox();
	const handle = await divider.boundingBox();
	assert.ok(handle.x + handle.width <= before.x);
	const barBox = await bar.boundingBox();
	assert.equal(barBox.height, 44);
	assert.equal(before.y, barBox.y + barBox.height);
	assert.equal(Math.round(before.x + before.width), page.viewportSize().width);
	assert.equal(handle.height, 1);
	assert.equal(
		await divider.evaluate((el) => getComputedStyle(el).backgroundColor),
		"rgb(0, 0, 0)",
	);
	const x = handle.x + handle.width / 2;
	const y = handle.y + handle.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y - 80, { steps: 8 });
	await page.mouse.up();
	assert.ok((await divider.boundingBox()).y < y - 60);
	assert.deepEqual(await sidebar.boundingBox(), before);
	const dismiss = page.getByRole("button", { name: "暂不" });
	if (await dismiss.isVisible()) await dismiss.click();
	// The current workbench has per-task version cards and one verified interval per shot.
	// Keep the original candidate-list assertions available against older installations below.
	const service = page.getByLabel("AI 服务", { exact: true });
	if (await service.count()) {
		await service.selectOption("local");
		await page.getByLabel("给剪辑 Agent 发消息").fill("你好");
		await sidebar.getByRole("button", { name: "发送消息" }).click();
		await sidebar.locator('[data-role="assistant"][data-state="done"]').waitFor();
		assert.deepEqual(fatal, []);
		await context.close();
		execFileSync(process.execPath, [fileURLToPath(new URL("./ad-generation-readiness-smoke.mjs", import.meta.url)),
			"v31-versions", "v31-history-scope", "query-error"], { stdio: "inherit" });
		console.log("PASS V3.1 工作台、生成、历史引用和查询重试");
		return;
	}
	await page.getByLabel("对话引擎").selectOption("local");
	const openBoard = () =>
		sidebar.getByRole("button", { name: "查看分镜脚本", exact: true }).click();
	for (const name of ["分镜脚本", "发送反馈"]) {
		assert.equal(
			await page
				.locator("header nav")
				.getByRole("button", { name, exact: true })
				.count(),
			0,
		);
	}
	const chatReplies = sidebar.locator('[data-role="assistant"]');
	async function send(message) {
		const previous = await chatReplies.count();
		await sidebar.getByLabel("给剪辑 Agent 发消息").fill(message);
		await sidebar.getByRole("button", { name: "发送消息" }).click();
		const reply = chatReplies.nth(previous);
		await reply.locator(".ad-chat-text").waitFor();
		assert.equal(
			await reply.getAttribute("data-state"),
			"done",
			await reply.innerText(),
		);
		return reply;
	}
	const loadDrafts = () =>
		page.evaluate(
			() =>
				new Promise((resolve, reject) => {
					const open = indexedDB.open("opencut-ad-storyboards");
					open.onerror = () => reject(open.error);
					open.onsuccess = () => {
						const db = open.result;
						const read = db.transaction("tasks").objectStore("tasks").getAll();
						read.onerror = () => {
							db.close();
							reject(read.error);
						};
						read.onsuccess = () => {
							db.close();
							resolve(read.result);
						};
					};
				}),
		);
	const scopedSku = "smoke-second-sku";
	const scopedClipId = "smoke-second-sku-clip";
	const scopedTag = "验收分类/第二规格标记";
	const scopedSearch = [];
	let scopedClip;
	const scopedCatalog = async (route) => {
		const response = await route.fetch();
		const catalog = await response.json();
		const base = catalog.clips.find((clip) =>
			/剪.*辣椒|辣椒.*剪/.test(clip.label),
		);
		assert.ok(base, "the catalog contains a real clip of cutting peppers");
		scopedClip = {
			...base,
			id: scopedClipId,
			skuId: scopedSku,
			tags: [...base.tags, scopedTag],
		};
		catalog.clips.push(scopedClip);
		catalog.products
			.find((product) => product.id === base.productId)
			.skus.push({ id: scopedSku, name: "验收第二规格" });
		await route.fulfill({ response, json: catalog });
	};
	const failures = new Map();
	await page.route("**/api/ad-library/command/find_clips?**", async (route) => {
		const body = route.request().postDataJSON();
		if (body.targetSkuId === scopedSku) {
			scopedSearch.push(body);
			return route.fulfill({
				json: {
					queryStatus: "succeeded",
					matches: body.criteria.tags.every((tag) =>
						scopedClip.tags.includes(tag),
					)
						? [{ segmentId: scopedClipId }]
						: [],
				},
			});
		}

		if (
			body.criteria?.description?.includes("钻石") &&
			!failures.has(body.shotId)
		) {
			failures.set(body.shotId, 1);
			return route.fulfill({
				status: 503,
				contentType: "application/json",
				body: JSON.stringify({ error: "单镜查询暂时失败" }),
			});
		}
		return route.continue();
	});
	const focusPrompt = await send(
		"请按已有脚本起草瑞士力康磁吸厨房剪刀的广告分镜。\n0–2s 画面：剪辣椒；字幕：辣椒切成段\n2–4s 画面：无对应演示的钻石打孔；字幕：检查缺口",
	);
	assert.match(await focusPrompt.innerText(), /使用演示|外观展示/);
	const draft = await send("使用演示");
	await draft.getByRole("button", { name: "查看分镜脚本" }).click();
	const board = page.getByRole("dialog", { name: "分镜脚本" });
	await board.getByRole("table").waitFor();
	assert.equal(Math.round((await board.boundingBox()).height), 800);
	assert.equal(
		await board.getByText("卖点素材试查", { exact: false }).count(),
		0,
	);
	for (const label of ["新脚本", "素材面板", "改稿", "重新查片"]) {
		assert.equal(
			await board.getByRole("button", { name: label, exact: true }).count(),
			0,
		);
	}
	assert.equal(
		await board.getByRole("columnheader", { name: "产品规格" }).count(),
		1,
	);
	const rows = page.locator(".ad-table tbody tr");
	assert.equal(await rows.count(), 2);
	assert.equal(failures.size, 1);
	assert.match(await rows.nth(1).innerText(), /查询失败/);
	await rows.nth(1).getByRole("button", { name: "重试查询" }).click();
	await page.waitForFunction(
		() =>
			!document.querySelector(".ad-table")?.textContent.includes("查询失败"),
	);
	assert.match(await rows.nth(1).innerText(), /缺少/);
	await rows
		.first()
		.getByRole("button", { name: /段候选/ })
		.click();
	const choices = page.locator(".ad-candidate-list").getByRole("checkbox");
	const count = await choices.count();
	assert.ok(count > 0, "first row has real candidates");
	assert.equal(
		await choices.evaluateAll(
			(items) => items.filter((item) => item.checked).length,
		),
		count,
	);
	const previews = page.locator(".ad-candidate-list").getByRole("button");
	assert.ok(
		(await previews.count()) > 1,
		"the fixture has distinct clips to preview",
	);
	const video = page.locator(".ad-player video");
	async function waitForClip(previous = "") {
		await page.waitForFunction((old) => {
			const player = document.querySelector(".ad-player video");
			return (
				player &&
				player.readyState >= 2 &&
				player.videoWidth > 0 &&
				player.currentSrc !== old
			);
		}, previous);
		return video.evaluate((player) => player.currentSrc);
	}
	const firstClip = await waitForClip();
	await previews.nth(1).click();
	const secondClip = await waitForClip(firstClip);
	await previews.first().click();
	assert.equal(await waitForClip(secondClip), firstClip);
	for (const choice of (await choices.all()).slice(2)) await choice.uncheck();
	await page.getByRole("button", { name: "保存选择" }).click();
	await page.locator(".ad-candidates").waitFor({ state: "hidden" });
	await rows
		.first()
		.getByRole("button", { name: "2 段候选", exact: true })
		.click();
	for (const choice of await choices.all()) await choice.uncheck();
	await page.getByRole("button", { name: "保存选择" }).click();
	await page.locator(".ad-candidates").waitFor({ state: "hidden" });
	assert.doesNotMatch(await rows.first().innerText(), /人工允许|重新查片/);
	await page.reload({ waitUntil: "domcontentloaded" });
	await openBoard();
	await page.getByRole("button", { name: "生成", exact: true }).waitFor();
	await rows
		.first()
		.getByRole("button", { name: /段候选/ })
		.click();
	assert.equal(await choices.count(), count);
	assert.equal(
		await choices.evaluateAll(
			(items) => items.filter((item) => item.checked).length,
		),
		0,
	);
	assert.equal(await choices.first().isDisabled(), false);
	await page.keyboard.press("Escape");
	await page.locator(".ad-candidates").waitFor({ state: "hidden" });
	const unselectedDrafts = await loadDrafts();
	await board.getByRole("button", { name: "生成", exact: true }).click();
	await board.getByText(/整份分镜没有可用片段/).waitFor();
	assert.deepEqual(await loadDrafts(), unselectedDrafts);
	await rows.first().getByRole("button", { name: /段候选/ }).click();
	await choices.first().check();
	await page.getByRole("button", { name: "保存选择" }).click();
	await page.locator(".ad-candidates").waitFor({ state: "hidden" });
	await page.getByRole("button", { name: "生成", exact: true }).click();
	await page.locator(".ad-board").waitFor({ state: "hidden" });
	await page.getByLabel("对话引擎").selectOption("local");
	const amended = await send("第 2 镜移到第 1 镜");
	await amended.getByRole("button", { name: "查看分镜脚本" }).click();
	await page.getByRole("button", { name: "预览顺序调整" }).click();
	await page.getByRole("button", { name: "确认调整顺序" }).click();
	await page
		.getByRole("button", { name: "确认调整顺序" })
		.waitFor({ state: "hidden" });
	assert.match(await rows.first().innerText(), /钻石打孔/);
	const version = board.getByRole("button", {
		name: "显示初始版本",
		exact: true,
	});
	const close = board.getByRole("button", { name: "关闭", exact: true });
	assert.ok((await version.boundingBox()).x < (await close.boundingBox()).x);
	await version.hover();
	await page.getByRole("tooltip", { name: "显示初始版本" }).waitFor();
	const normalColor = await version.evaluate(
		(button) => getComputedStyle(button).color,
	);
	await version.click();
	assert.equal(await version.getAttribute("aria-pressed"), "true");
	assert.notEqual(
		await version.evaluate((button) => getComputedStyle(button).color),
		normalColor,
	);
	assert.match(await rows.first().innerText(), /剪辣椒/);
	await page.route("**/api/ad-library/catalog?**", scopedCatalog);
	const catalogReload = page.waitForResponse(
		(response) =>
			response.url().includes("/api/ad-library/catalog?") && response.ok(),
	);
	await page.evaluate(() => {
		window.dispatchEvent(new Event("opencut-ad-library-change"));
	});
	await catalogReload;
	// Edit the same script after generation. Restore the first row from a known
	// placeholder to an actual kitchen-scissors clip, then regenerate.
	await version.click();
	assert.equal(await version.getAttribute("aria-pressed"), "false");
	await board.getByRole("button", { name: "编辑", exact: true }).click();
	const edit = board.getByRole("table", { name: "编辑分镜脚本" });
	const firstEdit = edit.locator("tbody tr").first();
	const startTime = await edit
		.getByRole("spinbutton", { name: "第 1 镜开始秒数" })
		.boundingBox();
	const endTime = await edit
		.getByRole("spinbutton", { name: "第 1 镜结束秒数" })
		.boundingBox();
	assert.ok(startTime.x < endTime.x && startTime.y === endTime.y);
	assert.equal(Math.round((await board.boundingBox()).height), 800);
	const viewport = page.viewportSize();
	await page.setViewportSize({ width: viewport.width, height: 280 });
	const title = board.getByRole("heading", { name: "分镜脚本" });
	const header = edit.getByRole("columnheader", { name: "时间（秒）" });
	await page.waitForFunction(() => {
		const dialog = document.querySelector(".ad-board");
		const body = dialog?.querySelector(".ad-script-scroll");
		const gutter =
			2 *
			Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
		return (
			body &&
			body.scrollHeight > body.clientHeight &&
			Math.abs(
				dialog.getBoundingClientRect().height - (window.innerHeight - gutter),
			) < 0.05
		);
	});
	const titleBefore = await title.boundingBox();
	const columnBefore = await header.boundingBox();
	const scroll = board.locator(".ad-script-scroll");
	const at = await scroll.evaluate((body) => {
		body.scrollTop = body.scrollHeight;
		return body.scrollTop;
	});
	assert.ok(at > 0);
	assert.equal((await title.boundingBox()).y, titleBefore.y);
	assert.equal((await header.boundingBox()).y, columnBefore.y);
	await page.setViewportSize(viewport);

	await edit.getByRole("spinbutton", { name: "第 1 镜结束秒数" }).fill("1.5");
	await edit.getByRole("textbox", { name: "第 1 镜画面" }).fill("剪辣椒");
	await edit.getByRole("textbox", { name: "第 1 镜字幕" }).fill("辣椒切成段");
	const skuInput = edit.getByRole("combobox", { name: "第 1 镜产品规格" });
	assert.notEqual(await skuInput.inputValue(), "");
	const tagPicker = page.getByRole("dialog", { name: "添加标签", exact: true });
	const addTag = () =>
		firstEdit.getByRole("button", { name: "添加标签", exact: true }).click();
	await addTag();
	const categories = tagPicker.getByRole("combobox", { name: "标签类型" });
	assert.equal(
		await categories.getByRole("option", { name: "验收分类" }).count(),
		0,
	);
	await tagPicker.getByRole("button", { name: "关闭", exact: true }).click();
	await tagPicker.waitFor({ state: "hidden" });
	await skuInput.selectOption(scopedSku);
	async function addScopedTag() {
		await addTag();
		await categories.selectOption("验收分类");
		await tagPicker.getByRole("textbox", { name: "搜索标签" }).fill("第二规格");
		await tagPicker.getByRole("checkbox", { name: /第二规格标记/ }).check();
		await tagPicker
			.getByRole("button", { name: "添加所选标签", exact: true })
			.click();
		await tagPicker.waitFor({ state: "hidden" });
	}
	await addScopedTag();
	await firstEdit
		.getByRole("button", { name: "删除标签 第二规格标记", exact: true })
		.click();
	await addScopedTag();
	await edit.getByRole("spinbutton", { name: "第 2 镜开始秒数" }).fill("1.6");
	await edit.getByRole("textbox", { name: "第 2 镜画面" }).focus();
	assert.equal(
		await edit
			.getByRole("spinbutton", { name: "第 1 镜结束秒数" })
			.inputValue(),
		"1.6",
	);
	await board.getByRole("button", { name: "保存", exact: true }).click();
	const generate = board.getByRole("button", { name: "生成", exact: true });
	await generate.waitFor();
	assert.ok(
		scopedSearch.some(({ criteria }) => criteria.tags.includes(scopedTag)),
	);
	assert.match(await rows.first().innerText(), /验收第二规格/);
	assert.match(await rows.first().innerText(), /剪辣椒/);
	assert.match(await rows.first().innerText(), /1\.6s/);
	assert.match(await rows.first().innerText(), /辣椒切成段/);
	await rows
		.first()
		.getByRole("button", { name: "1 段候选", exact: true })
		.waitFor();
	assert.doesNotMatch(await rows.first().innerText(), /口播|强调|原片时码/);
	await generate.click();
	await board.waitFor({ state: "hidden" });
	const [generated] = await loadDrafts();
	assert.equal(generated.shots[0].skuId, scopedSku);
	assert.notEqual(generated.shots[1].skuId, scopedSku);
	assert.equal(generated.receipt.shots[0].segments[0].clipId, scopedClipId);
	// Regeneration must keep the selected clip available for property inspection.
	// Reopen a generated script and use the footer to regenerate, not just jump to its old scene.
	await openBoard();
	const footer = board.locator(".ad-footer");
	const editAction = footer.getByRole("button", { name: "编辑", exact: true });
	await editAction.click();
	assert.equal(await generate.count(), 0);
	await board
		.getByRole("table", { name: "编辑分镜脚本" })
		.getByRole("textbox", { name: "第 1 镜画面" })
		.fill("这行不保存");
	await footer.getByRole("button", { name: "取消", exact: true }).click();
	assert.match(await rows.first().innerText(), /剪辣椒/);
	await footer.getByRole("button", { name: "生成", exact: true }).click();
	await board.waitFor({ state: "hidden" });
	const [rebuilt] = await loadDrafts();
	assert.notEqual(rebuilt.receipt.sceneId, generated.receipt.sceneId);
	assert.equal(rebuilt.receipt.shots[0].segments[0].clipId, scopedClipId);

	const timeline = page.getByLabel("时间线", { exact: true });
	await timeline
		.getByText(/\.(?:mov|mp4)$/i)
		.first()
		.click();
	const propertyTabs = page.getByRole("tablist", { name: "属性分类" });
	await propertyTabs.getByRole("tab", { name: "视频属性" }).click();
	for (const name of ["变换", "音频", "速度", "混合"]) {
		await page
			.getByRole("region", { name, exact: true })
			.waitFor({ state: "attached" });
	}

	for (const [section, label] of [
		["蒙版", "暂无蒙版"],
		["特效", "暂无特效"],
	]) {
		await propertyTabs.getByRole("tab", { name: section, exact: true }).click();
		assert.equal(
			await page.getByRole("region", { name: "变换", exact: true }).count(),
			0,
		);
		const spacing = await page
			.getByRole("region", { name: section, exact: true })
			.getByRole("heading", { name: label })
			.evaluate((heading) => {
				const body = heading.parentElement.parentElement;
				const box = body.getBoundingClientRect();
				return {
					top: body.querySelector("svg").getBoundingClientRect().top - box.top,
					bottom:
						box.bottom -
						body.querySelector("button").getBoundingClientRect().bottom,
				};
			});
		assert.ok(
			spacing.top >= 16 && spacing.bottom >= 16,
			`${section} spacing: ${JSON.stringify(spacing)}`,
		);
	}

	await page.unroute("**/api/ad-library/catalog?**", scopedCatalog);
	// Repeated briefs in this chat update the existing script ID, even when
	// the earlier brief still has a pending clarification.
	await page.getByLabel("对话引擎").selectOption("local");
	const pending = await send(
		"根据这个项目的厨房剪刀素材，帮我起草一份 8 秒的广告脚本。",
	);
	assert.match(await pending.innerText(), /使用演示，还是外观展示/);
	const followup =
		"根据这个项目的厨房剪刀素材，帮我起草一份15秒的广告脚本，侧重使用演示。主推卖点：剪完便于冲洗";
	for (let attempt = 0; attempt < 2; attempt++) {
		const reply = await send(followup);
		const answer = /有现成的广告文案吗/.test(await reply.innerText()) ? await send("没有文案") : reply;
		assert.match(await answer.innerText(), /已更新当前脚本/);
		assert.equal(
			await answer.getByRole("button", { name: "查看分镜脚本" }).count(),
			1,
		);
	}
	const drafts = await loadDrafts();
	const newScripts = drafts.filter((task) => task.query === followup);
	assert.equal(drafts.length, 1);
	assert.equal(new Set(newScripts.map((task) => task.id)).size, 1);
	for (const task of newScripts) {
		const plannedSeconds = task.shots.reduce((total, shot) => total + shot.duration, 0);
		assert.equal(task.timing.targetSeconds, 15);
		assert.ok(Math.abs(task.timing.seconds - plannedSeconds) < 0.01);
		assert.ok(Math.abs(task.timing.difference - (task.timing.seconds - 15)) < 0.01);
		assert.ok(task.shots.some(shot => shot.timingBasis?.includes("采用文案")));
		assert.ok(task.shots.every((shot) => shot.selectedIds === null));
	}
	await page.reload({ waitUntil: "domcontentloaded" });
	await openBoard();
	await board.getByRole("button", { name: "生成", exact: true }).waitFor();
	await board.getByRole("button", { name: "关闭", exact: true }).click();
	await board.waitFor({ state: "hidden" });
	await sidebar.getByRole("button", { name: "新建对话", exact: true }).click();
	await page.getByText("请开始对话", { exact: true }).waitFor();
	await page.getByLabel("对话引擎").selectOption("local");
	const separateBrief = await send(
		"请为瑞士力康磁吸厨房剪刀起草一份12秒的广告脚本，侧重外观展示。主推卖点：剪刀收纳不占台面",
	);
	const separate = /有现成的广告文案吗/.test(await separateBrief.innerText()) ? await send("没有文案") : separateBrief;
	assert.match(await separate.innerText(), /已新建脚本/);
	const separateDrafts = await loadDrafts();
	assert.equal(separateDrafts.length, 2);
	assert.ok(
		separateDrafts.some(
			(task) => task.id === drafts[0].id && task.query === followup,
		),
	);
	await openBoard();
	const timingCells = board.locator(".ad-table tbody tr > td:first-child");
	assert.ok(
		await board.locator(".ad-table tbody td").evaluateAll((cells) =>
			cells.every((cell) => {
				const style = getComputedStyle(cell);
				return style.paddingTop === "24px" && style.paddingBottom === "24px";
			}),
		),
	);

	assert.equal(
		await board
			.locator(".ad-footer")
			.evaluate((footer) => getComputedStyle(footer).borderTopWidth),
		"0px",
	);
	for (const timing of await timingCells.allTextContents()) {
		assert.match(timing, /[0-9.]+–[0-9.]+s/);
		assert.doesNotMatch(timing, /定位|原计划|秒/);
	}
	await page.keyboard.press("Escape");
	await board.waitFor({ state: "hidden" });

	// Exit the editor after changing the timeline view, then reopen the saved project.
	const projectPath = new URL(page.url()).pathname;
	const zoom = page
		.getByLabel("时间线", { exact: true })
		.getByRole("slider", { name: "", exact: true });
	const previousZoom = await zoom.getAttribute("aria-valuenow");
	const zoomTrack = page
		.getByLabel("时间线", { exact: true })
		.locator("span.w-28");
	const trackBox = await zoomTrack.boundingBox();
	await zoomTrack.click({
		position: { x: trackBox.width * 0.75, y: trackBox.height / 2 },
	});
	const zoomValue = await zoom.getAttribute("aria-valuenow");
	assert.notEqual(zoomValue, previousZoom);
	await page.getByRole("button", { name: "更多操作" }).click();
	await page.getByRole("menuitem", { name: "退出项目" }).click();
	await page.waitForURL("**/projects");
	await page.locator(`a[href="${projectPath}"]`).first().click();
	await page.waitForURL(`**${projectPath}`);
	await zoom.waitFor();
	assert.ok(
		Math.abs(
			Number(await zoom.getAttribute("aria-valuenow")) - Number(zoomValue),
		) < 0.00001,
	);

	assert.deepEqual(fatal, []);
	console.log(
		JSON.stringify({
			focusClarifiedInChat: true,
			allCandidatesSelectedByDefault: true,
			candidateVideoSwitches: true,
			queryFailureRecovered: true,
			manualEmptyPersisted: true,
			emptySelectionPreservesDraft: true,
			choicesSurviveReload: true,
			approvedOrderWithImmutableHistory: true,
			oneScriptPerChat: true,
			separateChatsKeepSeparateScripts: true,
			editedAndRegenerated: true,
			skuLimitsTagSelectionAndCandidateQuery: true,
			videoPropertyTabs: true,
			candidateButtonUsesCheckedCount: true,
			pageErrors: fatal,
		}),
	);
}
try {
	await checkWorkbench();
} finally {
	await browser.close();
}
