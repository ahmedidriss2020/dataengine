import path from "node:path";

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * Emit `.next/standalone`: a server.js plus only the modules the app actually
   * imports, traced from the build. The Docker runtime stage copies that instead
   * of node_modules, which is the difference between a ~150 MB image and a
   * ~1.2 GB one -- and on a VPS that also runs the agent, image size is memory
   * that stays available for the work.
   *
   * No effect on `next dev` or `next start` locally.
   */
  output: "standalone",

  /**
   * Trace from this directory, not from the repository root.
   *
   * Next picks the tracing root by walking up for a lockfile, and the root
   * package.json has one -- so by default the standalone build is emitted at
   * `.next/standalone/apps/web/` here and at `.next/standalone/` inside the
   * Docker image, whose build context is this directory alone and has no parent
   * lockfile to find. Same command, two layouts, and the image's COPY silently
   * gets whichever one the context happened to produce.
   *
   * Pinning it makes both emit `.next/standalone/server.js`. Safe because
   * nothing under apps/web imports from outside apps/web.
   */
  outputFileTracingRoot: __dirname,

  /**
   * The dev server blocks cross-origin requests to dev-only assets, and treats
   * only the hostname it was started with as its own -- which is `localhost`.
   *
   * Everything in this project is pinned to 127.0.0.1 (the Supabase site_url,
   * the auth cookie name, the test suites), and browsers treat `localhost` and
   * `127.0.0.1` as different origins. Without this, every /_next asset comes
   * back 403 when the app is opened on 127.0.0.1 and the page renders unstyled
   * and unhydrated.
   *
   * Development only -- the option has no effect on a production build.
   */
  allowedDevOrigins: ["127.0.0.1", "localhost"],

  /**
   * Response headers, added when the app went from "reachable over an SSH
   * tunnel" to "served on the public internet".
   *
   * Set here rather than on the Traefik router so they travel with the
   * application. A header that lives in the proxy's configuration is a header
   * that is missing the first time somebody runs this behind a different proxy,
   * and the failure is silent -- nothing errors, the protection is just gone.
   *
   * Deliberately not a Content-Security-Policy. Next's App Router inlines
   * hydration scripts, so a useful CSP needs per-request nonces threaded through
   * the document -- a real change with a real chance of breaking rendering, and
   * not one to make in the same commit as a deployment. The four below are
   * static, cannot break a working page, and cover what public exposure
   * actually adds.
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Safe to commit to for this app: it cannot work over plain http
          // anyway, because Supabase's auth cookies are Secure and a browser
          // will not send them.
          //
          // `includeSubDomains` covers everything under the name that sent it,
          // which on `srv1927440.hstgr.cloud` is nothing else. Drop it if this
          // ever moves to the apex of a domain whose other subdomains are still
          // served over http -- a browser that has seen this header will refuse
          // to reach them, and it remembers for the full max-age.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          // An accounting dashboard has no reason to be framed, and clickjacking
          // a review queue means approving somebody else's changes.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Workspace and dataset ids travel in the path. Sending a full URL to
          // whatever a user clicks through to would leak them into somebody
          // else's logs.
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
