import type { NextConfig } from "next";

const isStaticExport = process.env.NEXT_EXPORT === "true";
const internalApiOrigin = (
  process.env.INTERNAL_API_ORIGIN || "http://127.0.0.1:8000"
).replace(/\/$/, "");

const nextConfig: NextConfig = {
  ...(isStaticExport
    ? { output: "export" as const }
    : {
        async rewrites() {
          return [
            {
              source: "/api/:path*",
              destination: `${internalApiOrigin}/api/:path*`,
            },
          ];
        },
      }),
  images: {
    unoptimized: true,
  },
  reactStrictMode: true,
  trailingSlash: isStaticExport,
};

export default nextConfig;
