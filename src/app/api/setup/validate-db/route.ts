import { NextRequest, NextResponse } from "next/server";
import {
  validateSqliteConnection,
  validateMysqlConnection,
  validateMysqlHost,
  parseMysqlPort,
  isValidMysqlDatabaseName,
} from "@/lib/setup";
import { isInitialized } from "@/lib/config";
import { validateDbLimiter, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    if (isInitialized()) {
      return NextResponse.json(
        { error: "系统已初始化" },
        { status: 403 }
      );
    }

    const rateLimitResult = validateDbLimiter(getClientIp(request));
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { success: false, error: "请求过于频繁，请稍后再试" },
        {
          status: 429,
          headers: {
            "X-RateLimit-Remaining": String(rateLimitResult.remaining),
            "X-RateLimit-Reset": String(rateLimitResult.resetTime),
          },
        }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "请求体格式无效" },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: "请求参数格式无效" },
        { status: 400 }
      );
    }

    const { databaseType, host, port, username, password, database } =
      body as Record<string, unknown>;

    if (databaseType === "sqlite") {
      const result = await validateSqliteConnection();
      return NextResponse.json(result);
    }

    if (databaseType === "mysql") {
      const hostCheck = validateMysqlHost(host);
      if (!hostCheck.valid) {
        return NextResponse.json(
          { success: false, error: hostCheck.error, databaseExists: false },
          { status: 400 }
        );
      }

      const portCheck = parseMysqlPort(port);
      if (!portCheck.valid) {
        return NextResponse.json(
          { success: false, error: portCheck.error, databaseExists: false },
          { status: 400 }
        );
      }

      if (typeof username !== "string" || !username.trim()) {
        return NextResponse.json(
          { success: false, error: "请提供完整的数据库配置", databaseExists: false },
          { status: 400 }
        );
      }

      if (
        password !== undefined &&
        password !== null &&
        typeof password !== "string"
      ) {
        return NextResponse.json(
          { success: false, error: "数据库密码格式无效", databaseExists: false },
          { status: 400 }
        );
      }

      if (!isValidMysqlDatabaseName(database)) {
        return NextResponse.json(
          {
            success: false,
            error: "数据库名称只允许字母、数字、下划线和连字符，长度 1-64",
            databaseExists: false,
          },
          { status: 400 }
        );
      }

      const result = await validateMysqlConnection({
        host: hostCheck.host,
        port: portCheck.port,
        user: username.trim(),
        password: typeof password === "string" ? password : "",
        database,
      });

      return NextResponse.json(result);
    }

    return NextResponse.json(
      { success: false, error: "不支持的数据库类型" },
      { status: 400 }
    );
  } catch (error) {
    console.error("Error validating database:", error);
    return NextResponse.json(
      {
        success: false,
        error: "验证数据库连接时发生错误",
      },
      { status: 500 }
    );
  }
}
