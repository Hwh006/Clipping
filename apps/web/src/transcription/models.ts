import type {
	TranscriptionModel,
	TranscriptionModelId,
} from "./types";

export const TRANSCRIPTION_MODELS: TranscriptionModel[] = [
	{
		id: "whisper-tiny",
		name: "微型",
		huggingFaceId: "onnx-community/whisper-tiny",
		description: "速度最快，精度较低",
	},
	{
		id: "whisper-small",
		name: "小型",
		huggingFaceId: "onnx-community/whisper-small",
		description: "兼顾速度和精度",
	},
	{
		id: "whisper-medium",
		name: "中型",
		huggingFaceId: "onnx-community/whisper-medium",
		description: "精度更高，速度较慢",
	},
	{
		id: "whisper-large-v3-turbo",
		name: "大型 v3 Turbo",
		huggingFaceId: "onnx-community/whisper-large-v3-turbo",
		description: "精度最高，建议启用 WebGPU 加速",
	},
];

export const DEFAULT_TRANSCRIPTION_MODEL: TranscriptionModelId =
	"whisper-small";
