import { createRequire } from "module";
import * as path from "path";
import { PrismaClient as StaticPrismaClient } from "@prisma/client";
import type { PrismaClient as PrismaClientType } from "@prisma/client";
import { getDatabaseUrl, isInitialized } from "./config";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClientType | undefined;
  prismaClientClass: (new () => PrismaClientType) | undefined;
};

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
    const req = createRequire(path.join(process.cwd(), "package.json"));
    const loaded = req("@prisma/client") as {
      PrismaClient?: new () => PrismaClientType;
    };
    if (loaded?.PrismaClient) {
      globalForPrisma.prismaClientClass = loaded.PrismaClient;
      return loaded.PrismaClient;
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
    const req = createRequire(path.join(process.cwd(), "package.json"));
    clearPrismaRequireCache(req);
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
