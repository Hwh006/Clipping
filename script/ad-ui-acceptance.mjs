// Real Chrome UI checks for T22–T25. The material API uses a temporary library; the sound catalogue uses one synthetic search result.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { initializeHome } from "./ad-library/seed.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const origin = process.env.OPENCUT_AD_ORIGIN || "http://127.0.0.1:3101";
const output =
	process.env.OPENCUT_UI_EVIDENCE || join(repo, "docs/v0.2/evidence/ui");
const scratch = await mkdtemp(join(tmpdir(), "classic-ui-acceptance-"));
const suite = process.argv[2] ?? "all";
assert.ok(["layout", "editing", "panels", "all"].includes(suite));
const results = { origin, tests: {}, viewport: { width: 1440, height: 940 } };
const audioFile = "有声色条.mp4",
	silentFile = "静音色条.mp4";
let browser, page;
async function step(id, check) {
	const family = ["C24.1", "C24.2", "C24.3", "C23.3"].includes(id)
		? "editing"
		: "layout";
	if (suite === "panels" ? id !== "C24.3" : suite !== "all" && family !== suite)
		return;
	console.log(id);
	results.tests[id] = await check();
}
async function eventually(read, ok, description) {
	const until = Date.now() + 18000;
	let value;
	do {
		value = await read();
		if (ok(value)) return value;
		await delay(120);
	} while (Date.now() < until);
	throw Error(description + " " + JSON.stringify(value)?.slice(0, 1400));
}
async function projectRecord() {
	return page.evaluate(async () => {
		const id = location.pathname.split("/").pop();
		const db = await new Promise((resolve, reject) => {
			const q = indexedDB.open("video-editor-projects");
			q.onsuccess = () => resolve(q.result);
			q.onerror = () => reject(q.error);
		});
		try {
			return await new Promise((resolve, reject) => {
				const q = db.transaction("projects").objectStore("projects").get(id);
				q.onsuccess = () => resolve(q.result);
				q.onerror = () => reject(q.error);
			});
		} finally {
			db.close();
		}
	});
}
async function clipState(name) {
	const project = await projectRecord();
	const t = project.scenes.find((s) => s.id === project.currentSceneId).tracks;
	return [t.main, ...t.overlay, ...t.audio]
		.flatMap((t) => t.elements)
		.find((e) => e.name === name);
}
function pngSample(png) {
	return execFileSync(
		ffmpeg,
		[
			"-v",
			"error",
			"-i",
			"pipe:0",
			"-vf",
			"scale=24:24:flags=area",
			"-frames:v",
			"1",
			"-pix_fmt",
			"rgb24",
			"-f",
			"rawvideo",
			"pipe:1",
		],
		{ input: png },
	);
}
function difference(a, b) {
	return a.reduce((sum, x, i) => sum + Math.abs(x - b[i]), 0) / a.length;
}
try {
	await mkdir(output, { recursive: true });
	const dir = join(scratch, "library");
	await initializeHome(dir, join(scratch, "empty-fixture"), false);
	process.env.OPENCUT_AD_HOME = dir;
	const { handle } = await import("./ad-library/local-library.mjs");
	for (const [name, sound] of [
		[audioFile, true],
		[silentFile, false],
	]) {
		const tone = sound
			? [
					"-f",
					"lavfi",
					"-i",
					"sine=frequency=600:sample_rate=44100",
					"-c:a",
					"aac",
				]
			: [];
		execFileSync(ffmpeg, [
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			"smptebars=size=320x180:rate=24",
			...tone,
			"-t",
			"2",
			"-pix_fmt",
			"yuv420p",
			"-c:v",
			"libx264",
			"-threads",
			"1",
			join(scratch, name),
		]);
	}
	browser = await chromium.launch({ channel: "chrome", headless: true });
	results.browser = browser.version();
	const ctx = await browser.newContext({
		viewport: results.viewport,
		locale: "zh-CN",
	});
	await ctx.routeWebSocket(/\/_next\/webpack-hmr/, () => {});
	await ctx.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	await ctx.route("**/api/ad-library/**", async (route) => {
		const req = route.request(),
			url = new URL(req.url());
		const res = await handle(
			new Request(url, {
				method: req.method(),
				headers: { ...req.headers(), host: url.host },
				body: req.postDataBuffer() || undefined,
			}),
			url.pathname.slice("/api/ad-library/".length).split("/"),
		);
		await route.fulfill({
			status: res.status,
			headers: Object.fromEntries(res.headers),
			body: Buffer.from(await res.arrayBuffer()),
		});
	});
	page = await ctx.newPage();
	page.setDefaultTimeout(20000);
	const errors = [];
	page.on("pageerror", (e) => {
		errors.push(String(e));
		console.error("Uncaught browser error:", e.message);
	});
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**", { waitUntil: "commit" });
	const projectUrl = page.url();
	const bar = page.getByRole("banner", { name: "项目栏" });
	const nameButton = bar.getByTitle("修改项目名称");
	const nameInput = bar.getByRole("textbox", { name: "项目名称" });
	const plus = bar.getByRole("button", { name: "新建项目", exact: true });
	const button = (name) => page.getByRole("button", { name, exact: true });
	const tab = (name) => page.getByRole("tab", { name, exact: true });
	const chat = page.getByRole("complementary", { name: "剪辑 Agent 对话" });
	const input = chat.getByLabel("给剪辑 Agent 发消息");
	const timeline = page.getByLabel("时间线", { exact: true });
	const canvas = page.locator(".absolute.block.border > canvas").first();
	const clip = (name) => timeline.getByText(name, { exact: true }).first();
	const scrubNumber = async (label, value) => {
		const field = page.getByRole("textbox", { name: label, exact: true });
		await field.fill(String(value));
		await field.press("Tab");
	};
	const reload = async () => {
		const response = await page.goto(projectUrl, {
			waitUntil: "domcontentloaded",
		});
		assert.equal(response?.status(), 200, "Reopening " + projectUrl);
		await nameButton.waitFor();
	};
	const frame = async (name) => {
		const image = await canvas.screenshot({
			path: join(output, name + ".png"),
		});
		return pngSample(image);
	};
	async function send(text) {
		const done = chat.locator('[data-role="assistant"][data-state="done"]');
		const count = await done.count();
		await input.fill(text);
		await chat.getByRole("button", { name: "发送消息" }).click();
		await done.nth(count).waitFor();
		return done.nth(count).locator(".ad-chat-text").innerText();
	}
	async function geometry() {
		return page.evaluate(() => {
			const box = (el) => {
				const { x, y, width, height } = el.getBoundingClientRect();
				return { x, y, width, height };
			};
			const info = (el) => {
				const vertical = el.dataset.panelGroupDirection === "horizontal";
				const p = el.previousElementSibling,
					n = el.nextElementSibling,
					r = box(el),
					s = getComputedStyle(el),
					hit = getComputedStyle(el, "::after");
				const left = box(p),
					right = box(n);
				const edge = (child) => {
					const panel = child.firstElementChild;
					if (!panel) return null;
					const style = getComputedStyle(panel);
					return {
						widths: [
							style.borderTopWidth,
							style.borderRightWidth,
							style.borderBottomWidth,
							style.borderLeftWidth,
						],
						radius: style.borderRadius,
					};
				};
				return {
					rect: r,
					direction: vertical ? "vertical" : "horizontal",
					color: s.backgroundColor,
					hitTarget: vertical ? hit.width : hit.height,
					gap: vertical
						? right.x - left.x - left.width
						: right.y - left.y - left.height,
					before: edge(p),
					after: edge(n),
				};
			};
			const bar = document.querySelector('header[aria-label="项目栏"]');
			const bs = getComputedStyle(bar);
			return {
				dark: document.documentElement.classList.contains("dark"),
				header: box(bar),
				headerLine: [bs.borderBottomWidth, bs.borderBottomColor],
				assetsLine: getComputedStyle(document.querySelector(".editor-assets-divider")).backgroundColor,
				chat: box(document.querySelector(".ad-conversation")),
				timeline: box(document.querySelector('[aria-label="时间线"]')),
				input: box(document.querySelector(".ad-chat-input textarea")),
				dividers: [...document.querySelectorAll(".editor-divider")].map(info),
			};
		});
	}
	const near = (a, b) => Math.abs(a - b) <= 0.03;
	function assertEdges(g) {
		const color = g.dark ? "rgb(0, 0, 0)" : "rgb(222, 222, 222)";
		assert.deepEqual(g.headerLine, ["1px", color]);
		assert.equal(g.assetsLine, color);
		assert.equal(g.dividers.length, 4);
		for (const d of g.dividers) {
			assert.equal(Math.min(d.rect.width, d.rect.height), 1);
			assert.equal(d.color, color);
			assert(near(d.gap, 1), JSON.stringify(d));
			assert(parseFloat(d.hitTarget) > 1);
			for (const side of [d.before, d.after])
				assert.ok(
					side.widths.every((w) => w === "0px"),
					JSON.stringify(d),
				);
		}
		assert(
			g.input.height > 0 &&
				g.input.x >= g.chat.x &&
				g.input.y + g.input.height <= g.chat.y + g.chat.height,
		);
	}
	await nameButton.waitFor();
	await step("C22.1", async () => {
		const g = await geometry();
		assert.equal(g.chat.y, g.header.y + g.header.height);
		assert.equal(g.chat.x + g.chat.width, 1440);
		assert.equal(g.chat.y + g.chat.height, 940);
		assert(near(g.chat.x - (g.timeline.x + g.timeline.width), 1));
		await page.screenshot({ path: join(output, "workspace.png") });
		return g;
	});
	await step("C23.1", async () => {
		const n = await nameButton.boundingBox(),
			p = await plus.boundingBox();
		assert(p.x >= n.x + n.width);
		assert.equal((await bar.boundingBox()).height, 44);
		assert.equal(await bar.locator("img,input").count(), 0);
		await button("更多操作").click();
		await page.getByRole("menuitem", { name: "退出项目" }).waitFor();
		await page.keyboard.press("Escape");
		await button("导出").click();
		await page.getByRole("dialog").waitFor();
		await page.keyboard.press("Escape");
		return {
			name: n,
			plus: p,
			more: "退出项目",
			exportDialog: true,
			header: await bar.evaluate((el) =>
				el.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, "<svg/>"),
			),
		};
	});
	await step("C23.2", async () => {
		const names = ["UI Enter", "UI 失焦"];
		for (const [i, name] of names.entries()) {
			await nameButton.click();
			await nameInput.fill(name);
			if (i === 0) await nameInput.press("Enter");
			else await input.click();
			await bar
				.getByRole("button", { name: "修改项目名称，当前为" + name })
				.waitFor();
			await reload();
			assert.equal(await nameButton.innerText(), name);
			assert.equal((await projectRecord()).metadata.name, name);
		}
		for (const [draft, key] of [
			["取消此名", "Escape"],
			["   ", "Enter"],
		]) {
			await nameButton.click();
			await nameInput.fill(draft);
			await nameInput.press(key);
			await reload();
			assert.equal(await nameButton.innerText(), names[1]);
		}
		return { persisted: names, afterEscAndBlank: await nameButton.innerText() };
	});
	await page.getByLabel("对话引擎").selectOption("local");
	await step("C22.2", async () => {
		const feed = chat.getByRole("log", { name: "对话消息" });
		const first = await send(
			"工作台能做什么？\n" + "验收历史记录\n".repeat(75),
		);
		assert.ok(first.trim().length > 0);
		const before = await geometry();
		const h = await page
			.getByRole("separator", { name: "调整时间线高度" })
			.boundingBox();
		await page.mouse.move(h.x + h.width / 2, h.y + 0.5);
		await page.mouse.down();
		await page.mouse.move(h.x + h.width / 2, h.y - 79.5, { steps: 12 });
		await page.mouse.up();
		const after = await geometry();
		assert.deepEqual(after.chat, before.chat);
		assert.equal(after.timeline.width, before.timeline.width);
		assert(
			Math.abs(after.timeline.y - before.timeline.y + 80) < 3,
			JSON.stringify({ before: before.timeline, after: after.timeline }),
		);
		await feed.hover();
		await page.mouse.wheel(0, 4000);
		const bottom = await eventually(
			() => feed.evaluate((el) => el.scrollTop),
			(y) => y > 100,
			"cannot scroll history down",
		);
		const top = await eventually(
			async () => {
				await feed.hover({ position: { x: 20, y: 50 } });
				await page.mouse.wheel(0, -600);
				await delay(100);
				return feed.evaluate((el) => el.scrollTop);
			},
			(y) => y === 0,
			"cannot scroll to first message",
		);
		const scroll = {
			bottom,
			top,
			height: await feed.evaluate((el) => el.clientHeight),
		};
		assert(scroll.bottom > scroll.top);
		const next = await send("导出当前版");
		assert.match(next, /导出/);
		return {
			before: { chat: before.chat, timeline: before.timeline },
			after: { chat: after.chat, timeline: after.timeline },
			scroll,
			first,
			next,
		};
	});
	await step("C25.1", async () => {
		const g = await geometry();
		assertEdges(g);
		return g;
	});
	await step("C25.2", async () => {
		const dividers = page.locator(".editor-divider"),
			moved = [];
		for (let i = 0; i < (await dividers.count()); i++) {
			const d = dividers.nth(i),
				r = await d.boundingBox(),
				x = r.x + r.width / 2,
				y = r.y + r.height / 2;
			const vertical = r.width === 1;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + (vertical ? 20 : 0), y + (vertical ? 0 : 20), {
				steps: 6,
			});
			await page.mouse.up();
			const now = await d.boundingBox();
			assert(Math.abs(vertical ? now.x - r.x : now.y - r.y) > 12);
			const g = await geometry();
			assertEdges(g);
			moved.push({ index: i, from: r, to: now, ...g.dividers[i] });
		}
		await page.screenshot({ path: join(output, "dividers-dragged.png") });
		return moved;
	});
	async function importVideo(name) {
		await button("媒体").click();
		await button("导入").waitFor();
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			button("导入").click(),
		]);
		await chooser.setFiles(join(scratch, name));
		await button("关闭素材详情").click();
		await button("将" + name + "添加到时间线")
			.first()
			.click();
		await clip(name).click();
	}
	if (suite === "all" || suite === "editing") await importVideo(audioFile);
	const groups = () =>
		page
			.locator("[data-section]")
			.evaluateAll((es) =>
				es
					.filter((e) => e.getBoundingClientRect().height > 0)
					.map((e) => e.dataset.section),
			);
	await step("C24.1", async () => {
		await tab("视频属性").click();
		const initialGroups = await groups();
		assert(initialGroups.includes("audio"));
		const original = await frame("preview-original");
		await scrubNumber("水平位置", 24);
		await tab("特效").click();
		await button("打开特效面板").click();
		const card = page
			.locator('[draggable="true"]')
			.filter({ has: page.locator("canvas") })
			.first();
		await card.dragTo(clip(audioFile));
		await page.getByLabel("强度", { exact: true }).waitFor();
		await scrubNumber("强度", 35);
		await tab("蒙版").click();
		await page.locator('button[aria-label="添加蒙版"]').click();
		await page.getByRole("menuitem", { name: "矩形", exact: true }).click();
		await tab("视频属性").click();
		const changed = await eventually(
			() => clipState(audioFile),
			(e) =>
				e?.effects?.[0]?.params.intensity === 35 &&
				e?.masks?.[0]?.type === "rectangle",
			"video effects and mask were not saved",
		);
		const saved = await frame("preview-edited");
		await reload();
		await clip(audioFile).click();
		await tab("视频属性").click();
		assert.equal(
			await page
				.getByRole("textbox", { name: "水平位置", exact: true })
				.inputValue(),
			"24",
		);
		await tab("特效").click();
		assert.equal(
			await page
				.getByRole("textbox", { name: "强度", exact: true })
				.inputValue(),
			"35",
		);
		await tab("蒙版").click();
		await button("Remove 矩形 mask").waitFor();
		await tab("视频属性").click();
		const reopened = await clipState(audioFile);
		assert.deepEqual(changed, reopened);
		const restored = await frame("preview-reopened"),
			editDelta = difference(original, saved),
			reopenDelta = difference(saved, restored);
		assert(
			editDelta > 3 && reopenDelta < editDelta / 3,
			`preview edit=${editDelta}, reopen=${reopenDelta}`,
		);
		return {
			elementId: reopened.id,
			initialGroups,
			params: reopened.params,
			effects: reopened.effects,
			masks: reopened.masks,
			previewMeanAbsolutePixelDifference: {
				edit: editDelta,
				reopen: reopenDelta,
			},
		};
	});
	await step("C23.3", async () => {
		const original = await clipState(audioFile),
			ids = [projectUrl.split("/").pop()];
		await page.evaluate(() => {
			const oldId = location.pathname.split("/").pop();
			const put = IDBObjectStore.prototype.put;
			IDBObjectStore.prototype.put = function (value, ...rest) {
				if (
					this.name === "projects" &&
					value?.metadata?.id !== oldId &&
					value?.metadata?.name === "新建项目"
				) {
					IDBObjectStore.prototype.put = put;
					throw new DOMException("UI验收新项目存储故障", "QuotaExceededError");
				}
				return put.call(this, value, ...rest);
			};
		});
		await plus.click();
		await page.getByText("新建项目失败", { exact: true }).waitFor();
		assert.equal(page.url(), projectUrl);
		assert.deepEqual(await clipState(audioFile), original);
		await nameButton.click();
		await nameInput.fill("UI 故障后可编辑");
		await nameInput.press("Enter");
		await bar
			.getByRole("button", { name: "修改项目名称，当前为UI 故障后可编辑" })
			.waitFor();
		for (let i = 0; i < 2; i++) {
			const previous = page.url();
			await plus.click();
			await page.waitForURL(
				(u) => u.href !== previous && u.pathname.startsWith("/editor/"),
				{ waitUntil: "commit" },
			);
			await bar
				.getByRole("button", { name: "修改项目名称，当前为新建项目" })
				.waitFor();
			ids.push(page.url().split("/").pop());
		}
		assert.equal(new Set(ids).size, 3);
		await page.goto(projectUrl, { waitUntil: "domcontentloaded" });
		await nameButton.waitFor();
		assert.equal(await nameButton.innerText(), "UI 故障后可编辑");
		assert.deepEqual(await clipState(audioFile), original);
		return {
			ids,
			restoredName: await nameButton.innerText(),
			elementId: original.id,
			failedCreation: "QuotaExceededError",
		};
	});
	await step("C24.2", async () => {
		const previous = await clipState(audioFile);
		await importVideo(silentFile);
		await tab("视频属性").click();
		const silent = await groups();
		assert.deepEqual(silent, ["transform", "speed", "blending"]);
		await scrubNumber("水平位置", 55);
		await button("文字").click();
		await button("将默认文字添加到时间线").click();
		await clip("默认文字").click();
		const text = await groups();
		assert.deepEqual(text, ["text", "transform", "blending"]);
		const content = page.locator('[data-section="text"] textarea');
		await content.fill("仅改文字");
		await content.press("Tab");
		await clip(silentFile).click({ modifiers: ["Shift"] });
		await page.getByText("2 个元素已选中").waitFor();
		assert.equal(await tab("视频属性").count(), 0);
		await clip(silentFile).click({ modifiers: ["Shift"] });
		await clip("仅改文字").click({ modifiers: ["Shift"] });
		await page.getByText("尚未选择元素").waitFor();
		assert.equal(await tab("视频属性").count(), 0);
		await eventually(
			() => clipState(silentFile),
			(v) => v?.params?.["transform.positionX"] === 55,
			"silent clip position did not persist",
		);
		assert.deepEqual(await clipState(audioFile), previous);
		const project = await projectRecord();
		const subtitles = project.scenes.flatMap((scene) =>
			scene.tracks.overlay.flatMap((track) =>
				track.elements.filter((el) => el.type === "text"),
			),
		);
		assert.equal(subtitles.length, 1);
		assert.equal(subtitles[0].params.content, "仅改文字");
		return {
			silent,
			text,
			multiple: "2 个元素已选中",
			empty: "尚未选择元素",
			unchangedVideo: previous.id,
		};
	});
	await step("C24.3", async () => {
		let descriptionRequests = 0;
		await ctx.route("**/api/ad-script", async (route) => {
			const payload = route.request().postDataJSON();
			if (payload?.action !== "describe_product_images") return route.continue();
			assert.deepEqual(Object.keys(payload).sort(), ["action", "images"]);
			assert.equal(payload.images.length, 1);
			assert.match(payload.images[0].dataUrl, /^data:image\/jpeg;base64,/);
			descriptionRequests++;
			return route.fulfill({ json: { description: "画面可见金属刀头和带颜色的握柄。" } });
		});
		await button("商品管理").click();
		await tab("商品档案").click();
		await button("新增商品").click();
		for (const [label, value] of [
			["商品名称", "界面证据商品"],
			["商品类型", "厨房工具"],
			["核心卖点", "易握\n便于清洁"],
		])
			await page.getByLabel(label, { exact: true }).fill(value);
		for (const label of ["解决的问题", "功能", "用途"])
			assert.equal(await page.getByLabel(label, { exact: true }).count(), 0);
		assert.equal(await button("用 AI 根据图片生成描述").isDisabled(), true);
		await page.getByLabel("上传商品图片或资料").setInputFiles({
			name: "商品图.png",
			mimeType: "image/png",
			buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMsXhPEgA0wYRUdtBIAJJ4BgaDQZPkAAAAASUVORK5CYII=", "base64"),
		});
		await page.getByRole("img", { name: "商品图.png" }).waitFor();
		assert.equal(descriptionRequests, 0);
		await button("用 AI 根据图片生成描述").click();
		await page.waitForFunction(() => document.querySelector('textarea[name="basicInfo"]')?.value.includes("金属刀头"));
		assert.equal(descriptionRequests, 1);
		await button("保存商品").click();
		const item = page.getByRole("list", { name: "商品档案列表" }).getByRole("button", { name: /界面证据商品/ });
		await item.getByText("厨房工具").waitFor();
		await item.click();
		assert.equal(await page.getByLabel("核心卖点", { exact: true }).inputValue(), "易握\n便于清洁");
		assert.equal(await page.getByLabel("商品描述", { exact: true }).inputValue(), "画面可见金属刀头和带颜色的握柄。");
		const photo = page.getByRole("img", { name: "商品图.png" });
		await photo.waitFor();
		await photo.evaluate((element) => element.decode());
		await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
		await tab("商品规格").click();
		await button("新增规格").click();
		await page.getByLabel("规格名称").fill("短柄");
		await button("保存规格").click();
		await page
			.getByRole("list", { name: "商品规格列表" })
			.getByText("短柄")
			.waitFor();
		await tab("商品档案").click();
		assert.equal(
			await page
				.getByRole("list", { name: "商品档案列表" })
				.getByText("短柄")
				.count(),
			0,
		);
		// Exercise the built-in collections without relying on the external sound-search API.
		await ctx.route("**/api/sounds/search?**", (route) =>
			route.fulfill({
				json: {
					count: 1,
					next: null,
					results: [
						{
							id: 7120,
							name: "UI 测试音效",
							description: "仅用于本机收藏验证的音效",
							url: origin + "/ui-test-sound",
							filesize: 44100,
							type: "wav",
							channels: 1,
							bitrate: 705600,
							bitdepth: 16,
							samplerate: 44100,
							created: "2026-11-21T00:00:00Z",
							ratingCount: 1,
							username: "UI 验收",
							duration: 1,
							tags: [],
							license: "CC0",
							downloads: 1,
							rating: 5,
						},
					],
				},
			}),
		);
		await button("声音").click();
		await tab("音效").click();
		await page.getByTitle("收藏声音").click();
		await page.getByTitle("取消收藏").waitFor();
		await tab("已收藏").click();
		await page.getByText("UI 测试音效", { exact: true }).waitFor();
		await page.getByTitle("取消收藏").click();
		await page.getByText("暂无收藏的声音").waitFor();
		await tab("音效").click();
		await page.getByTitle("收藏声音").waitFor();
		await button("贴纸").click();
		await tab("旗帜").click();
		await tab("形状").click();
		await button("将矩形添加到时间线").click();
		await clip("矩形").waitFor();
		await tab("全部").click();
		await tab("形状").click();
		await button("将矩形添加到时间线").waitFor();
		await button("媒体").click();
		await button("更多媒体操作").click();
		await page.getByRole("menuitem", { name: "查找片段" }).click();
		const toolsDialog = page.getByRole("dialog", { name: "素材工具" });
		await toolsDialog.getByLabel("商品规格").selectOption({ index: 1 });
		await toolsDialog.getByPlaceholder("例如：剪鱼").fill("无匹配测试");
		await toolsDialog.getByRole("button", { name: "查找片段" }).click();
		const emptyResult = toolsDialog.getByRole("heading", {
			name: "已查素材中没有匹配片段",
		});
		await emptyResult.waitFor();
		await toolsDialog.getByRole("tab", { name: "解析设置" }).click();
		await toolsDialog.getByLabel("素材解析模型").selectOption({ index: 0 });
		await toolsDialog.getByRole("button", { name: "保存解析设置" }).click();
		await toolsDialog.getByText(/已保存 ·/).waitFor();
		await toolsDialog.getByRole("tab", { name: "查找片段" }).click();
		assert.equal(
			await toolsDialog.getByPlaceholder("例如：剪鱼").inputValue(),
			"无匹配测试",
		);
		await emptyResult.waitFor();
		await page.keyboard.press("Escape");
		await button("更多媒体操作").click();
		await page.getByRole("menuitem", { name: "解析设置" }).click();
		assert.equal(
			await toolsDialog
				.getByRole("tab", { name: "解析设置" })
				.getAttribute("aria-selected"),
			"true",
		);
		await page.screenshot({ path: join(output, "media-tools.png") });
		await page.keyboard.press("Escape");
		await button("设置").click();
		await tab("项目信息").click();
		await page.getByText("帧率", { exact: true }).waitFor();
		const select = page.getByRole("combobox").first();
		await select.click();
		await page.getByRole("option", { name: /24/ }).first().click();
		await tab("背景").click();
		await button("颜色").click();
		const bg = page.getByRole("button", { name: /^选择背景 #/ }).nth(2);
		const color = (await bg.getAttribute("aria-label")).split(" ").pop();
		await bg.click();
		await tab("项目信息").click();
		await select.waitFor();
		const saved = await eventually(
			projectRecord,
			(r) => r.settings.background.color.toLowerCase() === color.toLowerCase(),
			"background save",
		);
		assert(
			Math.abs(
				saved.settings.fps.numerator / saved.settings.fps.denominator - 24,
			) < 0.1,
		);
		return {
			sounds: "音效收藏、在已收藏取消",
			stickers: "旗帜 / 形状 / 全部，矩形已加入时间线",
			product: "界面证据商品",
			sku: "短柄",
			projectFps: saved.settings.fps,
			background: saved.settings.background,
		};
	});
	assert.deepEqual(errors, []);
	results.pageErrors = errors;
	await writeFile(
		join(output, suite === "all" ? "results.json" : suite + ".json"),
		JSON.stringify(results, null, 2) + "\n",
	);
	console.log(Object.keys(results.tests).length + " UI checks passed", output);
} catch (error) {
	console.error(error, page?.url());
	if (page)
		console.error(
			(
				await page
					.locator("body")
					.innerText()
					.catch(() => "")
			).slice(-2600),
		);
	process.exitCode = 1;
} finally {
	await browser?.close();
	await rm(scratch, { recursive: true, force: true });
}
