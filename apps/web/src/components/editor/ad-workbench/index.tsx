"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, History } from "lucide-react";
import { toast } from "sonner";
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
	requestsNewStoryboard,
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
} from "@/lib/ad-timeline";
import { inspectAdExport } from "@/lib/ad-timeline/export";
import {
	loadTasks,
	saveTask,
	type AdTask,
	type Engine,
	type Focus,
} from "./task-store";
import {
	actualTask,
	catalogClips,
	fetchCatalog,
	timelineRows,
	timelineRow,
	searchRow,
	searchRows,
	coverageNotice,
} from "./projection";
import { Candidates, seconds } from "./shot-inspector";
import { StoryboardEdit } from "./storyboard-edit";
import { ScriptTable } from "./script-table";
import { OrderPreview } from "./order-preview";
import { api } from "../ad-library/client";
import type { QueryResult } from "../ad-library/types";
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
		return timelineRows(
			storyboard.shots,
			{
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
			history ? {} : task.failures,
		);
	}, [storyboard, task, history]);
	const put = useCallback(async (next: AdTask) => {
		const saved = await saveTask(next);
		if (mounted.current)
			setTasks((all) => [saved, ...all.filter((t) => t.id !== saved.id)]);
		return saved;
	}, []);
	const reload = useCallback(async () => {
		const list = await loadTasks(projectId);
		if (mounted.current) setTasks(list);
	}, [projectId]);
	const latestCatalog = useCallback(async () => {
		const latest = await fetchCatalog(projectId);
		if (mounted.current) setCatalog(latest);
		return latest;
	}, [projectId]);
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
				if (!receipt || receipt.revision === existing.receipt?.revision)
					return existing;
				await editor.project.saveCurrentProject({ throwOnError: true });
				if (inProject()) return put(actualTask(existing, receipt));
			}),
		[editor, projectId, put],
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
			const sceneId = editor.scenes.getActiveSceneOrNull()?.id;
			if (sceneId)
				await syncTimeline({
					sceneId,
					canSync: () => alive && !working.current,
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
	async function work<T>(
		label: string,
		fn: (signal: AbortSignal) => Promise<T>,
		external?: AbortSignal,
	): Promise<T> {
		if (working.current) throw new Error("当前操作进行中。");
		working.current = true;
		const controller = new AbortController();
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
	function action(
		label: string,
		fn: (signal: AbortSignal) => Promise<unknown>,
	) {
		return work(label, fn).then(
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
	async function draftInChat(
		brief: PendingAdBrief,
		live: AdCatalog,
		signal: AbortSignal,
		chatId: string,
		current: AdTask | undefined,
		clarification = "",
	) {
		const { product, sku, message } = resolveScope({
			...brief,
			catalog: live,
			query: clarification || brief.query,
		});
		if (!product || !sku) {
			const options = product
				? product.skus.map((s) => s.name)
				: live.products
						.filter((p) => !p.status || p.status === "active")
						.map((p) => p.name);
			return {
				text:
					(message || "请明确商品和规格。") +
					(options.length ? " 可选：" + options.join("、") + "。" : ""),
				pendingBrief: { ...brief, productId: product?.id ?? brief.productId },
			};
		}
		if (!brief.focus) {
			return {
				text: "这条广告希望侧重使用演示，还是外观展示？",
				pendingBrief: { ...brief, productId: product.id, skuId: sku.id },
			};
		}
		setStatus("正在按规格试查素材、起草分镜…");
		const result = await draftStoryboard({
			...brief,
			projectId,
			engine,
			focus: brief.focus,
			productId: product.id,
			skuId: sku.id,
			catalog: live,
			signal,
		});
		signal.throwIfAborted();
		const checked = await searchRows(projectId, result.shots, live, signal);
		signal.throwIfAborted();
		const saved = await put({
			...result,
			shots: checked.shots,
			id: current?.id ?? chatId,
			projectId,
			revision: current?.revision ?? 0,
			updatedAt: 0,
			query: brief.query,
			existingScript: brief.existingScript,
			productId: product.id,
			productName: product.name,
			skuId: sku.id,
			skuName: sku.name,
			engine,
			clips: catalogClips(checked.shots, live),
			failures: checked.failures,
		});
		setId(saved.id);
		setHistory(false);
		return {
			taskId: saved.id,
			text:
				(current ? "已更新当前脚本，按「" : "已新建脚本，按「") +
				saved.focus +
				"」起草 " +
				saved.shots.length +
				" 镜，可打开分镜预览候选并确认。",
		};
	}
	async function amendTask(
		t: AdTask,
		text: string,
		signal: AbortSignal,
		chosenFocus?: Focus,
	) {
		const live = await latestCatalog();
		const result = await amendStoryboard({
			query: text,
			projectId,
			shots: t.shots,
			productId: t.productId,
			skuId: t.skuId,
			focus: chosenFocus ?? t.focus,
			catalog: live,
			engine,
			signal,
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
				(prior.visual !== shot.visual || prior.subtitle !== shot.subtitle) &&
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
		const checked = await searchRows(projectId, revised, live, signal);
		signal.throwIfAborted();
		const failures = { ...t.failures };
		for (const row of changed) delete failures[row.id];
		const shots = result.shots.map(
			(row) => checked.shots.find((item) => item.id === row.id) ?? row,
		);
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
			clips: catalogClips(shots, live, t.clips),
		});
		for (const row of changed) next = await syncQueryFlag(next, row.id);
		return next;
	}
	async function chooseFocus(t: AdTask, focus: Focus, signal: AbortSignal) {
		if (t.focus === focus)
			return t.focusSuggested ? put({ ...t, focusSuggested: false }) : t;
		const live = await latestCatalog();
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
		const checked = await searchRows(projectId, revised, live, signal);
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
			clips: catalogClips(checked.shots, live),
		});
	}
	function preparedStoryboard(t: AdTask): AdTask {
		return {
			...t,
			sceneId: crypto.randomUUID(),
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
	async function saveStoryboard(
		t: AdTask,
		draft: AdShot[],
		signal: AbortSignal,
	) {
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
				prior.subtitle !== shot.subtitle ||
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
		const checked = await searchRows(projectId, changed, live, signal);
		signal.throwIfAborted();
		const byId = new Map(checked.shots.map((row) => [row.id, row]));
		const shots = draft.map((row) => byId.get(row.id) ?? row);
		const failures = { ...t.failures };
		for (const row of changed) delete failures[row.id];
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
			clips: catalogClips(shots, live, t.clips),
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
	async function retryShot(t: AdTask, s: AdShot) {
		let live: AdCatalog;
		let changed = s;
		const failures = { ...t.failures };
		try {
			live = await latestCatalog();
			changed = await searchRow(projectId, s, live);
			delete failures[s.id];
		} catch (e) {
			live = catalog;
			failures[s.id] = {
				attempts: Math.min(4, (failures[s.id]?.attempts ?? 0) + 1),
				reason: messageOf(e),
			};
			changed = { ...s, candidateIds: [], gap: "" };
		}
		const shots = t.shots.map((old) => (old.id === s.id ? changed : old));
		const next = await put({
			...t,
			shots,
			failures,
			clips: catalogClips(shots, live, t.clips),
		});
		return syncQueryFlag(next, s.id);
	}
	async function saveCandidates(
		t: AdTask,
		shot: AdShot,
		ids: string[] | null,
		targetElementId?: string,
	) {
		const selectedIds =
			ids === null ? null : shot.candidateIds.filter((id) => ids.includes(id));
		const edited = { ...shot, selectedIds };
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
			existing.every((segment) => segment.clipId && allowed.has(segment.clipId))
		) {
			return put(updated);
		}
		if (!allowed.size && !existing.length) return put(updated);
		if (!allowed.size) throw new Error("请至少勾选一段视频，再保存到初剪。");

		const live = await latestCatalog();
		const row = timelineRow(
			target ? { ...edited, duration: target.duration, transition: 0 } : edited,
			live,
			t.failures,
		);
		if (!row.clip) throw new Error(row.gapReason || "所选片段已不可用。");
		const revision = t.receipt.revision;
		return navigator.locks.request("opencut-ad-scene-" + sceneId, async () => {
			const saved = (await loadTasks(projectId)).find(
				(item) => item.id === t.id,
			);
			if (saved?.revision !== t.revision)
				throw new Error("分镜已在另一处更新，请重新打开候选。");
			const receipt = await replaceAdShot({
				editor,
				sceneId,
				skuId: t.skuId,
				row,
				expectedRevision: revision,
				targetElementId,
			});
			const replacementTargets = { ...t.replacementTargets };
			delete replacementTargets[row.id];
			const next = await put(
				actualTask(
					{
						...updated,
						replacementTargets,
						pendingShotIds: updated.pendingShotIds?.filter(
							(id) => id !== row.id,
						),
					},
					receipt,
				),
			);
			toast.success("已将所选视频写入初剪。");
			return next;
		});
	}
	async function syncQueryFlag(t: AdTask, rowId: string) {
		const native = t.receipt?.shots.find((r) => r.id === rowId);
		const failure = t.failures[rowId];
		if (!t.sceneId || !native || native.queryFailed === !!failure) return t;
		const shot = t.shots.find((s) => s.id === rowId);
		const receipt = await setAdQueryStatus({
			editor,
			sceneId: t.sceneId,
			rowId,
			queryFailed: !!failure,
			gapReason: failure?.reason || shot?.gap || undefined,
			expectedRevision: t.receipt?.revision,
		});
		return put(actualTask(t, receipt));
	}
	async function confirm(t: AdTask, latest: AdCatalog) {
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
			const allowed = new Set(s.candidateIds);
			return refreshShot(s, {
				...latest,
				clips: latest.clips.filter((c) => allowed.has(c.id)),
			});
		});
		const clips = catalogClips(shots, latest, t.clips);
		requireReadyFootage(timelineRows(shots, latest, t.failures));
		if (
			shots.some(
				(s, i) => s.candidateIds.join() !== t.shots[i].candidateIds.join(),
			)
		) {
			await put({ ...t, shots, clips });
			throw new Error("素材候选已有变化，请查看更新后再生成。");
		}
		return put(preparedStoryboard({ ...t, shots, clips }));
	}
	async function generate(script: AdTask) {
		const inProject = () =>
			editor.project.getActiveOrNull()?.metadata.id === projectId;
		if (!inProject() || script.projectId !== projectId)
			throw new Error("项目已切换，请回到分镜所属项目后再生成。");
		const live = await latestCatalog();
		const t =
			script.initial && script.sceneId && !script.receipt
				? script
				: await confirm(script, live);
		const sceneId = t.sceneId!;
		if (Object.values(t.failures).some((f) => f.attempts < 4))
			throw new Error("请先重试对应镜头的失败查询。");
		const rows = timelineRows(t.shots, live, t.failures);
		await navigator.locks.request("opencut-ad-scene-" + sceneId, async () => {
			const latest = (await loadTasks(projectId)).find(
				(saved) => saved.id === t.id,
			);
			if (!inProject() || latest?.revision !== t.revision)
				throw new Error("脚本已在另一处更新，请核对最新版本。");
			const receipt = await generateAdTimeline({
				editor,
				rows,
				skuId: t.skuId,
				sceneId,
				title: t.productName + " · 广告初剪",
			});
			await put(actualTask(t, receipt));
		});
		setHistory(false);
		setOpen(false);
		toast.success("初剪已保存，可在时间线预览和导出。");
	}
	function describeExport(sceneId?: string) {
		const scenes = editor.scenes;
		const scene = sceneId ? scenes.getScenes().find((s) => s.id === sceneId) : scenes.getActiveSceneOrNull();
		if (!scene) return "未找到要核对的场景。请先选择场景，再点击编辑器顶部的「导出」。";
		if (!scene.tracks.main.adSkuId) {
			const hasElements = [scene.tracks.main, ...scene.tracks.overlay, ...scene.tracks.audio].some((track) => track.elements.length);
			return hasElements
				? "当前场景「" + scene.name + "」含有时间线内容，可点击编辑器顶部的「导出」核对设置。"
				: "当前场景「" + scene.name + "」的时间线为空，请先添加内容。";
		}
		try {
			const { revision, shots } = inspectAdExport(scene, editor.media.getAssets());
			return "场景「" + scene.name + "」版本 " + revision + " 的 " + shots.length + " 镜通过导出预检。请选择该场景并点击编辑器顶部的「导出」。";
		} catch (error) {
			return "场景「" + scene.name + "」暂无法导出。" + messageOf(error);
		}
	}
	async function send({
		message, turns, signal, chatId, messageId, choice, linkedTaskId, images, pendingBrief,
	}: ChatTurn) {
		return work(
			"正在理解消息…",
			async (activeSignal) => {
				const projectReply = await dispatchProjectChat({
					turn: { messageId, conversationId: chatId, sourceProjectId: projectId, text: message },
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
				if (fixed?.action === "answer")
					return { text: fixed.text };
				let libraryError = "";
				const live = await latestCatalog().catch((e) => {
					libraryError = messageOf(e);
					return emptyCatalog;
				});
				let current = (await loadTasks(projectId)).find(
					(t) => t.id === (linkedTaskId ?? chatId),
				);
				if (fixed?.action === "export_check")
					return { text: describeExport(current?.sceneId), pendingBrief };
				const isGeneration = requestsCurrentCut(message);
				if (current?.sceneId) {
					const receipt = readAdTimeline({ editor, sceneId: current.sceneId });
					// An interrupted generation can already have a saved scene. Preserve
					// its pending scene ID so a retry reconciles the original write.
					if (
						receipt &&
						(!isGeneration || current.receipt) &&
						receipt.revision !== current.receipt?.revision
					)
						current = actualTask(current, receipt);
				}
				const now = editor.playback.getCurrentTime() / TICKS_PER_SECOND;
				const trimmed = message.trim();
				if (isGeneration) {
					const shown = tasks.find((item) => item.id === (linkedTaskId ?? chatId));
					if (!current || !shown)
						return { text: "请先在当前项目确定要生成的分镜版本。" };
					if (
						shown.revision !== current.revision ||
						shown.receipt?.revision !== current.receipt?.revision
					)
						return { taskId: current.id, text: "分镜已更新，请查看最新版本后再确认生成。" };
					setStatus("正在按当前分镜生成初剪…");
					await generate(current);
					return {
						taskId: current.id,
						text: "已按当前分镜生成初剪，时间线已打开。",
					};
				}
				const startNewDraft = (query: string) => {
					if (libraryError) throw new Error(libraryError);
					const existingScript =
						/\d+\s*(?:s|秒)?\s*[-–—]\s*\d+(?:\.\d+)?\s*(?:s|秒)|第[一二三四五六七八九十\d]+镜[：:]/.test(
							message,
						)
							? message
							: undefined;
					return draftInChat(
						{
							query,
							existingScript,
							focus: statedFocus(message),
							productId: current?.productId,
							skuId: current?.skuId,
						},
						live,
						activeSignal,
						chatId,
						current,
					);
				};
				// A complete new request takes priority over both the last task and any pending clarification.
				if (!fixed && !images?.length && requestsNewStoryboard(trimmed))
					return startNewDraft(trimmed);
				const focus =
					statedFocus(trimmed) ??
					(/^采用建议[。！! ]*$/.test(trimmed) && current?.focusSuggested
						? current.focus
						: undefined);
				if (
					pendingBrief &&
					!fixed && !asksForExplanation(trimmed) &&
					!images?.length &&
					!/[?？]|^(为什么|如何|怎么)/.test(trimmed)
				) {
					if (libraryError) throw new Error(libraryError);
					const isScopeReply = live.products.some(
						(p) =>
							trimmed.includes(p.name) ||
							p.skus.some((s) => trimmed.includes(s.name)),
					);
					if (focus || isScopeReply)
						return draftInChat(
							{ ...pendingBrief, focus: focus ?? pendingBrief.focus },
							live,
							activeSignal,
							chatId,
							current,
							trimmed,
						);
				}
				if (
					current &&
					focus &&
					!images?.length &&
					/^(?:请|选择|我选|采用|确定|侧重|偏向|偏重|重点|以|使用|改为|改成|切换到|改用|偏|主要|想要|我想|我要|这次|就|还是|本次|画面)*(?:使用演示|操作演示|外观展示|展示外观|外观细节|使用过程|使用方法|外观|演示|建议)(?:为主)?[。！! ]*$/.test(
						trimmed,
					)
				) {
					const next = await chooseFocus(current, focus, activeSignal);
					setId(next.id);
					return {
						text: "已按「" + next.focus + "」保存，可打开分镜审阅。",
						taskId: next.id,
					};
				}
				if (images?.length && engine !== "codex")
					throw new Error("图片分析需要选择 Codex Agent。");
				const plan = fixed ?? await planChat({
					message,
					history: turns,
					engine,
					images,
					signal: activeSignal,
					context: {
						project: editor.project.getActive().metadata.name,
						scene: editor.scenes.getActiveSceneOrNull()?.name,
						playheadSeconds: now,
						shotCount: current?.shots.length ?? 0,
						projectMedia: editor.media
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
				});
				activeSignal.throwIfAborted();
				const query = plan.query || message;
				if (libraryError && ["find", "draft", "amend"].includes(plan.action))
					throw new Error(libraryError);
				if (plan.action === "answer" || plan.action === "unsupported" || plan.action === "export_guide")
					return { text: plan.text, pendingBrief };
				if (plan.action === "export_check")
					return { text: describeExport(current?.sceneId), pendingBrief };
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
						.replace(/@[^「\s]+「[^」]+」/g, "")
						.replace(
							/(?:请|帮我|搜索|查找|查询|找一下|找出|找|有没有|哪些|素材|片段|视频候选|镜头|给我|看看)/g,
							"",
						)
						.replace(/[的？?。\s]+$/g, "")
						.trim();
					const result = await api.command<QueryResult>(
						projectId,
						"find_clips",
						{
							targetSkuId: sku.id,
							criteria: { description: lookup, tags },
							queryId: crypto.randomUUID(),
						},
					);
					activeSignal.throwIfAborted();
					if (result.queryStatus === "failed")
						throw new Error(result.reason || "素材查询失败");
					const byId = new Map(live.clips.map((c) => [c.id, c]));
					const applicable = result.matches
						.filter(
							(s) =>
								!originals.length ||
								originals.includes(byId.get(s.segmentId)?.sourceName ?? ""),
						)
						.filter((s) => tags.every((tag) => s.tags.includes(tag)));
					const matches = applicable.slice(0, 8);
					return {
						text:
							product.name +
							" · " +
							sku.name +
							" 查到 " +
							applicable.length +
							" 段。" +
							(result.unprocessedAssetIds.length
								? "另有 " +
									result.unprocessedAssetIds.length +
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
							url: api.mediaUrl(c.previewRef),
						})),
					};
				}
				if (!current) {
					return { text: "请先输入制作需求或已有脚本，起草本项目的分镜。" };
				}
				setId(current.id);
				if (plan.action === "amend") {
					setStatus(plan.previewOnly ? "正在拟定修改方案…" : "正在修改当前分镜…");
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
						const target = actual && (plan.shotNumber || positionQuery)
							? scoped.shots.findIndex((s) => s.id === actual.id)
							: plan.shotNumber ? plan.shotNumber - 1 : targetIndex(query, scoped.shots);
						if (!scoped.shots[target]) return { text: "请指出要看修改方案的镜头或时间点。" };
						const segment = actual?.segments.find((s) => s.elementId === targetId);
						const proposal = await amendStoryboard({
							projectId, query: "第 " + (target + 1) + " 镜 " + query,
							productId: scoped.productId, skuId: scoped.skuId, focus: focus ?? scoped.focus,
							shots: scoped.shots, catalog: live, engine, signal: activeSignal,
						});
						activeSignal.throwIfAborted();
						const changes = describeAmendment(scoped.shots, proposal.shots);
						return {
							taskId: current.id,
							text: changes.length
								? "分镜第 " + current.revision + " 版的修改方案（待应用）\n" +
									(segment ? "目标片段：" + segment.sourceName + " · 原片 " + seconds(segment.sourceIn) + "–" + seconds(segment.sourceOut) + "s\n" : "") +
									changes.join("\n")
								: "当前方案与已保存的分镜相同。",
						};
					}
					const next = await amendTask(scoped, query, activeSignal, focus);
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
				selectTask(current.id);
				return {
					taskId: current.id,
					text: current.receipt
						? "已打开生成后版，可查看每镜采用结果。"
						: "已打开分镜脚本，请核对候选和缺口后确认。",
				};
			},
			signal,
		);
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
				onResume={({ sourceId, chatId, signal }) =>
					work("正在核对项目任务…", async (activeSignal) => {
						const result = await resumeProjectChat({
							messageId: sourceId,
							conversationId: chatId,
							sourceProjectId: projectId,
							signal: activeSignal,
						});
						await reload();
						return result;
					}, signal)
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
								void action("正在保存分镜并更新候选…", (signal) =>
									saveStoryboard(task, shots, signal),
								)
							}
						/>
					) : (
						<>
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
											void action("撤回顺序提议…", () =>
												put(
													actualTask(
														{ ...task, pendingOrder: undefined },
														task.receipt!,
													),
												),
											)
										}
									>
										保留现有顺序
									</button>
								</div>
							)}
							{!history && coverageNotice(catalog, task.skuId) && (
								<p className="ad-running">
									{coverageNotice(catalog, task.skuId)}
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
										void action("正在重查该镜的素材…", () => retryShot(task, s))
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
											void action("正在按当前分镜生成初剪…", () =>
												generate(task),
											)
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
						action("正在调整原生时间线…", async () => {
							const t = orderPreview;
							const latest = (await loadTasks(projectId)).find(
								(item) => item.id === t.id,
							);
							if (latest?.revision !== t.revision) {
								setOrderPreview(undefined);
								throw new Error("脚本已更新，请重新预览。");
							}
							const receipt = await reorderAdTimeline({
								editor,
								sceneId: t.sceneId!,
								order: t.pendingOrder!,
								expectedRevision: t.receipt!.revision,
							});
							await put(actualTask({ ...t, pendingOrder: undefined }, receipt));
							setOrderPreview(undefined);
						})
					}
				/>
			)}
			{inspector && (
				<Candidates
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
					onSave={(ids, segmentId) =>
						action("正在保存视频选择…", async () => {
							await saveCandidates(
								inspector.task,
								inspector.shot,
								ids,
								segmentId,
							);
							setInspector(undefined);
						})
					}
				/>
			)}
		</>
	);
}
