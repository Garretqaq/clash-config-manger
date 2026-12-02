import { NextRequest, NextResponse } from "next/server";
import { generateCaptcha } from "@/lib/captcha";
import { captchaLimiter, getClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const rateLimitResult = captchaLimiter(getClientIp(request));
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { error: "请求过于频繁，请稍后再试" },
        {
          status: 429,
          headers: {
            "X-RateLimit-Remaining": String(rateLimitResult.remaining),
            "X-RateLimit-Reset": String(rateLimitResult.resetTime),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    const captcha = generateCaptcha();

    return NextResponse.json(
      {
        captchaId: captcha.captchaId,
        svg: captcha.svg,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    console.error("Captcha generation error:", error);
    return NextResponse.json(
      { error: "验证码生成失败" },
      { status: 500 }
    );
  }
}
