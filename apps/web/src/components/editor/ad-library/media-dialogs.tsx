import { previewCaptionUrl } from "@/lib/ad-script/preview-caption";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Preview, UploadCategory } from "./types";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogBody,
	DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "./client";
import { ProfileForm } from "./profile-form";
import { SkuOptions } from "./Footage";
import { Search } from "./Search";
import type { useMediaLibrary } from "./use-media-library";
import "./ad-library.css";

type Tool = "settings" | "search";
export function MediaDialogs({
	library,
	projectId,
	tool,
	setTool,
	preview,
	setPreview,
	files,
	defaultCategory,
	chooseFiles,
	cancelImport,
	confirmImport,
}: {
	library: ReturnType<typeof useMediaLibrary>;
	projectId: string;
	tool: Tool | null;
	setTool: (tool: Tool | null) => void;
	preview: Preview | null;
	setPreview: (p: Preview | null) => void;
	files: File[] | null;
	defaultCategory?: UploadCategory;
	chooseFiles: () => void;
	cancelImport: () => void;
	confirmImport: (options: {
		skuId?: string;
		category: UploadCategory;
	}) => void;
}) {
	const { products, profile, setProfile, command, run, busy, error } = library;
	const activeSkus = products
		.filter((product) => product.status === "active")
		.flatMap((product) => product.skus);
	return (
		<>
			<Dialog
				open={files !== null}
				onOpenChange={(open) => {
					if (!open) cancelImport();
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>导入媒体</DialogTitle>
					</DialogHeader>
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (!files?.length) return;
							const data = new FormData(event.currentTarget);
							const category = data.get("category");
							const skuId = data.get("skuId");
							if (category === "操作演示" || category === "产品展示") {
								confirmImport({
									skuId: activeSkus.find((sku) => sku.skuId === skuId)?.skuId,
									category,
								});
							}
						}}
					>
						<DialogBody>
							<label className="grid gap-2 text-sm">
								商品规格
								<select
									className="rounded-md border bg-background p-2"
									name="skuId"
									defaultValue={
										activeSkus.length === 1 ? activeSkus[0].skuId : ""
									}
								>
									<option value="">稍后绑定</option>
									<SkuOptions products={products} />
								</select>
							</label>
							{activeSkus.length === 0 && (
								<p className="text-xs text-muted-foreground">
									{error || "暂无可绑定的商品规格，可在商品管理中添加。"}
								</p>
							)}
							<label className="grid gap-2 text-sm">
								上传类型
								<select
									className="rounded-md border bg-background p-2"
									name="category"
									defaultValue={defaultCategory ?? ""}
									required
								>
									<option value="" disabled>
										选择上传类型
									</option>
									<option value="操作演示">操作演示</option>
									<option value="产品展示">产品展示</option>
								</select>
							</label>
							<p className="text-xs text-muted-foreground">
								绑定商品规格后，视频和图片会自动进入解析队列。
							</p>
							<div className="flex items-center gap-2">
								<Button type="button" variant="outline" onClick={chooseFiles}>
									{files?.length ? "重新选择文件" : "选择文件"}
								</Button>
								{files && files.length > 0 && (
									<p className="min-w-0 break-all text-sm text-muted-foreground">
										{files.length === 1
											? files[0].name
											: `已选择 ${files.length} 个文件`}
									</p>
								)}
							</div>
						</DialogBody>
						<DialogFooter>
							<Button type="button" variant="outline" onClick={cancelImport}>
								取消
							</Button>
							<Button type="submit" disabled={!files?.length}>
								确认导入
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
			<Dialog
				open={!!tool}
				onOpenChange={(open) => {
					if (!open) setTool(null);
				}}
			>
				<DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)]">
					<DialogHeader>
						<DialogTitle>素材工具</DialogTitle>
					</DialogHeader>
					<Tabs
						value={tool ?? "search"}
						onValueChange={(value) => {
							if (value === "search" || value === "settings") setTool(value);
						}}
						variant="underline"
						className="flex min-h-0 flex-col"
					>
						<TabsList aria-label="素材工具分类">
							<TabsTrigger value="search">查找片段</TabsTrigger>
							<TabsTrigger value="settings">解析设置</TabsTrigger>
						</TabsList>
						{error && (
							<p role="alert" className="ad-error">
								{error}
							</p>
						)}
						<div className="ad-library min-h-0 overflow-auto">
							<TabsContent
								forceMount
								value="search"
								className="px-0 data-[state=inactive]:hidden"
							>
								<Search {...library} projectId={projectId} view={setPreview} />
							</TabsContent>
							<TabsContent
								forceMount
								value="settings"
								className="px-0 data-[state=inactive]:hidden"
							>
								{profile && (
									<ProfileForm
										profile={profile}
										command={command}
										run={run}
										busy={busy}
										onSaved={setProfile}
									/>
								)}
							</TabsContent>
						</div>
					</Tabs>
				</DialogContent>
			</Dialog>
			<Dialog
				open={!!preview}
				onOpenChange={(open) => {
					if (!open) setPreview(null);
				}}
			>
				{preview && (
					<DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-3xl">
						<DialogHeader>
							<DialogTitle className="truncate pr-8">
								{preview.title}
							</DialogTitle>
						</DialogHeader>
						<DialogBody>
							{preview.kind === "image" ? (
								<img
									className="max-h-[65dvh] object-contain"
									src={api.mediaUrl(preview.path)}
									alt={preview.title}
								/>
							) : (
								<video
									key={preview.path + ":" + preview.from}
									className="max-h-[65dvh] w-full max-w-full"
									controls
									preload="metadata"
									src={api.mediaUrl(preview.path)}
									onLoadedMetadata={(e) => {
										if (preview.from != null)
											e.currentTarget.currentTime = preview.from;
									}}
									onPlay={(e) => {
										if (
											preview.from != null &&
											preview.to != null &&
											(e.currentTarget.currentTime < preview.from ||
												e.currentTarget.currentTime >= preview.to)
										)
											e.currentTarget.currentTime = preview.from;
									}}
									onTimeUpdate={(e) => {
										if (
											preview.to != null &&
											e.currentTarget.currentTime >= preview.to
										)
											e.currentTarget.pause();
									}}
								>
									<track
										kind="captions"
										srcLang="zh"
										label="素材说明"
										src={previewCaptionUrl({
											text: preview.title,
											start: preview.from,
											end: preview.to,
										})}
									/>
								</video>
							)}
						</DialogBody>
					</DialogContent>
				)}
			</Dialog>
		</>
	);
}
