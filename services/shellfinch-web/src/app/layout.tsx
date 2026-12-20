import type { Metadata } from "next";
import "./globals.css";

const title = "Shellfinch: your Pi sessions on your phone";
const description =
  "Pick up a live Pi session on your phone when you leave your desk. Follow replies, answer questions, and steer Pi while it runs on your computer.";

export const metadata: Metadata = {
  title: { default: title, template: "%s | Shellfinch" },
  description,
  openGraph: { title, description, siteName: "Shellfinch", type: "website" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
