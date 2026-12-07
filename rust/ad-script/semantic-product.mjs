/** @param {Record<string, unknown> | null | undefined} facts */
export async function productFactsKey(facts) {
	const serialized = facts ? JSON.stringify(facts, Object.keys(facts).sort()) : "null";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
