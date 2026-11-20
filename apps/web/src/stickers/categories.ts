export const STICKER_CATEGORIES = {
	all: "全部",
	// v0.4.0
	// logos: "Logos",
	flags: "旗帜",
	shapes: "形状",
};

export function isStickerCategory(
	value: unknown,
): value is keyof typeof STICKER_CATEGORIES {
	return typeof value === "string" && Object.hasOwn(STICKER_CATEGORIES, value);
}
