// Run against the local workbench and its kitchen-scissors fixture.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const origin = process.env.OPENCUT_AD_ORIGIN || "http://127.0.0.1:3101";
const toolkit =
	process.env.OPENCUT_AD_TOOLKIT ||
	fileURLToPath(new URL("../../OpenFilm-Ads", import.meta.url));
const { chromium } = createRequire(
	resolve(toolkit, "packages/openfilm/package.json"),
)("playwright-core");

const catalogOnlyName = "IMG_9950.MOV";
const linkedMediaName = "IMG_5707.MP4";
const projects = [];
const pageErrors = [];
let cleanupAssets = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });

async function command(projectId, name, input = {}) {
	const url = new URL("/api/ad-library/command/" + name, origin);
	url.searchParams.set("projectId", projectId);
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input),
	});
	const json = await response.json();
	assert.equal(response.ok, true, `${name}: ${JSON.stringify(json)}`);
	return json;
}

async function createProject() {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 940 },
	});
	await context.addInitScript(() => {
		localStorage.setItem("hasSeenOnboarding", "true");
		localStorage.setItem("opencut-storage-persist-dismissed", "true");
	});
	const page = await context.newPage();
	page.on("pageerror", (error) => pageErrors.push(String(error)));
	await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "创建第一个项目" }).click();
	await page.waitForURL("**/editor/**");
	const id = new URL(page.url()).pathname.split("/").at(-1);
	projects.push(id);
	const media = page.getByRole("listbox", { name: "素材", exact: true });
	return { page, media, id };
}

async function remove(page, card) {
	await card.click({ button: "right" });
	await page.getByRole("menuitem", { name: "删除", exact: true }).click();
	await card.waitFor({ state: "detached" });
}

try {
	const { page, media, id } = await createProject();
	const { assets } = await command(id, "listAssets");
	const catalogOnly = assets.find(
		(asset) => asset.filename === catalogOnlyName,
	);
	const linked = assets.find((asset) => asset.filename === linkedMediaName);
	assert.ok(catalogOnly && linked, "fixture contains both original videos");
	cleanupAssets = [catalogOnly.assetId, linked.assetId];

	const catalogCard = media.getByRole("option", {
		name: catalogOnlyName,
		exact: true,
	});
	await catalogCard.waitFor();
	await remove(page, catalogCard);
	await page.keyboard.press(
		process.platform === "darwin" ? "Meta+z" : "Control+z",
	);
	await catalogCard.waitFor();
	await remove(page, catalogCard);

	const linkedCard = media.getByRole("option", {
		name: linkedMediaName,
		exact: true,
	});
	const addToTimeline = linkedCard.getByRole("button", {
		name: `将${linkedMediaName}添加到时间线`,
		exact: true,
	});
	await addToTimeline.click();
	// The same add button is available on both catalog and project media cards.
	// Wait for insertion so deletion is exercised on the linked project copy.
	await page
		.getByLabel("时间线", { exact: true })
		.getByText(linkedMediaName, { exact: true })
		.waitFor();
	assert.equal(await linkedCard.count(), 1);
	await remove(page, linkedCard);

	const available = await command(id, "listAssets");
	for (const assetId of cleanupAssets) {
		assert.ok(!available.assets.some((asset) => asset.assetId === assetId));
	}
	const catalog = await fetch(
		origin + "/api/ad-library/catalog?projectId=" + encodeURIComponent(id),
	).then((response) => response.json());
	assert.ok(
		!catalog.clips.some((clip) => cleanupAssets.includes(clip.sourceAssetId)),
	);

	await page.reload({ waitUntil: "domcontentloaded" });
	await media.waitFor();
	assert.equal(await catalogCard.count(), 0);
	assert.equal(await linkedCard.count(), 0);

	const other = await createProject();
	assert.notEqual(other.id, id);
	await other.media
		.getByRole("option", { name: catalogOnlyName, exact: true })
		.waitFor();
	await other.media
		.getByRole("option", { name: linkedMediaName, exact: true })
		.waitFor();
	assert.deepEqual(pageErrors, []);
	console.log(
		JSON.stringify({
			catalogOnlyCanBeDeleted: true,
			undoRestoresCatalogCard: true,
			linkedAssetDoesNotReappear: true,
			deletionSurvivesReload: true,
			removedFromCurrentProjectCandidates: true,
			otherProjectStillShowsAssets: true,
		}),
	);
} finally {
	try {
		if (projects.length && cleanupAssets.length) {
			await command(projects[0], "setProjectAssetsExcluded", {
				assetIds: cleanupAssets,
				excluded: false,
			});
		}
	} finally {
		await browser.close();
	}
}
