import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const backendUrl = "http://localhost:8080";

// Local development proxies through Next; deployed builds route these paths through nginx.
const devConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  rewrites: async () => [
    { source: "/api/:path*", destination: `${backendUrl}/api/:path*` },
    { source: "/health", destination: `${backendUrl}/health` },
  ],
};

export default function config(phase: string): NextConfig {
  return phase === PHASE_DEVELOPMENT_SERVER ? devConfig : { output: "export" };
}
