import type { NextConfig } from "next";

/**
 * Hosts allowed to load dev-only assets (fonts, HMR) when the dev server is
 * reached from a browser on another machine.
 *
 * Next blocks these cross-origin by default. It expects a list of hosts —
 * `"*"` is rejected by the config schema, which is why setting it appears to
 * do nothing. Set ALLOWED_DEV_ORIGINS to a comma-separated list of hostnames
 * or IPs (no scheme, no port). Development only; it has no effect on a build.
 */
const allowedDevOrigins = (process.env.ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);

const config: NextConfig = {
  reactStrictMode: true,
  // Next writes AGENTS.md and CLAUDE.md into the app directory otherwise.
  agentRules: false,
  // The browser calls FastAPI directly, so this must be a URL the BROWSER can
  // reach — not 127.0.0.1, when the browser is on a different machine.
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000",
  },
  ...(allowedDevOrigins.length > 0 ? { allowedDevOrigins } : {}),
  // The Remote pages used to live at the root. Temporary (307), not permanent:
  // a cached 308 would outlive any later change of mind.
  async redirects() {
    return [
      { source: "/resumes", destination: "/remote/resumes", permanent: false },
      { source: "/resumes/:path*", destination: "/remote/resumes/:path*", permanent: false },
      { source: "/tailor", destination: "/remote/tailor", permanent: false },
      // The shared tools now live inside each portal; the old URLs land in Remote,
      // where they were first used.
      { source: "/calendar", destination: "/remote/calendar", permanent: false },
      { source: "/maintenance", destination: "/remote/maintenance", permanent: false },
      { source: "/interview", destination: "/remote/interview", permanent: false },
      { source: "/applications", destination: "/remote/applications", permanent: false },
      {
        source: "/applications/:path*",
        destination: "/remote/applications/:path*",
        permanent: false,
      },
      // A posting opens in the panel beside the job list; its old page address
      // (the extension and older links use it) lands there.
      { source: "/freelancing/jobs/:id", destination: "/freelancing/jobs?job=:id", permanent: false },
    ];
  },
};

export default config;
