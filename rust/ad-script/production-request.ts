// Keep the material separate from the text that can authorize editor actions.
// Offsets and line breaks in the source stay intact for the next clarification.
export function productionRequest(message: string) {
	const attachment = /(?:^|\n)【附带脚本原文 · [^\n】]+】\r?\n/.exec(message);
	if (attachment) return {
		instruction: message.slice(0, attachment.index).trim(),
		copy: message.slice(attachment.index + attachment[0].length),
	};
	const marker = /(?:现成文案|原文案|文案内容|文案|广告词|口播稿)\s*(?:(?:是|为|如下|是这么写的)?\s*[：:]|(?:如下|是|为)[ \t]*\r?\n)/.exec(message);
	if (marker) {
		const head = message.slice(0, marker.index);
		const body = message.slice(marker.index + marker[0].length).replace(/^[ \t]*\r?\n/, "");
		const quote = /^[「『“"]([\s\S]*?)[」』”"]/.exec(body.trimStart());
		if (quote) {
			const after = body.trimStart().slice(quote[0].length);
			return { instruction: (head + after).trim(), copy: quote[1] };
		}
		const tail = /[；;\n](?=(?:必须|请保留|原样保留|目标时长|请优化))/.exec(body);
		return {
			instruction: (head + (tail ? body.slice(tail.index) : "")).trim(),
			copy: tail ? body.slice(0, tail.index) : body,
		};
	}
	const lines = /^([^\n]+)\r?\n([\s\S]+)$/.exec(message);
	if (lines && /(?:做|剪|制作|创建|起草|写|生成|新建).{0,40}(?:视频|广告|分镜|脚本|宣传片)/.test(lines[1])) {
		const body = lines[2];
		const nonempty = body.split(/\r?\n/).filter((line) => line.trim());
		if (nonempty.length >= 2 && !nonempty.some((line) =>
			/^\s*(?:时长|商品|规格|画面要求|侧重|目标|不要拍|镜头要求|请使用|必须保留|卖点)[：:\s]|^\s*(?:请|帮我)(?:将|把|剪|做|改|加|使用)/.test(line)
		)) return { instruction: lines[1], copy: body };
		if (nonempty.length) return { instruction: lines[1], ambiguousBody: body };
	}
	return { instruction: message };
}

export function requestsSeparateVideo(instruction: string) {
	return !/(?:不要|别|不用|无需|如何|怎么)(?:再)?(?:做|创建|新建|制作|剪)/.test(instruction) &&
		/(?:新建|新做|另(?:外)?(?:再)?(?:做|剪|制作|建)|再(?:做|剪|制作)|做(?:一条|一个|一支)新|制作(?:一条|一个|一支)新|(?:做|剪|制作)(?=(?:一条|一个|一支)(?:短?视频|广告视频))|创建)(?:一条|一个|一支|个|另一个|另一条|新的?|全新的?|\d+秒的?|[ \t])*?(?:短?视频|广告片|广告视频)/.test(instruction);
}

/** Accept only a direct deletion request. A quoted line or attached script cannot authorize an edit. */
export function requestsShotDeletion(message: string) {
	return /^(?:第\s*[一二三四五六七八九十\d]+\s*镜[，,]\s*)?(?:请|帮我)?(?:从(?:当前)?(?:脚本|草稿)中?)?(?:删除|删掉|移除)(?:第\s*[一二三四五六七八九十\d]+\s*(?:个)?镜(?:头)?|这(?:一|个)?镜(?:头)?|这个镜头|该镜(?:头)?)[。！!]?$/u.test(message.trim());
}

export function suppliedCopyReply(message: string): string | undefined {
	const { instruction, copy } = productionRequest(message);
	if (copy !== undefined && !instruction) return copy;
	const lines = message.split(/\r?\n/).filter((line) => line.trim());
	if (lines.length < 2 || /^(?:请|帮我|先|现在)?(?:新建|另外做|切换|打开项目|起草|制作|查询|查找|删除|修改|生成|做一条)/.test(lines[0].trim())) return;
	return message;
}
