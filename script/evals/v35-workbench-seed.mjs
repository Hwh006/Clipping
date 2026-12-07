// Create a reusable baseline in a new Chrome profile. Runtime trials clone this profile.
import assert from "node:assert/strict";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import {
	buildElementFromMedia,
	buildTextElement,
} from "../../apps/web/src/timeline/element-utils";
import { buildEmptyTrack } from "../../apps/web/src/timeline/placement/track-factory";
import {
	TICKS_PER_SECOND,
	ZERO_MEDIA_TIME,
} from "../../apps/web/src/wasm/media-time";
import { openFixtureWorkbench } from "./v35-fixture-browser.mjs";
import { goldenLines, seedProjectCase } from "./v35-project-fixture.mjs";

const [profileArg] = process.argv.slice(2);
const {
	OPENCUT_AD_ORIGIN: server,
	OPENCUT_FIXTURE_ORIGIN: original = server,
	OPENCUT_LIBRARY_DB: dbPath,
} = process.env;
if (!profileArg || !server || !dbPath)
	throw Error(
		"用法：指定 OPENCUT_AD_ORIGIN 和 OPENCUT_LIBRARY_DB，传入新建隔离 profile 的路径。",
	);
assert.ok((await stat(dbPath)).isFile(), "素材库数据库不存在");
const userDatabase = join(
	homedir(),
	"Library/Application Support/OpenCut/AdLibrary/ad.sqlite",
);
const userPath = await realpath(userDatabase).catch((error) => {
	if (error.code !== "ENOENT") throw error;
	return userDatabase;
});
assert.notEqual(await realpath(dbPath), userPath, "请使用隔离素材库副本");
const destination = resolve(profileArg);
// Exclusive creation prevents accidentally opening or removing a user's profile.
await mkdir(destination, { mode: 0o700 });
let projectId;
try {
	const { page, close } = await openFixtureWorkbench({
		server,
		original,
		existingProfile: destination,
	});
	try {
		await page.addInitScript(() => {
			localStorage.setItem("hasSeenOnboarding", "true");
			localStorage.setItem("opencut-storage-persist-dismissed", "true");
		});
		await page.goto(new URL("/projects", original).href, {
			waitUntil: "domcontentloaded",
		});
		await page
			.getByRole("button", { name: "创建第一个项目" })
			.click({ timeout: 120000 });
		await page.waitForURL("**/editor/**");
		await page.getByLabel("给剪辑 Agent 发消息").waitFor({ timeout: 90000 });
		projectId = new URL(page.url()).pathname.split("/").pop();
		const seed = await seedProjectCase(page, {
			projectId,
			dbPath,
			editorDefaults: {
				picture: buildElementFromMedia({
					mediaType: "video",
					mediaId: "seed",
					name: "验收画面",
					duration: TICKS_PER_SECOND,
					startTime: ZERO_MEDIA_TIME,
				}),
				caption: buildTextElement({ raw: {}, startTime: ZERO_MEDIA_TIME }),
				track: buildEmptyTrack({
					id: crypto.randomUUID(),
					type: "text",
					name: "字幕",
				}),
			},
		});
		const saved = await page.evaluate(async ({ projectId, taskId }) => {
			const read = (req) =>
				new Promise((ok, no) => {
					req.onsuccess = () => ok(req.result);
					req.onerror = () => no(req.error);
				});
			const db = await read(indexedDB.open("opencut-ad-storyboards"));
			try {
				const store = db
					.transaction("storyboardWrites")
					.objectStore("storyboardWrites");
				const [version, keys] = await Promise.all([
					read(store.get(["semantic-version", projectId, taskId, 1])),
					read(store.getAllKeys()),
				]);
				return {
					copy: version.arrangement.copy.text,
					rows: version.segmentElements.length,
					sceneId: version.sceneId,
					records: keys.map((key) => key[0]).sort(),
				};
			} finally {
				db.close();
			}
		}, seed);
		assert.equal(saved.copy, goldenLines.join("\n"));
		assert.equal(saved.rows, goldenLines.length);
		assert.equal(saved.sceneId, seed.sceneId);
		assert.deepEqual(saved.records, [
			"semantic-copy-revision",
			"semantic-publication",
			"semantic-run",
			"semantic-version",
			"semantic-version-count",
		]);
	} finally {
		await close();
	}
} catch (error) {
	await rm(destination, { recursive: true, force: true });
	throw error;
}
process.stdout.write(projectId + "\n");
