import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const monorepoRoot = path.join(process.cwd(), "../..");
// Inside this repo the example is a pnpm workspace package; copied elsewhere
// (as the integration test and users do), it is a standalone app.
const inWorkspace = existsSync(path.join(monorepoRoot, "pnpm-workspace.yaml"));

const nextConfig: NextConfig = {
	reactStrictMode: true,
	// Pin tracing to the monorepo root so Next resolves hoisted workspace deps.
	...(inWorkspace && {
		turbopack: { root: monorepoRoot },
		outputFileTracingRoot: monorepoRoot,
	}),
};

export default nextConfig;
