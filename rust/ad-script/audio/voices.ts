export type QwenRealtimeVoice = {
	id: string;
	name: string;
	description: string;
	language: string;
	previewUrl: string;
};

const previewRoot = "https://help-static-aliyun-doc.aliyuncs.com/file-manage-files/zh-CN/";

function voice(id: string, name: string, description: string, preview: string, dialect = "普通话"): QwenRealtimeVoice {
	return { id, name, description, language: `中文（${dialect}）`, previewUrl: `${previewRoot}${preview}.wav` };
}

// System voices and preview locations from https://help.aliyun.com/zh/model-studio/qwen-tts-voice-list.
export const QWEN_REALTIME_VOICES = [
	voice("Cherry", "芊悦", "明朗亲切的自然女声", "20250211/tixcef/cherry"),
	voice("Serena", "苏瑶", "轻柔温和的女声", "20250211/bxokea/serena"),
	voice("Ethan", "晨煦", "略带北方口音的活力男声", "20250211/emaqdp/ethan"),
	voice("Chelsie", "千雪", "动画角色风格的女声", "20250211/vnpxgw/chelsie"),
	voice("Momo", "茉兔", "俏皮、爱撒娇的女声", "20251120/rvzrcx/Momo"),
	voice("Vivian", "十三", "神气又可爱的女声", "20251120/eetwkj/Vivian"),
	voice("Moon", "月白", "率直潇洒的男声", "20251120/bcaqju/Moon"),
	voice("Maia", "四月", "柔和知性的女声", "20251120/fewawx/Maia"),
	voice("Kai", "凯", "请试听辨别音色", "20251120/maiqbf/Kai"),
	voice("Nofish", "不吃鱼", "平舌发音较明显的男声", "20251120/xurcmx/Nofish"),
	voice("Bella", "萌宝", "可爱的幼龄女声", "20251120/optibu/Bella"),
	voice("Jennifer", "詹妮弗", "有电影质感的美式女声", "20251120/fejjiv/Jennifer"),
	voice("Ryan", "甜茶", "节奏鲜明、有戏剧张力的男声", "20251120/wsytum/Ryan"),
	voice("Katerina", "卡捷琳娜", "成熟、有韵律的女声", "20251120/fschpb/Katerina"),
	voice("Aiden", "艾登", "带美式特色的年轻男声", "20251120/hgxtqi/Aiden"),
	voice("Eldric Sage", "沧明子", "阅历丰富、沉着的老年男声", "20251120/hbvhwj/Eldric+Sage"),
	voice("Mia", "乖小妹", "柔软乖巧的女声", "20251120/gpvlix/Mia"),
	voice("Mochi", "沙小弥", "机灵早慧的男童声", "20251120/zapcpe/Mochi"),
	voice("Bellona", "燕铮莺", "响亮有气势、咬字清楚的女声", "20251120/wztwli/Bellona"),
	voice("Vincent", "田叔", "粗粝沙哑、有故事感的男声", "20251120/skfrkq/Vincent"),
	voice("Bunny", "萌小姬", "甜萌的幼龄女声", "20251120/aswewm/Bunny"),
	voice("Neil", "阿闻", "语调平稳、发音清晰的播报男声", "20251120/ucmfkt/Neil"),
	voice("Elias", "墨讲师", "适合讲故事和解释复杂内容的女声", "20251120/rhbvqx/Elias"),
	voice("Arthur", "徐大爷", "质朴、节奏舒缓的老年男声", "20251120/ynqwyu/Arthur"),
	voice("Nini", "邻家妹妹", "绵软甜美、尾音较长的女声", "20251120/lppeba/Nini"),
	voice("Seren", "小婉", "平和舒缓的助眠女声", "20251120/xlksoe/Seren"),
	voice("Pip", "顽屁小孩", "调皮天真的男童声", "20251120/gqxoub/Pip"),
	voice("Stella", "少女阿月", "甜美灵动、能转为坚定语气的少女声", "20251120/azikxr/Stella"),
	voice("Bodega", "博德加", "热络的西班牙风格男声", "20251120/jxnuap/Bodega"),
	voice("Sonrisa", "索尼莎", "开朗热情的拉美风格女声", "20251120/uywoxb/Sonrisa"),
	voice("Alek", "阿列克", "外冷内暖的俄罗斯风格男声", "20251120/wtklus/Alek"),
	voice("Dolce", "多尔切", "松弛的意大利风格男声", "20251120/pirhim/Dolce"),
	voice("Sohee", "素熙", "温和开朗、富有情绪的韩国风格女声", "20251120/wwphft/Sohee"),
	voice("Ono Anna", "小野杏", "古灵精怪的少女声", "20251120/mvfbxy/Ono+Anna"),
	voice("Lenn", "莱恩", "冷静、略带叛逆感的德国风格男声", "20251120/arnzdt/Lenn"),
	voice("Emilien", "埃米尔安", "浪漫的法国风格男声", "20251120/qltlde/Emilien"),
	voice("Andre", "安德雷", "磁性自然的沉稳男声", "20251120/hhfogy/Andre"),
	voice("Radio Gol", "拉迪奥·戈尔", "适合富有感染力的足球叙述", "20251120/vnezxq/Radio+Gol"),
	voice("Jada", "上海-阿珍", "爽利的上海话女声", "20250910/qjfmmi/Jada", "上海话"),
	voice("Dylan", "北京-晓东", "带北京胡同口音的少年男声", "20250910/ultaxm/Dylan", "北京话"),
	voice("Li", "南京-老李", "有耐心的南京话男声", "20250916/frgdes/Li", "南京话"),
	voice("Marcus", "陕西-秦川", "厚重实在的陕西话男声", "20250910/dwnnrg/Marcus", "陕西话"),
	voice("Roy", "闽南-阿杰", "诙谐直爽的闽南语男声", "20250910/stsfsz/Roy", "闽南语"),
	voice("Peter", "天津-李彼得", "天津相声捧哏风格男声", "20250910/twvnsp/Peter", "天津话"),
	voice("Sunny", "四川-晴儿", "甜美的四川话女声", "20250910/jtrktt/Sunny", "四川话"),
	voice("Eric", "四川-程川", "活泼的成都话男声", "20250910/qhbznw/Eric", "四川话"),
	voice("Rocky", "粤语-阿强", "风趣的粤语男声", "20250910/kfxxgp/Rocky", "粤语"),
	voice("Kiki", "粤语-阿清", "甜美的粤语女声", "20250910/qwinef/KiKi", "粤语"),
];
