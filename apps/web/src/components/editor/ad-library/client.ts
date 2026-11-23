import { imageDataUrl } from "@/media/image-data-url";

const base = "/api/ad-library";
const MEDIA_CHUNK_SIZE = 8 * 1024 * 1024;

export class ApiError extends Error {
	constructor(public body: { error?: string; code?: string; field?: string }) {
		super(body.error ?? "读取素材库失败");
	}
}

async function checked<T>(response: Response): Promise<T> {
	if (!response.ok) throw new ApiError(await response.json());
	return response.json();
}

export const api = {
	async command<T>({
		projectId,
		name,
		input = {},
		signal,
	}: {
		projectId: string;
		name: string;
		input?: object;
		signal?: AbortSignal;
	}) {
		return checked<T>(
			await fetch(
				base +
					"/command/" +
					name +
					"?projectId=" +
					encodeURIComponent(projectId),
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(input),
					signal,
				},
			),
		);
	},
	async addProductAttachment({
		projectId: _projectId,
		file,
	}: {
		projectId: string;
		file: File;
	}) {
		return checked<{ ref: string }>(
			await fetch(base + "/attachment?name=" + encodeURIComponent(file.name), {
				method: "POST",
				body: file,
			}),
		);
	},
	productAttachmentUrl({
		projectId: _projectId,
		ref,
	}: {
		projectId: string;
		ref: string;
	}) {
		return base + "/attachment/" + ref;
	},
	async describeProductImages({
		projectId,
		refs,
	}: {
		projectId: string;
		refs: string[];
	}) {
		const images: { dataUrl: string }[] = [];
		for (const ref of refs) {
			const response = await fetch(
				api.productAttachmentUrl({ projectId, ref }) + "?preview=1",
			);
			if (!response.ok)
				throw new Error("有商品图片无法读取，请重新上传后重试。");
			try {
				images.push({ dataUrl: await imageDataUrl(await response.blob()) });
			} catch (cause) {
				throw new Error("有商品图片无法解码，请检查图片格式后重试。", { cause });
			}
		}
		return checked<{ description: string }>(
			await fetch("/api/ad-script", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "describe_product_images", images }),
			}),
		);
	},
	async upload<T>({
		file,
		options = {},
	}: {
		file: File;
		options?: { skuId?: string; uploadCategory?: string };
	}) {
		const params = new URLSearchParams({ name: file.name });
		if (options.uploadCategory)
			params.set("uploadCategory", options.uploadCategory);
		if (options.skuId) params.set("skuId", options.skuId);
		return checked<T>(
			await fetch(base + "/upload?" + params, {
				method: "POST",
				body: file,
			}),
		);
	},
	thumbnailUrl(assetId: string) {
		return base + "/thumbnail?assetId=" + encodeURIComponent(assetId);
	},
	mediaUrl(ref: string) {
		return base + "/media?ref=" + encodeURIComponent(ref);
	},
	async downloadMedia({
		ref,
		name,
		size,
	}: {
		ref: string;
		name: string;
		size: number;
	}) {
		const url = api.mediaUrl(ref);
		try {
			if (size <= MEDIA_CHUNK_SIZE) {
				const response = await fetch(url);
				if (!response.ok) throw new Error(`读取原片失败（${response.status}）`);
				return new File([await response.blob()], name, {
					type: response.headers.get("content-type") ?? undefined,
				});
			}
			const parts: Blob[] = [];
			for (let start = 0; start < size; start += MEDIA_CHUNK_SIZE) {
				const end = Math.min(size, start + MEDIA_CHUNK_SIZE) - 1;
				const response = await fetch(url, {
					headers: { Range: `bytes=${start}-${end}` },
				});
				if (
					response.status !== 206 ||
					response.headers.get("content-range") !==
						`bytes ${start}-${end}/${size}`
				) {
					void response.body?.cancel().catch(() => {});
					throw new Error("原片读取范围已变化，请刷新素材后重试。");
				}
				const part = await response.blob();
				if (part.size !== end - start + 1)
					throw new Error("原片传输不完整，请重试。");
				parts.push(part);
			}
			return new File(parts, name, { type: parts[0].type });
		} catch (error) {
			if (error instanceof TypeError)
				throw new Error(`无法读取「${name}」，请重试。`, { cause: error });
			throw error;
		}
	},
};
