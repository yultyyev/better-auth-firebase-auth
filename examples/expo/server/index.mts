import { createServer } from "node:http";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { auth } from "./auth.mjs";

const authHandler = toNodeHandler(auth);

const server = createServer(async (req, res) => {
	if (req.url?.startsWith("/api/auth/")) {
		return authHandler(req, res);
	}
	// An API route of your own. The app sends the session cookie it stored.
	if (req.url === "/me") {
		try {
			const session = await auth.api.getSession({
				headers: fromNodeHeaders(req.headers),
			});
			res.writeHead(session ? 200 : 401, {
				"cache-control": "private, no-store",
				"content-type": "application/json",
			});
			res.end(JSON.stringify(session ? { user: session.user } : null));
		} catch (error) {
			console.error(error);
			res.writeHead(500).end();
		}
		return;
	}
	res.writeHead(404).end();
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
	console.log(`Better Auth server on http://localhost:${port}/api/auth`);
});
