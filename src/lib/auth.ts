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
import { prisma } from "./db";
import {
  type PermissionModule,
  type UserRole,
  getModuleLabel,
  hasPermission,
} from "./permissions";
import {
  type AuthenticatedUser,
  ensureInitialAdminUser,
  findUserByUsernameInsensitive,
  normalizeRole,
  serializeUser,
} from "./users";

export { isInitialized };
export type { AuthenticatedUser };

// JWT Payload 接口
export interface JWTPayload {
  sub?: string;
  username: string;
  role?: UserRole;
  tokenVersion?: number;
  loginTime: number;
  [key: string]: unknown; // 添加索引签名以兼容 jose 库
}

export type AuthRequirement =
  | { adminOnly: true }
  | { module: PermissionModule; level: "read" | "write" };

export type CredentialAuthResult =
  | { ok: true; user: AuthenticatedUser; tokenVersion: number }
  | { ok: false; reason: "invalid" | "disabled" };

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

/**
 * 校验明文密码与存储密码（兼容 scrypt$ 哈希与存量明文）
 */
export function verifyPassword(plainPassword: string, storedPassword: string): boolean {
  if (!storedPassword) return false;
  if (storedPassword.startsWith(SCRYPT_PREFIX)) {
    const parts = storedPassword.split("$");
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return false;
    }
    const derivedHex = scryptSync(plainPassword, parts[1], SCRYPT_KEYLEN).toString("hex");
    return timingSafeEqualText(derivedHex, parts[2].toLowerCase());
  }
  return timingSafeEqualText(plainPassword, storedPassword);
}

// 获取登录最大尝试次数
export function getLoginMaxAttempts(): number {
  return getSessionConfig().maxLoginAttempts;
}

// 验证管理员凭证（兼容旧调用方）
export function validateAdminCredentials(username: string, password: string): boolean {
  if (!isInitialized()) {
    return false;
  }

  const admin = getAdminConfig();
  if (!admin || !admin.username || !admin.password) {
    return false;
  }

  const usernameMatch = timingSafeEqualText(username, admin.username);
  const passwordMatch = verifyPassword(password, admin.password);
  return usernameMatch && passwordMatch;
}

// 校验数据库用户凭证（先验密再判禁用态，避免泄露账号存在与启用状态）
export async function authenticateCredentials(
  username: string,
  password: string
): Promise<CredentialAuthResult> {
  if (!isInitialized()) {
    return { ok: false, reason: "invalid" };
  }

  await ensureInitialAdminUser();

  const dbUser = await findUserByUsernameInsensitive(username);
  if (!dbUser) {
    return { ok: false, reason: "invalid" };
  }

  const passwordValid = verifyPassword(password, dbUser.passwordHash);
  if (!passwordValid) {
    return { ok: false, reason: "invalid" };
  }

  if (!dbUser.enabled) {
    return { ok: false, reason: "disabled" };
  }

  const now = new Date();
  const updateData: { lastLoginAt: Date; passwordHash?: string } = {
    lastLoginAt: now,
  };
  if (!dbUser.passwordHash.startsWith(SCRYPT_PREFIX)) {
    updateData.passwordHash = hashPassword(password);
  }

  const updated = await prisma.user.update({
    where: { id: dbUser.id },
    data: updateData,
    select: {
      id: true,
      username: true,
      role: true,
      enabled: true,
      remark: true,
      permissions: true,
      tokenVersion: true,
      lastLoginAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return {
    ok: true,
    user: serializeUser(updated, now.getTime()),
    tokenVersion: updated.tokenVersion,
  };
}

// 生成 JWT token
export async function generateToken(user: {
  id: string;
  username: string;
  role: UserRole;
  tokenVersion: number;
}): Promise<string> {
  const payload: JWTPayload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    tokenVersion: user.tokenVersion,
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

async function resolveAuthenticatedUser(payload: JWTPayload): Promise<AuthenticatedUser | null> {
  await ensureInitialAdminUser();

  const selectFields = {
    id: true,
    username: true,
    role: true,
    enabled: true,
    remark: true,
    permissions: true,
    tokenVersion: true,
    lastLoginAt: true,
    createdAt: true,
    updatedAt: true,
  } as const;

  if (typeof payload.sub === "string" && payload.sub.length > 0) {
    const dbUser = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: selectFields,
    });
    if (!dbUser || !dbUser.enabled) {
      return null;
    }
    const tokenVersion =
      typeof payload.tokenVersion === "number" ? payload.tokenVersion : 0;
    if (dbUser.tokenVersion !== tokenVersion) {
      return null;
    }
    return serializeUser(dbUser, payload.loginTime);
  }

  // 兼容升级前无 sub 的旧管理员 Cookie（仅在未改密且为启用管理员时放行）
  const legacyAdmin = await prisma.user.findUnique({
    where: { username: payload.username },
    select: selectFields,
  });
  if (
    !legacyAdmin ||
    normalizeRole(legacyAdmin.role) !== "admin" ||
    !legacyAdmin.enabled ||
    legacyAdmin.tokenVersion !== 0
  ) {
    return null;
  }

  return serializeUser(legacyAdmin, payload.loginTime);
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

// 获取当前用户信息（用于 API Route，实时校验 DB 状态、权限与 tokenVersion）
export async function getCurrentUser(
  request: NextRequest
): Promise<AuthenticatedUser | null> {
  const token = getTokenFromRequest(request);
  if (!token) {
    return null;
  }

  const payload = await verifyToken(token);
  if (!payload) {
    return null;
  }

  try {
    return await resolveAuthenticatedUser(payload);
  } catch (error) {
    console.error("Failed to resolve authenticated user:", error);
    return null;
  }
}

// 获取当前用户信息（用于服务端组件）
export async function getCurrentUserFromCookies(): Promise<AuthenticatedUser | null> {
  const token = await getTokenFromCookies();
  if (!token) {
    return null;
  }

  const payload = await verifyToken(token);
  if (!payload) {
    return null;
  }

  try {
    return await resolveAuthenticatedUser(payload);
  } catch (error) {
    console.error("Failed to resolve authenticated user from cookies:", error);
    return null;
  }
}

// API Route 统一鉴权守卫（支持管理员校验与模块级读/写校验）
export async function requireAuth(
  request: NextRequest,
  requirement?: AuthRequirement
): Promise<{ user: AuthenticatedUser } | { response: NextResponse }> {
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

  if (requirement) {
    if ("adminOnly" in requirement && requirement.adminOnly) {
      if (user.role !== "admin") {
        return {
          response: NextResponse.json(
            { error: "仅管理员可执行此操作" },
            { status: 403 }
          ),
        };
      }
    } else if ("module" in requirement) {
      if (!hasPermission(user, requirement.module, requirement.level)) {
        const label = getModuleLabel(requirement.module);
        const actionText = requirement.level === "write" ? "管理" : "查看";
        return {
          response: NextResponse.json(
            { error: `没有「${label}」的${actionText}权限` },
            { status: 403 }
          ),
        };
      }
    }
  }

  return { user };
}
