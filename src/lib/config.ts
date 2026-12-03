import * as fs from "fs";
import * as path from "path";
import { randomBytes } from "crypto";

// 数据目录路径
const DATA_DIR = path.join(process.cwd(), "data");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");

// 数据库类型
export type DatabaseType = "sqlite" | "mysql";

export type SubscriptionProxyType = "http" | "socks5";

/** 订阅拉取代理（保存于 data/config.json，未启用时拉取直连） */
export interface SubscriptionProxyConfig {
  enabled: boolean;
  type: SubscriptionProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

// 配置接口
export interface AppConfig {
  initialized: boolean;
  databaseType: DatabaseType;
  database: {
    // SQLite 配置
    filename?: string;
    // MySQL 配置
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    database?: string;
  };
  admin: {
    username: string;
    password: string;
  };
  jwt: {
    secret: string;
  };
  session: {
    maxLoginAttempts: number;
    expiryDays: number;
  };
  subscriptionProxy?: SubscriptionProxyConfig;
}

// 默认配置（仅用于尚未创建配置文件时的未初始化默认值，不包含任何默认密码或硬编码密钥）
const DEFAULT_CONFIG: AppConfig = {
  initialized: false,
  databaseType: "sqlite",
  database: {
    filename: "clash.db",
  },
  admin: {
    username: "",
    password: "",
  },
  jwt: {
    secret: "",
  },
  session: {
    maxLoginAttempts: 3,
    expiryDays: 7,
  },
};

function createDefaultConfigCopy(): AppConfig {
  return {
    initialized: DEFAULT_CONFIG.initialized,
    databaseType: DEFAULT_CONFIG.databaseType,
    database: { ...DEFAULT_CONFIG.database },
    admin: { ...DEFAULT_CONFIG.admin },
    jwt: { ...DEFAULT_CONFIG.jwt },
    session: { ...DEFAULT_CONFIG.session },
  };
}

/**
 * 确保数据目录存在
 */
export function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

/**
 * 获取数据目录路径
 */
export function getDataDir(): string {
  return DATA_DIR;
}

/**
 * 获取当前生效的订阅拉取代理（未启用、未配置或配置文件不可读时返回 null）
 */
export function getSubscriptionProxy(): SubscriptionProxyConfig | null {
  let config: AppConfig;
  try {
    config = getConfig();
  } catch {
    return null;
  }

  const proxy = config.subscriptionProxy;
  if (!proxy?.enabled) return null;
  if (!proxy.host?.trim() || !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) {
    return null;
  }
  if (proxy.type !== "http" && proxy.type !== "socks5") return null;

  return proxy;
}

/**
 * 保存订阅拉取代理配置
 */
export function saveSubscriptionProxy(proxy: SubscriptionProxyConfig): void {
  const config = getConfig();
  config.subscriptionProxy = proxy;
  saveConfig(config);
}

/**
 * 生成随机 JWT 密钥
 */
export function generateJwtSecret(): string {
  return randomBytes(32).toString("hex");
}

/**
 * 检查配置文件是否存在
 */
export function hasConfigFile(): boolean {
  return fs.existsSync(CONFIG_PATH);
}

/**
 * 读取配置（不存在时返回未初始化默认值；存在但解析失败时抛出异常，不静默降级）
 */
export function getConfig(): AppConfig {
  let content: string;
  try {
    content = fs.readFileSync(CONFIG_PATH, "utf-8");
  } catch (error: unknown) {
    const fsError = error as { code?: string };
    if (fsError.code === "ENOENT") {
      return createDefaultConfigCopy();
    }
    throw error;
  }

  const parsed: unknown = JSON.parse(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("配置文件格式无效：根节点必须为 JSON 对象");
  }

  return parsed as AppConfig;
}

/**
 * 原子写入配置（同目录临时文件 + 0o600 权限 + renameSync）
 */
export function saveConfig(config: AppConfig): void {
  ensureDataDir();
  const tempPath = path.join(
    DATA_DIR,
    `.config.json.tmp.${process.pid}.${randomBytes(6).toString("hex")}`
  );
  const serialized = JSON.stringify(config, null, 2);

  try {
    fs.writeFileSync(tempPath, serialized, { encoding: "utf-8", mode: 0o600 });
    fs.chmodSync(tempPath, 0o600);
    fs.renameSync(tempPath, CONFIG_PATH);
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // 忽略清理临时文件失败
    }
    throw error;
  }
}

/**
 * 检查系统是否已初始化
 */
export function isInitialized(): boolean {
  const config = getConfig();
  return config.initialized === true;
}

/**
 * 获取数据库类型
 */
export function getDatabaseType(): DatabaseType {
  const config = getConfig();
  return config.databaseType || "sqlite";
}

/**
 * 根据数据库类型与连接配置构建数据库连接 URL
 */
export function buildDatabaseUrl(
  databaseType: DatabaseType,
  database: AppConfig["database"] = {}
): string {
  if (databaseType === "sqlite") {
    const filename = database.filename || "clash.db";
    const dbPath = path.join(DATA_DIR, filename);
    return `file:${dbPath}`;
  }

  const host = database.host || "localhost";
  const formattedHost =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const port = database.port || 3306;
  const encodedUser = encodeURIComponent(database.username || "");
  const encodedPassword = encodeURIComponent(database.password || "");
  const encodedDatabase = encodeURIComponent(database.database || "");

  return `mysql://${encodedUser}:${encodedPassword}@${formattedHost}:${port}/${encodedDatabase}`;
}

/**
 * 获取数据库连接 URL
 */
export function getDatabaseUrl(): string {
  const config = getConfig();
  return buildDatabaseUrl(config.databaseType || "sqlite", config.database || {});
}

/**
 * 获取管理员配置
 */
export function getAdminConfig(): { username: string; password: string } {
  const config = getConfig();
  return config.admin ?? { username: "", password: "" };
}

/**
 * 获取 JWT 密钥（缺失时抛出明确错误）
 */
export function getJwtSecret(): string {
  const config = getConfig();
  const secret = config.jwt?.secret;
  if (!secret || typeof secret !== "string" || !secret.trim()) {
    throw new Error("JWT secret 未配置，请先完成系统初始化");
  }
  return secret;
}

/**
 * 获取会话配置
 */
export function getSessionConfig(): { maxLoginAttempts: number; expiryDays: number } {
  const config = getConfig();
  return {
    maxLoginAttempts: config.session?.maxLoginAttempts ?? 3,
    expiryDays: config.session?.expiryDays ?? 7,
  };
}
