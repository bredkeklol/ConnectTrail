import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ConnectTrail",
    short_name: "ConnectTrail",
    description: "Doğa yürüyüşü, kulüp yönetimi ve canlı rota güvenliği uygulaması.",
    start_url: "/",
    display: "standalone",
    background_color: "#f4f1e9",
    theme_color: "#244f3d",
    icons: [
      {
        src: "/brand/patikayolcusu-app-icon.png",
        sizes: "1024x1024",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
