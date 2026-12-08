import type { NextConfig } from "next";

const config: NextConfig = {
  ...(process.env.NEXT_PUBLIC_JUDGING_DEMO === "true" && {
    output: "export",
    basePath: process.env.NEXT_PUBLIC_BASE_PATH ?? "",
    trailingSlash: true,
    images: { unoptimized: true },
  }),
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ["@lab/chain", "@lab/contracts"],
};

export default config;
