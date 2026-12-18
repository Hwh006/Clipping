"use client";

import { useEffect, useRef, useState } from "react";
import {
	captureAdExport,
	releaseAdExport,
	type CutExportSnapshot,
} from "@/lib/ad-timeline/export";
import {
	beginAdExport,
	confirmAdExport,
	getAdExportJob,
	finishAdExport,
	type AdExportJob,
} from "@/lib/ad-timeline/export-store";
import { timelineRevision } from "@/lib/ad-timeline/receipt";
import { TransitionTopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/utils/ui";
import {
	getExportMimeType,
	getExportFileExtension,
	downloadBuffer,
} from "@/export";
import { Check, Copy, Download, RotateCcw } from "lucide-react";
import {
	EXPORT_FORMAT_VALUES,
	EXPORT_QUALITY_VALUES,
	type ExportFormat,
	type ExportQuality,
	type ExportResult,
} from "@/export";
import {
	Section,
	SectionContent,
	SectionHeader,
	SectionTitle,
} from "@/components/section";
import { useEditor } from "@/editor/use-editor";
import { issueEditorConfirmation, runEditorTool } from "@/lib/ad-runtime/host";
import { describeScene } from "@/lib/ad-timeline/receipt";
import { verifyRenderedVideo } from "@/lib/ad-timeline/verify-export";
import { loadTasks, readStoryboardSnapshot, type AdTask } from "./ad-workbench/task-store";
import { DEFAULT_EXPORT_OPTIONS } from "@/export/defaults";

function isExportFormat(value: string): value is ExportFormat {
	return EXPORT_FORMAT_VALUES.some((formatValue) => formatValue === value);
}

function isExportQuality(value: string): value is ExportQuality {
	return EXPORT_QUALITY_VALUES.some((qualityValue) => qualityValue === value);
}

export function ExportButton() {
	const [isExportPopoverOpen, setIsExportPopoverOpen] = useState(false);
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActiveOrNull());
	const sceneId = useEditor((e) => e.scenes.getActiveSceneOrNull()?.id);
	const hasProject = !!activeProject;
	const handlePopoverOpenChange = ({ open }: { open: boolean }) => {
		if (!open) {
			if (editor.project.getExportState().isExporting)
				editor.project.cancelExport();
			else editor.project.clearExportState();
		}
		setIsExportPopoverOpen(open);
	};

	return (
		<Popover
			open={isExportPopoverOpen}
			onOpenChange={(open) => handlePopoverOpenChange({ open })}
		>
			<PopoverTrigger asChild>
				<button
					type="button"
					className={cn(
						"flex h-8 items-center gap-1.5 rounded-md bg-[#2567EC] px-4 text-xs font-medium text-white",
						hasProject ? "cursor-pointer" : "cursor-not-allowed opacity-50",
					)}
					onClick={hasProject ? () => setIsExportPopoverOpen(true) : undefined}
					disabled={!hasProject}
					onKeyDown={(event) => {
						if (hasProject && (event.key === "Enter" || event.key === " ")) {
							event.preventDefault();
							setIsExportPopoverOpen(true);
						}
					}}
				>
					<HugeiconsIcon icon={TransitionTopIcon} className="size-3.5" />
					导出
				</button>
			</PopoverTrigger>
			{hasProject && isExportPopoverOpen && (
				<ExportPopover
					key={activeProject?.metadata.id + "|" + sceneId}
					onOpenChange={setIsExportPopoverOpen}
				/>
			)}
		</Popover>
	);
}

function ExportPopover({
	onOpenChange,
}: {
	onOpenChange: (open: boolean) => void;
}) {
	const editor = useEditor();
	const scene = useEditor((e) => e.scenes.getActiveSceneOrNull());
	const [job, setJob] = useState<AdExportJob>();
	const [loaded, setLoaded] = useState(false);
	const [owner, setOwner] = useState<AdTask>();
	const [versionNumber, setVersionNumber] = useState(0);
	const [choosingCurrent, setChoosingCurrent] = useState(false);
	const [preparing, setPreparing] = useState(false);
	const busy = useRef(false);
	const [gateError, setGateError] = useState("");
	const isOpen = useRef(true);
	useEffect(() => {
		isOpen.current = true;
		return () => {
			isOpen.current = false;
		};
	}, []);
	const activeProject = useEditor((e) => e.project.getActive());
	const exportState = useEditor((e) => e.project.getExportState());
	const { isExporting, progress, result: exportResult } = exportState;
	const [format, setFormat] = useState<ExportFormat>(
		DEFAULT_EXPORT_OPTIONS.format,
	);
	const [quality, setQuality] = useState<ExportQuality>(
		DEFAULT_EXPORT_OPTIONS.quality,
	);
	const [shouldIncludeAudio, setShouldIncludeAudio] = useState<boolean>(
		DEFAULT_EXPORT_OPTIONS.includeAudio ?? true,
	);
	const nativeMp4 = format === "mp4" && typeof window !== "undefined" && !!window.clippingDesktop?.encode;

	const sceneId = scene?.id;
	const adScene = Boolean(scene?.tracks.main.adSkuId);
	const restoreSaved = Boolean(adScene && job && !choosingCurrent);
	useEffect(() => {
		let active = true;
		if (!adScene || !sceneId) return;
		Promise.all([getAdExportJob([activeProject.metadata.id, sceneId]), loadTasks(activeProject.metadata.id)])
			.then(([saved, tasks]) => {
				if (active) {
					setOwner(tasks.find((t) => t.sceneId === sceneId || t.versions?.some((v) => v.sceneId === sceneId)));
					setJob(saved);
					if (saved) {
						setFormat(saved.options.format);
						setQuality(saved.options.quality);
						setShouldIncludeAudio(saved.options.includeAudio ?? true);
					}
					setLoaded(true);
				}
			})
			.catch((error) => {
				if (active) setGateError("读取导出确认记录失败：" + String(error));
			});
		return () => {
			active = false;
		};
	}, [activeProject.metadata.id, adScene, sceneId]);

	const handleExport = async () => {
		if (busy.current || isExporting || (adScene && !loaded)) return;
		busy.current = true;
		setPreparing(true);
		setGateError("");
		let snapshot: CutExportSnapshot | undefined,
			attempt: AdExportJob | undefined;
		let desktopFile: ExportResult["desktopFile"];
		try {
			let options = {
				format,
				quality,
				fps: editor.scenes.getActiveSettings().fps,
				includeAudio: shouldIncludeAudio,
			};
			if (adScene && scene) {
				const scope: [string, string] = [activeProject.metadata.id, scene.id];
				let confirmed = job;
				if (!restoreSaved || !confirmed) {
					const history = versionNumber && owner
						? await readStoryboardSnapshot({ kind: "version", projectId: scope[0], taskId: owner.id, revision: versionNumber }) : undefined;
					if (versionNumber && !history) throw new Error("指定历史版本已不可读取。");
					if (editor.project.getActiveOrNull()?.metadata.id !== scope[0]) throw new Error("项目已切换。");
					const activeSettings = editor.scenes.getActiveSettings();
					const current = captureAdExport({ editor, source: history || undefined });
					if (!current) throw new Error("当前场景已改变，请重新打开导出面板。");
					options = { ...options, fps: current.settings.fps };
					try {
						const clickId = crypto.randomUUID();
						const identity = {
							name: "export_start" as const,
							entry: "button" as const,
							runId: clickId,
							projectId: scope[0],
							input: {
								projectId: scope[0],
								sceneId: scope[1],
								snapshotId: (history ? owner!.id + "/V" + versionNumber : scope[1]) + "/" + current.revision,
								settings: options,
							},
						};
						const confirmation = issueEditorConfirmation({
							...identity,
							source: { kind: "button", id: clickId },
						});
						const started = await runEditorTool({
							...identity,
							callId: crypto.randomUUID(),
							operationId: clickId,
							confirmation,
							validateTarget: async () => {
								const active = editor.scenes.getActiveSceneOrNull();
								if (
									editor.project.getActiveOrNull()?.metadata.id !== scope[0] ||
									active?.id !== scope[1] ||
									(!history && (
										timelineRevision(active.tracks) !== current.revision ||
										editor.scenes.getActiveSettings() !== activeSettings
									))
								)
									return { result: "conflict" as const, value: null };
							},
							execute: async () => ({
								result: "success",
								value: await confirmAdExport({
									scope,
									snapshot: current,
									options,
									expectedId: job?.id ?? null,
									operationId: clickId,
								}),
							}),
						});
						if (started.status !== "completed" || !started.value)
							throw new Error(
								started.message || "确认的场景或修订已变化，请重新打开导出。",
							);
						confirmed = started.value;
					} finally {
						releaseAdExport(current);
					}
					if (isOpen.current) {
						setJob(confirmed);
						setChoosingCurrent(false);
					}
					if (!isOpen.current) return;
				}
				const run = await beginAdExport({ scope, jobId: confirmed.id });
				attempt = run.job;
				snapshot = run.snapshot;
				options = {
					format: attempt.options.format,
					quality: attempt.options.quality,
					fps: attempt.options.fps ?? snapshot.settings.fps,
					includeAudio: attempt.options.includeAudio ?? true,
				};
				if (isOpen.current) setJob(attempt);
			}
			if (!isOpen.current) {
				if (attempt)
					await finishAdExport({
						job: attempt,
						state: "cancelled",
						detail: "面板已关闭，请重新打开后导出。",
					});
				return;
			}
			const name = snapshot?.filename ?? activeProject.metadata.name;
			const result = await editor.project.export({
				snapshot, options, desktopFilename: name,
			});
			desktopFile = result.desktopFile;
			const cancelled = result.cancelled || !isOpen.current;
			if (cancelled || !result.success || (!result.buffer && !desktopFile)) {
				const detail = cancelled
					? "导出已取消。"
					: result.error || "渲染未返回视频。";
				if (attempt) {
					const updated = await finishAdExport({
						job: attempt,
						state: cancelled ? "cancelled" : "failed",
						detail,
					});
					if (isOpen.current && updated) setJob(updated);
				}
				if (result.cancelled && isOpen.current)
					editor.project.clearExportState();
				return;
			}
			if (attempt) {
				// Desktop already decoded the staged MP4 with FFmpeg.
				if (result.buffer) {
					await verifyRenderedVideo({
						buffer: result.buffer,
						mime: getExportMimeType({ format: options.format }),
					});
				}
				const updated = await finishAdExport({
					job: attempt,
					state: "rendered",
				});
				if (!updated)
					throw new Error("其他窗口已开始新的导出，此次结果未下载。");
				if (isOpen.current) setJob(updated);
			}
			if (!isOpen.current) return;
			if (desktopFile) {
				await desktopFile.save();
				desktopFile = undefined;
			} else if (result.buffer) {
				downloadBuffer({
					buffer: result.buffer,
					filename: name + getExportFileExtension({ format: options.format }),
					mimeType: getExportMimeType({ format: options.format }),
				});
			}
			editor.project.clearExportState();
			onOpenChange(false);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			if (attempt) {
				const updated = await finishAdExport({
					job: attempt,
					state: "failed",
					detail,
				}).catch(() => undefined);
				if (isOpen.current && updated) setJob(updated);
			}
			if (isOpen.current) setGateError(detail);
		} finally {
			await desktopFile?.discard();
			releaseAdExport(snapshot);
			busy.current = false;
			if (isOpen.current) setPreparing(false);
		}
	};

	const handleCancel = () => {
		editor.project.cancelExport();
	};

	return (
		<PopoverContent className="bg-background mr-4 flex w-80 flex-col p-0">
			{scene?.tracks.main.adSkuId && (
				<p className="px-3 pt-3 text-xs text-muted-foreground">
					{scene.name} · 剪辑版本 {timelineRevision(scene.tracks)}
					{describeScene({ scene, assets: editor.media.getAssets() })
						.shots.flatMap((shot, i) =>
							shot.gap
								? [
										"；第 " +
											(i + 1) +
											" 镜待补：" +
											(shot.gapReason || "缺素材"),
									]
								: [],
						)
						.join("")}
				</p>
			)}
			{adScene && job && (
				<div
					className="mx-3 my-2 rounded border p-2 text-xs space-y-1"
					aria-live="polite"
				>
					<p>上次确认的导出版本 {job.revision}</p>
					<p>
						{job.options.format.toUpperCase()} · {job.options.quality} ·{" "}
						{job.options.includeAudio ? "含音频" : "无音频"}
					</p>
					<p>
						{job.state === "rendered"
							? "该版本已渲染，可再次导出。"
							: job.state === "rendering" && !isExporting
								? "上次导出尚未记录完成，可用原输入重试。"
								: job.detail ||
									(job.state === "ready"
										? "已保存输入，可开始导出。"
										: "正在渲染已确认版本。")}
					</p>
					{!isExporting && !preparing && (
						<button
							type="button"
							className="text-primary underline"
							onClick={() => {
								setChoosingCurrent(!choosingCurrent);
								setGateError("");
								editor.project.clearExportState();
							}}
						>
							{choosingCurrent
								? "返回上次确认的版本"
								: "重新确认当前时间线与导出设置"}
						</button>
					)}
				</div>
			)}
			{!restoreSaved && !!owner?.versions?.length && !isExporting && (
				<label className="flex items-center justify-between gap-2 px-3 pt-3 text-xs">导出时间线
					<select value={versionNumber} disabled={preparing} onChange={(e) => setVersionNumber(Number(e.target.value))}>
						<option value={0}>当前时间线</option>
						{owner.versions.map((v) => <option key={v.number} value={v.number}>分镜脚本 V{v.number}</option>)}
					</select>
				</label>
			)}
			{gateError && (
				<p role="alert" className="px-3 py-2 text-xs text-destructive">
					{gateError}
				</p>
			)}
			{!adScene && exportResult && !exportResult.success ? (
				<ExportError
					error={exportResult.error || "发生未知错误"}
					onRetry={handleExport}
				/>
			) : (
				<>
					<div className="flex items-center justify-between p-3 border-b">
						<h3 className="font-medium text-sm">
							{isExporting ? "正在导出项目" : "导出项目"}
						</h3>
					</div>

					<div className="flex flex-col gap-4">
						{!isExporting && (
							<>
								{!restoreSaved && (
									<div className="flex flex-col">
										<Section
											collapsible
											defaultOpen={false}
											showTopBorder={false}
										>
											<SectionHeader>
												<SectionTitle>格式</SectionTitle>
											</SectionHeader>
											<SectionContent>
												<RadioGroup
													value={format}
													onValueChange={(value) => {
														if (isExportFormat(value)) {
															setFormat(value);
														}
													}}
												>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="mp4" id="mp4" />
														<Label htmlFor="mp4">
															MP4（H.264）· 兼容性更好
														</Label>
													</div>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="webm" id="webm" />
														<Label htmlFor="webm">WebM（VP9）· 文件更小</Label>
													</div>
												</RadioGroup>
											</SectionContent>
										</Section>

										<Section collapsible defaultOpen={false}>
											<SectionHeader>
												<SectionTitle>画质</SectionTitle>
											</SectionHeader>
											<SectionContent>
												<RadioGroup
													value={quality}
													onValueChange={(value) => {
														if (isExportQuality(value)) {
															setQuality(value);
														}
													}}
												>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="low" id="low" />
														<Label htmlFor="low">低 · 文件最小</Label>
													</div>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="medium" id="medium" />
														<Label htmlFor="medium">中 · 兼顾画质和大小</Label>
													</div>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="high" id="high" />
														<Label htmlFor="high">高 · 推荐</Label>
													</div>
													<div className="flex items-center space-x-2">
														<RadioGroupItem value="very_high" id="very_high" />
														<Label htmlFor="very_high">极高 · 文件最大</Label>
													</div>
												</RadioGroup>
											</SectionContent>
										</Section>

										<Section collapsible defaultOpen={false}>
											<SectionHeader>
												<SectionTitle>音频</SectionTitle>
											</SectionHeader>
											<SectionContent>
												<div className="flex items-center space-x-2">
													<Checkbox
														id="include-audio"
														checked={shouldIncludeAudio}
														onCheckedChange={(checked) =>
															setShouldIncludeAudio(!!checked)
														}
													/>
													<Label htmlFor="include-audio">导出时包含音频</Label>
												</div>
											</SectionContent>
										</Section>
									</div>
								)}

								<div className="p-3 pt-0">
									{nativeMp4 && (
										<p className="mb-2 text-xs text-muted-foreground">
											优先使用硬件编码，设备不支持时使用 CPU。
										</p>
									)}
									<Button
										onClick={handleExport}
										disabled={(adScene && !loaded) || preparing}
										className="w-full gap-2"
									>
										<Download className="size-4" />
										{preparing
											? "正在准备导出…"
											: adScene && !loaded
												? "读取确认记录…"
												: restoreSaved
													? "按已确认版本导出"
													: adScene
														? "确认版本并导出"
														: "导出"}
									</Button>
								</div>
							</>
						)}

						{isExporting && (
							<div className="space-y-4 p-3">
								<div className="flex flex-col gap-2">
									<div className="flex items-center justify-between text-center">
										<p className="text-muted-foreground text-sm">
											{Math.round(progress * 100)}%
										</p>
										<p className="text-muted-foreground text-sm">100%</p>
									</div>
									<Progress value={progress * 100} className="w-full" />
								</div>

								<Button
									variant="outline"
									className="w-full rounded-md"
									onClick={handleCancel}
								>
									取消
								</Button>
							</div>
						)}
					</div>
				</>
			)}
		</PopoverContent>
	);
}

function ExportError({
	error,
	onRetry,
}: {
	error: string;
	onRetry: () => void;
}) {
	const [copied, setCopied] = useState(false);

	const handleCopy = async () => {
		await navigator.clipboard.writeText(error);
		setCopied(true);
		setTimeout(() => setCopied(false), 1000);
	};

	return (
		<div className="space-y-4 p-3">
			<div className="flex flex-col gap-1.5">
				<p className="text-destructive text-sm font-medium">导出失败</p>
				<p className="text-muted-foreground text-xs">{error}</p>
			</div>

			<div className="flex gap-2">
				<Button
					variant="outline"
					size="sm"
					className="h-8 flex-1 text-xs"
					onClick={handleCopy}
				>
					{copied ? <Check className="text-constructive" /> : <Copy />}
					复制
				</Button>
				<Button
					variant="outline"
					size="sm"
					className="h-8 flex-1 text-xs"
					onClick={onRetry}
				>
					<RotateCcw />
					重试
				</Button>
			</div>
		</div>
	);
}
