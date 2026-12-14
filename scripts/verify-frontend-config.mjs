import { readFileSync } from "node:fs";

const url = process.env.BACKEND_INTERNAL_URL;
try {
  const target = new URL(url);
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password
      || target.search || target.hash || target.pathname !== "/") {
    throw new Error();
  }
  const { rewrites } = JSON.parse(readFileSync(".next/routes-manifest.json", "utf8"));
  const rules = Array.isArray(rewrites) ? rewrites : Object.values(rewrites).flat();
  if (!rules.some(({ source, destination }) =>
    source === "/api/:path*" && destination === url.replace(/\/$/, "") + "/api/:path*"
  )) {
    throw new Error();
  }
} catch {
  console.error("BACKEND_INTERNAL_URL must be an HTTP(S) origin and match the built API rewrite.");
  process.exitCode = 1;
}
