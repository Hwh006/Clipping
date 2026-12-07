// Golden starting state only. Real user messages, model calls, selection and saves run through the workbench afterwards.
import assert from "node:assert/strict";
import { readdir, stat, readFile, unlink } from "node:fs/promises";
import { cloneFixture } from "./v35-fixture-browser.mjs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const goldenLines = [
	"它在开合结构上做了弹簧助力的",
	"这样剪食材的时候就轻松多了不用反复使劲捏",
	"处理鸡肉、鱼蟹这些食材也更顺手",
	"最聪明的是它还做了自磨刃设计",
];
export async function seedProjectCase(
	page,
	{
		projectId,
		dbPath,
		lines = goldenLines,
		variant = "base",
		fault,
		editorDefaults,
	},
) {
	const library = new DatabaseSync(dbPath, { readOnly: true });
	let selections, frames, originalFiles;
	try {
		const receipts = library
			.prepare(
				"select receipt from opencut_semantic_selection order by rowid desc",
			)
			.all()
			.map((r) => JSON.parse(r.receipt));
		originalFiles = library
			.prepare(
				"select assetId,filename,mediaRef,publishedRunId from ad_asset where publishedRunId is not null",
			)
			.all();
		const second = receipts.find(
			(r) =>
				r.pictures?.length === 2 &&
				r.pictures.every((p) => p.source.sourceName === "IMG_3417.MP4") &&
				r.protocol === "v3.3",
		);
		const first = receipts.find(
			(r) =>
				r.taskId === second?.taskId &&
				r.pictures[0]?.source.sourceName === "IMG_5073..MP4",
		);
		assert.ok(
			first && second,
			"The real two-line material receipt is required.",
		);
		if (variant === "production") {
			const display = receipts.find((r) => {
				if (r.protocol !== "v3.3" || r.pictures?.length !== 1) return false;
				const { source, evidence } = r.pictures[0];
				return source.sourceName === "IMG_5079..MP4" &&
					Math.round((source.sourceOut - source.sourceIn) * 120000) >= 4 * 120000 &&
					evidence?.length && originalFiles.some(file =>
						file.assetId === source.assetId && file.publishedRunId === source.publishedRunId);
			});
			assert.ok(
				display,
				"缺少 IMG_5079..MP4 当前发布版本连续 4 秒的 N4 单画面查证，请按验收文档「复现入口」在隔离工作台查证。",
			);
			selections = [display, first];
		} else selections = [first, second];
		frames = library
			.prepare(
				"select runId,atSec,ref from ad_frame where runId in (select publishedRunId from ad_asset where publishedRunId is not null)",
			)
			.all();
	} finally {
		library.close();
	}
	const profile = page.context().fixtureProfile;
	if (!profile)
		throw Error("Use an isolated copy created by openFixtureWorkbench.");
	const markers = await page.evaluate(
		async ({ projectId, files }) => {
			const root = await navigator.storage.getDirectory(),
				folder = await root.getDirectoryHandle("media-files-" + projectId, {
					create: true,
				});
			const result = [];
			for (const { assetId } of files) {
				const key = "golden-" + assetId,
					marker = "OpenCut read-only test media " + crypto.randomUUID();
				const h = await folder.getFileHandle(key, { create: true });
				if ((await h.getFile()).size > 150) continue;
				const out = await h.createWritable();
				await out.write(marker);
				await out.close();
				result.push({ key, marker, assetId });
			}
			return result;
		},
		{ projectId, files: originalFiles },
	);
	const pending = new Map(markers.map((m) => [m.marker, m]));
	async function fill(dir) {
		if (!pending.size) return;
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				await fill(path);
				continue;
			}
			if (!/^\d+$/.test(entry.name) || (await stat(path)).size > 150) continue;
			const marker = await readFile(path, "utf8"),
				m = pending.get(marker);
			if (!m) continue;
			const original = originalFiles.find((f) => f.assetId === m.assetId);
			const source = join(dirname(dbPath), "media", original.mediaRef);
			await unlink(path);
			await cloneFixture(source, path);
			pending.delete(marker);
		}
	}
	await fill(join(profile, "Default", "File System"));
	if (pending.size)
		throw Error("Cannot bind real published media in the isolated fixture.");
	const result = await page.evaluate(
		async ({
			projectId,
			lines,
			selections,
			frames,
			variant,
			fault,
			editorDefaults,
		}) => {
			const req = (r) =>
				new Promise((resolve, reject) => {
					r.onsuccess = () => resolve(r.result);
					r.onerror = () => reject(r.error);
				});
			const db = async (name) => req(indexedDB.open(name));
			const getAll = async (name, store) => {
				const d = await db(name);
				try {
					return await req(d.transaction(store).objectStore(store).getAll());
				} finally {
					d.close();
				}
			};
			const put = async (name, store, rows) => {
				const d = await db(name);
				try {
					const t = d.transaction(store, "readwrite");
					const s = t.objectStore(store);
					for (const [key, v] of rows) key === null ? s.put(v) : s.put(v, key);
					await new Promise((resolve, reject) => {
						t.oncomplete = resolve;
						t.onabort = () => reject(t.error);
					});
				} finally {
					d.close();
				}
			};
			const projs = "video-editor-projects",
				ledger = "opencut-ad-storyboards",
				ls = "storyboardWrites",
				chats = "opencut-ad-conversations";
			const project = (await getAll(projs, "projects")).find(
				(x) => x.id === projectId,
			);
			const records = await getAll(ledger, ls);
			const template = records.find(
				(r) =>
					r.format === "semantic-cut-v1" &&
					r.arrangement?.projectId === projectId,
			);
			const existingChats = await getAll(chats, "chats");
			const chat =
				existingChats.find(
					(c) =>
						c.projectId === projectId && c.messages.some((m) => m.semanticCard),
				) ??
				(editorDefaults &&
					(existingChats.find((c) => c.projectId === projectId) ?? {
						id: crypto.randomUUID(),
						title: "隔离验收基线",
						updated: Date.now(),
						projectId,
						projectIds: [projectId],
						selectedProjectId: projectId,
						bindings: {},
						messages: [],
					}));
			if (!project || !chat || (!template && !editorDefaults))
				throw Error(
					"缺少工作台基线。请先用 v35-workbench-seed.mjs 创建新的隔离工程。",
				);
			const donorRun =
				template &&
				records.find(
					(r) =>
						r.projectId === projectId &&
						r.taskId === template.arrangement.taskId &&
						r.prepared,
				);
			const productionId =
				donorRun?.productionId ?? (editorDefaults && crypto.randomUUID());
			if (!productionId) throw Error("基线缺少制作任务归属。");
			const catalog = await fetch(
				"/api/ad-library/catalog?projectId=" + projectId,
			).then((r) => r.json());
			const clips = catalog.clips.filter((c) => c.publishRevision);
			const names = new Set(clips.map((c) => c.sourceName));
			if (names.size !== 8)
				throw Error(
					"Expected the eight published source files, found " + names.size,
				);
			const mediaName = "video-editor-media-" + projectId;
			const metadata = await getAll(mediaName, "media-metadata");
			const media = new Map();
			const opfs = await navigator.storage.getDirectory();
			const folder = await opfs.getDirectoryHandle("media-files-" + projectId, {
				create: true,
			});
			for (const file of names) {
				const c = clips.find((c) => c.sourceName === file);
				const id = "golden-" + c.sourceAssetId;
				const existing = metadata.find(
					(m) =>
						(m.id === id || m.adSource?.sourceAssetId === c.sourceAssetId) &&
						m.adSource?.offset === 0 &&
						m.name === file,
				);
				if (existing) {
					const saved = await folder
						.getFileHandle(existing.id)
						.then((h) => h.getFile())
						.catch(() => undefined);
					if (saved?.size === existing.size) {
						media.set(file, {
							...existing,
							adSource: { ...existing.adSource, key: c.sourceUrl },
						});
						continue;
					}
				}
				const handle = await folder.getFileHandle(id);
				const blob = await handle.getFile();
				if (blob.size < 10000)
					throw Error("Missing actual media in local fixture: " + file);
				const m = {
					...metadata[0],
					id,
					name: file,
					size: blob.size,
					type: "video",
					width: c.width,
					height: c.height,
					duration: c.sourceDuration,
					fps: c.fps,
					adLibraryAssetId: c.sourceAssetId,
					adSource: {
						key: c.sourceUrl,
						sourceAssetId: c.sourceAssetId,
						sourceName: file,
						sourceUrl: c.sourceUrl,
						skuId: c.skuId,
						offset: 0,
					},
				};
				media.set(file, m);
			}
			await put(
				mediaName,
				"media-metadata",
				[...media.values()].map((m) => [null, m]),
			);
			const suffix = crypto.randomUUID(),
				taskId = "golden-" + suffix,
				operationId = "golden-save-" + suffix,
				skuId = clips[0].skuId,
				productId = clips[0].productId;
			const binding = await fetch(
				"/api/ad-library/command/lookup_product?projectId=" + projectId,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ taskId, skuId, productId }),
				},
			);
			if (!binding.ok)
				throw Error("Could not bind real SKU: " + (await binding.text()));
			const copy = {
				...template?.arrangement.copy,
				skuId,
				productId,
				revision: 1,
				text: lines.join("\n"),
				source: "user",
				retain: [],
				visualNeeds: undefined,
			};
			const savedRecords = [],
				cardList = [];
			const rev = (tracks) => {
				const data = JSON.stringify(tracks, (key, v) =>
					[
						"buffer",
						"adGeneration",
						"adSemanticGeneration",
						"adAdjustment",
						"adRollback",
					].includes(key)
						? undefined
						: v,
				);
				let h = 2166136261;
				for (let i = 0; i < data.length; i++)
					h = Math.imul(h ^ data.charCodeAt(i), 16777619);
				return (h >>> 0).toString(16).padStart(8, "0");
			};
			const sourceScene =
				template?.snapshot.scene ?? project.scenes.find((s) => s.isMain);
			const templatePicture =
				editorDefaults?.picture ??
				sourceScene.tracks.main.elements.find((e) => e.type === "video");
			const templateTrack =
				editorDefaults?.track ??
				sourceScene.tracks.overlay.find((e) => e.type === "text");
			const templateCard =
				editorDefaults?.caption ??
				templateTrack?.elements.find((e) => e.type === "text");
			if (!templatePicture || !templateTrack || !templateCard)
				throw Error("基线缺少编辑器的视频或字幕元素。");
			const tick = (s) => Math.round(s * 120000),
				durationSec = (p) => p.source.sourceOut - p.source.sourceIn;
			const byPublished = (file, ordinal, id, targetId, duration) => {
				const clip = clips.find(
					(c) => c.sourceName === file && c.id.endsWith(":" + ordinal),
				);
				if (!clip) throw Error("Missing fixture clip " + file);
				const from = clip.sourceIn,
					to = duration === undefined ? clip.sourceOut : from + duration;
				if (to > clip.sourceDuration)
					throw Error("Fixture range exceeds source");
				const actual = frames.filter(
					(f) =>
						f.runId === clip.publishRevision && f.atSec >= from && f.atSec < to,
				);
				if (!actual.length) throw Error("No frame in fixture range " + file);
				const source = {
					assetId: clip.sourceAssetId,
					skuId,
					sourceName: file,
					publishedRunId: clip.publishRevision,
					clipId: clip.id,
					sourceFingerprint: clip.sourceFingerprint,
					sourceIn: from,
					sourceOut: to,
				};
				return {
					id,
					targetIds: [targetId],
					source,
					description: clip.label,
					reason: "测试起跑快照按已发布区间及真实帧放置。",
					evidence: actual.map((f, i) => ({
						assetId: source.assetId,
						publishedRunId: source.publishedRunId,
						id: i + 1,
						frameAtSec: f.atSec,
						requestedAtSec: f.atSec,
						frameRef: f.ref,
					})),
				};
			};

			const productionLayout = ["production", "pause-followup"].includes(variant);
			const make = (number, changed) => {
				const sceneId = crypto.randomUUID(),
					pub = number === 1 ? operationId : operationId + "/v" + number;
				let t = 0,
					offset = 0;
				const rows = [],
					elements = [],
					nativePics = [],
					nativeSubs = [];
				for (const [i, line] of lines.entries()) {
					const id = "seg-" + (i + 1),
						targetId = id + ":target:1",
						text = line + (i === lines.length - 1 ? "" : "\n");
					const inherited = i < 2 ? structuredClone(selections[i]) : undefined;
					let pictures = inherited?.pictures ?? [
						byPublished(
							i === 2 ? "IMG_3443.MP4" : "IMG_5753.MP4",
							i === 2 ? 5 : 1,
							"picture-1",
							targetId,
							3,
						),
					];
					const originalDur = pictures.reduce((n, p) => n + durationSec(p), 0);
					if (changed.includes(i))
						pictures = [
							byPublished(
								i === 0 ? "IMG_5079..MP4" : "IMG_4765.MP4",
								i === 0 ? 0 : 2,
								"historical-cut",
								targetId,
								originalDur,
							),
						];
					if (productionLayout && inherited) {
						const oldId = inherited.segmentId;
						const mapped = JSON.parse(
							JSON.stringify(inherited).replaceAll(
								oldId + ":target:",
								id + ":target:",
							),
						);
						Object.assign(inherited, mapped);
						pictures = inherited.pictures;
					}
					const sourceMatches = !!inherited && !changed.includes(i);
					const selection = sourceMatches
						? {
								...inherited,
								projectId,
								taskId,
								pictures,
								copyRevision: 1,
								segmentId: id,
								criteriaRevision: 1,
							}
						: {
								projectId,
								taskId,
								copyRevision: 1,
								segmentId: id,
								criteriaRevision: 1,
								publishRevision: pictures[0].source.publishedRunId,
								pictures,
								coverage: [
									{
										status: "covered",
										targetId,
										pictureIds: pictures.map((p) => p.id),
									},
								],
							};
					const desc = (variant === "production" ? [
						"看清瑞士力康厨房剪刀的产品外观",
						"剪刀开合时的弹簧结构",
						"实际使用厨房剪刀连续剪食材",
						"厨房剪刀处理鸡肉或鱼蟹",
					] : [
						"厨房剪刀开合时弹簧助力",
						"用厨房剪刀省力剪食材",
						"剪切不同食材的操作",
						"自磨刃与剪刀结构",
					])[i];
					const group = {
						id,
						text,
						range: { start: offset, end: offset + text.length },
						meaning: desc,
						targets: [
							{ id: targetId, description: desc, level: "must", tags: [] },
						],
						criteriaRevision: 1,
					};
					const start = t,
						lead = i === 0 && !productionLayout ? 1 : 0;
					t += lead;
					const placements = [],
						native = [];
					for (const p of pictures) {
						const asset = media.get(p.source.sourceName),
							d = durationSec(p),
							eId = crypto.randomUUID(),
							timeline = { startSec: t, endSec: t + d };
						const nativeElement = {
							...templatePicture,
							id: eId,
							name: p.description,
							mediaId: asset.id,
							sourceDuration: tick(asset.duration),
							startTime: tick(t),
							duration: tick(t + d) - tick(t),
							trimStart: tick(p.source.sourceIn),
							trimEnd: tick(asset.duration) - tick(p.source.sourceIn) - tick(d),
							ad: {
								role: "picture",
								rowId: id,
								pictureId: p.id,
								clipId: p.source.clipId,
								tags: [],
							},
						};
						nativePics.push(nativeElement);
						native.push({
							pictureId: p.id,
							elementId: eId,
							source: {
								...p.source,
								sourceIn: tick(p.source.sourceIn) / 120000,
								sourceOut:
									(tick(p.source.sourceIn) + nativeElement.duration) / 120000,
							},
							timeline: {
								startSec: tick(t) / 120000,
								endSec: tick(t + d) / 120000,
							},
						});
						placements.push({ pictureId: p.id, timeline });
						t += d;
					}
					const window = { startSec: start, endSec: t, basis: "estimated" },
						subtitles = [],
						nativeCaptions = [];
					let prev = offset;
					const count =
						productionLayout
							? Math.ceil(line.length / 18)
							: i === 1
								? 3
								: 1;
					for (let j = 1; j <= count; j++) {
						const end = offset + Math.round((text.length * j) / count),
							range = { start: prev, end },
							timeline = {
								startSec: start + ((t - start) * (j - 1)) / count,
								endSec: j === count ? t : start + ((t - start) * j) / count,
							},
							eId = crypto.randomUUID(),
							content = copy.text.slice(prev, end);
						subtitles.push({ range, timeline });
						nativeCaptions.push({
							range,
							timeline: {
								startSec: tick(timeline.startSec) / 120000,
								endSec: tick(timeline.endSec) / 120000,
							},
							elementId: eId,
						});
						nativeSubs.push({
							...templateCard,
							id: eId,
							name: "字幕 · " + content,
							startTime: tick(timeline.startSec),
							duration: tick(timeline.endSec) - tick(timeline.startSec),
							params: { ...templateCard.params, content },
							ad: { role: "subtitle", rowId: id, copyRange: range },
						});
						prev = end;
					}
					rows.push({
						...group,
						timeline: window,
						pictures: placements,
						subtitles,
						selection,
					});
					elements.push({
						segmentId: id,
						pictures: native,
						subtitles: nativeCaptions,
					});
					offset += text.length;
				}
				const arrangement = {
					format: "semantic-cut-v1",
					projectId,
					taskId,
					revision: number,
					copy,
					segments: rows,
				};
				const scene = {
					...sourceScene,
					id: sceneId,
					name: "验收 V" + number,
					isMain: false,
					tracks: {
						...sourceScene.tracks,
						main: {
							...sourceScene.tracks.main,
							elements: nativePics,
							adSkuId: skuId,
						},
						overlay: [{ ...templateTrack, elements: nativeSubs }],
						audio: [],
					},
				};
				const revision = rev(scene.tracks);
				scene.tracks.main.adSemanticGeneration = {
					projectId,
					taskId,
					copyRevision: 1,
					arrangementRevision: number,
					operationId: pub,
					revision,
					settings: project.settings,
				};
				const version = {
					format: arrangement.format,
					sourceOperationId: operationId,
					number,
					operationId: pub,
					createdAt: Date.now(),
					sceneId,
					revision,
					arrangement,
					snapshot: { scene, settings: project.settings },
					segmentElements: elements,
				};
				const card = { number, taskId, operationId: pub, sceneId };
				cardList.push(card);
				savedRecords.push(
					[["semantic-version", projectId, taskId, number], version],
					[["semantic-publication", projectId, pub], card],
				);
				project.scenes.push({
					...scene,
					createdAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
				});
				return version;
			};
			project.scenes = project.scenes.filter(
				(s) => s.isMain && !s.tracks.main.adSemanticGeneration,
			);
			const first = make(1, []);
			if (fault === "missing-opening") first.segmentElements.shift();
			const current =
				variant === "A" || variant === "B"
					? make(2, variant === "A" ? [0] : [0, 2])
					: first;
			project.currentSceneId = current.sceneId;
			if (fault === "unavailable-source") {
				const missing =
					first.arrangement.segments[0].selection.pictures[0].source;
				const dbMedia = await db(mediaName);
				try {
					const tx = dbMedia.transaction("media-metadata", "readwrite");
					const store = tx.objectStore("media-metadata");
					for (const m of await req(store.getAll()))
						if (m.adSource?.sourceAssetId === missing.assetId)
							store.delete(m.id);
					await new Promise((ok, no) => {
						tx.oncomplete = ok;
						tx.onabort = () => no(tx.error);
					});
				} finally {
					dbMedia.close();
				}
			}
			project.metadata.name = "V3.5 " + lines.length + "段 " + variant;
			project.metadata.updatedAt = new Date().toISOString();
			delete project.adCutRevision;
			await put(projs, "projects", [[null, project]]);
			const rows = first.arrangement.segments;
			const run = {
				projectId,
				taskId,
				operationId,
				chatId: chat.id,
				productId,
				skuId,
				sceneId: first.sceneId,
				instruction: "按采用稿保存测试起跑状态",
				request: { mode: "adopt", copy },
				copyRevision: 1,
				arrangement: first.arrangement,
				productionId,
				prepared: {
					copy,
					segments: rows.map(
						({ selection, pictures, timeline, subtitles, ...r }) => r,
					),
					skills: [],
				},
				selections: rows.map((r) => r.selection),
			};
			await put(ledger, ls, [
				...savedRecords,
				[["semantic-run", projectId, operationId], run],
				[["semantic-version-count", projectId, taskId], current.number],
				[["semantic-copy-revision", projectId, taskId], 1],
			]);
			chat.messages = cardList.map((card) => ({
				role: "assistant",
				state: "done",
				intent: "fallback",
				productionId,
				id: crypto.randomUUID(),
				runId: operationId,
				taskId,
				semanticTaskId: taskId,
				projectId,
				semanticCard: card,
				text: "已保存测试起跑版 V" + card.number,
			}));
			chat.bindings[projectId] = { projectId };
			chat.questionLedger = {
				...chat.questionLedger,
				questions: [],
				decisions: [],
				messages: [],
			};
			const messageIds = chat.messages.map((m) => m.id);
			chat.productions = {
				[productionId]: {
					id: productionId,
					originProjectId: projectId,
					targetProjectId: projectId,
					taskId,
					sourceMessageId: messageIds[0],
					request: run.instruction,
					copy: copy.text,
					messages: messageIds,
					lastTurn: messageIds.at(-1),
				},
			};
			chat.currentProductionId = productionId;
			chat.selectedProjectId = projectId;
			await put(chats, "chats", [[null, chat]]);
			return {
				projectId,
				taskId,
				chatId: chat.id,
				version: current.number,
				sceneId: current.sceneId,
				ids: rows.map((s) => s.id),
				materialNames: [...names],
			};
		},
		{ projectId, lines, selections, frames, variant, fault, editorDefaults },
	);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByLabel("给剪辑 Agent 发消息").waitFor({ timeout: 90000 });
	return result;
}
