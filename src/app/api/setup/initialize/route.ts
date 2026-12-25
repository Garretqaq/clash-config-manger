import { NextRequest, NextResponse } from "next/server";
import {
  prepareSqliteInitialization,
  prepareMysqlInitialization,
  runPrismaSchemaSync,
  finalizeSetupConfig,
  validateMysqlHost,
  parseMysqlPort,
  isValidMysqlDatabaseName,
} from "@/lib/setup";
import { isInitialized, type DatabaseType } from "@/lib/config";
import { generateToken, hashPassword, setAuthCookie } from "@/lib/auth";
import { prisma, resetPrismaClient } from "@/lib/db";
import { resetUserBootstrapCache } from "@/lib/users";
import {
  DEFAULT_ALL_SCOPES,
  FULL_ADMIN_PERMISSIONS,
  serializePermissions,
  serializeScopes,
} from "@/lib/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 内存互斥锁，防止初始化并发重入
let isInitializing = false;

export async function POST(request: NextRequest) {
  if (isInitializing) {
    return NextResponse.json(
      { success: false, error: "系统正在初始化中，请勿重复提交" },
      { status: 409 }
    );
  }

  isInitializing = true;

  try {
    if (isInitialized()) {
      return NextResponse.json(
        { error: "系统已初始化" },
        { status: 403 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "请求体格式无效" },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "请求参数格式无效" },
        { status: 400 }
      );
    }

    const { databaseType, database, admin } = body as Record<string, unknown>;

    if (!admin || typeof admin !== "object" || Array.isArray(admin)) {
      return NextResponse.json(
        { error: "请提供管理员配置" },
        { status: 400 }
      );
    }

    const adminRecord = admin as Record<string, unknown>;
    const rawUsername = adminRecord.username;
    const rawPassword = adminRecord.password;

    if (typeof rawUsername !== "string" || rawUsername.trim().length < 3) {
      return NextResponse.json(
        { error: "管理员用户名至少 3 个字符" },
        { status: 400 }
      );
    }

    const normalizedUsername = rawUsername.trim();
    if (normalizedUsername.length > 64) {
      return NextResponse.json(
        { error: "管理员用户名长度不能超过 64 个字符" },
        { status: 400 }
      );
    }

    if (typeof rawPassword !== "string" || rawPassword.length < 6) {
      return NextResponse.json(
        { error: "管理员密码至少 6 个字符" },
        { status: 400 }
      );
    }

    if (rawPassword.length > 128) {
      return NextResponse.json(
        { error: "管理员密码长度不能超过 128 个字符" },
        { status: 400 }
      );
    }

    if (databaseType !== "sqlite" && databaseType !== "mysql") {
      return NextResponse.json(
        { error: "不支持的数据库类型" },
        { status: 400 }
      );
    }

    const typedDbType: DatabaseType = databaseType;
    let prepResult: {
      success: boolean;
      databaseUrl?: string;
      error?: string;
      step?: string;
    };
    let storedDbConfig: {
      filename?: string;
      host?: string;
      port?: number;
      username?: string;
      password?: string;
      database?: string;
    };

    if (typedDbType === "sqlite") {
      prepResult = await prepareSqliteInitialization();
      storedDbConfig = { filename: "clash.db" };
    } else {
      if (!database || typeof database !== "object" || Array.isArray(database)) {
        return NextResponse.json(
          { error: "请提供完整的数据库配置" },
          { status: 400 }
        );
      }

      const dbRecord = database as Record<string, unknown>;
      const hostCheck = validateMysqlHost(dbRecord.host);
      if (!hostCheck.valid) {
        return NextResponse.json({ error: hostCheck.error }, { status: 400 });
      }

      const portCheck = parseMysqlPort(dbRecord.port);
      if (!portCheck.valid) {
        return NextResponse.json({ error: portCheck.error }, { status: 400 });
      }

      if (typeof dbRecord.username !== "string" || !dbRecord.username.trim()) {
        return NextResponse.json(
          { error: "请提供有效的数据库用户名" },
          { status: 400 }
        );
      }

      if (
        dbRecord.password !== undefined &&
        dbRecord.password !== null &&
        typeof dbRecord.password !== "string"
      ) {
        return NextResponse.json(
          { error: "数据库密码格式无效" },
          { status: 400 }
        );
      }

      if (!isValidMysqlDatabaseName(dbRecord.database)) {
        return NextResponse.json(
          { error: "数据库名称只允许字母、数字、下划线和连字符，长度 1-64" },
          { status: 400 }
        );
      }

      const mysqlConfig = {
        host: hostCheck.host,
        port: portCheck.port,
        username: dbRecord.username.trim(),
        password: typeof dbRecord.password === "string" ? dbRecord.password : "",
        database: dbRecord.database,
      };

      prepResult = await prepareMysqlInitialization(mysqlConfig);
      storedDbConfig = mysqlConfig;
    }

    if (!prepResult.success || !prepResult.databaseUrl) {
      return NextResponse.json(
        {
          success: false,
          error: prepResult.error || "数据库环境准备失败",
          step: prepResult.step || "database",
        },
        { status: 500 }
      );
    }

    // 执行 Prisma 客户端生成与表结构推送（成功后才写入 initialized: true）
    try {
      await runPrismaSchemaSync(prepResult.databaseUrl);
    } catch (prismaError) {
      console.error("Prisma command error during initialization:", prismaError);
      return NextResponse.json(
        {
          success: false,
          error: "数据库表结构创建失败，请检查数据库配置和连接权限",
          step: "prisma",
        },
        { status: 500 }
      );
    }

    // 预先计算一次密码哈希，保证配置文件与 User 表写入一致
    const passwordHash = hashPassword(rawPassword);

    // 全部数据库步骤成功后持久化配置（密码使用 scrypt 哈希）
    try {
      finalizeSetupConfig({
        databaseType: typedDbType,
        database: storedDbConfig,
        admin: {
          username: normalizedUsername,
          password: passwordHash,
        },
      });
    } catch (configError) {
      console.error("Failed to save config after Prisma sync:", configError);
      return NextResponse.json(
        {
          success: false,
          error: "写入系统配置文件失败",
          step: "config",
        },
        { status: 500 }
      );
    }

    // 更新运行期 DATABASE_URL 并重置 PrismaClient，使新库连接无需重启即可生效
    process.env.DATABASE_URL = prepResult.databaseUrl;
    await resetPrismaClient();
    resetUserBootstrapCache();

    // 在 User 表中写入首次注册的唯一管理员记录
    const now = new Date();
    const adminUser = await prisma.user.upsert({
      where: { username: normalizedUsername },
      update: {
        passwordHash,
        role: "admin",
        enabled: true,
        permissions: serializePermissions(FULL_ADMIN_PERMISSIONS),
        scopes: serializeScopes(DEFAULT_ALL_SCOPES),
        maskSubscriptionUrl: false,
        lastLoginAt: now,
      },
      create: {
        username: normalizedUsername,
        passwordHash,
        role: "admin",
        enabled: true,
        remark: "初始管理员",
        permissions: serializePermissions(FULL_ADMIN_PERMISSIONS),
        scopes: serializeScopes(DEFAULT_ALL_SCOPES),
        maskSubscriptionUrl: false,
        tokenVersion: 0,
        lastLoginAt: now,
      },
      select: {
        id: true,
        username: true,
        role: true,
        tokenVersion: true,
      },
    });

    // 初始化成功，自动登录管理员账号
    const token = await generateToken({
      id: adminUser.id,
      username: adminUser.username,
      role: "admin",
      tokenVersion: adminUser.tokenVersion,
    });
    const response = NextResponse.json({
      success: true,
      message: "初始化完成",
      databaseType: typedDbType,
    });

    setAuthCookie(response, token, request);
    return response;
  } catch (error) {
    console.error("Error during initialization:", error);
    return NextResponse.json(
      {
        success: false,
        error: "初始化过程中发生错误",
        step: "unknown",
      },
      { status: 500 }
    );
  } finally {
    isInitializing = false;
  }
}
