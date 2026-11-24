"use client";

import {
	useCallback,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { Clapperboard, History } from "lucide-react";
import { toast } from "sonner";
import { bindAiOperation } from "@/lib/ad-runtime/ai-settings-client";
import { useEditor } from "@/editor/use-editor";
import { TICKS_PER_SECOND } from "@/wasm";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import {
	amendStoryboard,
	composeCopy,
	copyFromMessage,
	retainedLines,
	asksCopyOptimization,
	declinedCopy,
	goalDuration,
	requestedGoal,
	requestedSellingPoint,
	words,
	requestsCurrentCut,
	requireReadyFootage,
	candidateGap,
	refocusStoryboard,
	draftStoryboard,
	planChat,
	fixedChatPlan,
	asksForExplanation,
	describeAmendment,
	targetIndex,
	statedFocus,
	matchShotTags,
	requiredView,
	type PendingAdBrief,
	refreshShot,
	resolveScope,
	shotIssues,
	type AdCatalog,
	type AdShot,
} from "@/lib/ad-script";
import {
	generateAdTimeline,
	reorderAdTimeline,
	readAdTimeline,
	replaceAdShot,
	setAdQueryStatus,
	updateAdSubtitle,
	type AdTimelineReceipt,
} from "@/lib/ad-timeline";
import { storyboardStep } from "./storyboard-run";
import { appendRunEvent } from "@/lib/ad-runtime/events";
import {
	issueEditorConfirmation,
	runEditorTool,
	reconcileSavedGenerations,
	type ToolOutcome,
} from "@/lib/ad-runtime/host";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { inspectAdExport } from "@/lib/ad-timeline/export";
import {
	loadTasks,
	saveTask,
	type AdTask,
	type Engine,
	type Focus,
	type QueryFailures,
} from "./task-store";
import {
	actualTask,
	ShotLookupError,
	SupersededQuery,
	catalogClips,
	fetchCatalog,
	timelineRows,
	timelineRow,
	searchRow,
	searchCriteria,
	searchRows,
	coverageNotice,
} from "./projection";
import { Candidates, seconds } from "./shot-inspector";
import { StoryboardEdit } from "./storyboard-edit";
import { ScriptTable } from "./script-table";
import { OrderPreview } from "./order-preview";
import { api } from "../ad-library/client";
import type { QueryResult } from "../ad-library/types";
import {
	classifyConversation,
	quotedShotTargets,
	mentionedShot,
	readIntent,
	type WaitingSlot,
} from "@/lib/ad-script/conversation";
import { storageService } from "@/services/storage/service";
import { ChatSidebar, type ChatTurn } from "./chat-sidebar";
import { dispatchProjectChat, resumeProjectChat } from "./project-chat";
import "./workbench.css";

const emptyCatalog: AdCatalog = { products: [], clips: [] };
type Inspector = {
	shot: AdShot;
	task: AdTask;
	historical: boolean;
};
const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

function selectionCopy({ adoptedCopy, existingScript, shots }: {
	adoptedCopy?: AdTask["adoptedCopy"];
	existingScript?: string;
	shots: AdShot[];
}) {
	return adoptedCopy?.text || existingScript || shots.map((shot) => shot.voiceover || shot.subtitle).join("\n");
}

function allowedClips(draft: AdTask) {
	return draft.shots.map((shot) => ({
		shotId: shot.id,
		candidateIds: shot.chosenRange ? [] : shot.selectedIds ?? shot.candidateIds,
		...(shot.chosenRange ? { chosenRange: shot.chosenRange } : {}),
	}));
}
function legacyIds(draft: AdTask) {
	return [...new Set(draft.shots.flatMap((shot) =>
		shot.candidateIds.filter((id) => draft.clips[id] && !draft.clips[id].outputKind),
	))];
}

function clipSource(clip: AdCatalog["clips"][number] | undefined) {
	if (!clip) return undefined;
	return JSON.stringify([
		clip.productId,
		clip.skuId,
		clip.sourceAssetId,
		clip.sourceUrl,
		clip.previewUrl,
		clip.sourceIn,
		clip.sourceOut,
		clip.previewSourceIn,
		clip.actionIn,
		clip.actionOut,
		clip.sourceFingerprint,
	]);
}

export function AdWorkbench({
	projectId,
	collapsed,
	onFold,
}: {
	projectId: string;
	collapsed: boolean;
	onFold: (value: boolean) => void;
}) {
	const editor = useEditor();
	const [catalog, setCatalog] = useState<AdCatalog>(emptyCatalog);
	const [tasks, setTasks] = useState<AdTask[]>([]);
	const [id, setId] = useState("");
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState(false);
	const [history, setHistory] = useState(false);
	const [replacement, setReplacement] = useState<{
		task: AdTask;
		shot: AdShot;
		elementId?: string;
		summary: string;
	}>();
	const [orderPreview, setOrderPreview] = useState<AdTask>();
	const [inspector, setInspector] = useState<Inspector>();
	const [engine, setEngine] = useState<Engine>("codex");
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const working = useRef(false);
	const abort = useRef<AbortController | null>(null);
	const mounted = useRef(true);
	const task = tasks.find((t) => t.id === id);
	const storyboard = history && task?.initial ? task.initial : task;
	const reviewedRows = useMemo(() => {
		if (!storyboard || !task) return [];
		return timelineRows({
			shots: storyboard.shots,
			catalog: {
				products: [
					{
						id: task.productId,
						name: task.productName,
						skus: [...new Set(storyboard.shots.map((shot) => shot.skuId))].map(
							(id) => ({ id, name: id }),
						),
					},
				],
				clips: Object.values(storyboard.clips),
			},
			failures: history ? {} : task.failures,
		});
	}, [storyboard, task, history]);
	const put = useCallback(
		async (next: AdTask, operationId?: string) => {
			const saved = await saveTask({ task: next, operationId });
			if (mounted.current && saved.projectId === projectId)
				setTasks((all) => [saved, ...all.filter((t) => t.id !== saved.id)]);
			return saved;
		},
		[projectId],
	);
	const reload = useCallback(
		() =>
			loadTasks(projectId).then((list) => {
				if (!mounted.current) return;
				setTasks(list);
				const url = new URL(window.location.href);
				const requested = url.searchParams.get("storyboard");
				if (requested && list.some((item) => item.id === requested)) {
					setId(requested);
					setOpen(true);
					url.searchParams.delete("storyboard");
					window.history.replaceState(window.history.state, "", url);
				}
			}),
		[projectId],
	);
	const latestCatalog = useCallback(
		async (scope = projectId) => {
			const latest = await fetchCatalog({ projectId: scope });
			if (mounted.current && scope === projectId) setCatalog(latest);
			return latest;
		},
		[projectId],
	);
	useEffect(() => {
		mounted.current = true;
		const update = () =>
			void latestCatalog().catch((e) => {
				if (mounted.current) setError(messageOf(e));
			});
		update();
		void reload().catch((e) => setError(messageOf(e)));
		window.addEventListener("opencut-ad-library-change", update);
		return () => {
			mounted.current = false;
			abort.current?.abort();
			window.removeEventListener("opencut-ad-library-change", update);
		};
	}, [reload, latestCatalog]);
	const syncTimeline = useCallback(
		({
			sceneId,
			canSync = () => true,
		}: {
			sceneId: string;
			canSync?: () => boolean;
		}) =>
			navigator.locks.request("opencut-ad-scene-" + sceneId, async () => {
				const inProject = () =>
					canSync() &&
					editor.project.getActiveOrNull()?.metadata.id === projectId;
				if (!inProject()) return;
				const existing = (await loadTasks(projectId)).find(
					(t) => t.sceneId === sceneId,
				);
				if (!existing || !inProject()) return;
				const receipt = readAdTimeline({ editor, sceneId });
				if (receipt && existing.generationOperationId && !existing.receipt) {
					const marker = receipt.generation;
					if (
						!marker ||
						marker.operationId !== existing.generationOperationId ||
						marker.revision !== receipt.revision ||
						marker.storyboardRevision + 1 !== existing.revision
					) {
						setError(
							"原初剪的场景或分镜版本已变化，自动回写已暂停。请核对当前工程。",
						);
						return existing;
					}
				}
				if (!receipt || receipt.revision === existing.receipt?.revision)
					return existing;
				await editor.project.saveCurrentProject({ throwOnError: true });
				if (inProject()) return put(actualTask({ task: existing, receipt }));
			}),
		[editor, projectId, put],
	);
	const resumeMissingGeneration = useEffectEvent(
		async ({
			projectId: targetProjectId,
			input,
			operationId,
		}: {
			projectId: string;
			input: Record<string, unknown>;
			operationId: string;
		}): Promise<ToolOutcome<AdTimelineReceipt | string> | undefined> => {
			const inProject = () =>
				mounted.current &&
				targetProjectId === projectId &&
				editor.project.getActiveOrNull()?.metadata.id === projectId;
			if (!inProject()) return;
			const conflict = (value: string): ToolOutcome<string> => {
				setError(value);
				toast.error(value);
				return { result: "conflict", value };
			};
			const draft = (await loadTasks(projectId)).find(
				(item) => item.id === input.storyboardId,
			);
			if (!draft) return conflict("原分镜已删除，已停止恢复初剪。");
			const reserved =
				draft.generationOperationId === operationId &&
				!!draft.initial &&
				!draft.receipt;
			const sceneId =
				typeof input.sceneId === "string"
					? input.sceneId
					: reserved
						? draft.sceneId
						: undefined;
			if (!sceneId) return;
			const stored = (await storageService.loadProject({ id: projectId }))
				?.project;
			if (!stored || !inProject()) return;
			const scene = stored.scenes.find((item) => item.id === sceneId);
			const mountedScene = editor.scenes
				.getScenes()
				.find((item) => item.id === sceneId);
			if (scene || mountedScene) {
				if (!scene || !mountedScene) return;
				const marker = scene.tracks.main.adGeneration;
				if (
					reserved &&
					marker?.operationId === operationId &&
					marker.storyboardRevision + 1 === draft.revision &&
					marker.revision === timelineRevision(scene.tracks) &&
					marker.revision === timelineRevision(mountedScene.tracks)
				)
					return;
				return conflict(
					"原初剪的场景已变化，当前修订 " +
						timelineRevision(scene.tracks) +
						"。请核对当前工程。",
				);
			}
			const authorizedDraft =
				!draft.receipt &&
				(reserved
					? draft.sceneId === sceneId &&
						draft.revision === Number(input.storyboardRevision) + 1
					: draft.revision === input.storyboardRevision);
			if (
				!authorizedDraft ||
				JSON.stringify(allowedClips(draft)) !== JSON.stringify(input.allowed)
			)
				return conflict(
					"原分镜或候选已变化，当前分镜修订 " +
						draft.revision +
						"。请重新核对。",
				);
			const catalog = await fetchCatalog({ projectId, legacyIds: legacyIds(draft) });
			const byId = new Map(catalog.clips.map((clip) => [clip.id, clip]));
			if (
				allowedClips(draft).some((shot) =>
					shot.candidateIds.some(
						(id) =>
							!byId.has(id) ||
							clipSource(byId.get(id)) !== clipSource(draft.clips[id]),
					),
				)
			)
				return conflict("原先确认的素材片段已更新，请重新核对分镜。");
			if (!inProject()) return;
			return {
				result: "success",
				value: await generateConfirmed({ script: draft, operationId, sceneId }),
			};
		},
	);
	// Recover a completed native write after reload; also follow edits made directly on the timeline.
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		let alive = true;
		const reconcile = async () => {
			if (
				!alive ||
				working.current ||
				editor.project.getActiveOrNull()?.metadata.id !== projectId
			)
				return;
			const activeSceneId = editor.scenes.getActiveSceneOrNull()?.id;
			const drafts = await loadTasks(projectId);
			const scenes = new Set(
				drafts.flatMap((draft) =>
					draft.sceneId &&
					(draft.generationOperationId || draft.sceneId === activeSceneId)
						? [draft.sceneId]
						: [],
				),
			);
			for (const sceneId of scenes) {
				if (!alive || working.current) return;
				await syncTimeline({
					sceneId,
					canSync: () => alive && !working.current,
				});
			}
			if (alive && !working.current)
				await reconcileSavedGenerations({
					projectId,
					drafts: await loadTasks(projectId),
					resumeMissing: resumeMissingGeneration,
				});
		};
		const changed = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				void reconcile().catch((e) => {
					if (alive) setError(messageOf(e));
				});
			}, 950);
		};
		const unsubscribe = editor.scenes.subscribe(changed);
		changed();
		return () => {
			alive = false;
			clearTimeout(timer);
			unsubscribe();
		};
	}, [editor, projectId, status, syncTimeline]);
	function fail(e: unknown) {
		const message = messageOf(e);
		setError(message);
		toast.error(message);
	}
	async function work<T>({
		label,
		fn,
		external,
	}: {
		label: string;
		fn: (signal: AbortSignal) => Promise<T>;
		external?: AbortSignal;
	}): Promise<T> {
		if (working.current) throw new Error("当前操作进行中。");
		working.current = true;
		const controller = new AbortController();
		bindAiOperation(controller.signal);
		abort.current = controller;
		const stop = () => controller.abort();
		external?.addEventListener("abort", stop, { once: true });
		if (external?.aborted) stop();
		setError("");
		setStatus(label);
		try {
			return await fn(controller.signal);
		} catch (e) {
			if (mounted.current) {
				await reload();
				if (!controller.signal.aborted) {
					if (
						/已在另一处更新|已更新，请重新预览|时间线已被修改/.test(
							messageOf(e),
						)
					)
						setInspector(undefined);
					fail(e);
				}
			}
			throw e;
		} finally {
			external?.removeEventListener("abort", stop);
			working.current = false;
			abort.current = null;
			if (mounted.current) setStatus("");
		}
	}
	function action({
		label,
		fn,
	}: {
		label: string;
		fn: (signal: AbortSignal) => Promise<unknown>;
	}) {
		return work({ label, fn }).then(
			() => {},
			() => {},
		);
	}
	function selectTask(selected?: string) {
		void reload().catch(fail);
		if (selected) setId(selected);
		setEditing(false);
		setHistory(false);
		setInspector(undefined);
		setOpen(true);
	}
	async function draftInChat({
		brief,
		traceId,
		live,
		signal,
		chatId,
		current,
		clarification = "",
		scope = projectId,
	}: {
		brief: PendingAdBrief;
		traceId: string;
		live: AdCatalog;
		signal: AbortSignal;
		chatId: string;
		current: AdTask | undefined;
		clarification?: string;
		scope?: string;
	}) {
		const { product, sku, skuCandidates, message } = resolveScope({
			...brief,
			catalog: live,
			query: clarification || brief.query,
		});
		if (!product || !sku) {
			const options = product
				? (skuCandidates ?? product.skus).map((s) => s.name)
				: live.products
						.filter((p) => !p.status || p.status === "active")
						.map((p) => p.name);
			return {
				text:
					(message || "请明确商品和规格。") +
					(options.length ? " 可选：" + options.join("、") + "。" : ""),
				waitingSlot: {
					field: product ? "sku" : "product",
					request: brief.query,
					choices: (product
						? (skuCandidates ?? product.skus)
						: live.products.filter((p) => !p.status || p.status === "active")
					).map((p) => ({ id: p.id, label: p.name })),
				} satisfies WaitingSlot,
				pendingBrief: { ...brief, productId: product?.id ?? brief.productId },
			};
		}
		if (!brief.focus) {
			return {
				text: "这条广告希望侧重使用演示，还是外观展示？",
				waitingSlot: {
					field: "focus",
					request: brief.query,
					choices: ["使用演示", "外观展示"].map((label) => ({
						id: label,
						label,
					})),
				} satisfies WaitingSlot,
				pendingBrief: { ...brief, productId: product.id, skuId: sku.id },
			};
		}
		const original = brief.copy ?? copyFromMessage(brief.query);
		if (
			!brief.existingScript &&
			!original &&
			!(brief.awaitingCopy && declinedCopy(clarification)) &&
			!declinedCopy(brief.query)
		) {
			return {
				text: "有现成的广告文案吗？请贴出原文，或回复「没有文案」，我会按已确认的主推卖点拟写。",
				pendingBrief: {
					...brief,
					awaitingCopy: true,
					productId: product.id,
					skuId: sku.id,
				},
			};
		}
		const goal = requestedGoal(brief.query) ?? product.sellingPoints;
		if (
			!brief.existingScript &&
			!original &&
			(!goal || /待核对|待.*补充/.test(goal))
		) {
			return {
				text: "这条广告要突出哪个主推卖点？",
				pendingBrief: {
					...brief,
					productId: product.id,
					skuId: sku.id,
					awaitingGoal: true,
				},
			};
		}
		setStatus("正在按规格试查素材、起草分镜…");
		const queryId = crypto.randomUUID();
		const criteria = {
			description: goal ?? "",
			terms: words([product.name, goal, original, brief.existingScript].filter(Boolean).join(" ")).filter((term) => term.length > 1),
			category: brief.focus === "使用演示" ? "操作演示" : "产品展示",
		};
		const runId =
			brief.operationId?.replace(/\/draft$/, "") ?? crypto.randomUUID();
		const operationId = brief.operationId ?? runId + "/draft";
		const storyboardId = current?.id ?? chatId;
		const trialSearch = async ({ id, filter }: {
			id: string;
			filter: { category?: string; description?: string; terms?: string[] };
		}) => {
			const result = await storyboardStep({
				config: {
					name: "clip_search",
					projectId: scope,
					runId,
					traceId,
					callId: id,
					input: { skuId: sku.id, criteria: filter },
				},
				perform: () =>
					api.command<QueryResult>({
						projectId: scope,
						name: "browseClips",
						input: { queryId: id, targetSkuId: sku.id, criteria: filter },
					}),
			});
			if (result.queryStatus !== "succeeded")
				throw new Error(result.reason || "规格素材试查失败。");
			return { id, filter, result };
		};
		let lookup = await trialSearch({ id: queryId, filter: criteria });
		if (!lookup.result.matches.length && live.clips.some((clip) => clip.skuId === sku.id))
			lookup = await trialSearch({ id: crypto.randomUUID(), filter: { category: criteria.category } });
		if (!lookup.result.matches.length && live.clips.some((clip) => clip.skuId === sku.id && !clip.category))
			lookup = await trialSearch({
				id: crypto.randomUUID(),
				filter: { description: criteria.description, terms: criteria.terms },
			});
		const trialResult = lookup.result;
		const trial = {
			queryId: lookup.id,
			skuId: sku.id,
			criteria: JSON.stringify(lookup.filter),
			clipIds: trialResult.matches.map((match) => match.segmentId),
			searchedAssetIds: trialResult.coverage?.searchedAssetIds ?? [],
			pendingAssetIds: trialResult.unprocessedAssetIds ?? [],
		};
		const retain = retainedLines(brief.query);
		if (original && retain.some((line) => !original.includes(line)))
			throw new Error("指定保留句未出现在提供的文案中，请核对原句。");
		const makeCopy = async () => {
			const source = original ? "optimize" : "compose";
			const callId = runId + "/copy";
			await appendRunEvent({
				projectId: scope,
				runId: traceId,
				event: {
					type: "model_task_started",
					callId,
					summary: "文案" + (original ? "优化" : "拟写"),
				},
			});
			const adopted = await composeCopy({
				input: {
					mode: source,
					original: original ?? "",
					retain,
					goal: goal || brief.query,
					primarySellingPoint: requestedSellingPoint(brief.query),
					request: brief.query,
					targetSeconds: goalDuration(brief.query),
				},
				config: {
					projectId: scope,
					engine,
					productId: product.id,
					skuId: sku.id,
					trialClipIds: trial.clipIds,
					signal,
				},
			});
			await appendRunEvent({
				projectId: scope,
				runId: traceId,
				event: {
					type: "model_task_finished",
					callId,
					summary: "采用文案已校验",
				},
			});
			return adopted;
		};
		const adoptedCopy = brief.existingScript
			? undefined
			: original && !asksCopyOptimization(brief.query)
				? { source: "user" as const, text: original, retain }
				: await makeCopy();
		const result = await storyboardStep({
			config: {
				name: "storyboard_draft",
				projectId: scope,
				runId,
				traceId,
				callId: runId + "/draft-skill",
				input: {
					skuId: sku.id,
					query: brief.query,
					adoptedCopy,
					trialClipIds: trial.clipIds,
				},
			},
			perform: () =>
				draftStoryboard({
					...brief,
					adoptedCopy,
					previousShots: current?.shots,
					trialClipIds: trial.clipIds,
					projectId: scope,
					engine,
					focus: brief.focus,
					productId: product.id,
					skuId: sku.id,
					catalog: live,
					signal,
				}),
		});
		signal.throwIfAborted();
		// 只查需要选段的镜头：重跑时对齐上的镜头沿用上次结果，只有改过的（stale）与新增的才重新查。
		const pending = result.shots.filter((shot) => shot.stale || !shot.search);
		const checked = pending.length
			? await searchRows({
					projectId: scope,
					rows: pending,
					copy: selectionCopy({ adoptedCopy: result.adoptedCopy ?? adoptedCopy, existingScript: brief.existingScript, shots: result.shots }),
					catalog: live,
					signal,
					runId: traceId,
					rowsForContext: result.shots,
				})
			: { shots: [] as AdShot[], failures: {} as QueryFailures };
		signal.throwIfAborted();
		const refreshed = new Map(checked.shots.map((shot) => [shot.id, shot]));
		const shots = result.shots.map((shot) => refreshed.get(shot.id) ?? shot);
		const failures: QueryFailures = { ...(current?.failures ?? {}), ...checked.failures };
		for (const shot of checked.shots)
			if (!checked.failures[shot.id]) delete failures[shot.id];
		const saved = await storyboardStep({
			config: {
				name: "storyboard_save",
				projectId: scope,
				runId,
				traceId,
				callId: runId + "/save",
				operationId,
				input: { storyboardId, storyboardRevision: current?.revision ?? 0 },
				reconcile: async () =>
					(await loadTasks(scope)).find(
						(draft) =>
							draft.id === storyboardId &&
							draft.draftOperationId === operationId,
					),
			},
			perform: () =>
				put(
					{
						...current,
						draftOperationId: operationId,
						...result,
						trial,
						shots,
						id: current?.id ?? chatId,
						projectId: scope,
						revision: current?.revision ?? 0,
						updatedAt: 0,
						query: brief.query,
						existingScript: brief.existingScript,
						productId: product.id,
						productName: product.name,
						skuId: sku.id,
						skuName: sku.name,
						engine,
						clips: catalogClips({ shots, catalog: live }),
						failures,
					},
					operationId,
				),
		});
		if (scope === projectId) {
			setId(saved.id);
			setHistory(false);
		}
		return {
			taskId: saved.id,
			text:
				(current ? "已更新当前脚本，按「" : "已新建脚本，按「") +
				saved.focus +
				"」起草 " +
				saved.shots.length +
				" 镜，可打开分镜预览候选并确认。" +
				(saved.timing?.difference
					? "采用文案和画面计划共 " +
						saved.timing.seconds +
						" 秒，与目标 " +
						saved.timing.targetSeconds +
						" 秒相差 " +
						Math.abs(saved.timing.difference) +
						" 秒。"
					: ""),
		};
	}
	function prepareAmendment({
		input,
		task,
		traceId,
	}: {
		input: Parameters<typeof amendStoryboard>[0];
		task: AdTask;
		traceId?: string;
	}) {
		const perform = () => amendStoryboard(input);
		if (!traceId) return perform();
		return storyboardStep({
			config: {
				name: "storyboard_amend",
				projectId: task.projectId,
				runId: traceId,
				callId: crypto.randomUUID(),
				input: {
					storyboardId: task.id,
					storyboardRevision: task.revision,
					query: input.query,
				},
			},
			perform,
		});
	}
	async function amendTask({
		t,
		text,
		signal,
		chosenFocus,
		runId,
	}: {
		t: AdTask;
		text: string;
		signal: AbortSignal;
		chosenFocus?: Focus;
		runId?: string;
	}) {
		const live = await latestCatalog(t.projectId);
		const result = await prepareAmendment({
			task: t,
			traceId: runId,
			input: {
				query: text,
				projectId: t.projectId,
				shots: t.shots,
				productId: t.productId,
				skuId: t.skuId,
				focus: chosenFocus ?? t.focus,
				catalog: live,
				engine,
				signal,
			},
		});
		signal.throwIfAborted();
		const order = result.shots.map((s) => s.id);
		const native = t.receipt?.shots;
		if (
			native &&
			(native.length !== order.length ||
				!native.every((s) => order.includes(s.id)))
		)
			throw new Error("时间线镜头集合已改变，请查看最新脚本。");
		const pendingOrder =
			native && native.some((s, i) => s.id !== order[i]) ? order : undefined;
		const changed = result.shots.filter(
			(s) =>
				JSON.stringify(s) !==
				JSON.stringify(t.shots.find((old) => old.id === s.id)),
		);
		const revised = changed.map((shot) => {
			const prior = t.shots.find((row) => row.id === shot.id);
			if (
				prior &&
				prior.visual !== shot.visual &&
				!/(?:标签).*(?:改|增|删|换)/.test(text)
			)
				return {
					...shot,
					tags: matchShotTags(shot, live),
					tagRequirements: undefined,
					evidenceVisual: shot.visual,
					requiredView: requiredView(shot.visual),
					catalogTags: true,
					selectedIds: null,
				};
			return shot;
		});
		const needsSearch = revised.flatMap((row) => {
			const prior = t.shots.find((old) => old.id === row.id);
			return !prior || searchCriteria(prior) !== searchCriteria(row)
				? [{ ...row, search: prior?.search ?? row.search }]
				: [];
		});
		const checked = await searchRows({
			projectId: t.projectId,
			rows: needsSearch,
			rowsForContext: result.shots,
			copy: selectionCopy({ ...t, shots: result.shots }),
			catalog: live,
			signal,
			runId,
		});
		signal.throwIfAborted();
		const failures = { ...t.failures };
		for (const row of needsSearch) delete failures[row.id];
		const shots = result.shots.map((row) => {
			const checkedRow = checked.shots.find((item) => item.id === row.id);
			const prior = t.shots.find((old) => old.id === row.id);
			if (prior && !changed.some((item) => item.id === row.id)) return prior;
			return (
				checkedRow ??
				(prior
					? {
							...row,
							candidateIds: prior.candidateIds,
							selectedIds: prior.selectedIds,
							...(prior.search && { search: prior.search }),
							gap: prior.gap,
						}
					: row)
			);
		});
		let next = await put({
			...t,
			...(!t.receipt && { initial: undefined, sceneId: undefined }),
			shots,
			pendingOrder,
			pendingShotIds: native
				? [
						...new Set([
							...(t.pendingShotIds ?? []),
							...changed.map((row) => row.id),
						]),
					]
				: undefined,
			failures: { ...failures, ...checked.failures },
			method: result.method,
			engine,
			focus: chosenFocus ?? t.focus,
			focusSuggested: chosenFocus ? false : t.focusSuggested,
			clips: catalogClips({ shots, catalog: live, previous: t.clips }),
		});
		for (const row of changed)
			next = await syncQueryFlag({ t: next, rowId: row.id });
		return next;
	}
	async function chooseFocus({
		t,
		focus,
		signal,
	}: {
		t: AdTask;
		focus: Focus;
		signal: AbortSignal;
	}) {
		if (t.focus === focus)
			return t.focusSuggested ? put({ ...t, focusSuggested: false }) : t;
		const live = await latestCatalog(t.projectId);
		const supplied =
			t.existingScript ||
			(/\d+(?:s|秒)?\s*[-–—]\s*\d+\s*(?:s|秒)|第[一二三四五六七八九十0-9]+镜[：:]/.test(
				t.query,
			)
				? t.query
				: undefined);
		const revised = refocusStoryboard({
			shots: t.shots,
			catalog: live,
			focus,
			existingScript: supplied,
		});
		const checked = await searchRows({
			projectId: t.projectId,
			rows: revised,
			copy: selectionCopy({ ...t, shots: revised }),
			catalog: live,
			signal,
		});
		signal.throwIfAborted();
		return put({
			...t,
			...checked,
			initial: undefined,
			sceneId: undefined,
			receipt: undefined,
			pendingOrder: undefined,
			pendingShotIds: undefined,
			replacementTargets: undefined,
			focus,
			focusSuggested: false,
			clips: catalogClips({ shots: checked.shots, catalog: live }),
		});
	}
	function preparedStoryboard({
		task: t,
		sceneId,
	}: {
		task: AdTask;
		sceneId: string;
	}): AdTask {
		return {
			...t,
			sceneId,
			receipt: undefined,
			pendingOrder: undefined,
			pendingShotIds: undefined,
			replacementTargets: undefined,
			focusSuggested: false,
			initial: {
				shots: t.shots,
				clips: t.clips,
				focus: t.focus,
				focusSuggested: false,
				method: t.method,
				coverage: t.coverage,
			},
		};
	}
	async function saveStoryboard({
		t,
		draft,
		signal,
	}: {
		t: AdTask;
		draft: AdShot[];
		signal: AbortSignal;
	}) {
		const live = await latestCatalog();
		const changed = draft.flatMap((row, index) => {
			const prior = t.shots[index];
			const shot = {
				...row,
				visual: row.visual.trim(),
				subtitle: row.subtitle.trim(),
				transition: row.transition < row.duration ? row.transition : 0,
			};
			if (
				!live.products
					.find((product) => product.id === shot.productId)
					?.skus.some((sku) => sku.id === shot.skuId)
			)
				throw new Error(`第 ${index + 1} 镜的产品规格已不可用。`);
			const issues = shotIssues(shot, { editableOnly: true });
			if (issues.length)
				throw new Error(`第 ${index + 1} 镜：${issues.join(" ")}`);
			if (JSON.stringify(shot) === JSON.stringify(prior)) return [];
			const scopeChanged =
				prior.skuId !== shot.skuId ||
				prior.visual !== shot.visual ||
				prior.duration !== shot.duration ||
				JSON.stringify(prior.tags) !== JSON.stringify(shot.tags);
			return [
				{
					...shot,
					selectedIds: scopeChanged ? null : shot.selectedIds,
					keywords: shot.keywords.filter((word) =>
						shot.subtitle.includes(word),
					),
				},
			];
		});
		if (!changed.length) {
			setEditing(false);
			return;
		}
		const needsSearch = changed.filter(
			(row) =>
				searchCriteria(row) !==
				searchCriteria(t.shots.find((prior) => prior.id === row.id)!),
		);
		const checked = await searchRows({
			projectId,
			rows: needsSearch,
			rowsForContext: draft,
			copy: selectionCopy({ ...t, shots: draft }),
			catalog: live,
			signal,
		});
		signal.throwIfAborted();
		const byId = new Map(checked.shots.map((row) => [row.id, row]));
		const shots = draft.map((row) => byId.get(row.id) ?? row);
		const failures = { ...t.failures };
		for (const row of needsSearch) delete failures[row.id];
		const uniformSku = shots.every((row) => row.skuId === shots[0]?.skuId)
			? live.products
					.find((product) => product.id === t.productId)
					?.skus.find((sku) => sku.id === shots[0]?.skuId)
			: undefined;
		const next = {
			...t,
			skuId: uniformSku?.id ?? t.skuId,
			skuName: uniformSku?.name ?? t.skuName,
			shots,
			failures: { ...failures, ...checked.failures },
			clips: catalogClips({ shots, catalog: live, previous: t.clips }),
			coverage: undefined,
			initial: undefined,
			receipt: undefined,
			sceneId: undefined,
			pendingOrder: undefined,
			pendingShotIds: undefined,
			replacementTargets: undefined,
		};
		await put(next);
		setEditing(false);
	}
	async function retryShot({ t, s, signal }: { t: AdTask; s: AdShot; signal: AbortSignal }) {
		let live: AdCatalog;
		let changed = s;
		const failures = { ...t.failures };
		try {
			live = await latestCatalog();
			changed = await searchRow({
				projectId, shot: s, catalog: live, copy: selectionCopy(t), signal,
				shotNumber: t.shots.findIndex((shot) => shot.id === s.id) + 1,
				total: t.shots.length,
			});
			delete failures[s.id];
		} catch (e) {
			if (e instanceof SupersededQuery) return t;
			live = catalog;
			failures[s.id] = {
				attempts: Math.min(4, (failures[s.id]?.attempts ?? 0) + 1),
				reason: messageOf(e),
			};
			changed = {
				...s,
				search: e instanceof ShotLookupError ? e.search : undefined,
				candidateIds: [],
				gap: "",
			};
		}
		const shots = t.shots.map((old) => (old.id === s.id ? changed : old));
		const next = await put({
			...t,
			shots,
			failures,
			clips: catalogClips({ shots, catalog: live, previous: t.clips }),
		});
		return syncQueryFlag({ t: next, rowId: s.id });
	}
	async function saveCandidates({
		t,
		shot,
		ids,
		targetElementId,
		chosenRange,
	}: {
		t: AdTask;
		shot: AdShot;
		ids: string[] | null;
		targetElementId?: string;
		chosenRange?: AdShot["chosenRange"];
	}) {
		const selectedIds =
			ids === null ? null : shot.candidateIds.filter((id) => ids.includes(id));
		if (chosenRange && JSON.stringify(chosenRange) !== JSON.stringify(shot.chosenRange)) {
			if (!shot.candidateIds.includes(chosenRange.clipId) ||
				t.clips[chosenRange.clipId]?.sourceFingerprint !== chosenRange.sourceFingerprint)
				throw new Error("所选原片已经变化，请重新打开候选。");
			await api.command({
				name: "clip_inspect", projectId,
				input: {
					clipId: chosenRange.clipId, skuId: shot.skuId,
					sourceIn: chosenRange.sourceIn, sourceOut: chosenRange.sourceOut,
				},
			});
		}
		// 人工确认后即视为已对新文案做出选择，清除待确认标记。
		const edited = { ...shot, stale: false, selectedIds, chosenRange };
		const sceneId = t.sceneId;
		const original = t.receipt?.shots.find((row) => row.id === shot.id);
		const gap = candidateGap(edited, {
			products: catalog.products,
			clips: Object.values(t.clips),
		});
		const updated = {
			...t,
			shots: t.shots.map((row) =>
				row.id === shot.id ? { ...edited, gap } : row,
			),
		};
		if (!sceneId || !t.receipt) {
			return put({
				...updated,
				initial: updated.initial
					? { ...updated.initial, shots: updated.shots }
					: undefined,
			});
		}
		if (!original) throw new Error("该镜已从时间线移除，请重新打开分镜。");

		const target = targetElementId
			? original.segments.find((s) => s.elementId === targetElementId)
			: undefined;
		if (targetElementId && !target)
			throw new Error("所选片段已变更，请重新打开候选。");
		const allowed = new Set(selectedIds ?? edited.candidateIds);
		const existing = target ? [target] : original.segments;
		if (
			existing.length &&
			!t.pendingShotIds?.includes(shot.id) &&
			JSON.stringify(chosenRange) === JSON.stringify(shot.chosenRange) &&
			existing.every((segment) => segment.clipId && allowed.has(segment.clipId))
		) {
			return put(updated);
		}
		if (!allowed.size && !existing.length) return put(updated);
		if (!allowed.size) throw new Error("请至少勾选一段视频，再保存到初剪。");

		const live = await fetchCatalog({ projectId, legacyIds: legacyIds(t) });
		const row = timelineRow({
			shot: target
				? { ...edited, duration: target.duration, transition: 0 }
				: edited,
			catalog: live,
			failures: t.failures,
		});
		if (!row.clip) throw new Error(row.gapReason || "所选片段已不可用。");
		const revision = t.receipt.revision;
		return navigator.locks.request("opencut-ad-scene-" + sceneId, async () => {
			const saved = (await loadTasks(projectId)).find(
				(item) => item.id === t.id,
			);
			if (saved?.revision !== t.revision)
				throw new Error("分镜已在另一处更新，请重新打开候选。");
			const receipt = await editorWrite({
				t,
				name: "timeline_replace_shot",
				scope: {
					sceneId,
					expectedRevision: revision,
					rowId: row.id,
					targetElementId,
					clip: row.clip,
					allowedIds: [...allowed],
				},
				source: { kind: "button", id: crypto.randomUUID() },
				apply: () =>
					replaceAdShot({
						editor,
						sceneId,
						skuId: t.skuId,
						row,
						expectedRevision: revision,
						targetElementId,
					}),
			});
			const replacementTargets = { ...t.replacementTargets };
			delete replacementTargets[row.id];
			const next = await put(
				actualTask({
					task: {
						...updated,
						replacementTargets,
						pendingShotIds: updated.pendingShotIds?.filter(
							(id) => id !== row.id,
						),
					},
					receipt,
				}),
			);
			toast.success("已将所选视频写入初剪。");
			return next;
		});
	}
	async function syncQueryFlag({ t, rowId }: { t: AdTask; rowId: string }) {
		const native = t.receipt?.shots.find((r) => r.id === rowId);
		const failure = t.failures[rowId];
		if (
			t.projectId !== projectId ||
			!t.sceneId ||
			!native ||
			native.queryFailed === !!failure
		)
			return t;
		const shot = t.shots.find((s) => s.id === rowId);
		const receipt = await setAdQueryStatus({
			editor,
			sceneId: t.sceneId,
			rowId,
			queryFailed: !!failure,
			gapReason: failure?.reason || shot?.gap || undefined,
			expectedRevision: t.receipt?.revision,
		});
		return put(actualTask({ task: t, receipt }));
	}
	async function confirm({
		t,
		latest,
		operationId,
		sceneId,
	}: {
		t: AdTask;
		latest: AdCatalog;
		operationId: string;
		sceneId: string;
	}) {
		const issues = t.shots.flatMap((s, i) =>
			shotIssues(s, { editableOnly: true }).map(
				(issue) => "第 " + (i + 1) + " 镜：" + issue,
			),
		);
		if (!t.shots.length || issues.length)
			throw new Error(issues.join(" ") || "请先起草分镜。");
		const failed = t.shots.flatMap((s, i) => (t.failures[s.id] ? [i + 1] : []));
		if (failed.length)
			throw new Error(
				"第 " + failed.join("、") + " 镜的候选查询失败，请重试后再生成。",
			);
		const shots = t.shots.map((s) => {
			if (t.failures[s.id]) return s;
			if (s.chosenRange) return s;
			const allowed = new Set(s.candidateIds);
			return refreshShot(s, {
				...latest,
				clips: latest.clips.filter((c) => allowed.has(c.id)),
			});
		});
		const clips = catalogClips({ shots, catalog: latest, previous: t.clips });
		requireReadyFootage(
			timelineRows({ shots, catalog: latest, failures: t.failures }),
		);
		if (
			shots.some(
				(s, i) => s.candidateIds.join() !== t.shots[i].candidateIds.join(),
			)
		) {
			await put({ ...t, shots, clips });
			throw new Error("素材候选已有变化，请查看更新后再生成。");
		}
		return put({
			...preparedStoryboard({ task: { ...t, shots, clips }, sceneId }),
			generationOperationId: operationId,
		});
	}
	async function editorWrite({
		t,
		name,
		scope,
		source,
		apply,
	}: {
		t: AdTask;
		name:
			| "timeline_generate"
			| "timeline_replace_shot"
			| "timeline_reorder"
			| "timeline_update_subtitle";
		scope: Record<string, unknown>;
		source: {
			kind: "button" | "user-message";
			id: string;
			text?: string;
			runId?: string;
		};
		apply: () => Promise<AdTimelineReceipt>;
	}) {
		const input = {
			projectId: t.projectId,
			storyboardId: t.id,
			storyboardRevision: t.revision,
			...scope,
		};
		const identity = {
			name,
			entry: source.kind === "button" ? ("button" as const) : ("chat" as const),
			input,
			projectId: t.projectId,
			runId: source.runId ?? source.id,
		};
		const confirmation =
			name === "timeline_update_subtitle"
				? undefined
				: issueEditorConfirmation({ ...identity, source });
		const receipt = await runEditorTool<AdTimelineReceipt | string>({
			...identity,
			traceId: source.kind === "user-message" ? source.id : undefined,
			callId: crypto.randomUUID(),
			operationId: name + "/" + source.id,
			confirmation,
			validateTarget: async () => {
				if (editor.project.getActiveOrNull()?.metadata.id !== t.projectId)
					return { result: "conflict", value: "请回到所属项目再确认。" };
				const saved = (await loadTasks(t.projectId)).find(
					(entry) => entry.id === t.id,
				);
				if (!saved || saved.revision !== t.revision)
					return {
						result: "conflict",
						value:
							"分镜已更新，当前修订 " +
							(saved?.revision ?? "已移除") +
							"。请核对最新版本。",
					};
				if (
					name !== "timeline_generate" &&
					(!t.sceneId ||
						saved.sceneId !== t.sceneId ||
						readAdTimeline({ editor, sceneId: t.sceneId })?.revision !==
							scope.expectedRevision)
				)
					return {
						result: "conflict",
						value:
							"时间线已被修改，当前修订 " +
							(t.sceneId
								? (readAdTimeline({ editor, sceneId: t.sceneId })?.revision ??
									"已移除")
								: "无") +
							"。请重新预览。",
					};
			},
			execute: async () => ({ result: "success", value: await apply() }),
		});
		if (
			receipt.status !== "completed" ||
			!receipt.value ||
			typeof receipt.value === "string"
		)
			throw new Error(
				typeof receipt.value === "string"
					? receipt.value
					: (receipt.message ?? "操作等待用户确认。"),
			);
		return receipt.value;
	}
	async function generate({
		script,
		source,
	}: {
		script: AdTask;
		source: {
			kind: "button" | "user-message";
			id: string;
			text?: string;
			runId?: string;
		};
	}) {
		const sceneId =
			script.initial && script.sceneId && !script.receipt
				? script.sceneId
				: crypto.randomUUID();
		await editorWrite({
			t: script,
			name: "timeline_generate",
			scope: { sceneId, allowed: allowedClips(script) },
			source,
			apply: () =>
				generateConfirmed({
					script,
					sceneId,
					operationId: "timeline_generate/" + source.id,
				}),
		});
		setHistory(false);
		setOpen(false);
		toast.success("初剪已保存，可在时间线预览和导出。");
	}
	async function generateConfirmed({
		script,
		operationId,
		sceneId,
	}: {
		script: AdTask;
		operationId: string;
		sceneId: string;
	}) {
		const inProject = () =>
			editor.project.getActiveOrNull()?.metadata.id === projectId;
		if (!inProject() || script.projectId !== projectId)
			throw new Error("项目已切换，请回到分镜所属项目后再生成。");
		const live = await fetchCatalog({ projectId, legacyIds: legacyIds(script) });
		const t =
			script.initial && script.sceneId && !script.receipt
				? script
				: await confirm({ t: script, latest: live, operationId, sceneId });
		if (Object.values(t.failures).some((f) => f.attempts < 4))
			throw new Error("请先重试对应镜头的失败查询。");
		const rows = timelineRows({
			shots: t.shots,
			catalog: live,
			failures: t.failures,
		});
		return navigator.locks.request("opencut-ad-scene-" + sceneId, async () => {
			const latest = (await loadTasks(projectId)).find(
				(saved) => saved.id === t.id,
			);
			if (!inProject() || latest?.revision !== t.revision)
				throw new Error("脚本已在另一处更新，请核对最新版本。");
			const receipt = await generateAdTimeline({
				generation: {
					operationId: t.generationOperationId ?? operationId,
					storyboardRevision: t.revision - 1,
				},
				editor,
				rows,
				skuId: t.skuId,
				sceneId,
				title: t.productName + " · 广告初剪",
			});
			await put(actualTask({ task: t, receipt }));
			return receipt;
		});
	}
	async function describeExport({
		sceneId,
		scope = projectId,
	}: { sceneId?: string; scope?: string } = {}) {
		const detached =
			scope === projectId
				? undefined
				: (await storageService.loadProject({ id: scope }))?.project;
		const scenes =
			detached?.scenes ??
			(scope === projectId ? editor.scenes.getScenes() : []);
		const scene = sceneId
			? scenes.find((s) => s.id === sceneId)
			: detached
				? scenes.find((s) => s.id === detached.currentSceneId)
				: editor.scenes.getActiveSceneOrNull();
		if (!scene)
			return "未找到要核对的场景。请先选择场景，再点击编辑器顶部的「导出」。";
		if (!scene.tracks.main.adSkuId) {
			const hasElements = [
				scene.tracks.main,
				...scene.tracks.overlay,
				...scene.tracks.audio,
			].some((track) => track.elements.length);
			return hasElements
				? "当前场景「" +
						scene.name +
						"」含有时间线内容，可点击编辑器顶部的「导出」核对设置。"
				: "当前场景「" + scene.name + "」的时间线为空，请先添加内容。";
		}
		try {
			const { revision, shots } = inspectAdExport({
				scene,
				assets: detached
					? await storageService.loadAllMediaAssets({ projectId: scope })
					: editor.media.getAssets(),
			});
			return (
				"场景「" +
				scene.name +
				"」版本 " +
				revision +
				" 的 " +
				shots.length +
				" 镜通过导出预检。请选择该场景并点击编辑器顶部的「导出」。"
			);
		} catch (error) {
			return (
				"场景「" +
				scene.name +
				"」版本 " +
				timelineRevision(scene.tracks) +
				" 暂无法导出。" +
				messageOf(error)
			);
		}
	}
	async function send({
		message,
		turns,
		signal,
		chatId,
		messageId,
		choice,
		linkedTaskId,
		images,
		pendingBrief,
		targetProjectId: scope,
		targetProjectName,
		runId,
		draftId,
	}: ChatTurn) {
		return work({
			label: "正在理解消息…",
			fn: async (activeSignal) => {
				const projectReply = await dispatchProjectChat({
					turn: {
						messageId,
						conversationId: chatId,
						sourceProjectId: scope,
						text: message,
					},
					linkedTaskId,
					signal: activeSignal,
					choice,
				});
				if (projectReply) {
					await reload();
					return projectReply;
				}
				const fixed = fixedChatPlan(message);
				if (fixed?.action === "unsupported" || fixed?.action === "export_guide")
					return { text: fixed.text, pendingBrief };
				if (fixed?.action === "answer") return { text: fixed.text };
				let libraryError = "";
				const live = await latestCatalog(scope).catch((e) => {
					libraryError = messageOf(e);
					return emptyCatalog;
				});
				const scopedTasks = await loadTasks(scope);
				let current = scopedTasks.find(
					(t) => t.id === (linkedTaskId ?? draftId),
				);
				if (
					!current &&
					!linkedTaskId &&
					(classifyConversation(message) === "script_adjust" ||
						asksForExplanation(message)) &&
					scopedTasks.length === 1
				)
					current = scopedTasks[0];
				if (
					!current &&
					!linkedTaskId &&
					classifyConversation(message) === "script_adjust" &&
					scopedTasks.length > 1
				)
					return {
						text: "请选择本次要修改的工作稿。",
						waitingSlot: {
							field: "storyboard",
							request: message,
							choices: scopedTasks.map((draft) => ({
								id: draft.id,
								label:
									draft.productName +
									" · " +
									draft.query.slice(0, 24) +
									" · 版本 " +
									draft.revision,
							})),
						} satisfies WaitingSlot,
					};
				const reference = message.match(/@(?:当前)?分镜脚本「([^」]+)」/);
				const sceneRef = message.match(/@场景「([^」]+)」/);
				const project = (await storageService.loadProject({ id: scope }))
					?.project;
				if (
					!project ||
					(linkedTaskId && !current) ||
					(reference && reference[1] !== current?.id) ||
					(sceneRef &&
						!project.scenes.some((scene) => scene.id === sceneRef[1]))
				)
					return { text: "指定的项目、脚本或场景与任务归属不符，请重新选择。" };
				const shotNumber = mentionedShot(message);
				const specified = shotNumber
					? current?.shots[shotNumber - 1]
					: undefined;
				const missingShot =
					shotNumber && current?.initial?.shots[shotNumber - 1]
						? "原目标镜头已移除，请重新指定镜头。"
						: "当前工作稿没有第 " + shotNumber + " 镜，请核对镜号。";
				if (
					asksForExplanation(message) &&
					/素材|候选|片段/.test(message) &&
					shotNumber
				) {
					if (!specified)
						return { text: current ? missingShot : "本项目尚未起草分镜。" };
					return {
						text:
							"第 " +
							shotNumber +
							" 镜：" +
							(current?.failures[specified.id]?.reason ||
								specified.gap ||
								"已查询到 " + specified.candidateIds.length + " 个候选。"),
					};
				}
				if (classifyConversation(message) === "script_adjust") {
					if (!current)
						return { text: "本项目尚未起草分镜，请先提供需求或脚本。" };
					if (shotNumber && !specified) return { text: missingShot };
					const matches = quotedShotTargets(message, current.shots);
					if (matches.length > 1)
						return {
							text: "同一字幕对应多个镜头，请选择要修改的镜头。",
							waitingSlot: {
								field: "shot",
								request: message,
								choices: matches,
							} satisfies WaitingSlot,
						};
					if (matches.length === 1) message = matches[0].label + "，" + message;
				}
				if (fixed?.action === "export_check")
					return {
						text: await describeExport({ sceneId: current?.sceneId, scope }),
						pendingBrief,
					};
				const isGeneration = requestsCurrentCut(message);
				if (scope === projectId && current?.sceneId) {
					const receipt = readAdTimeline({ editor, sceneId: current.sceneId });
					// An interrupted generation can already have a saved scene. Preserve
					// its pending scene ID so a retry reconciles the original write.
					if (
						receipt &&
						(!isGeneration || current.receipt) &&
						receipt.revision !== current.receipt?.revision
					)
						current = actualTask({ task: current, receipt });
				}
				const now =
					scope === projectId
						? editor.playback.getCurrentTime() / TICKS_PER_SECOND
						: 0;
				const trimmed = message.trim();
				if (
					shotNumber &&
					current &&
					specified &&
					/临时|仅(?:这|本)次/.test(trimmed) &&
					!/查找|找.*素材|查询/.test(trimmed)
				) {
					const product = live.products.find(
						(entry) => entry.id === current!.productId,
					);
					const requested =
						product?.skus.filter((entry) => trimmed.includes(entry.name)) ?? [];
					if (requested.length !== 1)
						return {
							text: "请选择本镜临时使用的规格。",
							waitingSlot: {
								field: "sku",
								request: message,
								choices:
									product?.skus.map((entry) => ({
										id: entry.id,
										label: entry.name,
									})) ?? [],
							} satisfies WaitingSlot,
						};
					const changed = {
						...specified,
						skuId: requested[0].id,
						selectedIds: null,
						candidateIds: [],
					};
					const checked = await searchRows({
						projectId: scope,
						rows: [changed],
						rowsForContext: current.shots,
						copy: selectionCopy(current),
						catalog: live,
						signal: activeSignal,
						runId: messageId,
					});
					activeSignal.throwIfAborted();
					const shots = current.shots.map((shot) =>
						shot.id === changed.id ? checked.shots[0] : shot,
					);
					const failures = { ...current.failures };
					delete failures[changed.id];
					const next = await put({
						...current,
						shots,
						clips: catalogClips({
							shots,
							catalog: live,
							previous: current.clips,
						}),
						failures: { ...failures, ...checked.failures },
					});
					return {
						taskId: next.id,
						text:
							"已将第 " +
							shotNumber +
							" 镜使用的规格设为「" +
							requested[0].name +
							"」，其他镜头沿用原规格。",
					};
				}
				if (
					/(?:临时|仅这次|这次).{0,20}(?:SKU|规格|款)|(?:SKU|规格).{0,20}(?:临时|仅这次)/i.test(
						message,
					) &&
					!shotNumber
				) {
					if (!current) return { text: "本项目尚未起草分镜，请先明确目标。" };
					return {
						text: "这次临时规格用于哪个镜头？",
						waitingSlot: {
							field: "shot",
							request: message,
							choices: current.shots.map((shot, index) => ({
								id: shot.id,
								label: "第 " + (index + 1) + " 镜",
							})),
						} satisfies WaitingSlot,
					};
				}
				if (isGeneration) {
					if (scope !== projectId)
						return { text: "请在目标项目的时间线中确认生成初剪。" };
					const shown = tasks.find(
						(item) => item.id === (linkedTaskId ?? chatId),
					);
					if (!current || !shown) {
						const drafts = (await loadTasks(scope)).filter(
							(draft) => draft.shots.length,
						);
						return {
							text: drafts.length
								? "请选择要生成的分镜版本，再从分镜中确认。"
								: "请先在当前项目确定要生成的分镜版本。",
							...(drafts.length && {
								waitingSlot: {
									field: "storyboard" as const,
									request: message,
									choices: drafts.map((draft) => ({
										id: draft.id,
										label:
											draft.productName +
											" · " +
											draft.query.slice(0, 24) +
											" · 第 " +
											draft.revision +
											" 版",
									})),
								},
							}),
						};
					}
					if (
						shown.revision !== current.revision ||
						shown.receipt?.revision !== current.receipt?.revision
					)
						return {
							taskId: current.id,
							text: "分镜已更新，请查看最新版本后再确认生成。",
						};
					setStatus("正在按当前分镜生成初剪…");
					await generate({
						script: current,
						source: {
							kind: "user-message",
							id: messageId,
							text: trimmed,
							runId,
						},
					});
					return {
						taskId: current.id,
						text: "已按当前分镜生成初剪，时间线已打开。",
					};
				}
				const compoundCaption = trimmed.match(
					/第\s*([一二三四五六七八九十\d]+)\s*镜(?:的)?字幕(?:改成|改为|换成|替换为)\s*[『「“"]([^』」”"]+)[』」”"]/u,
				);
				if (
					current?.receipt &&
					scope === projectId &&
					compoundCaption &&
					/调换|改序|调序|镜序|移到|移至|放到|互换|对调/.test(trimmed)
				) {
					const move = trimmed.match(
						/第\s*([一二三四五六七八九十\d]+)\s*镜(?:头)?(?:移到|移至|放到|调到)第?\s*([一二三四五六七八九十\d]+)\s*镜/,
					);
					const actual = current.receipt.shots;
					const indexOf = (n: string) =>
						targetIndex("第" + n + "镜", current.shots);
					const captionRow = actual[indexOf(compoundCaption[1])];
					const elementId =
						captionRow?.subtitles?.length === 1 &&
						captionRow.subtitles[0].elementId;
					if (!move || !elementId)
						return {
							taskId: current.id,
							text: "请明确字幕元素及要调换的镜序，例如「把第二镜移到第一镜」。",
						};
					const from = indexOf(move[1]),
						to = indexOf(move[2]);
					if (!actual[from] || !actual[to] || from === to)
						return {
							taskId: current.id,
							text: "请指定两个不同的有效镜头位置。",
						};
					const order = actual.map((s) => s.id);
					order.splice(to, 0, order.splice(from, 1)[0]);
					const plan = {
						...current,
						pendingOrder: order,
						pendingCaption: {
							rowId: captionRow.id,
							elementId,
							text: compoundCaption[2],
						},
					};
					setOrderPreview(plan);
					return {
						taskId: current.id,
						text: "已拟定字幕和镜序调整，请核对两个变化后一起确认。",
					};
				}
				const subtitleOnly = trimmed.match(
					/^(?:请|帮我)?(?:把|将)?第\s*([一二三四五六七八九十\d]+)\s*镜(?:的)?字幕(?:改成|改为|换成|替换为)\s*(?:[『「“"]([^』」”"]+)[』」”"]|([^，,；;。！？!?]+))[。！!]?$/u,
				);
				if (current?.receipt && subtitleOnly && scope === projectId) {
					const index = targetIndex(trimmed, current.shots);
					const row = current.shots[index];
					const actual = current.receipt.shots.find(
						(shot) => shot.id === row?.id,
					);
					if (!actual || actual.subtitles?.length !== 1)
						return {
							taskId: current.id,
							text: "请选定一个有唯一字幕元素的镜头。",
						};
					const text = (subtitleOnly[2] ?? subtitleOnly[3]).trim();
					const sceneId = current.sceneId!;
					const elementId = actual.subtitles[0].elementId;
					const expectedRevision = current.receipt.revision;
					const target = {
						sceneId,
						expectedRevision,
						rowId: row.id,
						elementId,
						text,
					};
					const receipt = await editorWrite({
						t: current,
						name: "timeline_update_subtitle",
						scope: target,
						source: {
							kind: "user-message",
							id: messageId,
							text: trimmed,
							runId,
						},
						apply: () => updateAdSubtitle({ editor, ...target }),
					});
					const next = await put(actualTask({ task: current, receipt }));
					return {
						taskId: next.id,
						text:
							"第 " +
							(index + 1) +
							" 镜字幕已改为「" +
							text +
							"」，场景修订 " +
							receipt.revision +
							"。",
					};
				}
				const startNewDraft = (query: string) => {
					if (libraryError) throw new Error(libraryError);
					const redraw = !!current && /重写|重新起草|重起草|重做整/.test(query);
					const existingScript =
						/\d+\s*(?:s|秒)?\s*[-–—]\s*\d+(?:\.\d+)?\s*(?:s|秒)|第[一二三四五六七八九十\d]+镜[：:]/.test(
							message,
						)
							? message
							: undefined;
					return draftInChat({
						traceId: messageId,
						brief: {
							operationId: runId + "/draft",
							copy: redraw
								? (current?.adoptedCopy?.text ??
									current?.shots
										.map((shot) => shot.voiceover || shot.subtitle)
										.filter(Boolean)
										.join("\n"))
								: undefined,
							query: redraw ? current!.query + "\n" + query : query,
							existingScript:
								existingScript ??
								(redraw ? current!.existingScript : undefined),
							focus:
								statedFocus(message) ?? (redraw ? current!.focus : undefined),
							productId: current?.productId,
							skuId: current?.skuId,
						},
						live,
						signal: activeSignal,
						chatId: draftId,
						current,
						clarification: "",
						scope,
					});
				};
				// A complete new request takes priority over both the last task and any pending clarification.
				const reading = readIntent(trimmed);
				if (!fixed && !images?.length && reading.intent === "script_generate")
					return startNewDraft(trimmed);
				/* 新建项目由对话侧栏先建好，这句话里剩下的部分才是广告需求；
				   直接把它接给起草，别让模型再去理解「新建项目」这层壳。 */
				if (
					!fixed &&
					!images?.length &&
					reading.intent === "project_create" &&
					reading.facts.rest
				)
					return startNewDraft(reading.facts.rest);
				const focus =
					statedFocus(trimmed) ??
					(/^采用建议[。！! ]*$/.test(trimmed) && current?.focusSuggested
						? current.focus
						: undefined);
				if (
					pendingBrief &&
					!fixed &&
					!asksForExplanation(trimmed) &&
					!images?.length &&
					!/[?？]|^(为什么|如何|怎么)/.test(trimmed)
				) {
					if (libraryError) throw new Error(libraryError);
					if (pendingBrief.awaitingGoal)
						return draftInChat({
							traceId: messageId,
							brief: {
								...pendingBrief,
								query: pendingBrief.query + "，主推卖点：" + trimmed,
								awaitingGoal: false,
								awaitingCopy: true,
							},
							live,
							signal: activeSignal,
							chatId: draftId,
							current,
							clarification: "没有文案",
							scope,
						});
					if (pendingBrief.awaitingCopy)
						return draftInChat({
							traceId: messageId,
							brief: {
								...pendingBrief,
								copy: declinedCopy(trimmed)
									? undefined
									: (copyFromMessage(trimmed) ?? trimmed),
							},
							live,
							signal: activeSignal,
							chatId: draftId,
							current,
							clarification: trimmed,
							scope,
						});
					const isScopeReply = live.products.some(
						(p) =>
							trimmed.includes(p.name) ||
							p.skus.some((s) => trimmed.includes(s.name)),
					);
					if (focus || isScopeReply)
						return draftInChat({
							traceId: messageId,
							brief: { ...pendingBrief, focus: focus ?? pendingBrief.focus },
							live,
							signal: activeSignal,
							chatId: draftId,
							current,
							clarification: trimmed,
							scope,
						});
				}
				if (
					current &&
					focus &&
					!images?.length &&
					/^(?:请|选择|我选|采用|确定|侧重|偏向|偏重|重点|以|使用|改为|改成|切换到|改用|偏|主要|想要|我想|我要|这次|就|还是|本次|画面)*(?:使用演示|操作演示|外观展示|展示外观|外观细节|使用过程|使用方法|外观|演示|建议)(?:为主)?[。！! ]*$/.test(
						trimmed,
					)
				) {
					const next = await chooseFocus({
						t: current,
						focus,
						signal: activeSignal,
					});
					if (scope === projectId) setId(next.id);
					return {
						text: "已按「" + next.focus + "」保存，可打开分镜审阅。",
						taskId: next.id,
					};
				}
				if (images?.length && engine !== "codex")
					throw new Error("图片分析需要选择 Codex 或 DeepSeek。");
				const plan =
					fixed ??
					(await planChat({
						message,
						traceId: messageId,
						history: turns,
						engine,
						images,
						signal: activeSignal,
						context: {
							storyboardId: current?.id,
							storyboardRevision: current?.revision,
							sceneId:
								current?.sceneId ??
								(scope === projectId
									? editor.scenes.getActiveSceneOrNull()?.id
									: undefined),
							project: targetProjectName,
							projectId: scope,
							runId,
							scene:
								scope === projectId
									? editor.scenes.getActiveSceneOrNull()?.name
									: undefined,
							playheadSeconds: now,
							shotCount: current?.shots.length ?? 0,
							projectMedia:
								scope !== projectId
									? []
									: editor.media
											.getAssets()
											.map((a) => a.name)
											.slice(0, 48),
							libraryError: libraryError || undefined,
							products: live.products.map((p) => ({
								name: p.name,
								skus: p.skus.map((s) => s.name),
							})),
							activeTask: current
								? {
										query: current.query,
										product: current.productName,
										sku: current.skuName,
										focus: current.focus,
										state: current.receipt
											? "已有初剪"
											: current.initial
												? "初始确认版"
												: "草稿",
										shots: current.shots.map((s, i) => ({
											number: i + 1,
											visual: s.visual,
											规格: live.products
												.find((p) => p.id === s.productId)
												?.skus.find((sku) => sku.id === s.skuId)?.name,
											subtitle: s.subtitle,
											tags: s.tags,
											candidates: s.candidateIds.length,
											duration: s.duration,
											gap: s.gap,
											已采用: current.receipt?.shots
												.find((shot) => shot.id === s.id)
												?.segments.map(
													({
														sourceName,
														sourceIn,
														sourceOut,
														start,
														duration,
														tags,
													}) => ({
														sourceName,
														sourceIn,
														sourceOut,
														start,
														duration,
														tags,
													}),
												),
										})),
									}
								: null,
						},
					}));
				activeSignal.throwIfAborted();
				const query = plan.query || message;
				if (libraryError && ["find", "draft", "amend"].includes(plan.action))
					throw new Error(libraryError);
				if (plan.action === "answer" && plan.waitingField) {
					const missing = plan.waitingField.trim();
					let slot: WaitingSlot = {
						field: "detail",
						request: message,
						modelField: missing,
					};
					const authorizedProducts = live.products.filter(
						(p) => !p.status || p.status === "active",
					);
					if (/project|项目/i.test(missing)) {
						const projects = await storageService.loadAllProjectsMetadata();
						slot = {
							...slot,
							field: "project",
							choices: projects.map((p) => ({
								id: p.id,
								label: p.name + "（" + p.id + "）",
							})),
						};
					} else if (/sku|规格|款式/i.test(missing)) {
						const scope = resolveScope({
							catalog: live,
							query: message,
							productId: current?.productId,
						});
						const owners = scope.product ? [scope.product] : authorizedProducts;
						slot = {
							...slot,
							field: "sku",
							choices: owners.flatMap((p) =>
								p.skus.map((sku) => ({
									id: sku.id,
									label:
										owners.length === 1 ? sku.name : p.name + " · " + sku.name,
								})),
							),
						};
					} else if (/product|商品/i.test(missing)) {
						slot = {
							...slot,
							field: "product",
							choices: authorizedProducts.map(({ id, name }) => ({
								id,
								label: name,
							})),
						};
					} else if (/shot|镜头|分镜号/i.test(missing)) {
						if (!current)
							return { text: "本项目尚未起草分镜，请先提供制作需求。" };
						slot = {
							...slot,
							field: "shot",
							choices: current.shots.map((shot, index) => ({
								id: shot.id,
								label: "第 " + (index + 1) + " 镜",
							})),
						};
					} else if (/focus|侧重/i.test(missing)) {
						slot = {
							...slot,
							field: "focus",
							choices: ["使用演示", "外观展示"].map((label) => ({
								id: label,
								label,
							})),
						};
					}
					return { text: plan.text, waitingSlot: slot, taskId: current?.id };
				}
				if (
					plan.action === "answer" ||
					plan.action === "unsupported" ||
					plan.action === "export_guide"
				)
					return { text: plan.text, pendingBrief };
				if (plan.action === "export_check")
					return {
						text: await describeExport({ sceneId: current?.sceneId, scope }),
						pendingBrief,
					};
				if (plan.action === "draft") return startNewDraft(query);
				if (plan.action === "find") {
					setStatus("正在按规格查找实拍片段…");
					const target = plan.shotNumber
						? current?.shots[plan.shotNumber - 1]
						: undefined;
					const {
						product,
						sku,
						message: reason,
					} = resolveScope({
						catalog: live,
						query,
						productId: current?.productId,
						skuId: target?.skuId ?? current?.skuId,
					});
					if (!product || !sku)
						return { text: reason || "请先明确商品和规格。" };
					const rawRefs = Array.from(
						message.matchAll(/@(标签|原片|规格)「([^」]+)」/g),
					);
					const tags = rawRefs.filter((r) => r[1] === "标签").map((r) => r[2]);
					const originals = rawRefs
						.filter((r) => r[1] === "原片")
						.map((r) => r[2]);
					const lookup = query
						.replace(sku.name, "")
						.replace(product.name, "")
						.replace(/@[^「\s]+「[^」]+」/g, "")
						.replace(
							/(?:请|帮我|搜索|查找|查询|找一下|找出|找|有没有|哪些|素材|片段|视频候选|镜头|给我|看看)/g,
							"",
						)
						.replace(/[的？?。\s]+$/g, "")
						.trim();
					const queryId = crypto.randomUUID();
					const receipt = await runEditorTool({
						name: "clip_search",
						traceId: messageId,
						entry: "chat",
						projectId: scope,
						runId,
						callId: queryId,
						input: {
							projectId: scope,
							skuId: sku.id,
							queryId,
							description: lookup,
							tags,
						},
						execute: async () => {
							const value = await api.command<QueryResult>({
								projectId: scope,
								name: "find_clips",
								signal: activeSignal,
								input: {
									targetSkuId: sku.id,
									criteria: { description: lookup, tags },
									queryId,
								},
							});
							return {
								result:
									value.queryStatus === "failed"
										? "error"
										: value.matches.length
											? "success"
											: "empty",
								value,
							};
						},
					});
					const result = receipt.value;
					if (!result) throw new Error(receipt.message || "素材查询失败。");
					activeSignal.throwIfAborted();
					if (result.queryStatus === "failed")
						throw new Error(result.reason || "素材查询失败");
					const byId = new Map(live.clips.map((c) => [c.id, c]));
					const applicable = result.matches
						.filter(
							(s) =>
								byId.get(s.segmentId)?.skuId === sku.id &&
								(!originals.length ||
									originals.includes(byId.get(s.segmentId)?.sourceName ?? "")),
						);
					const matches = applicable.slice(0, 8);
					return {
						text:
							product.name +
							" · " +
							sku.name +
							(result.outcome === "unavailable" ? " 暂未完成语义选段，可手动查看 " : " 查到 ") +
							applicable.length +
							" 段。" +
							((result.unprocessedAssetIds ?? []).length
								? "另有 " +
									(result.unprocessedAssetIds ?? []).length +
									" 条原片尚未就绪。"
								: ""),
						clips: matches.map((c) => ({
							label:
								c.description +
								" · " +
								seconds(c.sourceInSec) +
								"–" +
								seconds(c.sourceOutSec) +
								"s",
							url: c.previewRef ? api.mediaUrl(c.previewRef) :
								api.mediaUrl(c.sourceRef) + "&projectId=" + encodeURIComponent(scope) +
								"#t=" + c.sourceInSec + "," + c.sourceOutSec,
						})),
					};
				}
				if (!current) {
					return { text: "请先输入制作需求或已有脚本，起草本项目的分镜。" };
				}
				if (scope === projectId) setId(current.id);
				if (plan.action === "amend") {
					setStatus(
						plan.previewOnly ? "正在拟定修改方案…" : "正在修改当前分镜…",
					);
					const positionQuery = message.match(
						/(?:第|到|位置|时间)\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/i,
					);
					const time = positionQuery ? Number(positionQuery[1]) : now;
					const actual = plan.shotNumber
						? current.receipt?.shots[plan.shotNumber - 1]
						: current.receipt?.shots.find(
								(r) => time >= r.start && time < r.start + r.duration,
							);
					let targetId: string | undefined;
					if (actual && /后(?:半)?段|最后一段/.test(message))
						targetId = actual.segments.at(-1)?.elementId;
					else if (actual && /前(?:半)?段|第一段/.test(message))
						targetId = actual.segments[0]?.elementId;
					else if (positionQuery && actual)
						targetId = actual.segments.find(
							(s) => time >= s.start && time < s.start + s.duration,
						)?.elementId;
					const scoped =
						actual && targetId
							? {
									...current,
									replacementTargets: {
										...current.replacementTargets,
										[actual.id]: targetId,
									},
								}
							: current;
					if (plan.previewOnly) {
						const target =
							actual && (plan.shotNumber || positionQuery)
								? scoped.shots.findIndex((s) => s.id === actual.id)
								: plan.shotNumber
									? plan.shotNumber - 1
									: targetIndex(query, scoped.shots);
						if (!scoped.shots[target])
							return { text: "请指出要看修改方案的镜头或时间点。" };
						const segment = actual?.segments.find(
							(s) => s.elementId === targetId,
						);
						const proposal = await prepareAmendment({
							task: scoped,
							traceId: messageId,
							input: {
								projectId: scope,
								query: "第 " + (target + 1) + " 镜 " + query,
								productId: scoped.productId,
								skuId: scoped.skuId,
								focus: focus ?? scoped.focus,
								shots: scoped.shots,
								catalog: live,
								engine,
								signal: activeSignal,
							},
						});
						activeSignal.throwIfAborted();
						const changes = describeAmendment(scoped.shots, proposal.shots);
						const row = proposal.shots.find(
							(s) => s.id === scoped.shots[target].id,
						);
						let preview = "";
						let clips: { label: string; url: string }[] = [];
						if (
							actual &&
							row &&
							searchCriteria(row) !== searchCriteria(scoped.shots[target])
						) {
							const checked = await searchRow({
								projectId: scope,
								runId: messageId,
								copy: selectionCopy(scoped),
								shotNumber: target + 1,
								total: scoped.shots.length,
								shot: {
									...row,
									search: scoped.shots[target].search ?? row.search,
									duration: segment?.duration ?? row.duration,
									selectedIds: null,
								},
								catalog: live,
							});
							const placement = timelineRow({
								shot: checked,
								catalog: live,
								failures: {},
							});
							if (placement.clip) {
								const { clip } = placement;
								const from = segment?.start ?? actual.start;
								const length = segment?.duration ?? actual.duration;
								const delta = placement.duration - length;
								const neighbors = delta
									? scoped.receipt?.shots
											.filter(
												(shot) =>
													shot.id !== actual.id && shot.start >= from + length,
											)
											.map(
												(shot) =>
													"第 " +
													(scoped.receipt!.shots.indexOf(shot) + 1) +
													" 镜",
											)
									: [];
								preview =
									"目标 " +
									(segment?.elementId ?? actual.id) +
									"，时间线 " +
									seconds(from) +
									"–" +
									seconds(from + length) +
									"s；换为 " +
									clip.sourceName +
									" 原片 " +
									seconds(clip.sourceIn) +
									"–" +
									seconds(clip.sourceOut) +
									"s。受影响邻镜：" +
									(neighbors?.join("、") || "无") +
									"。";
								clips = [
									{
										label:
											clip.label +
											" · " +
											seconds(clip.sourceIn) +
											"–" +
											seconds(clip.sourceOut) +
											"s",
										url: clip.previewUrl,
									},
								];
								setReplacement({
									task: {
										...scoped,
										clips: { ...scoped.clips, [clip.id]: clip },
										pendingShotIds: [...(scoped.pendingShotIds ?? []), row.id],
									},
									shot: { ...checked, selectedIds: [clip.id] },
									elementId: segment?.elementId,
									summary: preview,
								});
							} else preview = placement.gapReason || "暂无可播的替换候选。";
						}
						return {
							taskId: current.id,
							clips,
							text: changes.length
								? "分镜第 " +
									current.revision +
									" 版的修改方案（待应用）\n" +
									(segment
										? "目标片段：" +
											segment.sourceName +
											" · 原片 " +
											seconds(segment.sourceIn) +
											"–" +
											seconds(segment.sourceOut) +
											"s\n"
										: "") +
									changes.join("\n") +
									(preview ? "\n" + preview : "")
								: "当前方案与已保存的分镜相同。",
						};
					}
					const next = await amendTask({
						t: scoped,
						text: query,
						signal: activeSignal,
						chosenFocus: focus,
						runId: messageId,
					});
					const changed = next.shots.flatMap((s, i) =>
						JSON.stringify(s) !== JSON.stringify(current.shots[i])
							? [i + 1]
							: [],
					);
					return {
						taskId: next.id,
						text:
							"改稿已保存" +
							(changed.length ? "，涉及第 " + changed.join("、") + " 镜" : "") +
							"。" +
							(next.receipt
								? "可在对应镜头打开视频候选，保存选择以更新初剪。"
								: current.initial
									? "请重新确认修改后的脚本。"
									: "可打开脚本核对。"),
					};
				}
				if (scope !== projectId)
					return {
						taskId: current.id,
						text: "可打开该项目的分镜脚本核对候选和缺口。",
					};
				selectTask(current.id);
				return {
					taskId: current.id,
					text: current.receipt
						? "已打开生成后版，可查看每镜采用结果。"
						: "已打开分镜脚本，请核对候选和缺口后确认。",
				};
			},
			external: signal,
		});
	}
	function inspect(shot: AdShot) {
		if (task) setInspector({ shot, task, historical: history });
	}
	const locked = !!status;
	return (
		<>
			<ChatSidebar
				projectId={projectId}
				engine={engine}
				onEngine={setEngine}
				busy={locked}
				status={status}
				onStop={() => abort.current?.abort()}
				onSend={send}
				onResume={({ sourceId, sourceProjectId, chatId, signal }) =>
					work({
						label: "正在核对项目任务…",
						fn: async (activeSignal) => {
							const result = await resumeProjectChat({
								messageId: sourceId,
								conversationId: chatId,
								sourceProjectId,
								signal: activeSignal,
							});
							await reload();
							return result;
						},
						external: signal,
					})
				}
				onOpenTask={selectTask}
				collapsed={collapsed}
				onFold={onFold}
				catalog={catalog}
				captureFrame={async () => {
					const frame = await editor.renderer.createSnapshot();
					if (!frame.success)
						throw new Error("请在时间线上定位到有画面的位置再截图。");
					return new Promise<string>((resolve, reject) => {
						const reader = new FileReader();
						reader.onload = () => resolve(String(reader.result));
						reader.onerror = () => reject(new Error("读取当前帧失败。"));
						reader.readAsDataURL(frame.blob);
					});
				}}
			/>
			<Dialog
				open={open}
				onOpenChange={(v) => {
					if (!locked) {
						setOpen(v);
						if (!v) {
							setInspector(undefined);
							setEditing(false);
						}
					}
				}}
			>
				<DialogContent className="ad-ui ad-board">
					<div className="ad-heading">
						<div className="ad-heading-icon">
							<Clapperboard size={21} />
						</div>
						<div>
							<DialogTitle>分镜脚本</DialogTitle>
							<DialogDescription className="sr-only">
								核对分镜内容并选择候选片段。
							</DialogDescription>
						</div>
						{!editing && task?.initial && task.receipt && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon"
										className="absolute top-5 right-13 text-muted-foreground aria-pressed:bg-blue-500/10 aria-pressed:text-blue-600 dark:aria-pressed:text-blue-400"
										aria-label="显示初始版本"
										aria-pressed={history}
										disabled={locked}
										onClick={() => setHistory((visible) => !visible)}
									>
										<History />
									</Button>
								</TooltipTrigger>
								<TooltipContent side="bottom" align="end">
									显示初始版本
								</TooltipContent>
							</Tooltip>
						)}
					</div>
					{(error || status) && (
						<div className={error ? "ad-alert" : "ad-running"} role="status">
							{status || error}
						</div>
					)}
					{!task || !storyboard ? (
						<p className="px-5 py-6 text-sm text-muted-foreground">
							暂无分镜脚本。请在右侧 AI 对话中描述剪辑需求。
						</p>
					) : editing ? (
						<StoryboardEdit
							key={task.id}
							shots={task.shots}
							catalog={catalog}
							locked={locked}
							onCancel={() => setEditing(false)}
							onSave={(shots) =>
								void action({
									label: "正在保存分镜并更新候选…",
									fn: (signal) =>
										saveStoryboard({ t: task, draft: shots, signal }),
								})
							}
						/>
					) : (
						<>
							{!history && replacement?.task.id === task.id && (
								<div className="ad-focus">
									{replacement.summary}
									<button
										className="ad-secondary"
										disabled={locked}
										onClick={() =>
											void action({
												label: "正在应用换片方案…",
												fn: async () => {
													try {
														await saveCandidates({
															t: replacement.task,
															shot: replacement.shot,
															ids: replacement.shot.selectedIds,
															targetElementId: replacement.elementId,
														});
													} finally {
														setReplacement(undefined);
													}
												},
											})
										}
									>
										确认换片方案
									</button>
								</div>
							)}
							{!history && task.pendingOrder && (
								<div className="ad-focus">
									脚本已提出新的镜头顺序。
									<button
										className="ad-secondary"
										disabled={locked}
										onClick={() => setOrderPreview(task)}
									>
										预览顺序调整
									</button>
									<button
										className="ad-link"
										disabled={locked}
										onClick={() =>
											void action({
												label: "撤回顺序提议…",
												fn: () =>
													put(
														actualTask({
															task: { ...task, pendingOrder: undefined },
															receipt: task.receipt!,
														}),
													),
											})
										}
									>
										保留现有顺序
									</button>
								</div>
							)}
							{!history && coverageNotice({ catalog, skuId: task.skuId }) && (
								<p className="ad-running">
									{coverageNotice({ catalog, skuId: task.skuId })}
								</p>
							)}
							<div className="ad-script-scroll">
								<ScriptTable
									task={task}
									shots={storyboard.shots}
									catalog={catalog}
									rows={reviewedRows}
									historical={history}
									onCandidates={inspect}
									onRetry={(s) =>
										void action({
											label: "正在重查该镜的素材…",
										fn: (signal) => retryShot({ t: task, s, signal }),
										})
									}
								/>
							</div>
							{!history && (
								<div className="ad-footer">
									<button
										className="ad-secondary"
										disabled={locked}
										onClick={() => setEditing(true)}
									>
										编辑
									</button>
									<button
										className="ad-action"
										disabled={locked}
										onClick={() =>
											void action({
												label: "正在按当前分镜生成初剪…",
												fn: () =>
													generate({
														script: task,
														source: { kind: "button", id: crypto.randomUUID() },
													}),
											})
										}
									>
										生成 <Clapperboard size={15} />
									</button>
								</div>
							)}
						</>
					)}
				</DialogContent>
			</Dialog>
			{orderPreview && (
				<OrderPreview
					task={orderPreview}
					onClose={() => setOrderPreview(undefined)}
					onApply={() =>
						action({
							label: "正在调整原生时间线…",
							fn: async () => {
								const t = orderPreview;
								const latest = (await loadTasks(projectId)).find(
									(item) => item.id === t.id,
								);
								if (latest?.revision !== t.revision) {
									setOrderPreview(undefined);
									throw new Error("脚本已更新，请重新预览。");
								}
								const receipt = await editorWrite({
									t,
									name: "timeline_reorder",
									scope: {
										sceneId: t.sceneId!,
										expectedRevision: t.receipt!.revision,
										order: t.pendingOrder,
										caption: t.pendingCaption,
									},
									source: { kind: "button", id: crypto.randomUUID() },
									apply: () =>
										reorderAdTimeline({
											editor,
											sceneId: t.sceneId!,
											order: t.pendingOrder!,
											caption: t.pendingCaption,
											expectedRevision: t.receipt!.revision,
										}),
								});
								await put(
									actualTask({
										task: {
											...t,
											pendingOrder: undefined,
											pendingCaption: undefined,
										},
										receipt,
									}),
								);
								setOrderPreview(undefined);
							},
						})
					}
				/>
			)}
			{inspector && (
				<Candidates
					projectId={projectId}
					shot={inspector.shot}
					number={
						(inspector.historical
							? inspector.task.initial!.shots
							: inspector.task.shots
						).findIndex((s) => s.id === inspector.shot.id) + 1
					}
					clips={
						inspector.historical
							? inspector.task.initial!.clips
							: inspector.task.clips
					}
					readOnly={inspector.historical}
					onClose={() => setInspector(undefined)}
					segments={
						inspector.historical
							? undefined
							: inspector.task.receipt?.shots.find(
									(row) => row.id === inspector.shot.id,
								)?.segments
					}
					initialSegment={
						inspector.task.replacementTargets?.[inspector.shot.id]
					}
					onSave={({ ids, segmentId, chosenRange }) =>
						action({
							label: "正在保存视频选择…",
							fn: async () => {
								await saveCandidates({
									t: inspector.task,
									shot: inspector.shot,
									ids,
									chosenRange,
									targetElementId: segmentId,
								});
								setInspector(undefined);
							},
						})
					}
				/>
			)}
		</>
	);
}
