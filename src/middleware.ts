import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const PUBLIC_EXACT_PATHS = new Set([
  "/",
  "/login",
  "/setup",
  "/api/auth/login",
  "/api/auth/captcha",
  "/api/auth/logout",
  "/api/auth/status",
  "/api/setup/status",
  "/api/setup/validate-db",
  "/api/setup/initialize",
  "/favicon.ico",
  "/favicon.svg",
]);

const STATIC_PREFIXES = ["/_next/"];
const PUBLIC_SHARE_PAGE_REGEX = /^\/share\/[^/]+$/;
const PUBLIC_SHARE_API_REGEX = /^\/api\/share\/[^/]+$/;
const PUBLIC_RULESET_API_REGEX = /^\/api\/ruleset\/[^/]+\/[^/]+$/;
const PUBLIC_RULE_PROVIDER_API_REGEX = /^\/api\/rule-provider\/[^/]+$/;
const PUBLIC_PROXY_PROVIDER_API_REGEX = /^\/api\/proxy-provider\/[^/]+$/;
const JWT_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;

function isValidJwtFormat(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  if (!parts.every((part) => part.length > 0 && JWT_SEGMENT_REGEX.test(part))) {
    return false;
  }

  try {
    const payloadBase64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payloadBase64.padEnd(Math.ceil(payloadBase64.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const payloadText = new TextDecoder().decode(bytes);
    const payload = JSON.parse(payloadText) as { exp?: unknown };

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return false;
    }
    if (typeof payload.exp === "number" && Date.now() >= payload.exp * 1000) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

function isPublicRequest(request: NextRequest, pathname: string): boolean {
  if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return true;
  }

  if (PUBLIC_EXACT_PATHS.has(pathname)) {
    return true;
  }

  if (PUBLIC_SHARE_PAGE_REGEX.test(pathname)) {
    return true;
  }

  if (
    request.method === "GET" &&
    PUBLIC_SHARE_API_REGEX.test(pathname) &&
    pathname !== "/api/share/batch-delete"
  ) {
    return true;
  }

  // 托管规则集公开下发：凭 URL 中的 token 访问，供客户端 rule-providers 拉取
  if (request.method === "GET" && PUBLIC_RULESET_API_REGEX.test(pathname)) {
    return true;
  }

  // 规则集本地中转公开下发：凭 URL 中的 token 访问，供客户端 rule-providers 拉取
  if (request.method === "GET" && PUBLIC_RULE_PROVIDER_API_REGEX.test(pathname)) {
    return true;
  }

  // 订阅代理集中转公开下发：凭 URL 中的 token 访问，供客户端 proxy-providers 拉取
  if (request.method === "GET" && PUBLIC_PROXY_PROVIDER_API_REGEX.test(pathname)) {
    return true;
  }

  return false;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (isPublicRequest(request, pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get("clash-auth-token")?.value;

  if (!isValidJwtFormat(token)) {
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "未登录或登录已过期" },
        { status: 401 }
      );
    }

    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("callbackUrl", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|favicon\\.svg).*)",
  ],
};
