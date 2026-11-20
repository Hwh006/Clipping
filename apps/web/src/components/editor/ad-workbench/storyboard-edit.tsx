import { Fragment, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	matchShotTags,
	requiredView,
	skuClips,
	type AdCatalog,
	type AdShot,
} from "@/lib/ad-script";

function tagParts(tag: string) {
	const slash = tag.indexOf("/");
	return slash >= 0
		? [tag.slice(0, slash), tag.slice(slash + 1)]
		: ["其他", tag];
}

function TagPicker({
	available,
	onAdd,
	close,
}: {
	available: string[];
	onAdd: (tags: string[]) => void;
	close: () => void;
}) {
	const [category, setCategory] = useState("");
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<string[]>([]);
	const categories = [...new Set(available.map((tag) => tagParts(tag)[0]))];
	const visible = available.filter(
		(tag) =>
			(!category || tagParts(tag)[0] === category) &&
			tag.toLowerCase().includes(query.trim().toLowerCase()),
	);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent className="ad-ui ad-inspector">
				<div className="ad-heading">
					<DialogTitle>添加标签</DialogTitle>
					<DialogDescription>
						从当前商品规格的已解析片段中选择。
					</DialogDescription>
				</div>
				<div className="ad-editor-form">
					<div className="grid grid-cols-2 gap-3">
						<label>
							标签类型
							<select
								value={category}
								onChange={(event) => setCategory(event.target.value)}
							>
								<option value="">全部类型</option>
								{categories.map((value) => (
									<option key={value}>{value}</option>
								))}
							</select>
						</label>
						<label>
							搜索标签
							<input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
							/>
						</label>
					</div>
					<ul className="grid max-h-[38vh] grid-cols-2 gap-2 overflow-auto">
						{visible.map((tag) => (
							<li key={tag}>
								<label className="!flex-row items-start rounded border p-2">
									<input
										type="checkbox"
										checked={selected.includes(tag)}
										onChange={(event) =>
											setSelected(
												event.target.checked
													? [...selected, tag]
													: selected.filter((item) => item !== tag),
											)
										}
									/>
									<span>
										{tagParts(tag)[1]} <small>{tagParts(tag)[0]}</small>
									</span>
								</label>
							</li>
						))}
					</ul>
					{!visible.length && <p className="ad-muted">没有可添加的标签。</p>}
					<div className="ad-end">
						<button
							className="ad-action"
							disabled={!selected.length}
							onClick={() => {
								onAdd(selected);
								close();
							}}
						>
							添加所选标签
						</button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function StoryboardEdit({
	shots,
	catalog,
	locked,
	onSave,
	onCancel,
}: {
	shots: AdShot[];
	catalog: AdCatalog;
	locked: boolean;
	onSave: (shots: AdShot[]) => void;
	onCancel: () => void;
}) {
	const [draft, setDraft] = useState(shots);
	const [picker, setPicker] = useState<string>();
	const [error, setError] = useState("");
	const focusedText = useRef("");
	const selected = draft.find((shot) => shot.id === picker);
	const availableTags = (shot: AdShot) =>
		[
			...new Set(
				skuClips(catalog, shot.productId, shot.skuId).flatMap(
					(clip) => clip.tags,
				),
			),
		].sort((first, second) => first.localeCompare(second, "zh-CN"));
	const update = (shot: AdShot) =>
		setDraft((items) =>
			items.map((item) => (item.id === shot.id ? shot : item)),
		);

	function applyTags({ shot, tags }: { shot: AdShot; tags: string[] }) {
		update({
			...shot,
			tags,
			catalogTags: true,
			evidenceVisual: shot.visual,
			tagRequirements: undefined,
		});
	}

	function match(shot: AdShot) {
		applyTags({ shot, tags: matchShotTags(shot, catalog) });
	}

	function updateTime({
		index,
		boundary,
		raw,
		start,
		end,
	}: {
		index: number;
		boundary: "start" | "end";
		raw: string;
		start: number;
		end: number;
	}) {
		const time = Number(raw);
		const previousStart = start - (draft[index - 1]?.duration ?? 0);
		const valid =
			raw.trim() &&
			Number.isFinite(time) &&
			(boundary === "end" ? time > start : time > previousStart && time < end);
		if (!valid) {
			setError(
				boundary === "end"
					? "结束秒数须晚于本镜开始。"
					: "开始秒数须在上一镜开始与本镜结束之间。",
			);
			return false;
		}
		setError("");
		setDraft((items) =>
			items.map((item, position) => {
				if (boundary === "start" && position === index - 1)
					return {
						...item,
						duration: Number((time - previousStart).toFixed(3)),
					};
				if (position !== index) return item;
				return {
					...item,
					duration: Number(
						(boundary === "end" ? time - start : end - time).toFixed(3),
					),
				};
			}),
		);
		return true;
	}

	const boundaries = [0];
	for (const shot of draft)
		boundaries.push(boundaries[boundaries.length - 1] + shot.duration);
	return (
		<>
			<div className="ad-script-scroll">
				<table className="ad-table ad-edit-table">
					<caption className="sr-only">编辑分镜脚本</caption>
					<thead>
						<tr>
							{[
								"时间（秒）",
								"画面",
								"字幕",
								"产品规格",
								"标签",
								"视频候选",
							].map((item) => (
								<th key={item}>{item}</th>
							))}
						</tr>
					</thead>
					<tbody>
						{draft.map((shot, index) => {
							const start = boundaries[index];
							const end = boundaries[index + 1];
							const product = catalog.products.find(
								(item) => item.id === shot.productId,
							);
							const original = shots[index];
							const changed =
								shot.skuId !== original.skuId ||
								shot.visual !== original.visual ||
								shot.subtitle !== original.subtitle ||
								JSON.stringify(shot.tags) !== JSON.stringify(original.tags);
							return (
								<tr key={shot.id}>
									<td>
										<div className="ad-shot-mark">镜 {index + 1}</div>
										<div className="ad-time-range">
											{(["start", "end"] as const).map((boundary) => {
												const value = boundary === "start" ? start : end;
												const label = boundary === "start" ? "开始" : "结束";
												return (
													<Fragment key={boundary}>
														<label>
															{label}
															<input
																key={value.toFixed(3)}
																type="number"
																step="0.001"
																min="0"
																aria-label={`第 ${index + 1} 镜${label}秒数`}
																defaultValue={Number(value.toFixed(3))}
																disabled={
																	locked ||
																	(boundary === "start" && index === 0)
																}
																onBlur={(event) => {
																	if (
																		!updateTime({
																			index,
																			boundary,
																			raw: event.target.value,
																			start,
																			end,
																		})
																	)
																		event.target.value = String(
																			Number(value.toFixed(3)),
																		);
																}}
															/>
														</label>
														{boundary === "start" && (
															<span aria-hidden="true">~</span>
														)}
													</Fragment>
												);
											})}
										</div>
									</td>
									<td>
										<textarea
											rows={4}
											aria-label={`第 ${index + 1} 镜画面`}
											disabled={locked}
											value={shot.visual}
											onFocus={() => {
												focusedText.current = shot.visual;
											}}
											onChange={(event) =>
												update({ ...shot, visual: event.target.value })
											}
											onBlur={() => {
												if (shot.visual !== focusedText.current)
													match({
														...shot,
														requiredView: requiredView(shot.visual),
													});
											}}
										/>
									</td>
									<td>
										<textarea
											rows={4}
											aria-label={`第 ${index + 1} 镜字幕`}
											disabled={locked}
											value={shot.subtitle}
											onFocus={() => {
												focusedText.current = shot.subtitle;
											}}
											onChange={(event) =>
												update({ ...shot, subtitle: event.target.value })
											}
											onBlur={() => {
												if (shot.subtitle !== focusedText.current) match(shot);
											}}
										/>
									</td>
									<td>
										<select
											aria-label={`第 ${index + 1} 镜产品规格`}
											value={shot.skuId}
											disabled={locked}
											onChange={(event) =>
												match({ ...shot, skuId: event.target.value })
											}
										>
											{!product?.skus.some(
												(option) => option.id === shot.skuId,
											) && <option value={shot.skuId}>当前规格已不可用</option>}
											{product?.skus.map((sku) => (
												<option key={sku.id} value={sku.id}>
													{sku.name}
												</option>
											))}
										</select>
									</td>
									<td>
										<div className="ad-tags">
											{shot.tags.map((tag) => (
												<span key={tag} title={tag}>
													{tagParts(tag)[1]}
													<button
														type="button"
														aria-label={`删除标签 ${tagParts(tag)[1]}`}
														disabled={locked}
														onClick={() => {
															const available = new Set(availableTags(shot));
															applyTags({
																shot,
																tags: shot.tags.filter(
																	(item) => item !== tag && available.has(item),
																),
															});
														}}
													>
														<X size={12} />
													</button>
												</span>
											))}
										</div>
										<button
											className="ad-link mt-2"
											disabled={locked}
											onClick={() => setPicker(shot.id)}
										>
											<Plus size={13} />
											添加标签
										</button>
									</td>
									<td>
										<small>
											{changed
												? "保存后更新"
												: `${(shot.selectedIds ?? shot.candidateIds).length} 段候选`}
										</small>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			{error && (
				<p className="ad-alert" role="alert">
					{error}
				</p>
			)}
			<div className="ad-footer">
				<button className="ad-secondary" disabled={locked} onClick={onCancel}>
					取消
				</button>
				<button
					className="ad-action"
					disabled={locked || !!error}
					onClick={() => onSave(draft)}
				>
					保存
				</button>
			</div>
			{selected && (
				<TagPicker
					available={availableTags(selected).filter(
						(tag) => !selected.tags.includes(tag),
					)}
					close={() => setPicker(undefined)}
					onAdd={(tags) => {
						const available = new Set(availableTags(selected));
						applyTags({
							shot: selected,
							tags: [
								...selected.tags.filter((tag) => available.has(tag)),
								...tags,
							],
						});
					}}
				/>
			)}
		</>
	);
}
