// A caller supplies a fresh Chrome page and a Classic server started with the same isolated OPENCUT_AD_HOME.
import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export async function setupLiveMediaProject({
	page,
	origin,
	home,
	sourceDir,
	resumeJobRef,
	resumeProjectId,
}) {
	if (!page || !home || !sourceDir)
		throw Error("page, origin, isolated home and sourceDir are required");
	const server = new URL(origin);
	if (!["127.0.0.1", "localhost"].includes(server.hostname))
		throw Error("Use a loopback Classic server");
	const realHome = await realpath(home);
	assert.notEqual(
		realHome,
		join(homedir(), "Library/Application Support/OpenCut/AdLibrary"),
	);
	const root = fileURLToPath(new URL("../", import.meta.url));
	const { openCatalog } = await import(
		pathToFileURL(
			resolve(
				root,
				"../OpenFilm-Ads/packages/openfilm/studio/server/ad/catalog.mjs",
			),
		)
	);
	const catalog = openCatalog(realHome);
	const { projectId: libraryId } = JSON.parse(
		await readFile(join(home, "library.json"), "utf8"),
	);
	const file = join(sourceDir, "展示/IMG_5707.MP4");
	const bytes = await readFile(file);
	const hash = createHash("sha256").update(bytes).digest("hex");
	if (
		hash !== "a03b78050af6f986b3b02a1b7264738fb5f2ff632baf2cf411eafe4bacdb32dc"
	)
		throw Error("The source must be the exact approved IMG_5707.MP4");
	try {
		await page.addInitScript(() => {
			localStorage.setItem("hasSeenOnboarding", "true");
			localStorage.setItem("opencut-storage-persist-dismissed", "true");
		});
		if (resumeProjectId) {
			if (!resumeJobRef) throw new Error("恢复工作台项目需要原作业标识。");
			await page.goto(origin + "/editor/" + encodeURIComponent(resumeProjectId), {waitUntil:"domcontentloaded"});
			await page.getByLabel("对话引擎").waitFor();
		} else {
			await page.goto(origin + "/projects", { waitUntil: "domcontentloaded" });
			await page.getByRole("button", { name: "创建第一个项目" }).click();
			await page.waitForURL("**/editor/**");
		}
		const projectId = new URL(page.url()).pathname.split("/").pop();
		if (resumeProjectId) assert.equal(projectId,resumeProjectId);
		const command = async (name, body = {}) => {
			const url = new URL("/api/ad-library/command/" + name, origin);
			url.searchParams.set("projectId", projectId);
			const response = await page.request.post(url.href, { data: body });
			const value = await response.json();
			if (!response.ok()) throw Error(name + ": " + value.error);
			return value;
		};
		if (resumeJobRef) {
			const job = await command("job_get", { jobRef: resumeJobRef });
			assert.equal(job.status, "completed");
			assert.ok(job.published);
			const publishedAsset = await command("getAsset", {
				assetId: job.assetId,
			});
			const products = await command("listProducts");
			const product = products.find((p) =>
				p.skus.some((s) => s.skuId === job.skuId),
			);
			assert.ok(catalog.getProduct(product.productId));
			const sku = product.skus.find((s) => s.skuId === job.skuId);
			const clips = await command("find_clips", {
				targetSkuId: job.skuId,
				criteria: { category: "产品展示" },
			});
			const clip = clips.matches.find((c) => c.assetId === job.assetId);
			assert.ok(clip);
			return {
				page,
				projectId,
				home,
				libraryId,
				product,
				sku,
				original: publishedAsset,
				job,
				publishedAsset,
				clip,
				command,
				resumed: true,
			};
		}
		const product = await command("saveProduct", {
			name: "厨房剪刀 " + projectId.slice(0, 8),
			functions: "厨房剪切",
			uses: "厨房",
			problemsSolved: "处理食材",
			sellingPoints: "配色与陈列",
		});
		assert.ok(
			catalog.getProduct(product.productId),
			"browser API must use the supplied isolated library",
		);
		const sku = await command("saveSku", {
			productId: product.productId,
			name: "实拍规格",
		});
		const profile = await command("saveMediaProfile", {
			providerRef: "openai",
			modelId: "gpt-5.6-luna",
			acceptedMediaTypes: ["video", "image"],
		});
		assert.equal(profile.transport, "codex");
		assert.equal(profile.modelId, "gpt-5.6-luna");
		await page.evaluate(() =>
			window.dispatchEvent(new Event("opencut-ad-library-change")),
		);
		await page.getByRole("button", { name: "更多媒体操作" }).click();
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			page.getByRole("menuitem", { name: "上传操作演示" }).click(),
		]);
		await chooser.setFiles({
			name: "IMG_5707.MP4",
			mimeType: "video/mp4",
			buffer: bytes,
		});
		const dialog = page.getByRole("dialog", { name: "导入媒体" });
		const [registered] = await Promise.all([
			page.waitForResponse((r) => r.url().includes("/api/ad-library/upload?")),
			dialog.getByRole("button", { name: "导入媒体" }).click(),
		]);
		const original = await registered.json();
		assert.equal(original.uploadCategory, "操作演示");
		assert.equal(original.latestRunId, null);
		const detail = page.getByRole("region", { name: "素材详情" });
		await detail.getByLabel("绑定规格").selectOption(sku.skuId);
		const [accepted] = await Promise.all([
			page.waitForResponse((r) => r.url().includes("/command/bindAsset")),
			detail.getByRole("button", { name: "绑定并解析" }).click(),
		]);
		const receipt = await accepted.json();
		assert.ok(receipt.jobRef);
		let job;
		for (let i = 0; i < 360; i++) {
			job = await command("job_get", { jobRef: receipt.jobRef });
			if (job.status === "completed" || job.status === "failed") break;
			await delay(1000);
		}
		assert.equal(job.status, "completed", job.error);
		assert.equal(job.published, true);
		const publishedAsset = await command("getAsset", {
			assetId: original.assetId,
		});
		assert.equal(publishedAsset.publishedRunId, job.runId);
		const selected = await command("find_clips", {
			targetSkuId: sku.skuId,
			criteria: { category: "产品展示" },
		});
		const clip = selected.matches.find(
			(c) => c.assetId === publishedAsset.assetId,
		);
		assert.ok(
			clip,
			"the freshly inferred footage supplied product-display evidence",
		);
		return {
			page,
			projectId,
			home,
			libraryId,
			product,
			sku,
			original,
			job,
			publishedAsset,
			clip,
			command,
		};
	} finally {
		catalog.close();
	}
}
