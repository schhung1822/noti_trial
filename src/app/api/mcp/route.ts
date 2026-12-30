import { NextResponse } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { mcpBearerAuth } from '@/lib/auth/bearer';
import { baseUrlFromHeaders } from '@/lib/base-url';
import { createMcpServer } from '@/lib/mcp/server';
import { protectedResourceMetadataUrl } from '@/lib/oauth/config';
import { CORS_HEADERS, corsPreflight } from '@/lib/oauth/http';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// MCP server qua Streamable HTTP (https://modelcontextprotocol.io). Endpoint: POST /api/mcp.
// Xác thực: header "Authorization: Bearer ..." nhận 2 loại token, gói của biz phải có tính năng API:
//  - sg_...  API token tạo trong biz (Claude Code qua .mcp.json, curl) - giống /api/v1.
//  - sgo_... OAuth access token (connector của Claude, ChatGPT, Cursor) - xem src/lib/oauth/.
// Thiếu/sai token → 401 kèm WWW-Authenticate trỏ tới metadata OAuth (RFC 9728) để client tự đi đăng
// nhập. Mọi tool chạy trong biz của token.
//
// Chế độ STATELESS: mỗi request tạo server + transport mới, không giữ session trong RAM → chạy đúng
// khi scale nhiều instance / restart, và không rò ngữ cảnh biz giữa các request.

function jsonRpcError(status: number, message: string, headers?: Record<string, string>) {
  return NextResponse.json(
    { jsonrpc: '2.0', error: { code: -32000, message }, id: null },
    { status, headers },
  );
}

// 401 → thêm WWW-Authenticate để client MCP tìm ra authorization server (MCP Authorization spec).
function withAuthChallenge(req: Request, res: Response): Response {
  if (res.status !== 401) return res;
  const hasToken = /^Bearer\s+\S+/i.test(req.headers.get('authorization') ?? '');
  const meta = protectedResourceMetadataUrl(baseUrlFromHeaders(req.headers));
  res.headers.set(
    'WWW-Authenticate',
    `Bearer ${hasToken ? 'error="invalid_token", ' : ''}resource_metadata="${meta}"`,
  );
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  res.headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate');
  return res;
}

export async function POST(req: Request) {
  const a = await mcpBearerAuth(req);
  if ('response' in a) return withAuthChallenge(req, a.response);
  const principal = a.principal;

  const rl = rateLimit(`mcp:${principal.id}:${clientIp(req)}`, 120, 60_000);
  if (!rl.ok) {
    return jsonRpcError(429, `Quá nhiều yêu cầu. Thử lại sau ${rl.retryAfter}s.`, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  const server = createMcpServer({ userId: principal.createdBy, bizId: principal.bizId });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    // trả JSON thẳng, không mở SSE (tạo ảnh AI có thể mất cả phút → reverse proxy cần chờ đủ lâu)
    enableJsonResponse: true,
    // 12 MB: đủ cho upload_image (ảnh ≤ 8 MB → base64 ~10.7 MB). Reverse proxy phía trước cũng
    // phải cho qua cỡ này (nginx: client_max_body_size, mặc định chỉ 1m).
    maxRequestBodySize: 12_000_000,
  });
  try {
    await server.connect(transport);
    const res = await transport.handleRequest(req);
    // CORS cho client chạy trên trình duyệt (vd MCP Inspector). An toàn: xác thực bằng Bearer, không cookie.
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
    return res;
  } catch (err) {
    console.error('[mcp] lỗi xử lý request:', err instanceof Error ? err.message : err);
    return jsonRpcError(500, 'Lỗi máy chủ MCP.');
  } finally {
    // JSON response đã dựng xong → đóng để giải phóng server/transport của request này.
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  }
}

// Stateless: không có luồng SSE từ server (GET) và không có session để xóa (DELETE).
function methodNotAllowed() {
  return jsonRpcError(405, 'Method not allowed. MCP server này chạy stateless: chỉ dùng POST.', {
    Allow: 'POST',
  });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const OPTIONS = corsPreflight;
