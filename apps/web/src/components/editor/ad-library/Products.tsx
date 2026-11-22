"use client";

import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useId,
	type FormEvent,
} from "react";
import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PanelView } from "@/components/editor/panels/assets/views/base-panel";
import { api, ApiError } from "./client";
import type { Product, Sku } from "./types";

const fields = [
	["name", "商品名称"],
	["category", "商品类型"],
	["sellingPoints", "核心卖点"],
] as const;

type ProductDialog =
	| { type: "product"; product?: Product }
	| { type: "sku"; product?: Product; sku?: Sku };

type Affected = { assetId: string; revision: number; ruleId: string };

function attachmentName(ref: string) {
	const name = ref.split("/").pop() ?? ref;
	try {
		return decodeURIComponent(name);
	} catch {
		return name;
	}
}

function isProductImage(ref: string) {
	return /\.(?:jpe?g|png|webp)$/i.test(attachmentName(ref));
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

async function readProductsWithAffectedAssets(projectId: string) {
	const list = await api.command<Product[]>({
		projectId,
		name: "listProducts",
		input: {
			includeInactive: true,
		},
	});
	const rows = await Promise.all(
		list
			.filter((p) => p.status === "active")
			.flatMap((p) => p.skus)
			.map(
				async (s) =>
					[
						s.skuId,
						(
							await api.command<{ assets: Affected[] }>({
								projectId,
								name: "listAffectedAssets",
								input: { skuId: s.skuId },
							})
						).assets,
					] as const,
			),
	);
	return { list, rows };
}
export function ProductManagementPanel({ projectId }: { projectId: string }) {
	const [tab, setTab] = useState("products");
	const [products, setProducts] = useState<Product[]>([]);
	const [affected, setAffected] = useState<Record<string, Affected[]>>({});
	const [review, setReview] = useState<{ sku: Sku; assets: Affected[] } | null>(
		null,
	);
	const [submitting, setSubmitting] = useState(false);
	const [includeInactive, setIncludeInactive] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [editor, setEditor] = useState<ProductDialog | null>(null);
	const serial = useRef(0);
	const refresh = useCallback(() => {
		const request = ++serial.current;
		return readProductsWithAffectedAssets(projectId)
			.then(
				({ list, rows }) => {
					if (serial.current !== request) return;
					setAffected(Object.fromEntries(rows));
					setProducts(list);
					setError("");
				},
				(cause: unknown) => {
					if (serial.current === request) setError(errorMessage(cause));
				},
			)
			.finally(() => {
				if (serial.current === request) setLoading(false);
			});
	}, [projectId]);

	const requestRefresh = useCallback(() => {
		setLoading(true);
		setError("");
		void refresh();
	}, [refresh]);
	useEffect(() => {
		void refresh();
		window.addEventListener("opencut-ad-library-change", requestRefresh);
		return () => {
			serial.current++;
			window.removeEventListener("opencut-ad-library-change", requestRefresh);
		};
	}, [refresh, requestRefresh]);

	const activeProducts = products.filter((p) => p.status === "active");
	const visible = includeInactive ? products : activeProducts;
	const skuRows = visible.flatMap((product) =>
		product.skus.map((sku) => ({ product, sku })),
	);
	const isProducts = tab === "products";
	return (
		<PanelView
			title="商品管理"
			aria-label="商品管理"
			contentClassName="px-0"
			scrollClassName="pt-0"
			actions={
				<Button
					size="sm"
					variant="ghost"
					aria-label="刷新商品列表"
					onClick={requestRefresh}
					disabled={loading}
				>
					<RefreshCw className={loading ? "animate-spin" : ""} />
				</Button>
			}
		>
			<Tabs value={tab} onValueChange={setTab} variant="underline">
				<TabsList aria-label="商品管理分类">
					<TabsTrigger value="products">商品档案</TabsTrigger>
					<TabsTrigger value="skus">商品规格</TabsTrigger>
				</TabsList>
				<div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3">
					<Button
						size="sm"
						variant="secondary"
						disabled={loading || (!isProducts && !activeProducts.length)}
						onClick={() => setEditor({ type: isProducts ? "product" : "sku" })}
					>
						<Plus />
						{isProducts ? "新增商品" : "新增规格"}
					</Button>
					<label className="flex items-center gap-1.5 text-xs text-muted-foreground">
						<input
							type="checkbox"
							checked={includeInactive}
							onChange={(e) => setIncludeInactive(e.target.checked)}
						/>
						含停用和已删除
					</label>
				</div>
				{error && (
					<p role="alert" className="px-3 py-2 text-xs text-destructive">
						{error}
					</p>
				)}
				<TabsContent value="products" className="px-0">
					<ul aria-label="商品档案列表" className="divide-y border-y">
						{visible.map((product) => (
							<li key={product.productId}>
								<button
									className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent"
									onClick={() => setEditor({ type: "product", product })}
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-sm font-medium">
											{product.name}
										</span>
										{product.category && (
											<span className="block truncate text-xs text-muted-foreground">
												{product.category}
											</span>
										)}
										{product.sellingPoints && (
											<span className="line-clamp-2 whitespace-pre-line text-xs text-muted-foreground">
												{product.sellingPoints}
											</span>
										)}
									</span>
									{product.status !== "active" && (
										<span className="shrink-0 text-xs text-muted-foreground">
											{product.status === "inactive" ? "已停用" : "已删除"}
										</span>
									)}
									<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
								</button>
							</li>
						))}
					</ul>
					{!loading && !error && !visible.length && (
						<p className="p-3 text-xs text-muted-foreground">暂无商品档案</p>
					)}
				</TabsContent>
				<TabsContent value="skus" className="px-0">
					<ul aria-label="商品规格列表" className="divide-y border-y">
						{skuRows.map(({ product, sku }) => (
							<li key={sku.skuId}>
								<button
									className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent"
									onClick={() => setEditor({ type: "sku", product, sku })}
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-sm font-medium">
											{sku.name}
										</span>
										<span className="block truncate text-xs text-muted-foreground">
											{product.name}
										</span>
									</span>
									<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
								</button>
								{Boolean(affected[sku.skuId]?.length) && (
									<Button
										size="sm"
										variant="ghost"
										onClick={() => {
											setError("");
											setReview({ sku, assets: affected[sku.skuId] });
										}}
									>
										受影响原片 · {affected[sku.skuId].length}
									</Button>
								)}
							</li>
						))}
					</ul>
					{!loading && !error && !skuRows.length && (
						<p className="p-3 text-xs text-muted-foreground">
							{activeProducts.length
								? "暂无商品规格"
								: "请先在商品档案中新增商品"}
						</p>
					)}
				</TabsContent>
			</Tabs>
			<Dialog
				open={Boolean(review)}
				onOpenChange={(open) => {
					if (!open && !submitting) setReview(null);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>重新解析受影响原片</DialogTitle>
					</DialogHeader>
					<DialogBody>
						{review?.sku.name} · {review?.assets.length}{" "}
						条原片。确认后将按最新资料生成片段。
						{error && <p role="alert">{error}</p>}
					</DialogBody>
					<DialogFooter>
						<Button
							variant="outline"
							disabled={submitting}
							onClick={() => setReview(null)}
						>
							取消
						</Button>
						<Button
							disabled={submitting || !review}
							onClick={async () => {
								if (!review) return;
								setSubmitting(true);
								try {
									await api.command({
										projectId,
										name: "refreshAffectedAssets",
										input: {
											skuId: review.sku.skuId,
											assets: review.assets,
											confirmed: true,
										},
									});
									setReview(null);
									window.dispatchEvent(new Event("opencut-ad-library-change"));
								} catch (e) {
									setError(errorMessage(e));
								} finally {
									setSubmitting(false);
								}
							}}
						>
							确认重新解析
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{editor && (
				<RecordEditor
					editor={editor}
					activeProducts={activeProducts}
					projectId={projectId}
					onClose={() => setEditor(null)}
					onSaved={() => {
						setEditor(null);
						window.dispatchEvent(new Event("opencut-ad-library-change"));
					}}
				/>
			)}
		</PanelView>
	);
}

function RecordEditor({
	editor,
	projectId,
	activeProducts,
	onClose,
	onSaved,
}: {
	editor: ProductDialog;
	projectId: string;
	activeProducts: Product[];
	onClose: () => void;
	onSaved: () => void;
}) {
	const product = editor.product;
	const sku = editor.type === "sku" ? editor.sku : undefined;
	const isProduct = editor.type === "product";
	const editable = !product || product.status === "active";
	const formId = useId();
	const [refs, setRefs] = useState(product?.attachmentRefs ?? []);
	const imageRefs = refs.filter(isProductImage);
	const imageKey = JSON.stringify(imageRefs);
	const [generated, setGenerated] = useState<{
		imageKey: string;
		text: string;
	}>();
	const [describing, setDescribing] = useState(false);
	const description =
		generated?.imageKey === imageKey
			? generated.text
			: (product?.basicInfo ?? "");
	const [pendingStatus, setPendingStatus] = useState<
		"inactive" | "deleted" | null
	>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [invalidField, setInvalidField] = useState("");
	const running = useRef(false);
	const title = isProduct
		? product
			? product.name
			: "新增商品"
		: sku
			? "商品规格"
			: "新增规格";
	async function perform(action: () => Promise<void>) {
		if (running.current) return;
		running.current = true;
		setBusy(true);
		setError("");
		setInvalidField("");
		try {
			await action();
		} catch (e) {
			if (e instanceof ApiError) setInvalidField(e.body.field ?? "");
			setError(errorMessage(e));
		} finally {
			running.current = false;
			setBusy(false);
		}
	}
	function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const values = Object.fromEntries(new FormData(event.currentTarget));
		void perform(async () => {
			if (isProduct) {
				await api.command({
					projectId,
					name: "saveProduct",
					input: {
						...values,
						attachmentRefs: refs,
						productId: product?.productId,
						expectedRevision: product?.revision,
					},
				});
			} else {
				await api.command({
					projectId,
					name: "saveSku",
					input: {
						...values,
						productId: product?.productId ?? values.productId,
						skuId: sku?.skuId,
						expectedRevision: sku?.revision,
					},
				});
			}
			onSaved();
		});
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !running.current) onClose();
			}}
		>
			<DialogContent
				aria-describedby={undefined}
				className="max-h-[90dvh] max-w-xl overflow-hidden"
			>
				<form className="flex min-h-0 flex-col" onSubmit={save}>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
					</DialogHeader>
					<DialogBody className="min-h-0 overflow-y-auto">
						<fieldset disabled={busy || !editable} className="grid gap-4">
							{isProduct ? (
								<div className="grid gap-4 sm:grid-cols-2">
									{fields.map(([name, label]) => {
										const singleLine = name === "name" || name === "category";
										const Field = singleLine ? Input : Textarea;
										const fieldId = formId + "-product-" + name;
										return (
											<div
												className={
													singleLine
														? "grid gap-1.5 text-sm"
														: "grid gap-1.5 text-sm sm:col-span-2"
												}
												key={name}
											>
												<label htmlFor={fieldId}>{label}</label>
												<Field
													id={fieldId}
													name={name}
													aria-invalid={name === invalidField || undefined}
													defaultValue={product?.[name] ?? ""}
													required={name !== "category"}
													placeholder={
														name === "sellingPoints"
															? "可分行填写多个卖点"
															: undefined
													}
												/>
											</div>
										);
									})}
								</div>
							) : (
								<>
									<label className="grid gap-1.5 text-sm">
										所属商品
										{product ? (
											<Input readOnly value={product.name} />
										) : (
											<select
												className="h-9 rounded-md border bg-input px-3"
												name="productId"
												required
												defaultValue={
													activeProducts.length === 1
														? activeProducts[0].productId
														: ""
												}
											>
												<option value="" disabled>
													选择商品
												</option>
												{activeProducts.map((p) => (
													<option key={p.productId} value={p.productId}>
														{p.name}
													</option>
												))}
											</select>
										)}
									</label>
									<label
										htmlFor={formId + "-name"}
										className="grid gap-1.5 text-sm"
									>
										规格名称
										<Input
											id={formId + "-name"}
											name="name"
											required
											aria-invalid={invalidField === "name" || undefined}
											defaultValue={sku?.name}
										/>
									</label>
									<label
										htmlFor={formId + "-description"}
										className="grid gap-1.5 text-sm"
									>
										规格描述（选填）
										<Input
											id={formId + "-description"}
											name="description"
											defaultValue={sku?.description}
										/>
									</label>
								</>
							)}
							{isProduct && editable && (
								<label
									htmlFor={formId + "-attachments"}
									className="grid gap-1.5 text-sm"
								>
									上传商品图片或资料
									<Input
										id={formId + "-attachments"}
										type="file"
										multiple
										onChange={(e) => {
											const files = Array.from(e.target.files ?? []);
											e.target.value = "";
											if (!files.length) return;
											void perform(async () => {
												for (const file of files) {
													const { ref } = await api.addProductAttachment({
														projectId,
														file,
													});
													setRefs((previous) => [
														...new Set([...previous, ref]),
													]);
												}
											});
										}}
									/>
								</label>
							)}
						</fieldset>
						{isProduct && imageRefs.length > 0 && (
							<section
								aria-label="商品图片"
								className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3"
							>
								{imageRefs.map((ref) => (
									<figure key={ref} className="min-w-0">
										{/* Local attachments are served by the workbench endpoint. */}
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img
											src={
												api.productAttachmentUrl({ projectId, ref }) +
												"?preview=1"
											}
											alt={attachmentName(ref)}
											className="aspect-square w-full rounded-md border bg-muted object-contain"
										/>
										<figcaption className="truncate text-xs text-muted-foreground">
											{attachmentName(ref)}
										</figcaption>
									</figure>
								))}
							</section>
						)}
						{isProduct && (
							<div className="mt-4 grid gap-2">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<label className="text-sm" htmlFor={formId + "-basic-info"}>
										商品描述
									</label>
									{editable && (
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={busy || !imageRefs.length}
											onClick={() =>
												void perform(async () => {
													setDescribing(true);
													try {
														const result = await api.describeProductImages({
															projectId,
															refs: imageRefs,
														});
														setGenerated({
															imageKey,
															text: result.description,
														});
													} finally {
														setDescribing(false);
													}
												})
											}
										>
											{describing ? "正在生成描述…" : "用 AI 根据图片生成描述"}
										</Button>
									)}
								</div>
								<Textarea
									id={formId + "-basic-info"}
									name="basicInfo"
									value={description}
									readOnly
									placeholder="上传商品图片后可生成描述"
								/>
							</div>
						)}
						{isProduct &&
							refs.map((ref) => (
								<div
									key={ref}
									className="flex min-w-0 items-center justify-between gap-3 text-sm"
								>
									<a
										className="truncate underline"
										href={api.productAttachmentUrl({
											projectId,
											ref,
										})}
										download={attachmentName(ref)}
									>
										{attachmentName(ref)}
									</a>
									{editable && (
										<Button
											size="sm"
											variant="ghost"
											disabled={busy}
											onClick={() =>
												setRefs((list) => list.filter((item) => item !== ref))
											}
										>
											移除资料
										</Button>
									)}
								</div>
							))}
						{isProduct && product && product.status !== "deleted" && (
							<div className="border-t pt-3">
								{pendingStatus ? (
									<>
										<p className="mb-2 text-sm">
											此商品将退出新的素材绑定和选片范围，已保存的项目仍可回看。
										</p>
										<div className="flex gap-2">
											<Button
												size="sm"
												variant="destructive-foreground"
												disabled={busy}
												onClick={() =>
													void perform(async () => {
														await api.command({
															projectId,
															name: "setProductStatus",
															input: {
																productId: product.productId,
																expectedRevision: product.revision,
																status: pendingStatus,
															},
														});
														onSaved();
													})
												}
											>
												确认{pendingStatus === "inactive" ? "停用" : "删除"}
											</Button>
											<Button
												size="sm"
												variant="ghost"
												disabled={busy}
												onClick={() => setPendingStatus(null)}
											>
												返回
											</Button>
										</div>
									</>
								) : (
									<div className="flex gap-2">
										{editable && (
											<Button
												size="sm"
												variant="ghost"
												disabled={busy}
												onClick={() => setPendingStatus("inactive")}
											>
												停用商品
											</Button>
										)}
										<Button
											size="sm"
											variant="ghost"
											className="text-destructive"
											disabled={busy}
											onClick={() => setPendingStatus("deleted")}
										>
											删除商品
										</Button>
									</div>
								)}
							</div>
						)}
						{error && (
							<p className="text-sm text-destructive" role="alert">
								{error}
							</p>
						)}
					</DialogBody>
					<DialogFooter>
						<Button variant="outline" onClick={onClose} disabled={busy}>
							{editable ? "取消" : "关闭"}
						</Button>
						{editable && (
							<Button type="submit" disabled={busy || !!pendingStatus}>
								{busy ? "正在处理…" : isProduct ? "保存商品" : "保存规格"}
							</Button>
						)}
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
