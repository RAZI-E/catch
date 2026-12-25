import type { Metadata } from "next";
import { Inter, Source_Serif_4 } from "next/font/google";
import { Toaster } from "sonner";
import { Providers } from "./providers";
import { TopBar } from "@/components/shell/TopBar";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const sourceSerif = Source_Serif_4({
  variable: "--font-serif",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Catch Studio",
  description: "Find and export the best viral moments from single or multiple videos at once",
  icons: {
    icon: "/clip.png",
    shortcut: "/clip.png",
    apple: "/clip.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function() {
              try {
                var t = localStorage.getItem("catch_theme");
                var isLight = t === "light";
                if (!isLight) {
                  document.documentElement.classList.add("dark");
                  document.documentElement.style.colorScheme = "dark";
                } else {
                  document.documentElement.classList.remove("dark");
                  document.documentElement.style.colorScheme = "light";
                }
              } catch (e) {}
            })();`,
          }}
        />
      </head>
      <body
        className={`${inter.className} ${inter.variable} ${sourceSerif.variable} antialiased h-screen w-screen overflow-hidden flex flex-col bg-canvas text-text`}
      >
        <Providers>
          <TopBar />
          <div className="flex-1 w-full overflow-hidden flex flex-col">
            {children}
          </div>
          <Toaster position="bottom-right" />
        </Providers>
      </body>
    </html>
  );
}
