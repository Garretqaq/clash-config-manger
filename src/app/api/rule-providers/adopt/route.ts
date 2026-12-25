import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { adoptInlineRuleProviders } from '@/lib/rule-provider-service'

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/rule-providers/adopt - 把一段 YAML 里的内联 rule-providers 收养进规则集库
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '请求参数格式无效' }, { status: 400 })
    }

    const { content } = body as Record<string, unknown>
    if (typeof content !== 'string' || !content.trim()) {
      return NextResponse.json({ error: 'content 不能为空' }, { status: 400 })
    }

    const adopted = await adoptInlineRuleProviders(content)
    return NextResponse.json(adopted)
  } catch (error) {
    console.error('收养规则集失败:', error)
    return NextResponse.json({ error: '收养规则集失败' }, { status: 500 })
  }
}
