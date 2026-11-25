import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { AppShell } from "@/components/shell/Shell";
import "@/styles/globals.css";

export const metadata: Metadata = {
  title: { default: "TaskGrid", template: "%s · TaskGrid" },
  description: "Fault-tolerant parallel task scheduler with load balancing and a live dashboard.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F6F5F1" },
    { media: "(prefers-color-scheme: dark)", color: "#0D0E11" },
  ],
};

const themeScript = `(function(){var d=document.documentElement;try{var t=localStorage.getItem('tg-theme');if(t!=='light'&&t!=='night'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'night':'light'}d.setAttribute('data-theme',t)}catch(e){d.setAttribute('data-theme','light')}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
