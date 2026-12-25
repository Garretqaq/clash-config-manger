import { randomBytes, scryptSync } from "crypto";
import { getAdminConfig, isInitialized } from "./config";
import { prisma } from "./db";
import {
  FULL_ADMIN_PERMISSIONS,
  type ModulePermissions,
  type UserRole,
  getEffectivePermissions,
  parsePermissions,
  serializePermissions,
} from "./permissions";
import { normalizeUsernameKey } from "./user-validation";

const SCRYPT_PREFIX = "scrypt$";
const SCRYPT_KEYLEN = 64;

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: UserRole;
  enabled: boolean;
  remark: string;
  permissions: ModulePermissions;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  loginTime?: number;
}

export interface DbUserRecord {
  id: string;
  username: string;
  passwordHash: string;
  role: string;
  enabled: boolean;
  remark: string;
  permissions: string;
  tokenVersion: number;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function normalizeRole(role: string): UserRole {
  return role === "admin" ? "admin" : "user";
}

export function serializeUser(
  dbUser: Omit<DbUserRecord, "passwordHash" | "tokenVersion">,
  loginTime?: number
): AuthenticatedUser {
  const role = normalizeRole(dbUser.role);
  const parsedPermissions = parsePermissions(dbUser.permissions);
  return {
    id: dbUser.id,
    username: dbUser.username,
    role,
    enabled: dbUser.enabled,
    remark: dbUser.remark,
    permissions: getEffectivePermissions(role, parsedPermissions),
    lastLoginAt: dbUser.lastLoginAt ? dbUser.lastLoginAt.toISOString() : null,
    createdAt: dbUser.createdAt.toISOString(),
    updatedAt: dbUser.updatedAt.toISOString(),
    ...(loginTime !== undefined ? { loginTime } : {}),
  };
}

function hashIfPlaintext(password: string): string {
  if (password.startsWith(SCRYPT_PREFIX)) {
    return password;
  }
  const saltHex = randomBytes(16).toString("hex");
  const hashHex = scryptSync(password, saltHex, SCRYPT_KEYLEN).toString("hex");
  return `${SCRYPT_PREFIX}${saltHex}$${hashHex}`;
}

let bootstrapDoneForUrl: string | null = null;
let bootstrapPromise: Promise<void> | null = null;

export function resetUserBootstrapCache(): void {
  bootstrapDoneForUrl = null;
  bootstrapPromise = null;
}

/**
 * 确保数据库中存在唯一的初始管理员记录。
 * 存量部署升级后若 User 表尚未包含 admin，自动从 data/config.json 无缝导入，避免升级锁死。
 */
export async function ensureInitialAdminUser(): Promise<void> {
  if (!isInitialized()) {
    return;
  }

  const currentUrl = process.env.DATABASE_URL ?? "__default__";
  if (bootstrapDoneForUrl === currentUrl) {
    return;
  }

  if (bootstrapPromise) {
    await bootstrapPromise;
    return;
  }

  const run = (async () => {
    const existingAdmin = await prisma.user.findFirst({
      where: { role: "admin" },
      select: { id: true },
    });

    if (existingAdmin) {
      bootstrapDoneForUrl = currentUrl;
      return;
    }

    const adminConfig = getAdminConfig();
    const username = adminConfig.username?.trim();
    const password = adminConfig.password;

    if (!username || !password) {
      return;
    }

    const existingSameName = await findUserByUsernameInsensitive(username);
    if (existingSameName) {
      await prisma.user.update({
        where: { id: existingSameName.id },
        data: {
          role: "admin",
          enabled: true,
          permissions: serializePermissions(FULL_ADMIN_PERMISSIONS),
        },
      });
      bootstrapDoneForUrl = currentUrl;
      return;
    }

    try {
      await prisma.user.create({
        data: {
          username,
          passwordHash: hashIfPlaintext(password),
          role: "admin",
          enabled: true,
          remark: "初始管理员",
          permissions: serializePermissions(FULL_ADMIN_PERMISSIONS),
          tokenVersion: 0,
        },
      });
      bootstrapDoneForUrl = currentUrl;
    } catch (error: unknown) {
      const code = (error as { code?: string })?.code;
      if (code === "P2002") {
        // 多进程并发首次启动时，另一个进程已完成写入
        bootstrapDoneForUrl = currentUrl;
        return;
      }
      throw error;
    }
  })();

  bootstrapPromise = run;
  try {
    await run;
  } finally {
    if (bootstrapPromise === run) {
      bootstrapPromise = null;
    }
  }
}

/**
 * 大小写不敏感查找用户（兼容 SQLite 与 MySQL 不同默认排序规则）
 */
export async function findUserByUsernameInsensitive(
  username: string
): Promise<DbUserRecord | null> {
  const trimmed = username.trim();
  if (!trimmed) return null;

  const exact = await prisma.user.findUnique({ where: { username: trimmed } });
  if (exact) return exact;

  const targetKey = normalizeUsernameKey(trimmed);
  const allUsers = await prisma.user.findMany({
    select: {
      id: true,
      username: true,
      passwordHash: true,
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

  return allUsers.find((u) => normalizeUsernameKey(u.username) === targetKey) ?? null;
}

export async function listAllUsers(): Promise<AuthenticatedUser[]> {
  await ensureInitialAdminUser();
  const rows = await prisma.user.findMany({
    orderBy: [{ createdAt: "asc" }],
    select: {
      id: true,
      username: true,
      role: true,
      enabled: true,
      remark: true,
      permissions: true,
      lastLoginAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // 保证初始管理员始终排在第一位
  rows.sort((a, b) => {
    if (a.role === "admin" && b.role !== "admin") return -1;
    if (a.role !== "admin" && b.role === "admin") return 1;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  return rows.map((row) => serializeUser(row));
}
