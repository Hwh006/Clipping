import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
	access,
	copyFile,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const execFileAsync = promisify(execFile);

async function present(path) {
	try {
		await access(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}

// Copy only media registered in the fixture. On APFS this clones the data blocks
// without sharing a writable file. SQLite backup includes committed WAL changes.
async function importFixture(stage, fixture) {
	const { projectId } = JSON.parse(
		await readFile(join(fixture, "离线验收.json"), "utf8"),
	);
	if (typeof projectId !== "string" || !projectId)
		throw Error("测试项目清单缺少项目编号");
	const source = new DatabaseSync(join(fixture, ".studio", "ad.sqlite"), {
		readOnly: true,
	});
	const snapshot = join(stage, "ad.sqlite");
	try {
		await backup(source, snapshot);
	} finally {
		source.close();
	}
	const db = new DatabaseSync(snapshot);
	try {
		const assets = db
			.prepare(
				"SELECT assetId,mediaRef,metadata FROM ad_asset WHERE projectId=?",
			)
			.all(projectId);
		const segments = db
			.prepare(
				`SELECT s.segmentId,s.previewRef FROM ad_segment s JOIN ad_run r ON r.runId=s.runId
      JOIN ad_asset a ON a.assetId=r.assetId WHERE a.projectId=?`,
			)
			.all(projectId);
		const originalRoot = resolve(fixture, "剪辑项目");
		const copyMedia = async (ref) => {
			if (
				!ref.startsWith("assets/ad-library/") ||
				!resolve(originalRoot, ref).startsWith(originalRoot + sep)
			) {
				throw Error("素材清单包含无效的媒体引用");
			}
			const dest = join(stage, "media", ref);
			await mkdir(dirname(dest), { recursive: true });
			const src = join(originalRoot, ref);
			if (!(await present(src))) return null;
			// Node 22/libuv falls back to a physical copy for FICLONE on macOS.
			// BSD cp -c uses native clonefile on APFS and copies on other volumes.
			if (process.platform === "darwin")
				await execFileAsync("/bin/cp", ["-c", src, dest]);
			else await copyFile(src, dest, constants.COPYFILE_FICLONE);
			return (await stat(dest)).mtimeMs;
		};
		const assetTime = db.prepare(
			"UPDATE ad_asset SET metadata=? WHERE assetId=?",
		);
		for (const asset of assets) {
			const mtime = await copyMedia(asset.mediaRef);
			if (mtime === null) continue;
			const meta = JSON.parse(asset.metadata);
			// Preserve the old integrity check when the source no longer has its recorded mtime.
			const current = await stat(join(originalRoot, asset.mediaRef));
			if (meta.mtime === current.mtimeMs)
				assetTime.run(JSON.stringify({ ...meta, mtime }), asset.assetId);
		}
		const clipTime = db.prepare(
			"UPDATE ad_segment SET mtime=? WHERE segmentId=? AND mtime=?",
		);
		for (const segment of segments) {
			const mtime = await copyMedia(segment.previewRef);
			if (mtime === null) continue;
			clipTime.run(
				mtime,
				segment.segmentId,
				(await stat(join(originalRoot, segment.previewRef))).mtimeMs,
			);
		}
		const attachments = join(fixture, ".studio", "ad-attachments");
		if (await present(attachments))
			await cp(attachments, join(stage, "ad-attachments"), { recursive: true });
	} finally {
		db.close();
	}
	return projectId;
}

export async function initializeHome(home, fixture, explicitFixture) {
	const state = join(home, "library.json");
	const readState = async () => JSON.parse(await readFile(state, "utf8"));
	if (await present(state)) return readState();
	await mkdir(dirname(home), { recursive: true });
	const stage = await mkdtemp(join(dirname(home), ".ad-library-init-"));
	try {
		const available = await present(join(fixture, "离线验收.json"));
		if (explicitFixture && !available)
			throw Error("找不到 OPENCUT_AD_FIXTURE 指定的旧项目清单");
		const projectId = available
			? await importFixture(stage, fixture)
			: "opencut-shared-library";
		await mkdir(join(stage, "media", "assets"), { recursive: true });
		await writeFile(join(stage, "library.json"), JSON.stringify({ projectId }));
		try {
			await rename(stage, home);
		} catch (error) {
			// Development HMR and two local servers can race on first use.
			if (
				!["EEXIST", "ENOTEMPTY"].includes(error.code) ||
				!(await present(state))
			)
				throw error;
		}
		return await readState();
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}
