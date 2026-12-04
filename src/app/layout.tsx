import type { Metadata } from "next"
import { Inter, JetBrains_Mono } from "next/font/google"
import "./globals.css"
import { ToastProvider } from "@/components/layout/ToastProvider"
import { ConfirmProvider } from "@/components/layout/ConfirmProvider"
import { AuthProvider } from "@/contexts/AuthContext"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeSync } from "@/hooks/use-theme"

// 正文用 Inter（中文回落到 PingFang SC），端点/端口/YAML 用等宽，保证控制台里数字对齐
const inter = Inter({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
})

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  title: "Clash Config Manager",
  description: "管理和生成 Clash 配置文件",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="zh-CN" suppressHydrationWarning className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var stored = localStorage.getItem('theme-storage');
                  var theme = 'system';
                  if (stored) {
                    var parsed = JSON.parse(stored);
                    theme = parsed.state?.theme || 'system';
                  }
                  if (theme !== 'light' && theme !== 'dark' && theme !== 'system') {
                    theme = 'system';
                  }
                  if (theme === 'system') {
                    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }
                  document.documentElement.classList.remove('light', 'dark');
                  document.documentElement.classList.add(theme);
                } catch (e) {
                  var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
                  document.documentElement.classList.remove('light', 'dark');
                  document.documentElement.classList.add(prefersDark ? 'dark' : 'light');
                }
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-screen bg-background font-sans">
        <AuthProvider>
          <TooltipProvider delayDuration={200}>
            <ThemeSync />
            {children}
            <ToastProvider />
            <ConfirmProvider />
          </TooltipProvider>
        </AuthProvider>
      </body>
    </html>
  )
}
