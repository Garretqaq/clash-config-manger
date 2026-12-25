import { NextRequest, NextResponse } from "next/server";
import { hashPassword, requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  normalizePermissionsInput,
  normalizeScopesInput,
  parseScopes,
  serializePermissions,
  serializeScopes,
} from "@/lib/permissions";
import { normalizeRole, serializeUser } from "@/lib/users";
import { validatePassword, validateRemark } from "@/lib/user-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAuth(request, { adminOnly: true });
  if ("response" in auth) return auth.response;

  const targetId = params?.id?.trim();
  if (!targetId) {
    return NextResponse.json({ error: "缺少账号 ID" }, { status: 400 });
  }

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

  try {
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        username: true,
        role: true,
        enabled: true,
        remark: true,
        permissions: true,
        scopes: true,
        tokenVersion: true,
      },
    });

    if (!target) {
      return NextResponse.json({ error: "账号不存在" }, { status: 404 });
    }

    if (normalizeRole(target.role) === "admin") {
      return NextResponse.json(
        { error: "初始管理员账号受保护，不能通过子账号接口修改" },
        { status: 400 }
      );
    }

    const data: {
      remark?: string;
      enabled?: boolean;
      permissions?: string;
      scopes?: string;
      maskSubscriptionUrl?: boolean;
      passwordHash?: string;
      tokenVersion?: { increment: number };
    } = {};

    let shouldRevokeSessions = false;

    if (record.remark !== undefined) {
      const remarkResult = validateRemark(record.remark);
      if (!remarkResult.valid) {
        return NextResponse.json({ error: remarkResult.error }, { status: 400 });
      }
      data.remark = remarkResult.value;
    }

    if (record.enabled !== undefined) {
      if (typeof record.enabled !== "boolean") {
        return NextResponse.json({ error: "启用状态参数无效" }, { status: 400 });
      }
      data.enabled = record.enabled;
      if (record.enabled === false && target.enabled === true) {
        shouldRevokeSessions = true;
      }
    }

    if (record.permissions !== undefined) {
      if (
        !record.permissions ||
        typeof record.permissions !== "object" ||
        Array.isArray(record.permissions)
      ) {
        return NextResponse.json({ error: "权限配置格式无效" }, { status: 400 });
      }
      data.permissions = serializePermissions(
        normalizePermissionsInput(record.permissions)
      );
    }

    if (record.scopes !== undefined) {
      if (
        !record.scopes ||
        typeof record.scopes !== "object" ||
        Array.isArray(record.scopes)
      ) {
        return NextResponse.json({ error: "数据范围配置格式无效" }, { status: 400 });
      }
      const existingScopes = parseScopes(target.scopes);
      const merged = normalizeScopesInput(
        { ...existingScopes, ...(record.scopes as Record<string, unknown>) },
        "all"
      );
      data.scopes = serializeScopes(merged);
    }

    if (record.maskSubscriptionUrl !== undefined) {
      if (typeof record.maskSubscriptionUrl !== "boolean") {
        return NextResponse.json({ error: "脱敏机场链接参数无效" }, { status: 400 });
      }
      data.maskSubscriptionUrl = record.maskSubscriptionUrl;
    }

    if (record.password !== undefined) {
      const passwordResult = validatePassword(record.password, "新密码");
      if (!passwordResult.valid) {
        return NextResponse.json({ error: passwordResult.error }, { status: 400 });
      }
      data.passwordHash = hashPassword(passwordResult.value);
      shouldRevokeSessions = true;
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: "未提供需要更新的字段" }, { status: 400 });
    }

    if (shouldRevokeSessions) {
      data.tokenVersion = { increment: 1 };
    }

    const updated = await prisma.user.update({
      where: { id: targetId },
      data,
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

    return NextResponse.json({ user: serializeUser(updated) });
  } catch (error) {
    console.error("Failed to update sub-account:", error);
    return NextResponse.json({ error: "更新子账号失败" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAuth(request, { adminOnly: true });
  if ("response" in auth) return auth.response;

  const targetId = params?.id?.trim();
  if (!targetId) {
    return NextResponse.json({ error: "缺少账号 ID" }, { status: 400 });
  }

  try {
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });

    if (!target) {
      return NextResponse.json({ error: "账号不存在" }, { status: 404 });
    }

    if (normalizeRole(target.role) === "admin" || target.id === auth.user.id) {
      return NextResponse.json(
        { error: "不能删除初始管理员或当前登录账号" },
        { status: 400 }
      );
    }

    await prisma.user.delete({ where: { id: targetId } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to delete sub-account:", error);
    return NextResponse.json({ error: "删除子账号失败" }, { status: 500 });
  }
}
