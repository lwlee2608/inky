import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/pixelify-sans";
import "./globals.css";

const title = "Inky: your Pi sessions on your phone";
const description =
  "Pick up a live Pi session on your phone when you leave your desk. Follow replies, answer questions, and steer Pi while it runs on your computer.";

export const metadata: Metadata = {
  icons: { icon: "/inky.svg" },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Inky" },
  title: { default: title, template: "%s | Inky" },
  description,
  openGraph: { title, description, siteName: "Inky", type: "website" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
