import type { NextConfig } from "next";

const config: NextConfig = {
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  // Node executes the worker directly, outside the Next.js bundle.
  outputFileTracingIncludes: {
    "/*": [
      "./lib/report-worker.ts",
      "./lib/report.ts",
      "./lib/csv.ts",
      "./lib/model.ts",
      "./lib/domains.ts",
      "./lib/meta.ts",
    ],
  },
  devIndicators: false,
  poweredByHeader: false,
  experimental: { optimizePackageImports: ["@heroui/react", "simple-icons"] },
};

export default config;
