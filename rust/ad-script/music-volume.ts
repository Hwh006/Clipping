/** Relative gain applies to each base value and its entire dB envelope. */
export type Gain = { db: number; keys: number[] };
export type MusicClip = {
	trackId: string;
	trackName: string;
	elementId: string;
	media: string;
	name: string;
	selected: boolean;
	narration: boolean;
	sourceAudio: boolean;
	available: boolean;
	muted: boolean;
	gain: Gain;
};

export type MusicChange = Pick<MusicClip, "trackId" | "elementId" | "media" | "name"> & {
	before: Gain;
	after: Gain;
};
export type MusicVolumeRequest = {
	kind: "music_volume";
	preview: boolean;
	factor: number;
	version?: number;
	scope?: { revision: string; changes: MusicChange[] };
};

/** A single explicit relative-volume instruction. Discussions and mixed edits stay with the main agent. */
export function musicVolumeRequest(message: string): MusicVolumeRequest | undefined {
	const source = message.trim().replace(/[。！!]+$/u, "").replace(/\s/gu, "");
	const match = /^(?:请|帮我|麻烦)*(只看方案|预览|先看方案)?[：:]?(?:把|将)?(?:当前(?:视频|成片)?|[vＶｖ](\d+))?(?:的)?(?:背景音乐|bgm|配乐)的?(?:音量|声音)?(?:调低|降低|减小|调整|调|改|降)?(?:到|为|成)(?:原来|当前|原先)?的?(?:(\d+(?:\.\d+)?)[%％]|(一半))(?:[，,]?(只看方案|不要写入))?$/iu.exec(source);
	if (!match) return;
	const factor = match[4] ? 0.5 : Number(match[3]) / 100;
	const version = match[2] === undefined ? undefined : Number(match[2]);
	if (!(factor > 0 && factor < 1) || (version !== undefined && (!version || !Number.isSafeInteger(version)))) return;
	return { kind: "music_volume", preview: Boolean(match[1] || match[5]), factor, ...(version && { version }) };
}

function equalGain(left: Gain, right: Gain) {
	return left.db === right.db && left.keys.length === right.keys.length && left.keys.every((key, i) => key === right.keys[i]);
}

export function verifyMusicChanges(clips: MusicClip[], changes: MusicChange[], side: "before" | "after") {
	if (!changes.length) throw new Error("未定位背景音乐片段。");
	for (const change of changes) {
		const current = clips.filter(c => c.trackId === change.trackId && c.elementId === change.elementId);
		if (current.length !== 1 || current[0].media !== change.media || current[0].sourceAudio || current[0].narration || current[0].muted ||
			!current[0].available || !equalGain(current[0].gain, change[side]))
			throw new Error("背景音乐的来源、音量或位置已变化，请重新核对「" + change.name + "」。");
	}
}

export function musicVolumeChanges(
	clips: MusicClip[], factor: number, bounds: { min: number; max: number },
): MusicChange[] {
	if (!(factor > 0 && factor < 1)) throw new Error("缺少明确的音量比例。");
	const namesMusic = (name: string) => /(?:音乐|配乐|伴奏|bgm|background[ _-]?music|\bmusic\b)/iu.test(name);
	const voice = (clip: MusicClip) => clip.narration || /(?:配音|口播|旁白|narration|voice[ _-]?over)/iu.test(clip.name + " " + clip.trackName);
	const eligible = clips.filter(c => !c.sourceAudio && !voice(c));
	const explicit = eligible.filter(c => c.selected);
	const candidates = explicit.length ? explicit : eligible.filter(c => namesMusic(c.name) || namesMusic(c.trackName));
	const tracks = new Set(candidates.map(c => c.trackId));
	if (!tracks.size) throw new Error("没有定位到独立背景音乐。请在时间线上选中可回读的独立背景音乐片段后继续，配音和视频原声将保持不变。");
	if (tracks.size > 1) throw new Error("找到多条背景音乐轨，请在时间线上选定要调整的一条。");
	if (clips.some(c => tracks.has(c.trackId) && (c.sourceAudio || voice(c))))
		throw new Error("所选音轨还含配音或视频原声，请先将背景音乐放到独立音轨。");
	const shift = 20 * Math.log10(factor);
	const scale = (db: number) => {
		const value = db + shift;
		if (!Number.isFinite(value) || value < bounds.min || value > bounds.max)
			throw new Error("目标音量超出编辑器可保存的范围，未修改音轨。");
		return value;
	};
	return candidates.map(({ trackId, elementId, media, name, muted, available, gain }) => {
		if (!available || muted) throw new Error("背景音乐「" + name + "」静音或不可读，未修改音轨。");
		return { trackId, elementId, media, name, before: gain, after: { db: scale(gain.db), keys: gain.keys.map(scale) } };
	});
}
