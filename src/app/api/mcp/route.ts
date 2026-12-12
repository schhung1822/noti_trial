import { NextResponse } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { bearerAuth } from '@/lib/auth/bearer';
import { createMcpServer } from '@/lib/mcp/server';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// MCP server qua Streamable HTTP (https://modelcontextprotocol.io). Endpoint: POST /api/mcp.
// Xác thực giống /api/v1: header "Authorization: Bearer sg_..." (API token tạo trong biz), gói của biz
// phải có tính năng API. Mọi tool chạy trong biz của token.
//
// Chế độ STATELESS: mỗi request tạo server + transport mới, không giữ session trong RAM → chạy đúng
// khi scale nhiều instance / restart, và không rò ngữ cảnh biz giữa các request.

function jsonRpcError(status: number, message: string, headers?: Record<string, string>) {
  return NextResponse.json(
    { jsonrpc: '2.0', error: { code: -32000, message }, id: null },
    { status, headers },
  );
}

export async function POST(req: Request) {
  const a = await bearerAuth(req);
  if ('response' in a) return a.response;

  const rl = rateLimit(`mcp:${a.token.id}:${clientIp(req)}`, 120, 60_000);
  if (!rl.ok) {
    return jsonRpcError(429, `Quá nhiều yêu cầu. Thử lại sau ${rl.retryAfter}s.`, {
      'Retry-After': String(rl.retryAfter),
    });
  }

  const server = createMcpServer({ userId: a.token.createdBy, bizId: a.token.bizId });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // trả JSON thẳng, không mở SSE (tool đều chạy nhanh)
    maxRequestBodySize: 1_000_000, // 1 MB: đủ cho bài ~400k ký tự
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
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
