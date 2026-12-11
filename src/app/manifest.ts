import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Photo Editing Platform",
    short_name: "Photo Editor",
    description: "Professional RAW development, Lightroom preset compatibility and custom workflows.",
    start_url: "/",
    display: "standalone",
    background_color: "#161617",
    theme_color: "#161617",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
