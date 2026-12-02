"use client";

import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth, LoginError } from "@/contexts/AuthContext";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Lock, User, RefreshCw, LayoutDashboard, ArrowRight, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/layout/ThemeToggle";

function getSafeCallbackUrl(rawUrl: string | null): string {
  if (!rawUrl) return "/nodes";
  const trimmed = rawUrl.trim();
  // 只允许以单个 / 开头，禁止 //、/\ 及控制字符
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return "/nodes";
  }
  if (/[\x00-\x1f\\]/.test(trimmed)) {
    return "/nodes";
  }
  if (typeof window !== "undefined") {
    try {
      const resolved = new URL(trimmed, window.location.origin);
      if (resolved.origin !== window.location.origin || resolved.pathname === "/login") {
        return "/nodes";
      }
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return "/nodes";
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
  const { isAuthenticated, isLoading, login, refreshAuth } = useAuth();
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
        const [statusRes, authed] = await Promise.all([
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
        if (authed) {
          router.replace(callbackUrl);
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
      router.replace(callbackUrl);
    }
  }, [checkingInit, isInitializedState, isLoading, isAuthenticated, router, callbackUrl]);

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
      await login(
        username,
        password,
        requireCaptcha ? captchaId : undefined,
        requireCaptcha ? captchaCode : undefined
      );
      router.replace(callbackUrl);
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
      <div className="min-h-screen flex items-center justify-center bg-background">
        <RefreshCw className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-background">
      {/* Theme Toggle */}
      <div className="absolute top-4 right-4 z-20">
        <ThemeToggle />
      </div>

      {/* Background Pattern */}
      <div className="absolute inset-0 z-0 bg-dot-pattern opacity-50 pointer-events-none" />

      {/* Login Card */}
      <div className="relative z-10 w-full max-w-md">
        <div className="absolute -top-12 left-1/2 -translate-x-1/2 flex flex-col items-center">
          <div className="bg-primary/10 p-3 rounded-2xl mb-4">
            <LayoutDashboard className="w-8 h-8 text-primary" />
          </div>
        </div>

        <Card className="glass-strong border-muted/50 shadow-2xl">
          <CardHeader className="text-center pt-10 pb-6">
            <CardTitle className="text-2xl font-bold tracking-tight">
              Clash Config Manager
            </CardTitle>
            <CardDescription className="text-muted-foreground mt-2">
              登录以管理您的节点和订阅配置
            </CardDescription>
          </CardHeader>

          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-sm text-destructive flex items-center justify-center">
                  <ShieldCheck className="w-4 h-4 mr-2 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="username">用户名</Label>
                <div className="relative">
                  <User className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="username"
                    placeholder="请输入用户名"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="pl-9 bg-background/50"
                    required
                    autoComplete="username"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="password">密码</Label>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="password"
                    placeholder="请输入密码"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pl-9 bg-background/50"
                    required
                    autoComplete="current-password"
                  />
                </div>
              </div>

              {requireCaptcha && (
                <div className="space-y-2">
                  <Label htmlFor="captcha">验证码</Label>
                  <div className="flex gap-2">
                    <Input
                      id="captcha"
                      placeholder="验证码"
                      value={captchaCode}
                      onChange={(e) => setCaptchaCode(e.target.value.toUpperCase())}
                      className="bg-background/50 uppercase tracking-widest"
                      maxLength={4}
                      required
                    />
                    <button
                      type="button"
                      onClick={fetchCaptcha}
                      disabled={isLoadingCaptcha}
                      title="点击刷新验证码"
                      aria-label="刷新验证码"
                      className="h-10 rounded-md overflow-hidden border bg-background/50 cursor-pointer min-w-[110px] px-1 flex items-center justify-center relative group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                    >
                      {captchaSvg && !isLoadingCaptcha ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`data:image/svg+xml;base64,${captchaSvg}`}
                          alt="验证码"
                          className="h-full w-auto object-contain select-none"
                        />
                      ) : (
                        <RefreshCw className={`h-4 w-4 text-muted-foreground ${isLoadingCaptcha ? "animate-spin" : ""}`} />
                      )}
                      <span className="absolute inset-0 bg-black/5 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
                        <RefreshCw className="h-3 w-3 text-foreground/50" />
                      </span>
                    </button>
                  </div>
                </div>
              )}

              <Button
                type="submit"
                className="w-full mt-6"
                size="lg"
                disabled={isSubmitting}
              >
                {isSubmitting ? (
                  <span className="flex items-center">
                    <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                    登录中...
                  </span>
                ) : (
                  <span className="flex items-center">
                    登录系统
                    <ArrowRight className="ml-2 h-4 w-4" />
                  </span>
                )}
              </Button>
            </form>
          </CardContent>

          <CardFooter className="flex justify-center border-t border-muted/50 pt-6">
            <p className="text-xs text-muted-foreground">
              Clash Config Manager &copy; {new Date().getFullYear()}
            </p>
          </CardFooter>
        </Card>
      </div>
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
