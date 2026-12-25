import { NextRequest, NextResponse } from "next/server";
import {
  generateToken,
  hashPassword,
  requireAuth,
  setAuthCookie,
  verifyPassword,
} from "@/lib/auth";
import { getConfig, saveConfig } from "@/lib/config";
import { prisma } from "@/lib/db";
import { normalizeRole, serializeUser } from "@/lib/users";
import { validatePassword } from "@/lib/user-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request);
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

  const { currentPassword, newPassword } = body as Record<string, unknown>;

  if (typeof currentPassword !== "string" || !currentPassword) {
    return NextResponse.json({ error: "请输入当前密码" }, { status: 400 });
  }

  const newPasswordResult = validatePassword(newPassword, "新密码");
  if (!newPasswordResult.valid) {
    return NextResponse.json({ error: newPasswordResult.error }, { status: 400 });
  }

  if (currentPassword === newPasswordResult.value) {
    return NextResponse.json(
      { error: "新密码不能与当前密码相同" },
      { status: 400 }
    );
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: {
        id: true,
        username: true,
        passwordHash: true,
        role: true,
        enabled: true,
        remark: true,
        permissions: true,
        scopes: true,
        maskSubscriptionUrl: true,
        tokenVersion: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!dbUser || !dbUser.enabled) {
      return NextResponse.json({ error: "账号不存在或已被禁用" }, { status: 401 });
    }

    if (!verifyPassword(currentPassword, dbUser.passwordHash)) {
      return NextResponse.json({ error: "当前密码不正确" }, { status: 400 });
    }

    const nextHash = hashPassword(newPasswordResult.value);
    const updated = await prisma.user.update({
      where: { id: dbUser.id },
      data: {
        passwordHash: nextHash,
        tokenVersion: { increment: 1 },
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
        tokenVersion: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // 若修改的是初始管理员密码，同步更新 data/config.json 保持一致
    if (normalizeRole(updated.role) === "admin") {
      try {
        const config = getConfig();
        config.admin = {
          ...config.admin,
          username: updated.username,
          password: nextHash,
        };
        saveConfig(config);
      } catch (configError) {
        console.error("Failed to sync admin password to config.json:", configError);
      }
    }

    // 为当前会话签发新 Cookie，使其他旧会话全部失效
    const newToken = await generateToken({
      id: updated.id,
      username: updated.username,
      role: normalizeRole(updated.role),
      tokenVersion: updated.tokenVersion,
    });

    const response = NextResponse.json({
      success: true,
      message: "密码已更新，其他设备会话已失效",
      user: serializeUser(updated, Date.now()),
    });
    setAuthCookie(response, newToken, request);
    return response;
  } catch (error) {
    console.error("Failed to change password:", error);
    return NextResponse.json({ error: "修改密码失败，请稍后重试" }, { status: 500 });
  }
}
