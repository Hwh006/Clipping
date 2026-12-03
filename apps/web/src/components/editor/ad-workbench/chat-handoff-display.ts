const acknowledgement = /^(?:视频制作任务|(?:短片|成片|新片)制作(?:任务)?|制作任务|工作台)(?:已受理|已登记)|^已(?:受理|登记)[^。！？\n]{0,60}(?:制作|剪辑)(?:任务|请求|委托)/u;
const narration = /^(?:正在|将|会)?(?:由工作台|工作台)(?:异步|后台)(?:执行|制作|处理)(?:并回写结果|并保存)?$|^任务(?:当前|目前)?(?:为|正在)?异步执行中$/u;
const id = "[`*]*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[`*]*";
const identifiers = new RegExp("^(?:工程|项目|任务|操作)\\s*(?:ID|编号|标识)?\\s*[:：]\\s*" + id + "$", "iu");
const adoptedCopy = /^文案[:：]\s*已(?:按|逐字|完整|原样)(?:原文|采用|保留|提交)[^。！？]*$/u;

/** Present the business result without repeating the production receipt in the chat. */
export function productionHandoffDisplay(text: string) {
	const lines = text.trim().split(/\r?\n|\s*[-–—]\s*(?=(?:工程|项目|任务|操作)(?:\s*ID|编号|标识)?\s*[:：]|文案\s*[:：])/u);
	const normalized = (line: string) => line.replace(/\*\*/gu, "").replace(/^[\s>–—-]+|[\s。]+$/gu, "");
	// Historical replies contain prose and may also contain an independent answer.
	if (!lines.some(line => acknowledgement.test(normalized(line)))) return { text };
	const visible = lines.map(line => {
		const parts = line.split(/(?<=[。！？；])/u).filter(part => {
			const value = normalized(part);
			if (!value) return false;
			if (adoptedCopy.test(value) || identifiers.test(value) || narration.test(value)) return false;
			const [status, ...fields] = value.split(/[，,]/u);
			if (fields.length && narration.test(status) && fields.every(field => identifiers.test(field.trim()))) return false;
			if (!acknowledgement.test(value)) return true;
			return /[？！?]|(?:需要|请|还缺|不足|暂停|失败|无法|尚未|已生成|已保存|已完成)/u.test(value);
		});
		return parts.join("");
	}).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
	return visible === text.trim() ? { text } : { text: visible, receipt: text };
}
