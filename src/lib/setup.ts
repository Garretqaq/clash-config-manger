import mysql, { Connection, RowDataPacket } from "mysql2/promise";
import { execFile } from "child_process";
import { randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { promisify } from "util";
import { hashPassword } from "./auth";
import {
  AppConfig,
  DatabaseType,
  buildDatabaseUrl,
  ensureDataDir,
  generateJwtSecret,
  getDataDir,
  hasConfigFile,
  isInitialized,
  saveConfig,
} from "./config";

const execFileAsync = promisify(execFile);

export interface DatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export interface ValidationResult {
  success: boolean;
  error?: string;
  version?: string;
  databaseExists?: boolean;
}

const MYSQL_DB_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MYSQL_HOST_FORBIDDEN_REGEX = /[\s\x00-\x1f\x7f@/?#\\]/;

// 重新导出配置相关函数
export { isInitialized as checkInitialized, hasConfigFile };

/**
 * 校验 MySQL 数据库名称（仅允许字母、数字、下划线和连字符，长度 1-64）
 */
export function isValidMysqlDatabaseName(name: unknown): name is string {
  return typeof name === "string" && MYSQL_DB_NAME_REGEX.test(name);
}

/**
 * 校验 MySQL 主机地址（禁止空白、控制字符及 URL 保留分隔符）
 */
export function validateMysqlHost(
  host: unknown
): { valid: true; host: string } | { valid: false; error: string } {
  if (typeof host !== "string") {
    return { valid: false, error: "数据库主机地址格式无效" };
  }
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253 || MYSQL_HOST_FORBIDDEN_REGEX.test(trimmed)) {
    return { valid: false, error: "数据库主机地址包含非法字符或格式无效" };
  }
  return { valid: true, host: trimmed };
}

/**
 * 校验并解析 MySQL 端口（范围 1..65535）
 */
export function parseMysqlPort(
  port: unknown
): { valid: true; port: number } | { valid: false; error: string } {
  if (port === undefined || port === null) {
    return { valid: true, port: 3306 };
  }

  if (typeof port === "number") {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { valid: false, error: "数据库端口必须在 1 到 65535 之间" };
    }
    return { valid: true, port };
  }

  if (typeof port === "string") {
    const trimmed = port.trim();
    if (!/^\d{1,5}$/.test(trimmed)) {
      return { valid: false, error: "数据库端口必须是 1 到 65535 之间的整数" };
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return { valid: false, error: "数据库端口必须在 1 到 65535 之间" };
    }
    return { valid: true, port: parsed };
  }

  return { valid: false, error: "数据库端口格式无效" };
}

/**
 * 检查 MySQL 数据库是否存在
 */
export async function checkDatabaseExists(
  connection: Connection,
  databaseName: string
): Promise<boolean> {
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [databaseName]
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * 创建 MySQL 数据库（白名单校验 + escapeId 转义）
 */
export async function createDatabase(
  connection: Connection,
  databaseName: string
): Promise<void> {
  if (!isValidMysqlDatabaseName(databaseName)) {
    throw new Error("数据库名称只允许字母、数字、下划线和连字符，长度 1-64");
  }
  const escapedDbName = connection.escapeId(databaseName);
  await connection.query(
    `CREATE DATABASE IF NOT EXISTS ${escapedDbName} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
}

/**
 * 验证 SQLite 连接（只检查目录是否可写，使用随机临时文件名避免并发写冲突）
 */
export async function validateSqliteConnection(): Promise<ValidationResult> {
  let testFile: string | null = null;
  try {
    ensureDataDir();
    const dataDir = getDataDir();
    testFile = path.join(dataDir, `.write-test-${randomBytes(6).toString("hex")}`);
    fs.writeFileSync(testFile, "test", "utf-8");

    return {
      success: true,
      version: "SQLite 3",
    };
  } catch (error: unknown) {
    const fsError = error as { message?: string };
    return {
      success: false,
      error: `无法写入数据目录: ${fsError.message || "未知错误"}`,
    };
  } finally {
    if (testFile) {
      try {
        if (fs.existsSync(testFile)) {
          fs.unlinkSync(testFile);
        }
      } catch {
        // 忽略清理临时文件失败
      }
    }
  }
}

function formatMysqlConnectionError(
  code: string | undefined,
  host: string,
  port: number
): string {
  switch (code) {
    case "ECONNREFUSED":
      return `无法连接到 MySQL 服务器 (${host}:${port})，请检查服务器是否运行`;
    case "ER_ACCESS_DENIED_ERROR":
      return "用户名或密码错误";
    case "ETIMEDOUT":
      return "连接超时，请检查网络和服务器地址";
    case "ENOTFOUND":
      return `无法解析数据库主机地址 (${host})`;
    default:
      return "数据库连接失败，请检查配置信息";
  }
}

/**
 * 验证 MySQL 数据库连接
 */
export async function validateMysqlConnection(
  dbConfig: DatabaseConfig
): Promise<ValidationResult> {
  const hostResult = validateMysqlHost(dbConfig.host);
  if (!hostResult.valid) {
    return { success: false, error: hostResult.error, databaseExists: false };
  }

  const portResult = parseMysqlPort(dbConfig.port);
  if (!portResult.valid) {
    return { success: false, error: portResult.error, databaseExists: false };
  }

  if (!isValidMysqlDatabaseName(dbConfig.database)) {
    return {
      success: false,
      error: "数据库名称只允许字母、数字、下划线和连字符，长度 1-64",
      databaseExists: false,
    };
  }

  let connection: Connection | null = null;
  let rootConnection: Connection | null = null;

  try {
    connection = await mysql.createConnection({
      host: hostResult.host,
      port: portResult.port,
      user: dbConfig.user,
      password: dbConfig.password,
      database: dbConfig.database,
      connectTimeout: 10000,
    });

    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT VERSION() as version"
    );
    const version = rows[0]?.version || "unknown";

    return {
      success: true,
      version,
      databaseExists: true,
    };
  } catch (error: unknown) {
    const mysqlError = error as { code?: string };

    if (mysqlError.code === "ER_BAD_DB_ERROR") {
      try {
        rootConnection = await mysql.createConnection({
          host: hostResult.host,
          port: portResult.port,
          user: dbConfig.user,
          password: dbConfig.password,
          connectTimeout: 10000,
        });

        const [rows] = await rootConnection.query<RowDataPacket[]>(
          "SELECT VERSION() as version"
        );
        const version = rows[0]?.version || "unknown";

        return {
          success: true,
          version,
          databaseExists: false,
        };
      } catch (serverError: unknown) {
        const serverMysqlError = serverError as { code?: string };
        return {
          success: false,
          error: formatMysqlConnectionError(
            serverMysqlError.code,
            hostResult.host,
            portResult.port
          ),
          databaseExists: false,
        };
      } finally {
        if (rootConnection) {
          try {
            await rootConnection.end();
          } catch {
            // 忽略关闭连接错误
          }
        }
      }
    }

    return {
      success: false,
      error: formatMysqlConnectionError(
        mysqlError.code,
        hostResult.host,
        portResult.port
      ),
      databaseExists: false,
    };
  } finally {
    if (connection) {
      try {
        await connection.end();
      } catch {
        // 忽略关闭连接错误
      }
    }
  }
}

/**
 * 复制对应数据库类型的 Prisma schema
 */
export function copyPrismaSchema(dbType: DatabaseType): void {
  const prismaDir = path.join(process.cwd(), "prisma");
  const sourceSchema = path.join(prismaDir, `schema.${dbType}.prisma`);
  const targetSchema = path.join(prismaDir, "schema.prisma");

  if (!fs.existsSync(sourceSchema)) {
    throw new Error(`找不到 Schema 文件: schema.${dbType}.prisma`);
  }
  fs.copyFileSync(sourceSchema, targetSchema);
}

/**
 * 准备 SQLite 环境（确保数据目录存在并复制 SQLite schema）
 */
export async function prepareSqliteInitialization(): Promise<{
  success: boolean;
  databaseUrl?: string;
  error?: string;
  step?: string;
}> {
  try {
    ensureDataDir();
  } catch (error: unknown) {
    console.error("Failed to create data directory:", error);
    return {
      success: false,
      error: "创建数据目录失败",
      step: "directory",
    };
  }

  try {
    copyPrismaSchema("sqlite");
  } catch (error: unknown) {
    console.error("Failed to copy sqlite schema:", error);
    return {
      success: false,
      error: "复制 Schema 文件失败",
      step: "schema",
    };
  }

  return {
    success: true,
    databaseUrl: buildDatabaseUrl("sqlite", { filename: "clash.db" }),
  };
}

/**
 * 准备 MySQL 环境（校验/创建数据库并复制 MySQL schema）
 */
export async function prepareMysqlInitialization(database: {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}): Promise<{
  success: boolean;
  databaseUrl?: string;
  error?: string;
  step?: string;
}> {
  if (!isValidMysqlDatabaseName(database.database)) {
    return {
      success: false,
      error: "数据库名称只允许字母、数字、下划线和连字符，长度 1-64",
      step: "database",
    };
  }

  let connection: Connection | null = null;
  try {
    connection = await mysql.createConnection({
      host: database.host,
      port: database.port,
      user: database.username,
      password: database.password,
      connectTimeout: 10000,
    });

    const dbExists = await checkDatabaseExists(connection, database.database);
    if (!dbExists) {
      await createDatabase(connection, database.database);
    }
  } catch (error: unknown) {
    console.error("MySQL initialization database error:", error);
    return {
      success: false,
      error: "数据库创建或连接失败，请检查数据库配置和权限",
      step: "database",
    };
  } finally {
    if (connection) {
      try {
        await connection.end();
      } catch {
        // 忽略关闭连接错误
      }
    }
  }

  try {
    copyPrismaSchema("mysql");
    ensureDataDir();
  } catch (error: unknown) {
    console.error("Failed to copy mysql schema:", error);
    return {
      success: false,
      error: "复制 Schema 文件失败",
      step: "schema",
    };
  }

  return {
    success: true,
    databaseUrl: buildDatabaseUrl("mysql", database),
  };
}

/**
 * 定点幂等清理已下线的废弃表，避免非空时阻塞 prisma db push（兼容 SQLite 与 MySQL）
 */
function dropRetiredTables(
  prismaBin: string,
  databaseUrl: string,
  execEnv: NodeJS.ProcessEnv
): Promise<void> {
  if (databaseUrl.startsWith("file:")) {
    const sqliteFile = databaseUrl.slice("file:".length).split("?")[0];
    if (!sqliteFile || !fs.existsSync(sqliteFile)) {
      return Promise.resolve();
    }
  }

  const schemaPath = path.join(process.cwd(), "prisma", "schema.prisma");
  return new Promise((resolve, reject) => {
    const child = execFile(
      prismaBin,
      ["db", "execute", "--stdin", "--schema", schemaPath],
      {
        cwd: process.cwd(),
        timeout: 60000,
        env: execEnv,
      },
      (error) => {
        if (error) reject(error);
        else resolve();
      }
    );
    child.stdin?.end("DROP TABLE IF EXISTS `ShareLinkAccess`;\n");
  });
}

/**
 * 执行 Prisma 客户端生成与表结构推送（使用 execFile，不传 --accept-data-loss）
 */
export async function runPrismaSchemaSync(databaseUrl: string): Promise<void> {
  const prismaBin = path.join(process.cwd(), "node_modules", ".bin", "prisma");
  const execEnv = { ...process.env, DATABASE_URL: databaseUrl };

  await execFileAsync(prismaBin, ["generate"], {
    cwd: process.cwd(),
    timeout: 60000,
    env: execEnv,
  });

  await dropRetiredTables(prismaBin, databaseUrl, execEnv);

  await execFileAsync(prismaBin, ["db", "push"], {
    cwd: process.cwd(),
    timeout: 120000,
    env: execEnv,
  });
}

/**
 * 写入初始化配置文件（仅在 Prisma generate + db push 全部成功后调用，密码使用 scrypt 哈希）
 */
export function finalizeSetupConfig(params: {
  databaseType: DatabaseType;
  database: AppConfig["database"];
  admin: { username: string; password: string };
}): void {
  const storedPassword = params.admin.password.startsWith("scrypt$")
    ? params.admin.password
    : hashPassword(params.admin.password);

  const appConfig: AppConfig = {
    initialized: true,
    databaseType: params.databaseType,
    database: params.database,
    admin: {
      username: params.admin.username,
      password: storedPassword,
    },
    jwt: {
      secret: generateJwtSecret(),
    },
    session: {
      maxLoginAttempts: 3,
      expiryDays: 7,
    },
  };

  saveConfig(appConfig);
}

/**
 * 执行 SQLite 完整初始化流程（含 Prisma 同步与持久化配置）
 */
export async function executeSqliteInitialization(config: {
  admin: {
    username: string;
    password: string;
  };
}): Promise<{ success: boolean; error?: string; step?: string }> {
  const prep = await prepareSqliteInitialization();
  if (!prep.success || !prep.databaseUrl) {
    return { success: false, error: prep.error, step: prep.step };
  }

  try {
    await runPrismaSchemaSync(prep.databaseUrl);
  } catch (error) {
    console.error("Prisma sync failed during SQLite initialization:", error);
    return {
      success: false,
      error: "数据库表结构创建失败，请检查系统日志",
      step: "prisma",
    };
  }

  try {
    finalizeSetupConfig({
      databaseType: "sqlite",
      database: { filename: "clash.db" },
      admin: config.admin,
    });
    process.env.DATABASE_URL = prep.databaseUrl;
  } catch (error) {
    console.error("Failed to save SQLite config:", error);
    return {
      success: false,
      error: "写入配置文件失败",
      step: "config",
    };
  }

  return { success: true };
}

/**
 * 执行 MySQL 完整初始化流程（含 Prisma 同步与持久化配置）
 */
export async function executeMysqlInitialization(config: {
  database: {
    host: string;
    port: number;
    username: string;
    password: string;
    database: string;
  };
  admin: {
    username: string;
    password: string;
  };
}): Promise<{ success: boolean; error?: string; step?: string }> {
  const prep = await prepareMysqlInitialization(config.database);
  if (!prep.success || !prep.databaseUrl) {
    return { success: false, error: prep.error, step: prep.step };
  }

  try {
    await runPrismaSchemaSync(prep.databaseUrl);
  } catch (error) {
    console.error("Prisma sync failed during MySQL initialization:", error);
    return {
      success: false,
      error: "数据库表结构创建失败，请检查数据库连接与权限",
      step: "prisma",
    };
  }

  try {
    finalizeSetupConfig({
      databaseType: "mysql",
      database: config.database,
      admin: config.admin,
    });
    process.env.DATABASE_URL = prep.databaseUrl;
  } catch (error) {
    console.error("Failed to save MySQL config:", error);
    return {
      success: false,
      error: "写入配置文件失败",
      step: "config",
    };
  }

  return { success: true };
}
