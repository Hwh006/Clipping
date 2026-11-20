import { z } from "zod";
import type {
	MarbleAuthorList,
	MarbleCategoryList,
	Pagination,
	MarblePost,
	MarblePostList,
	MarbleTagList,
} from "@/blog/types";
import { unified } from "unified";
import rehypeParse from "rehype-parse";
import rehypeStringify from "rehype-stringify";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeSanitize from "rehype-sanitize";

const url =
	process.env.NEXT_PUBLIC_MARBLE_API_URL ?? "https://api.marblecms.com";
const key = process.env.MARBLE_WORKSPACE_KEY ?? "cmd4iw9mm0006l804kwqv0k46";

const namedItem = z.object({
	id: z.string(),
	name: z.string(),
	slug: z.string(),
});
const author = z.object({
	id: z.string(),
	name: z.string(),
	image: z
		.string()
		.nullish()
		.transform((value) => value ?? ""),
});
const pagination = z.object({
	limit: z.number(),
	currpage: z.number(),
	nextPage: z.number().nullable(),
	prevPage: z.number().nullable(),
	totalItems: z.number(),
	totalPages: z.number(),
});
const post = z.object({
	id: z.string(),
	slug: z.string(),
	title: z.string(),
	content: z.string().default(""),
	description: z
		.string()
		.nullish()
		.transform((value) => value ?? ""),
	coverImage: z
		.string()
		.nullish()
		.transform((value) => value ?? ""),
	publishedAt: z.string().pipe(z.coerce.date()),
	updatedAt: z.string().pipe(z.coerce.date()),
	authors: z.array(author),
	category: namedItem,
	tags: z.array(namedItem),
	attribution: z
		.object({ author: z.string(), url: z.string() })
		.nullish()
		.transform((value) => value ?? null),
});

const EMPTY_PAGINATION: Pagination = {
	limit: 0,
	currpage: 1,
	nextPage: null,
	prevPage: null,
	totalItems: 0,
	totalPages: 0,
};

const EMPTY_POSTS: MarblePostList = {
	posts: [],
	pagination: EMPTY_PAGINATION,
};

const EMPTY_TAGS: MarbleTagList = {
	tags: [],
	pagination: EMPTY_PAGINATION,
};

const EMPTY_CATEGORIES: MarbleCategoryList = {
	categories: [],
	pagination: EMPTY_PAGINATION,
};

const EMPTY_AUTHORS: MarbleAuthorList = {
	authors: [],
	pagination: EMPTY_PAGINATION,
};

function isMarbleConfigured() {
	return ![
		"",
		"placeholder",
		"build-placeholder",
		"your_workspace_key_here",
	].includes(key);
}

async function fetchFromMarble<T>({
	endpoint,
	fallback,
	schema,
}: {
	endpoint: string;
	fallback: T;
	schema: z.ZodType<T>;
}): Promise<T> {
	if (!isMarbleConfigured()) {
		return fallback;
	}

	try {
		const response = await fetch(`${url}/${key}/${endpoint}`);
		if (!response.ok) {
			console.warn(
				`Failed to fetch ${endpoint}: ${response.status} ${response.statusText}`,
			);
			return fallback;
		}
		return schema.parse(await response.json());
	} catch (error) {
		console.error(`Error fetching ${endpoint}:`, error);
		return fallback;
	}
}

export async function getPosts() {
	return fetchFromMarble<MarblePostList>({
		endpoint: "posts",
		schema: z.object({ posts: z.array(post), pagination }),
		fallback: EMPTY_POSTS,
	});
}

export async function getTags() {
	return fetchFromMarble<MarbleTagList>({
		endpoint: "tags",
		schema: z.object({ tags: z.array(namedItem), pagination }),
		fallback: EMPTY_TAGS,
	});
}

export async function getSinglePost({ slug }: { slug: string }) {
	return fetchFromMarble<MarblePost | null>({
		endpoint: `posts/${slug}`,
		schema: z.object({ post }),
		fallback: null,
	});
}

export async function getCategories() {
	return fetchFromMarble<MarbleCategoryList>({
		endpoint: "categories",
		schema: z.object({ categories: z.array(namedItem), pagination }),
		fallback: EMPTY_CATEGORIES,
	});
}

export async function getAuthors() {
	return fetchFromMarble<MarbleAuthorList>({
		endpoint: "authors",
		schema: z.object({ authors: z.array(author), pagination }),
		fallback: EMPTY_AUTHORS,
	});
}

export async function processHtmlContent({
	html,
}: {
	html: string;
}): Promise<string> {
	const processor = unified()
		.use(rehypeSanitize)
		.use(rehypeParse, { fragment: true })
		.use(rehypeSlug)
		.use(rehypeAutolinkHeadings, { behavior: "append" })
		.use(rehypeStringify);

	const file = await processor.process({ value: html, type: "html" });
	return String(file);
}
