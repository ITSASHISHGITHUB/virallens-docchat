import type { NextConfig } from "next";

// The browser only ever talks to this Next.js server. /api/* is proxied to the
// Express backend, so the session cookie is first-party and the API needs no CORS.
// Rewrites are resolved at build time, so API_URL must be set when building.
const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // The /api proxy times out after 30s by default; slower models and large uploads need longer.
    proxyTimeout: 180_000,
  },
  // Tailwind v4 is compiled by its Turbopack loader (no PostCSS config needed).
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/:path*` }];
  },
};

export default nextConfig;
