// Return executable intents only for a complete, directly addressed editing instruction.
export type TimelineRequest =
	| { kind: "undo_paused" }
	| { kind: "property"; field: "speed" | "scale" | "canvas"; canvasSize?: { width: number; height: number }; projectWide?: boolean; shot?: number; all: boolean; value?: number; undo: boolean }
	| { kind: "restore"; version: number; projectWide?: boolean }
	| { kind: "copy"; version: number; source: string; target: string };

export function timelineRequest(message: string): TimelineRequest | undefined {
	const text = message.trim().replace(/^(?:请|帮我|直接|现在|确认)+/, "").replace(/[。！!]+$/, "").trim();
	if (/\n|[？?]|不要|先不|方案|预览|举例|比如|文案是/.test(text)) return;
	if (/^(?:把|将)?(?:这次|上次|刚才|上一次)?(?:已|被)?(?:停止|叫停|暂停|中止)(?:的)?(?:操作|调整|修改)?(?:撤回|撤销|恢复原状)$|^(?:恢复|回退|还原)(?:到)?(?:上次|这次|刚才|上一次)?(?:已|被)?(?:停止|叫停|暂停|中止)(?:的)?(?:操作|调整|修改)(?:之?前|前的状态|之前的状态|之前的版本)$/.test(text)) return { kind: "undo_paused" };
	const projectRestore = /[，,]?并(?:同步|恢复)(?:整个项目|整个工程)的?(?:画布设置|工程设置|设置)$/.exec(text);
	const restoreText = projectRestore ? text.slice(0, projectRestore.index).trimEnd() : text;
	const restore = /^(?:把(?:当前)?(?:视频|时间线|成片)?|将(?:当前)?(?:视频|时间线|成片)?)?(?:回到|回退到?|恢复(?:到|为)?|按|用)\s*(?:版本\s*)?V(\d+)\s*(?:的(?:整版|完整效果|时间线))?\s*(?:重新生成(?:初剪|视频)?|重新制作|生成初剪)?$/i.exec(restoreText);
	if (restore) return { kind: "restore", version: Number(restore[1]), projectWide: !!projectRestore };
	const copy = /^(?:用|把|将|从)\s*V(\d+)\s*(?:中|里)?的?\s*(第\s*\d+\s*[镜段]|「[^」]+」)\s*(?:来)?(?:替换|换到|覆盖|改到|替换到)\s*(?:当前(?:版本|稿|分镜|脚本)?|现稿)?(?:中|里)?的?\s*(第\s*\d+\s*[镜段]|「[^」]+」)$/i.exec(text);
	if (copy) return { kind: "copy", version: Number(copy[1]), source: copy[2], target: copy[3] };
	const canvas = /^(?:把|将)?(整个项目|整个工程|当前视频|成片|全片|视频|项目|工程)?的?(?:画布尺寸|画面尺寸|视频分辨率|分辨率)(?:调整为|设置为|设为|改为|调到|改成)\s*(\d+)\s*[x×*]\s*(\d+)\s*(?:像素|px)?$/i.exec(text);
	const restoreCanvas = /^(?:只)?(?:恢复|还原|改回)(整个项目|整个工程|当前视频|成片|全片|视频|项目|工程)?(?:原来)?的?(?:画布尺寸|画面尺寸|视频分辨率|分辨率)$/.exec(text);
	if (canvas || restoreCanvas) {
		const area = (canvas ?? restoreCanvas)![1] ?? "";
		return { kind: "property", field: "canvas", all: true, projectWide: /项目|工程/.test(area),
			canvasSize: canvas ? { width: Number(canvas[2]), height: Number(canvas[3]) } : undefined, undo: !!restoreCanvas };
	}
	const match = /^(?:把|将|只)?\s*(?:(?:当前)?(?:视频|成片|时间线|全片|整片|整条视频|全部镜头)|第\s*(\d+)\s*镜)?(?:的)?\s*(?:画面)?(播放速度|速度|倍速|缩放|尺寸)\s*(?:改回(?:原值|原来(?:的)?(?:速度|倍速|尺寸|大小)?)?|还原|恢复(?:原值)?|设(?:置)?为\s*(\d+(?:\.\d+)?)\s*(倍速?|[%％])?|调(?:整)?(?:到|为)\s*(\d+(?:\.\d+)?)\s*(倍速?|[%％])?|改(?:为|成)\s*(\d+(?:\.\d+)?)\s*(倍速?|[%％])?)$/.exec(text);
	const undo = /^(?:只)?(?:恢复|还原|改回)(?:第\s*(\d+)\s*镜|全片|视频|当前视频)?(?:原来)?的?(?:画面)?(倍速|速度|尺寸|缩放)$/.exec(text);
	if (!match && !undo) return;
	const parts = (match ?? undo)!;
	const field = /速度|倍速/.test(parts[2]) ? "speed" : "scale";
	const raw = parts[3] ?? parts[5] ?? parts[7];
	const unit = parts[4] ?? parts[6] ?? parts[8];
	const value = raw === undefined ? undefined : Number(raw) / (/[%％]/.test(unit ?? "") ? 100 : 1);
	return { kind: "property", field, shot: parts[1] ? Number(parts[1]) : undefined,
		all: /全片|整片|全部镜头|整条视频|当前视频|成片|时间线/.test(text), value, undo: value === undefined };
}

export function previewTimelineRequest(message: string): string | undefined {
	const text = message.trim();
	const command = text.replace(/^(?:请)?(?:先|只)(?:给我|让我)?(?:预览(?:一下)?|看(?:看|一下)?(?:方案)?)[，,:：\s]*/, "")
		.replace(/[，,；;](?:先不执行|暂不执行|暂不生成|只看方案)[。！!]*$/, "");
	return command !== text && timelineRequest(command) ? command : undefined;
}
