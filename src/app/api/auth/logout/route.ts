import { NextRequest, NextResponse } from "next/server";
import { clearAuthCookie } from "@/lib/auth";

// Force Node.js runtime for JWT support
export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const response = NextResponse.json({
      success: true,
      message: "退出登录成功",
    });

    clearAuthCookie(response, request);
    return response;
  } catch (error) {
    console.error("Logout error:", error);
    return NextResponse.json(
      { error: "退出登录失败" },
      { status: 500 }
    );
  }
}
