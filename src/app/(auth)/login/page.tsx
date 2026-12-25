"use client";

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth, LoginError } from "@/contexts/AuthContext";
import { getDefaultLandingPath } from "@/lib/permissions";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Lock, User, RefreshCw, ArrowRight, ShieldCheck, LayoutDashboard } from "lucide-react";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

function getSafeCallbackUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  // 只允许以单个 / 开头，禁止 //、/\ 及控制字符
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }
  if (/[\x00-\x1f\\]/.test(trimmed)) {
    return null;
  }
  if (typeof window !== "undefined") {
    try {
      const resolved = new URL(trimmed, window.location.origin);
      if (resolved.origin !== window.location.origin || resolved.pathname === "/login") {
        return null;
      }
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function isValidBase64(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const cleaned = value.replace(/\s+/g, "");
  return cleaned.length > 0 && cleaned.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(cleaned);
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAuthenticated, isLoading, defaultLandingPath, login, refreshAuth } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [captchaCode, setCaptchaCode] = useState("");
  const [captchaId, setCaptchaId] = useState("");
  const [captchaSvg, setCaptchaSvg] = useState("");
  const [isLoadingCaptcha, setIsLoadingCaptcha] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [requireCaptcha, setRequireCaptcha] = useState(false);
  const [checkingInit, setCheckingInit] = useState(true);
  const [isInitializedState, setIsInitializedState] = useState(false);
  const captchaReqIdRef = useRef(0);

  const callbackUrl = getSafeCallbackUrl(searchParams.get("callbackUrl"));

  // 进入登录页时协调检查初始化状态并向服务端刷新鉴权态，避免客户端陈旧状态导致重定向死循环
  useEffect(() => {
    let cancelled = false;

    const verifyPageState = async () => {
      try {
        const [statusRes, authedUser] = await Promise.all([
          fetch("/api/setup/status", { cache: "no-store" }),
          refreshAuth(),
        ]);

        if (cancelled) return;

        if (!statusRes.ok) {
          setError("无法获取系统初始化状态，请稍后刷新重试");
          return;
        }

        let statusData: unknown = null;
        try {
          statusData = await statusRes.json();
        } catch {
          statusData = null;
        }

        if (
          !statusData ||
          typeof statusData !== "object" ||
          typeof (statusData as { initialized?: unknown }).initialized !== "boolean"
        ) {
          setError("系统状态响应异常，请稍后重试");
          return;
        }

        const initialized = (statusData as { initialized: boolean }).initialized;
        if (!initialized) {
          router.replace("/setup");
          return;
        }

        setIsInitializedState(true);
        if (authedUser) {
          router.replace(callbackUrl ?? getDefaultLandingPath(authedUser));
          return;
        }
      } catch (err) {
        if (!cancelled) {
          console.error("Failed to check init status:", err);
          setError("网络错误，无法检查系统状态");
        }
      } finally {
        if (!cancelled) {
          setCheckingInit(false);
        }
      }
    };

    verifyPageState();
    return () => {
      cancelled = true;
    };
  }, [router, refreshAuth, callbackUrl]);

  // 登录页打开期间若其他标签页完成登录，立即跳转到目标页
  useEffect(() => {
    if (!checkingInit && isInitializedState && !isLoading && isAuthenticated) {
      router.replace(callbackUrl ?? defaultLandingPath);
    }
  }, [checkingInit, isInitializedState, isLoading, isAuthenticated, router, callbackUrl, defaultLandingPath]);

  const fetchCaptcha = useCallback(async () => {
    const reqId = ++captchaReqIdRef.current;
    setIsLoadingCaptcha(true);
    try {
      const response = await fetch("/api/auth/captcha", { cache: "no-store" });
      if (!response.ok) {
        throw new Error("验证码请求失败");
      }
      const data = await response.json();
      if (reqId !== captchaReqIdRef.current) return;

      if (typeof data?.captchaId !== "string" || !data.captchaId || !isValidBase64(data?.svg)) {
        throw new Error("验证码格式无效");
      }

      setCaptchaId(data.captchaId);
      setCaptchaSvg(data.svg.replace(/\s+/g, ""));
    } catch (err) {
      if (reqId !== captchaReqIdRef.current) return;
      console.error("Failed to fetch captcha:", err);
      setCaptchaSvg("");
      setError("验证码加载失败，请点击验证码区域重试");
    } finally {
      if (reqId === captchaReqIdRef.current) {
        setIsLoadingCaptcha(false);
      }
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError("");
    setIsSubmitting(true);

    try {
      const loggedInUser = await login(
        username,
        password,
        requireCaptcha ? captchaId : undefined,
        requireCaptcha ? captchaCode : undefined
      );
      router.replace(callbackUrl ?? getDefaultLandingPath(loggedInUser));
    } catch (err) {
      if (err instanceof LoginError) {
        if (err.requireCaptcha) {
          setRequireCaptcha(true);
          setCaptchaCode("");
          if (err.captchaId && isValidBase64(err.captchaSvg)) {
            captchaReqIdRef.current += 1;
            setCaptchaId(err.captchaId);
            setCaptchaSvg(err.captchaSvg.replace(/\s+/g, ""));
          } else {
            await fetchCaptcha();
          }
        }
        setError(err.message);
      } else {
        const errorMessage = err instanceof Error ? err.message : "登录失败";
        if (errorMessage.includes("验证码")) {
          setRequireCaptcha(true);
          setCaptchaCode("");
          await fetchCaptcha();
        }
        setError(errorMessage);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading || checkingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-background">
      {/* 极淡的网格底：只用来给纯白留白一点结构，不参与视觉 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.35] dark:opacity-[0.12]"
        style={{
          backgroundImage:
            "linear-gradient(to right, hsl(var(--border)) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border)) 1px, transparent 1px)",
          backgroundSize: "56px 56px",
          maskImage: "radial-gradient(ellipse 60% 55% at 50% 45%, black, transparent)",
          WebkitMaskImage: "radial-gradient(ellipse 60% 55% at 50% 45%, black, transparent)",
        }}
      />

      <div className="absolute right-4 top-4 z-20">
        <ThemeToggle />
      </div>

      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-[380px]">
          {/* 品牌区：单一字母标 + 产品名，不加副标题口号 */}
          <div className="mb-7 flex flex-col items-center text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <LayoutDashboard className="h-6 w-6" />
            </span>
            <h1 className="mt-4 text-[19px] font-semibold tracking-[-0.02em] text-foreground">
              Clash Config Manager
            </h1>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              管理订阅与节点，生成并分享 Clash 配置
            </p>
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-lg border bg-card p-5 shadow-elevated"
          >
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[13px] leading-relaxed"
              >
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="username">用户名</Label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="username"
                    placeholder="请输入用户名"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="pl-8"
                    required
                    autoComplete="username"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password">密码</Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="password"
                    placeholder="请输入密码"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pl-8"
                    required
                    autoComplete="current-password"
                  />
                </div>
              </div>

              {requireCaptcha && (
                <div className="space-y-1.5">
                  <Label htmlFor="captcha">验证码</Label>
                  <div className="flex gap-2">
                    <Input
                      id="captcha"
                      placeholder="验证码"
                      value={captchaCode}
                      onChange={(e) => setCaptchaCode(e.target.value.toUpperCase())}
                      className="font-mono uppercase tracking-[0.3em]"
                      maxLength={4}
                      required
                    />
                    <button
                      type="button"
                      onClick={fetchCaptcha}
                      disabled={isLoadingCaptcha}
                      title="点击刷新验证码"
                      aria-label="刷新验证码"
                      className="group relative flex h-9 min-w-[104px] cursor-pointer items-center justify-center overflow-hidden rounded-md border bg-muted/40 px-1 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 disabled:opacity-60"
                    >
                      {captchaSvg && !isLoadingCaptcha ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`data:image/svg+xml;base64,${captchaSvg}`}
                          alt="验证码"
                          className="h-full w-auto select-none object-contain"
                        />
                      ) : (
                        <RefreshCw
                          className={`h-4 w-4 text-muted-foreground ${isLoadingCaptcha ? "animate-spin" : ""}`}
                        />
                      )}
                      <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-foreground/5 opacity-0 transition-opacity group-hover:opacity-100">
                        <RefreshCw className="h-3 w-3 text-foreground/60" />
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <Button type="submit" size="lg" className="mt-5 w-full" disabled={isSubmitting}>
              {isSubmitting ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  登录中…
                </>
              ) : (
                <>
                  登录
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </Button>
          </form>

          <p className="mt-6 text-center text-[11px] text-muted-foreground">
            Clash Config Manager · {new Date().getFullYear()}
          </p>
        </div>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <RefreshCw className="h-8 w-8 animate-spin text-primary" />
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
