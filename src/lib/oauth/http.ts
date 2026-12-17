// Tiện ích HTTP cho các endpoint OAuth công khai (metadata, register, token, revoke).
// CORS mở '*' vì các endpoint này KHÔNG dùng cookie (client web như MCP Inspector gọi thẳng từ
// trình duyệt). Trang đồng ý và POST /api/oauth/authorize (dùng cookie phiên) KHÔNG mở CORS.
import { NextResponse } from 'next/server';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function oauthJson(body: unknown, status = 200, extra?: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS_HEADERS, ...NO_STORE, ...extra } });
}

// Lỗi chuẩn RFC 6749 §5.2: { error, error_description }.
export function oauthError(
  error: string,
  description: string,
  status = 400,
  extra?: Record<string, string>,
): NextResponse {
  return oauthJson({ error, error_description: description }, status, extra);
}

export function corsPreflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

// Đọc body form-urlencoded (chuẩn OAuth) hoặc JSON (một số client) thành Record<string,string>.
export async function readParams(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? '';
  const out: Record<string, string> = {};
  try {
    if (type.includes('application/json')) {
      const j = (await req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(j ?? {})) if (typeof v === 'string') out[k] = v;
    } else {
      const text = await req.text();
      if (text.length > 20_000) return out;
      for (const [k, v] of new URLSearchParams(text)) out[k] = v;
    }
  } catch {
    /* body hỏng → coi như rỗng, endpoint sẽ báo invalid_request */
  }
  return out;
}

// Client authentication: header Basic (client_secret_basic) hoặc body (client_secret_post / none).
export function readClientCredentials(
  req: Request,
  params: Record<string, string>,
): { clientId?: string; clientSecret?: string; via: 'basic' | 'body' } {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Basic\s+(\S+)$/i.exec(h.trim());
  if (m) {
    try {
      const raw = Buffer.from(m[1], 'base64').toString('utf8');
      const i = raw.indexOf(':');
      if (i > 0) {
        return {
          clientId: decodeURIComponent(raw.slice(0, i)),
          clientSecret: decodeURIComponent(raw.slice(i + 1)),
          via: 'basic',
        };
      }
    } catch {
      /* header dị dạng → rơi xuống đọc body */
    }
  }
  return { clientId: params.client_id, clientSecret: params.client_secret, via: 'body' };
}
