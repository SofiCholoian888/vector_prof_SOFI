import type { NextConfig } from "next";

const backendUrl = (process.env.BACKEND_INTERNAL_URL || "http://localhost:3000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  // FE-09: оптимизация картинок. Ассеты в public/assets — крупные PNG (до 3 МБ),
  // отдаём их через next/image в AVIF/WebP с набором устройств из макета (320–2560 px).
  images: {
    formats: ["image/avif", "image/webp"],
    deviceSizes: [320, 420, 640, 750, 828, 1080, 1280, 1600, 1920, 2560],
    imageSizes: [16, 32, 48, 64, 96, 128, 160, 256, 384],
    minimumCacheTTL: 60 * 60 * 24 * 30,
  },
  experimental: {
    // Recommendation generation can take up to 45s plus database processing.
    // The default 30s rewrite proxy timeout caused ECONNRESET / HTTP 500.
    proxyTimeout: 120_000,
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
