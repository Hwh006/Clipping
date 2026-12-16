import { discoverEditor, isLocalOrigin, waitForRegistration } from "../../../../../../../script/mcp/discovery.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Only a same-origin workbench can request an ephemeral editor ticket.
// Deliberately ignore forwarded host headers and any origin in the body.
export async function POST(request: Request) {
	const headers = request.headers;
	const origin = headers.get("origin");
	const site = headers.get("sec-fetch-site");
	const action = headers.get("x-opencut-mcp");
	if (request.method !== "POST" || !isLocalOrigin(new URL(request.url).origin) ||
		!origin || !isLocalOrigin(origin) || origin !== "http://" + headers.get("host") ||
		(site !== null && site !== "same-origin") || (action !== "discover" && action !== "wait")) {
		return new Response(null, { status: 403 });
	}
	if (action === "wait") await waitForRegistration(origin, request.signal).catch(() => {});
	const ticket = request.signal.aborted ? null : await discoverEditor(origin);
	return new Response(ticket, {
		status: ticket ? 200 : 204,
		headers: { "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" },
	});
}
