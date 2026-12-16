import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL?.trim() || "https://connecttrail-prod.kayhankopar.workers.dev"),
  title: "ConnectTrail v636",
  description: "Katılımcı ve kulüp yönetimini tek uygulamada buluşturan doğa yürüyüşü platformu.",
  applicationName: "ConnectTrail",
  manifest: "/manifest.webmanifest",
  openGraph: {
    title: "ConnectTrail",
    description: "Doğada birlikte, güvenle.",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "ConnectTrail" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "ConnectTrail",
    description: "Doğada birlikte, güvenle.",
    images: ["/og.png"],
  },
  icons: {
    icon: "/brand/patikayolcusu-app-icon.png",
    shortcut: "/brand/patikayolcusu-app-icon.png",
    apple: "/brand/patikayolcusu-app-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr">
      <body className="antialiased">{children}</body>
    </html>
  );
}
