"use client";

import React, { createContext, useContext, useState, useEffect, useCallback } from "react";

interface User {
  username: string;
  loginTime?: number;
}

export interface LoginErrorDetails {
  requireCaptcha?: boolean;
  captchaId?: string;
  captchaSvg?: string;
  remainingAttempts?: number;
}

export class LoginError extends Error {
  requireCaptcha?: boolean;
  captchaId?: string;
  captchaSvg?: string;
  remainingAttempts?: number;

  constructor(message: string, details?: LoginErrorDetails) {
    super(message);
    this.name = "LoginError";
    this.requireCaptcha = details?.requireCaptcha;
    this.captchaId = details?.captchaId;
    this.captchaSvg = details?.captchaSvg;
    this.remainingAttempts = details?.remainingAttempts;
  }
}

interface AuthContextType {
  isAuthenticated: boolean;
  user: User | null;
  isLoading: boolean;
  login: (username: string, password: string, captchaId?: string, captchaCode?: string) => Promise<void>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  refreshAuth: () => Promise<boolean>;
}

const AUTH_STORAGE_EVENT_KEY = "clash-auth-sync-event";
const AUTH_UNAUTHORIZED_EVENT = "clash-auth:unauthorized";

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function safeParseJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const text = await response.text();
    if (!text) return null;
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function broadcastAuthSync(type: "login" | "logout") {
  try {
    localStorage.setItem(AUTH_STORAGE_EVENT_KEY, JSON.stringify({ type, ts: Date.now() }));
  } catch {
    // 忽略隐私模式下 localStorage 访问受限
  }
}

export function notifyUnauthorized() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
  }
}

function isProtectedApiRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (typeof window === "undefined") return false;
  try {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, window.location.origin);
    if (url.origin !== window.location.origin) return false;
    if (!url.pathname.startsWith("/api/")) return false;
    // 登录接口 401 表示凭证错误，公开 GET 分享接口 401 表示分享令牌无效，均非管理会话失效
    if (url.pathname === "/api/auth/login") return false;
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method === "GET" && /^\/api\/share\/[^/]+$/.test(url.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshAuth = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetch("/api/auth/status", { cache: "no-store" });
      if (!response.ok) {
        setIsAuthenticated(false);
        setUser(null);
        return false;
      }

      const data = await safeParseJson(response);
      if (data?.isAuthenticated === true && data.user && typeof data.user === "object") {
        setIsAuthenticated(true);
        setUser(data.user as User);
        return true;
      }

      setIsAuthenticated(false);
      setUser(null);
      return false;
    } catch (error) {
      console.error("Failed to check auth status:", error);
      setIsAuthenticated(false);
      setUser(null);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, []);

  const checkAuth = useCallback(async () => {
    await refreshAuth();
  }, [refreshAuth]);

  const login = useCallback(
    async (username: string, password: string, captchaId?: string, captchaCode?: string) => {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, captchaId, captchaCode }),
      });

      const data = await safeParseJson(response);

      if (!response.ok) {
        const message =
          typeof data?.error === "string" && data.error
            ? data.error
            : `登录失败 (${response.status})`;
        throw new LoginError(message, {
          requireCaptcha:
            typeof data?.requireCaptcha === "boolean" ? data.requireCaptcha : undefined,
          captchaId: typeof data?.captchaId === "string" ? data.captchaId : undefined,
          captchaSvg: typeof data?.captchaSvg === "string" ? data.captchaSvg : undefined,
          remainingAttempts:
            typeof data?.remainingAttempts === "number" ? data.remainingAttempts : undefined,
        });
      }

      const nextUser: User =
        data?.user && typeof data.user === "object"
          ? (data.user as User)
          : { username };
      setIsAuthenticated(true);
      setUser(nextUser);
      setIsLoading(false);
      broadcastAuthSync("login");
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      setIsAuthenticated(false);
      setUser(null);
      broadcastAuthSync("logout");
    }
  }, []);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  // 监听多标签页登录/登出同步与全局 401 状态失效事件
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== AUTH_STORAGE_EVENT_KEY || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as { type?: string };
        if (parsed.type === "logout") {
          setIsAuthenticated(false);
          setUser(null);
        } else if (parsed.type === "login") {
          void refreshAuth();
        }
      } catch {
        // 忽略非法存储负载
      }
    };

    const handleUnauthorized = () => {
      setIsAuthenticated(false);
      setUser(null);
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);

    // 拦截受保护 API 的 401 响应，及时同步清除前端失效会话状态
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await originalFetch(input, init);
      if (response.status === 401 && isProtectedApiRequest(input, init)) {
        setIsAuthenticated(false);
        setUser(null);
      }
      return response;
    };

    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
      window.fetch = originalFetch;
    };
  }, [refreshAuth]);

  return (
    <AuthContext.Provider
      value={{ isAuthenticated, user, isLoading, login, logout, checkAuth, refreshAuth }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
