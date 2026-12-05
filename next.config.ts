import type { NextConfig } from "next";

// O front é 100% cliente: exportamos estático em ./out e o server/server.mjs o entrega junto do proxy /realtime
const nextConfig: NextConfig = {
  output: "export",
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
