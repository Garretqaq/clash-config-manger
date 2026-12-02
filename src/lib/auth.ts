import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import {
  getJwtSecret,
  getSessionConfig,
  getAdminConfig,
  isInitialized,
} from "./config";

export { isInitialized };

// JWT Payload 接口
export interface JWTPayload {
  username: string;
  loginTime: number;
  [key: string]: unknown; // 添加索引签名以兼容 jose 库
}

// Cookie 名称
const COOKIE_NAME = "clash-auth-token";
const SCRYPT_PREFIX = "scrypt$";
const SCRYPT_KEYLEN = 64;

// 动态获取 JWT 密钥
function getJwtSecretKey(): Uint8Array {
  return new TextEncoder().encode(getJwtSecret());
}

// 动态获取过期天数
function getExpiryDays(): number {
  return getSessionConfig().expiryDays;
}

/**
 * 使用 SHA-256 摘要 + timingSafeEqual 做常量时间字符串比较
 */
function timingSafeEqualText(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a).digest();
  const digestB = createHash("sha256").update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

/**
 * 判断是否应设置 Secure Cookie
 */
function shouldUseSecureCookie(request?: NextRequest): boolean {
  const envSecure = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (envSecure === "true") return true;
  if (envSecure === "false") return false;
  if (!request) return false;

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto) {
    return forwardedProto === "https";
  }

  return request.nextUrl?.protocol === "https:";
}

/**
 * 使用 scrypt 生成密码哈希（格式：scrypt$<saltHex>$<hashHex>）
 */
export function hashPassword(password: string): string {
  const saltHex = randomBytes(16).toString("hex");
  const hashHex = scryptSync(password, saltHex, SCRYPT_KEYLEN).toString("hex");
  return `${SCRYPT_PREFIX}${saltHex}$${hashHex}`;
}

// 获取登录最大尝试次数
export function getLoginMaxAttempts(): number {
  return getSessionConfig().maxLoginAttempts;
}

// 验证管理员凭证（兼容 scrypt$ 哈希与存量明文 data/config.json）
export function validateAdminCredentials(username: string, password: string): boolean {
  if (!isInitialized()) {
    return false;
  }

  const admin = getAdminConfig();
  if (!admin || !admin.username || !admin.password) {
    return false;
  }

  const usernameMatch = timingSafeEqualText(username, admin.username);
  let passwordMatch = false;

  if (admin.password.startsWith(SCRYPT_PREFIX)) {
    const parts = admin.password.split("$");
    if (parts.length === 3 && parts[1] && parts[2]) {
      const derivedHex = scryptSync(password, parts[1], SCRYPT_KEYLEN).toString("hex");
      passwordMatch = timingSafeEqualText(derivedHex, parts[2].toLowerCase());
    }
  } else {
    passwordMatch = timingSafeEqualText(password, admin.password);
  }

  return usernameMatch && passwordMatch;
}

// 生成 JWT token
export async function generateToken(username: string): Promise<string> {
  const payload: JWTPayload = {
    username,
    loginTime: Date.now(),
  };

  const expiryDays = getExpiryDays();
  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${expiryDays}d`)
    .sign(getJwtSecretKey());

  return token;
}

// 验证并解析 JWT token
export async function verifyToken(token: string): Promise<JWTPayload | null> {
  try {
    if (!isInitialized()) {
      return null;
    }

    const { payload } = await jwtVerify(token, getJwtSecretKey(), {
      algorithms: ["HS256"],
    });

    if (typeof payload.username !== "string" || !payload.username) {
      return null;
    }

    return payload as JWTPayload;
  } catch (error) {
    console.error("Token verification failed:", error);
    return null;
  }
}

// 设置认证 cookie（用于 API Route）
export function setAuthCookie(
  response: NextResponse,
  token: string,
  request?: NextRequest
): void {
  const expiryDays = getExpiryDays();
  const maxAge = expiryDays * 24 * 60 * 60; // 转换为秒

  response.cookies.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    maxAge,
    path: "/",
  });
}

// 清除认证 cookie（用于 API Route）
export function clearAuthCookie(
  response: NextResponse,
  request?: NextRequest
): void {
  response.cookies.set(COOKIE_NAME, "", {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    maxAge: 0,
    path: "/",
  });
}

// 从 cookies 中获取 token（用于服务端组件/中间件）
export async function getTokenFromCookies(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(COOKIE_NAME)?.value;
}

// 从 request 中获取 token（用于中间件/API Route）
export function getTokenFromRequest(request: NextRequest): string | undefined {
  return request.cookies.get(COOKIE_NAME)?.value;
}

// 获取当前用户信息（用于 API Route）
export async function getCurrentUser(request: NextRequest): Promise<JWTPayload | null> {
  const token = getTokenFromRequest(request);

  if (!token) {
    return null;
  }

  return await verifyToken(token);
}

// 获取当前用户信息（用于服务端组件）
export async function getCurrentUserFromCookies(): Promise<JWTPayload | null> {
  const token = await getTokenFromCookies();

  if (!token) {
    return null;
  }

  return await verifyToken(token);
}

// API Route 统一鉴权守卫
export async function requireAuth(
  request: NextRequest
): Promise<{ user: JWTPayload } | { response: NextResponse }> {
  try {
    if (!isInitialized()) {
      return {
        response: NextResponse.json(
          { error: "系统尚未初始化" },
          { status: 403 }
        ),
      };
    }
  } catch (error) {
    console.error("Auth initialization check failed:", error);
    return {
      response: NextResponse.json(
        { error: "系统配置读取失败" },
        { status: 500 }
      ),
    };
  }

  const user = await getCurrentUser(request);
  if (!user) {
    return {
      response: NextResponse.json(
        { error: "未登录或登录已过期" },
        { status: 401 }
      ),
    };
  }

  return { user };
}
