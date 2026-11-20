import { useState } from "react";
import { lunaModels, type Profile, type Command, type Run } from "./types";

export function ProfileForm({
	profile,
	command,
	run,
	busy,
	onSaved,
}: {
	profile: Profile;
	command: Command;
	run: Run;
	busy: boolean;
	onSaved: (p: Profile) => void;
}) {
	const [model, setModel] = useState(profile.modelId);
	const [types, setTypes] = useState(profile.acceptedMediaTypes);
	return (
		<form
			className="ad-detail"
			onSubmit={(e) => {
				e.preventDefault();
				run(async () => {
					onSaved(
						await command<Profile>("saveMediaProfile", {
							providerRef: "openai",
							modelId: model,
							acceptedMediaTypes: types,
						}),
					);
				});
			}}
		>
			<fieldset disabled={busy}>
				<label>
					素材解析模型
					<select
						value={model}
						onChange={(e) => {
							const selected = lunaModels.find(
								(item) => item === e.currentTarget.value,
							);
							if (selected) setModel(selected);
						}}
					>
						{lunaModels.map((m) => (
							<option key={m}>{m}</option>
						))}
					</select>
				</label>
				<p>
					{profile.transport === "codex"
						? "使用本机已登录的 Codex 解析素材。"
						: "使用已配置的 OpenAI API 连接解析素材。"}
				</p>
				<div className="ad-actions">
					{["video", "image"].map((t) => (
						<label key={t}>
							<input
								type="checkbox"
								checked={types.includes(t)}
								onChange={(e) => {
									const checked = e.currentTarget.checked;
									setTypes((values) =>
										checked ? [...values, t] : values.filter((v) => v !== t),
									);
								}}
							/>
							{t === "video" ? "视频" : "图片"}
						</label>
					))}
				</div>
				<button className="ad-primary" disabled={!types.length}>
					保存解析设置
				</button>
				<p role="status">
					{profile.configured
						? "已保存 · " + profile.modelId
						: "尚未保存解析设置"}
				</p>
			</fieldset>
		</form>
	);
}
