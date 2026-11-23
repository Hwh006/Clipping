// The selector only supplies a recommendation. Keep the query and its receipt
// in the library DB, then let the editor's normal storyboard save adopt it.
export function shotSelections({ db, validateSelection, browse, isCurrent }) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS opencut_shot_query (
			projectId TEXT NOT NULL,
			shotId TEXT NOT NULL,
			queryId TEXT NOT NULL,
			criteriaRevision INTEGER NOT NULL,
			skuId TEXT NOT NULL,
			durationSec REAL NOT NULL,
			published TEXT,
			receipt TEXT,
			PRIMARY KEY (projectId, shotId, queryId)
		);
	`);
	const exact = db.prepare(
		"SELECT * FROM opencut_shot_query WHERE projectId=? AND shotId=? AND queryId=?",
	);
	const latest = db.prepare(
		"SELECT * FROM opencut_shot_query WHERE projectId=? AND shotId=? ORDER BY rowid DESC LIMIT 1",
	);
	const insert = db.prepare(`
		INSERT INTO opencut_shot_query(projectId,shotId,queryId,criteriaRevision,skuId,durationSec)
		VALUES (?,?,?,?,?,?)
	`);
	const removePending = db.prepare(
		"DELETE FROM opencut_shot_query WHERE projectId=? AND shotId=? AND receipt IS NULL",
	);
	const publish = db.prepare(`UPDATE opencut_shot_query SET published=?
		WHERE projectId=? AND shotId=? AND queryId=? AND published IS NULL`);
	const write = db.prepare(
		"UPDATE opencut_shot_query SET receipt=? WHERE projectId=? AND shotId=? AND queryId=?",
	);

	function field(value) {
		return (
			typeof value === "string" &&
			value.length <= 256 &&
			value.trim().length > 0
		);
	}

	function invalid(reason) {
		throw Object.assign(new Error(reason), {
			status: 422,
			extra: {
				code: "INVALID_SELECTION",
				accepted: false,
				selectedIds: [],
				rejectedReasons: [{ reason, code: "INVALID_SELECTION" }],
			},
		});
	}

	function stale(reason = "镜头查片条件或素材索引已更新，请重新查片。") {
		throw Object.assign(new Error(reason), {
			status: 409,
			extra: {
				code: "STALE_SELECTION",
				accepted: false,
				selectedIds: [],
				rejectedReasons: [{ reason, code: "STALE_SELECTION" }],
			},
		});
	}

	function transaction(action) {
		db.exec("BEGIN IMMEDIATE");
		try {
			const result = action();
			db.exec("COMMIT");
			return result;
		} catch (cause) {
			db.exec("ROLLBACK");
			throw cause;
		}
	}

	function begin(projectId, body) {
		// General asset browsing and trial lookups don't reserve a shot.
		if (!body.selection || !body.shotId) return null;
		const { shotId, queryId, criteriaRevision, targetSkuId } = body;
		const { durationSec } = body.selection;
		if (
			!field(projectId) ||
			!field(shotId) ||
			!field(queryId) ||
			!field(targetSkuId) ||
			!Number.isSafeInteger(criteriaRevision) ||
			criteriaRevision < 0 ||
			!Number.isFinite(durationSec) ||
			durationSec <= 0
		)
			invalid("缺少有效的分镜查询编号、条件版本或镜头时长。");
		const key = [projectId, shotId, queryId];
		transaction(() => {
			const head = latest.get(projectId, shotId);
			const same = exact.get(...key);
			if (
				head &&
				(criteriaRevision < head.criteriaRevision ||
					(same && head.queryId !== queryId))
			)
				stale();
			if (same) {
				stale("本次查询编号已用过，请重新查片。");
			}
			removePending.run(projectId, shotId);
			insert.run(...key, criteriaRevision, targetSkuId, durationSec);
		});
		return key;
	}

	function complete(key, result) {
		if (!key) return;
		if (latest.get(key[0], key[1])?.queryId !== key[2]) stale();
		// An unavailable model still returns browseable material but has made
		// no recommendation for the editor to adopt.
		if (
			result.outcome === "unavailable" ||
			!Array.isArray(result.selected) ||
			!field(result.publishRevision)
		)
			return;
		const resultRow = publish.run(
			JSON.stringify({
				publishRevision: result.publishRevision,
				assetIds: (result.assetMatches ?? []).map(({ assetId }) => assetId),
				missing: result.decision?.missing ?? null,
				fallback: result.fallback === true,
			}),
			...key,
		);
		if (!resultRow.changes) stale();
	}

	async function apply(projectId, body, signal) {
		if (projectId !== body.projectId || !field(projectId))
			invalid("选段写回与当前项目不一致。");
		const {
			shotId,
			queryId,
			criteriaRevision,
			publishRevision,
			selected,
			assetMatches,
			fallback,
		} = body;
		if (
			!field(shotId) ||
			!field(queryId) ||
			!field(publishRevision) ||
			!Number.isSafeInteger(criteriaRevision) ||
			criteriaRevision < 0 ||
			!Array.isArray(selected) ||
			!Array.isArray(assetMatches) ||
			assetMatches.some(
				(item) =>
					!field(item?.assetId) ||
					typeof item.reason !== "string" ||
					!item.reason.trim(),
			) ||
			typeof fallback !== "boolean"
		)
			invalid("缺少选段写回字段。");

		const key = [projectId, shotId, queryId];
		const load = () => {
			const query = exact.get(...key);
			const published = query?.published && JSON.parse(query.published);
			if (
				!query ||
				!published ||
				query.criteriaRevision !== criteriaRevision ||
				published.publishRevision !== publishRevision
			)
				stale();
			if (!query.receipt && latest.get(projectId, shotId)?.queryId !== queryId)
				stale();
			return { query, published };
		};
		const first = load();
		if (first.query.receipt) return JSON.parse(first.query.receipt);
		let current;
		try {
			current = await browse({
				projectId,
				targetSkuId: first.query.skuId,
				signal,
			});
		} catch (cause) {
			if (cause.extra?.code === "QUERY_CHANGED") stale();
			throw cause;
		}
		signal?.throwIfAborted();
		return transaction(() => {
			const { query, published } = load();
			if (query.receipt) return JSON.parse(query.receipt);
			if (current.publishRevision !== publishRevision) stale();
			if (
				fallback !== published.fallback ||
				assetMatches.length !== published.assetIds.length ||
				assetMatches.some(
					({ assetId }, position) => assetId !== published.assetIds[position],
				)
			)
				invalid("候选资产与本次查片结果不一致。");
			const inScope = new Set(published.assetIds);
			const ranges = current.matches
				.filter(
					(item) =>
						item.outputKind === "clip_index" && inScope.has(item.assetId),
				)
				.map((item) => ({
					assetId: item.assetId,
					rangeId: item.segmentId,
					fromSec: item.fromSec,
					toSec: item.toSec,
					usability: item.usability,
					publishRevision: item.publishRevision,
				}));
			let checked;
			try {
				checked = validateSelection({
					decision: {
						selected,
						missing: selected.length ? null : published.missing,
					},
					ranges,
					durationSec: query.durationSec,
					isCurrent: (range) => isCurrent(projectId, range),
				});
			} catch (cause) {
				const { code, rejectedReasons } = cause;
				if (code !== "INVALID_SELECTION" && code !== "STALE_SELECTION")
					throw cause;
				if (code === "STALE_SELECTION")
					throw Object.assign(cause, {
						status: 409,
						extra: {
							code,
							accepted: false,
							selectedIds: [],
							rejectedReasons,
						},
					});
				return { accepted: false, selectedIds: [], rejectedReasons };
			}
			const receipt = {
				accepted: true,
				selectedIds: checked.selected.map(({ rangeId }) => rangeId),
				selected: checked.selected,
				rejectedReasons: [],
				selection: {
					source: "skill",
					queryId,
					criteriaRevision,
					publishRevision,
					decidedAt: Date.now(),
				},
			};
			write.run(JSON.stringify(receipt), ...key);
			return receipt;
		});
	}

	return { begin, complete, apply };
}
