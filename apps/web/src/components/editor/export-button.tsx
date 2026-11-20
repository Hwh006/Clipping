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
						"flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-[0.12rem] py-[0.12rem] text-white",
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
					<div className="relative flex items-center gap-1.5 rounded-[0.6rem] bg-linear-270 from-[#2567EC] to-[#37B6F7] px-4 py-1 shadow-[0_1px_3px_0px_rgba(0,0,0,0.65)]">
						<HugeiconsIcon icon={TransitionTopIcon} className="z-50 size-3.5" />
						<span className="z-50 text-[0.875rem]">导出</span>
						<div className="absolute top-0 left-0 z-10 flex size-full items-center justify-center rounded-[0.6rem] bg-linear-to-t from-white/0 to-white/50">
							<div className="absolute top-[0.08rem] z-50 h-[calc(100%-2px)] w-[calc(100%-2px)] rounded-[0.6rem] bg-linear-270 from-[#2567EC] to-[#37B6F7]"></div>
						</div>
					</div>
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

	const adScene = Boolean(scene?.tracks.main.adSkuId);
	const restoreSaved = Boolean(adScene && job && !choosingCurrent);
	useEffect(() => {
		let active = true;
		if (!adScene || !scene) return;
		getAdExportJob([activeProject.metadata.id, scene.id])
			.then((saved) => {
				if (active) {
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
	}, [activeProject.metadata.id, adScene, scene?.id]);

	const handleExport = async () => {
		if (busy.current || isExporting || (adScene && !loaded)) return;
		busy.current = true;
		setPreparing(true);
		setGateError("");
		let snapshot: CutExportSnapshot | undefined,
			attempt: AdExportJob | undefined;
		try {
			let options = {
				format,
				quality,
				fps: activeProject.settings.fps,
				includeAudio: shouldIncludeAudio,
			};
			if (adScene && scene) {
				const scope: [string, string] = [activeProject.metadata.id, scene.id];
				let confirmed = job;
				if (!restoreSaved || !confirmed) {
					const current = captureAdExport(editor);
					if (!current) throw new Error("当前场景已改变，请重新打开导出面板。");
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
								snapshotId: scope[1] + "/" + current.revision,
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
									timelineRevision(active.tracks) !== current.revision
								)
									return { result: "conflict" as const, value: null };
							},
							execute: async () => ({
								result: "success",
								value: await confirmAdExport({
									scope,
									snapshot: current,
									options: { ...options, fps: current.settings.fps },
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
			const result = await editor.project.export({ snapshot, options });
			const cancelled = result.cancelled || !isOpen.current;
			if (cancelled || !result.success || !result.buffer) {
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
				await verifyRenderedVideo({
					buffer: result.buffer,
					mime: getExportMimeType({ format: options.format }),
				});
				const updated = await finishAdExport({
					job: attempt,
					state: "rendered",
				});
				if (!updated)
					throw new Error("其他窗口已开始新的导出，此次结果未下载。");
				if (isOpen.current) setJob(updated);
			}
			if (!isOpen.current) return;
			downloadBuffer({
				buffer: result.buffer,
				filename:
					(snapshot?.filename ?? activeProject.metadata.name) +
					getExportFileExtension({ format: options.format }),
				mimeType: getExportMimeType({ format: options.format }),
			});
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
