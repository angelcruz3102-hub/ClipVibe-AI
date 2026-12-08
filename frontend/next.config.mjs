/**
 * ClipVibe AI — next.config.mjs (v1.5.0 — Cloud)
 * ----------------------------------------------------------
 * Configuración para export estático (GitHub Pages + Capacitor APK).
 * No usa proxy de Next.js: todas las peticiones van directas a la URL
 * del backend (Railway) definida en NEXT_PUBLIC_API_URL.
 * ----------------------------------------------------------
 */

/** @type {import('next').NextConfig} */
const isGithubPages = process.env.GITHUB_PAGES === "true";
const repoName = process.env.REPO_NAME || "";

const nextConfig = {
  output: "export",
  trailingSlash: true,
  basePath: isGithubPages && repoName ? `/${repoName}` : "",
  assetPrefix: isGithubPages && repoName ? `/${repoName}/` : undefined,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;

  // GitHub Pages sirve bajo /<repo>/ → basePath y assetPrefix
  basePath: isGithubPages && repoName ? `/${repoName}` : undefined,
  assetPrefix: isGithubPages && repoName ? `/${repoName}/` : undefined,
  trailingSlash: true,
  // Headers para el service worker
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.json",
        headers: [{ key: "Content-Type", value: "application/manifest+json" }],
      },
    ];
  },
};

export default nextConfig;
