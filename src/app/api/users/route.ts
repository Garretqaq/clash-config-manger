import { NextRequest, NextResponse } from "next/server";
import { hashPassword, requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  normalizePermissionsInput,
  normalizeScopesInput,
  serializePermissions,
  serializeScopes,
} from "@/lib/permissions";
import {
  ensureInitialAdminUser,
  findUserByUsernameInsensitive,
  listAllUsers,
  serializeUser,
} from "@/lib/users";
import {
  validatePassword,
  validateRemark,
  validateUsername,
} from "@/lib/user-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { adminOnly: true });
  if ("response" in auth) return auth.response;

  try {
    const users = await listAllUsers();
    return NextResponse.json(
      { users },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Failed to list users:", error);
    return NextResponse.json({ error: "获取账号列表失败" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { adminOnly: true });
  if ("response" in auth) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体格式无效" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数格式无效" }, { status: 400 });
  }

  const record = body as Record<string, unknown>;

  const usernameResult = validateUsername(record.username);
  if (!usernameResult.valid) {
    return NextResponse.json({ error: usernameResult.error }, { status: 400 });
  }

  const passwordResult = validatePassword(record.password, "初始密码");
  if (!passwordResult.valid) {
    return NextResponse.json({ error: passwordResult.error }, { status: 400 });
  }

  const remarkResult = validateRemark(record.remark);
  if (!remarkResult.valid) {
    return NextResponse.json({ error: remarkResult.error }, { status: 400 });
  }

  if (record.enabled !== undefined && typeof record.enabled !== "boolean") {
    return NextResponse.json({ error: "启用状态参数无效" }, { status: 400 });
  }

  if (
    record.permissions !== undefined &&
    (!record.permissions ||
      typeof record.permissions !== "object" ||
      Array.isArray(record.permissions))
  ) {
    return NextResponse.json({ error: "权限配置格式无效" }, { status: 400 });
  }

  if (
    record.scopes !== undefined &&
    (!record.scopes ||
      typeof record.scopes !== "object" ||
      Array.isArray(record.scopes))
  ) {
    return NextResponse.json({ error: "数据范围配置格式无效" }, { status: 400 });
  }

  if (
    record.maskSubscriptionUrl !== undefined &&
    typeof record.maskSubscriptionUrl !== "boolean"
  ) {
    return NextResponse.json({ error: "脱敏机场链接参数无效" }, { status: 400 });
  }

  const enabled = record.enabled ?? true;
  const maskSubscriptionUrl = record.maskSubscriptionUrl ?? true;
  const permissions = normalizePermissionsInput(record.permissions);
  // 新建子账号默认采用「仅自己」范围，避免误暴露他人配置/分享
  const scopes = normalizeScopesInput(record.scopes, "own");

  try {
    await ensureInitialAdminUser();

    const duplicate = await findUserByUsernameInsensitive(usernameResult.value);
    if (duplicate) {
      return NextResponse.json(
        { error: "用户名已存在，请换一个名称" },
        { status: 409 }
      );
    }

    const created = await prisma.user.create({
      data: {
        username: usernameResult.value,
        passwordHash: hashPassword(passwordResult.value),
        role: "user", // 仅首次注册账号为管理员，新增账号固定为子账号
        enabled,
        remark: remarkResult.value,
        permissions: serializePermissions(permissions),
        scopes: serializeScopes(scopes),
        maskSubscriptionUrl,
        tokenVersion: 0,
      },
      select: {
        id: true,
        username: true,
        role: true,
        enabled: true,
        remark: true,
        permissions: true,
        scopes: true,
        maskSubscriptionUrl: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json(
      { user: serializeUser(created) },
      { status: 201 }
    );
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === "P2002") {
      return NextResponse.json(
        { error: "用户名已存在，请换一个名称" },
        { status: 409 }
      );
    }
    console.error("Failed to create sub-account:", error);
    return NextResponse.json({ error: "创建子账号失败" }, { status: 500 });
  }
}
