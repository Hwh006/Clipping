import { Badge } from "@/components/ui/badge";

export function Tags({ tags }: { tags: readonly string[] }) {
	return tags.length ? (
		<div className="flex flex-wrap gap-1">
			{tags.map((tag) => (
				<Badge
					key={tag}
					variant="secondary"
					className="max-w-full rounded-full break-words whitespace-normal px-2 font-normal"
				>
					{tag}
				</Badge>
			))}
		</div>
	) : (
		<span className="text-muted-foreground">暂无</span>
	);
}

// The library stores typed labels as “类型/标签”; older analyses also contain plain labels.
export function TagFields({
	tags,
	fallback,
}: {
	tags: string[];
	fallback: string;
}) {
	const groups = new Map<string, Set<string>>();
	for (const tag of tags) {
		const split = tag.indexOf("/");
		const typed = split > 0 && split < tag.length - 1;
		const title = typed ? tag.slice(0, split).trim() : fallback;
		const values = groups.get(title) ?? new Set<string>();
		values.add(typed ? tag.slice(split + 1).trim() : tag);
		groups.set(title, values);
	}
	return (
		<>
			{Array.from(groups, ([title, values]) => (
				<div key={title} className="min-w-0">
					<dt className="mb-1 text-xs text-muted-foreground">{title}</dt>
					<dd>
						<Tags tags={[...values]} />
					</dd>
				</div>
			))}
		</>
	);
}
