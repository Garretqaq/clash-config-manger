import { NextRequest, NextResponse } from "next/server";
import {
  authenticateCredentials,
  generateToken,
  setAuthCookie,
  getLoginMaxAttempts,
  isInitialized,
} from "@/lib/auth";
import { verifyCaptcha, generateCaptcha } from "@/lib/captcha";
import { getClientIp } from "@/lib/rate-limit";

// Force Node.js runtime for JWT support
export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

// Login attempt tracking (in-memory, will reset on server restart)
const loginAttempts = new Map<string, { count: number; lastAttempt: number }>();
const ATTEMPT_WINDOW = 15 * 60 * 1000; // 15 minutes
const MAX_LOGIN_ATTEMPTS_ENTRIES = 10000;

function cleanupExpiredLoginAttempts(now: number): void {
  loginAttempts.forEach((attempt, key) => {
    if (now - attempt.lastAttempt > ATTEMPT_WINDOW) {
      loginAttempts.delete(key);
    }
  });
}

function getLoginAttemptsCount(key: string): number {
  const attempt = loginAttempts.get(key);
  if (!attempt) return 0;

  if (Date.now() - attempt.lastAttempt > ATTEMPT_WINDOW) {
    loginAttempts.delete(key);
    return 0;
  }

  return attempt.count;
}

function incrementLoginAttempts(key: string): void {
  const now = Date.now();
  const existing = loginAttempts.get(key);

  if (existing && now - existing.lastAttempt <= ATTEMPT_WINDOW) {
    existing.count++;
    existing.lastAttempt = now;
    loginAttempts.delete(key);
    loginAttempts.set(key, existing);
    return;
  }

  if (existing) {
    loginAttempts.delete(key);
  }

  if (loginAttempts.size >= MAX_LOGIN_ATTEMPTS_ENTRIES) {
    cleanupExpiredLoginAttempts(now);
    while (loginAttempts.size >= MAX_LOGIN_ATTEMPTS_ENTRIES) {
      const oldestKey = loginAttempts.keys().next().value;
      if (oldestKey === undefined) break;
      loginAttempts.delete(oldestKey);
    }
  }

  loginAttempts.set(key, { count: 1, lastAttempt: now });
}

function resetLoginAttempts(key: string): void {
  loginAttempts.delete(key);
}

export async function POST(request: NextRequest) {
  try {
    if (!isInitialized()) {
      return NextResponse.json(
        { error: "系统尚未初始化", uninitialized: true },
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

    const { username, password, captchaId, captchaCode } = body as Record<string, unknown>;

    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      !username.trim() ||
      !password
    ) {
      return NextResponse.json(
        { error: "用户名和密码不能为空" },
        { status: 400 }
      );
    }

    const normalizedUsername = username.trim();
    const clientIp = getClientIp(request);
    const attemptCount = getLoginAttemptsCount(clientIp);
    const maxAttempts = Math.max(1, getLoginMaxAttempts());

    // Check if captcha is required
    if (attemptCount >= maxAttempts) {
      if (
        typeof captchaId !== "string" ||
        typeof captchaCode !== "string" ||
        !captchaId.trim() ||
        !captchaCode.trim()
      ) {
        const newCaptcha = generateCaptcha();
        return NextResponse.json(
          {
            error: "请输入验证码",
            requireCaptcha: true,
            captchaId: newCaptcha.captchaId,
            captchaSvg: newCaptcha.svg,
          },
          { status: 400 }
        );
      }

      if (!verifyCaptcha(captchaId, captchaCode)) {
        const newCaptcha = generateCaptcha();
        return NextResponse.json(
          {
            error: "验证码错误，请重新输入",
            requireCaptcha: true,
            captchaId: newCaptcha.captchaId,
            captchaSvg: newCaptcha.svg,
          },
          { status: 400 }
        );
      }
    }

    // Verify credentials against User table (auto-migrating legacy config admin if needed)
    const authResult = await authenticateCredentials(normalizedUsername, password);
    if (!authResult.ok) {
      if (authResult.reason === "disabled") {
        resetLoginAttempts(clientIp);
        return NextResponse.json(
          { error: "该账号已被禁用，请联系管理员" },
          { status: 403 }
        );
      }

      incrementLoginAttempts(clientIp);

      const remainingAttempts = Math.max(
        0,
        maxAttempts - getLoginAttemptsCount(clientIp)
      );

      if (remainingAttempts <= 0) {
        const newCaptcha = generateCaptcha();
        return NextResponse.json(
          {
            error: "用户名或密码错误",
            requireCaptcha: true,
            captchaId: newCaptcha.captchaId,
            captchaSvg: newCaptcha.svg,
          },
          { status: 401 }
        );
      }

      return NextResponse.json(
        {
          error: `用户名或密码错误，还剩 ${remainingAttempts} 次尝试机会`,
          remainingAttempts,
          requireCaptcha: false,
        },
        { status: 401 }
      );
    }

    // Generate token and set cookie
    const token = await generateToken({
      id: authResult.user.id,
      username: authResult.user.username,
      role: authResult.user.role,
      tokenVersion: authResult.tokenVersion,
    });
    resetLoginAttempts(clientIp);

    const response = NextResponse.json({
      success: true,
      message: "登录成功",
      user: authResult.user,
    });

    setAuthCookie(response, token, request);
    return response;
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "登录失败，请稍后重试" },
      { status: 500 }
    );
  }
}
