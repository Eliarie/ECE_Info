import { NextResponse } from 'next/server'
import { quotePaperService } from '@/lib/commerce'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Public estimate only: never accepts browser-supplied credits or settlement. */
export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'no-store' }
  if (Number(request.headers.get('content-length') ?? 0) > 2048) {
    return NextResponse.json({ error: '请求过大。' }, { status: 413, headers })
  }
  try {
    const reader = request.body?.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let size = 0
    if (reader) {
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > 2048) {
            await reader.cancel()
            return NextResponse.json({ error: '请求过大。' }, { status: 413, headers })
          }
          text += decoder.decode(chunk.value, { stream: true })
        }
        text += decoder.decode()
      } finally { reader.releaseLock() }
    }
    const body = JSON.parse(text)
    const quote = quotePaperService({ domestic: body.domestic, international: body.international, translations: body.translations ?? 0 })
    return NextResponse.json({ ...quote, estimate_only: true, checkout_available: false }, { headers })
  } catch {
    return NextResponse.json({ error: '请填写有效的论文篇数和翻译篇数。' }, { status: 400, headers })
  }
}
