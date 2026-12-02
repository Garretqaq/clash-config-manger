import * as nodeModule from "module";
import * as path from "path";
import { PrismaClient as StaticPrismaClient } from "@prisma/client";
import type { PrismaClient as PrismaClientType } from "@prisma/client";
import { getDatabaseUrl, isInitialized } from "./config";

declare const __non_webpack_require__: NodeRequire | undefined;

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClientType | undefined;
  prismaClientClass: (new () => PrismaClientType) | undefined;
};

function getNativeRequire(): NodeRequire | null {
  try {
    // 通过 Reflect 读取 createRequire，避免 Webpack 静态解析动态路径参数并误替换为 void 0
    const createRequireFn = Reflect.get(nodeModule, "createRequire") as
      | ((filename: string) => NodeRequire)
      | undefined;
    if (typeof createRequireFn === "function") {
      return createRequireFn(path.join(process.cwd(), "package.json"));
    }
  } catch {
    // 忽略不支持 createRequire 的运行环境
  }

  if (typeof __non_webpack_require__ === "function") {
    return __non_webpack_require__;
  }

  return null;
}

function clearPrismaRequireCache(req: NodeRequire): void {
  try {
    const dotPrismaMarker = `${path.sep}.prisma${path.sep}`;
    const prismaClientMarker = `${path.sep}@prisma${path.sep}client${path.sep}`;
    for (const cacheKey of Object.keys(req.cache)) {
      if (cacheKey.includes(dotPrismaMarker) || cacheKey.includes(prismaClientMarker)) {
        delete req.cache[cacheKey];
      }
    }
  } catch {
    // 忽略缓存清理错误
  }
}

function getPrismaClientClass(): new () => PrismaClientType {
  if (globalForPrisma.prismaClientClass) {
    return globalForPrisma.prismaClientClass;
  }

  try {
    const req = getNativeRequire();
    if (req) {
      const loaded = req("@prisma/client") as {
        PrismaClient?: new () => PrismaClientType;
      };
      if (loaded?.PrismaClient) {
        globalForPrisma.prismaClientClass = loaded.PrismaClient;
        return loaded.PrismaClient;
      }
    }
  } catch {
    // 某些运行环境下回退到静态导入的 PrismaClient
  }

  globalForPrisma.prismaClientClass = StaticPrismaClient;
  return StaticPrismaClient;
}

function getPrismaInstance(): PrismaClientType {
  if (!globalForPrisma.prisma) {
    if (isInitialized()) {
      process.env.DATABASE_URL = getDatabaseUrl();
    }
    const ClientClass = getPrismaClientClass();
    globalForPrisma.prisma = new ClientClass();
  }
  return globalForPrisma.prisma;
}

/**
 * 重置 PrismaClient 单例并清理生成模块缓存，确保运行期切换数据库后无需重启即可生效
 */
export async function resetPrismaClient(): Promise<void> {
  const previous = globalForPrisma.prisma;
  globalForPrisma.prisma = undefined;
  globalForPrisma.prismaClientClass = undefined;

  try {
    const req = getNativeRequire();
    if (req) {
      clearPrismaRequireCache(req);
    }
  } catch {
    // 忽略缓存清理错误
  }

  if (previous) {
    try {
      await previous.$disconnect();
    } catch (error) {
      console.error("Failed to disconnect previous PrismaClient:", error);
    }
  }

  if (isInitialized()) {
    process.env.DATABASE_URL = getDatabaseUrl();
  }
}

export const prisma: PrismaClientType = new Proxy({} as PrismaClientType, {
  get(_target, prop) {
    const instance = getPrismaInstance();
    const value = Reflect.get(instance, prop, instance);
    if (typeof value === "function") {
      return value.bind(instance);
    }
    return value;
  },
  has(_target, prop) {
    return prop in getPrismaInstance();
  },
  ownKeys() {
    return Reflect.ownKeys(getPrismaInstance());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getPrismaInstance(), prop);
  },
});
