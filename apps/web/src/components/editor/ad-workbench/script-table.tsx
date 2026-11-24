import { ChevronRight, Film } from "lucide-react";
import type { AdCatalog, AdShot } from "@/lib/ad-script";
import type { AdTimelineReceipt, AdTimelineRow } from "@/lib/ad-timeline";
import type { AdTask } from "./task-store";
import { seconds } from "./shot-inspector";

function selectedCandidateCount(shot: AdShot) {
	const selected = shot.selectedIds;
	return selected === null
		? shot.candidateIds.length
		: shot.candidateIds.filter((id) => selected.includes(id)).length;
}

export function ScriptTable({
	task,
	shots,
	catalog,
	rows,
	historical,
	onCandidates,
	onRetry,
}: {
	task: AdTask;
	shots: AdShot[];
	catalog: AdCatalog;
	rows: AdTimelineRow[];
	historical: boolean;
	onCandidates: (s: AdShot) => void;
	onRetry: (s: AdShot) => void;
}) {
	const receipt: AdTimelineReceipt | undefined = task.receipt;
	const times: { start: number; end: number }[] = [];
	for (const [index, shot] of shots.entries()) {
		const actual = receipt?.shots.find((item) => item.id === shot.id);
		const start = actual?.start ?? times.at(-1)?.end ?? 0;
		times.push({
			start,
			end: start + (actual?.duration ?? rows[index].duration),
		});
	}
	return (
		<table className="ad-table">
			<caption className="sr-only">分镜脚本</caption>
			<thead>
				<tr>
					{["时间 / 节奏", "字幕", "产品规格", "标签", "片段"].map(
						(s) => (
							<th key={s}>{s}</th>
						),
					)}
				</tr>
			</thead>
			<tbody>
				{shots.map((shot, index) => {
					const row = rows[index];
				const product = catalog.products.find((item) => item.id === shot.productId);
					const actual = receipt?.shots.find((s) => s.id === shot.id);
					const { start, end } = times[index];
					const failed = task.failures[shot.id];
					const manualSegments =
						actual?.segments.filter((segment) => !segment.clipId) ?? [];
					const manualSources = [
						...new Set(manualSegments.map((segment) => segment.sourceName)),
					];
					const tags = [
						...new Set([
							...shot.tags,
							...manualSegments.flatMap((segment) => segment.tags),
						]),
					];
					const note = failed
						? `查询失败 · ${failed.reason}（${failed.attempts}/4）`
						: actual?.segments.length
							? manualSources.join("、")
							: row.gapReason;
					return (
						<tr key={shot.id}>
							<td>
								<div className="ad-shot-mark">
									镜 {String(index + 1).padStart(2, "0")}
									{shot.stale && (
										<span className="ad-stale-flag">选段待确认</span>
									)}
								</div>
								<code>
									{seconds(start)}–{seconds(end)}s
								</code>
							</td>
							<td>
								<p className="ad-subtitle">{shot.subtitle || "—"}</p>
							</td>
							<td>
							<div>{product?.name ?? (shot.productId === task.productId ? task.productName : "")}</div>
							{product?.skus.find((sku) => sku.id === shot.skuId)?.name ??
									(shot.skuId === task.skuId ? task.skuName : "规格已不可用")}
							</td>

							<td>
								<div className="ad-tags">
									{!tags.length && <small className="ad-muted">暂无匹配标签</small>}
									{tags.map((tag) => {
										const conflict = shot.tagConflicts?.find((item) => item.tag === tag);
										return <span key={tag} className={conflict ? "ad-tag-conflict" : undefined} title={conflict?.reason}>
											{conflict && "异常标签 · "}{tag}
										</span>;
									})}
								</div>
							</td>
							<td>
								<button
									className="ad-candidate-trigger"
									onClick={() => onCandidates(shot)}
								>
									<Film size={14} />
									{shot.chosenRange ? "查看片段" : selectedCandidateCount(shot) ? "查看候选" : "查看查片结果"}
									<ChevronRight size={13} />
								</button>
								{note && <p className="ad-note">{note}</p>}
								{!historical && (failed || shot.stale || (!receipt && !shot.candidateIds.length)) && (
									<button className="ad-link" onClick={() => onRetry(shot)}>
									{failed ? "重试查询" : shot.stale ? "重新选段" : "重新查片"}
									</button>
								)}
								{actual?.gap && !actual.segments.length && row.clip && (
									<p className="ad-note">保存候选选择后可填入初剪。</p>
								)}
							</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}
