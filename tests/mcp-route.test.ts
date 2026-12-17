// Lớp HTTP của MCP server (/api/mcp): bắt buộc Bearer token, chạy stateless, trả JSON-RPC.
// bearerAuth được mock để không phải tạo token/biz thật trong .data.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

const BIZ = 'biz_mcproutetest';

vi.mock('@/lib/auth/bearer', () => ({
  mcpBearerAuth: async (req: Request) =>
    req.headers.get('authorization') === 'Bearer sg_test'
      ? { principal: { id: 'tok_test', bizId: BIZ, createdBy: 'u_test', kind: 'api_token' } }
      : { response: NextResponse.json({ error: 'Thiếu token' }, { status: 401 }) },
}));

const { POST, GET } = await import('@/app/api/mcp/route');

function rpc(body: unknown, token: string | null = 'sg_test') {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return POST(new Request('http://localhost/api/mcp', { method: 'POST', headers, body: JSON.stringify(body) }));
}

afterAll(async () => {
  await fs.rm(path.join(process.cwd(), '.data', 'biz', BIZ), { recursive: true, force: true });
});

describe('/api/mcp', () => {
  it('không có token → 401 kèm WWW-Authenticate trỏ tới metadata OAuth', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(
      /^Bearer resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/api\/mcp"$/,
    );
  });

  it('token sai → 401 với error="invalid_token"', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'sg_wrong');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('GET → 405 (stateless, không có luồng SSE)', async () => {
    const res = await GET();
    expect(res.status).toBe(405);
  });

  it('initialize trả thông tin server', async () => {
    const res = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.serverInfo.name).toBe('seo-geo-platform');
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it('tools/list và tools/call chạy được trong từng request riêng', async () => {
    const list = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    expect(list.result.tools.map((t: { name: string }) => t.name)).toContain('score_content');

    const res = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_articles', arguments: {} },
    });
    const body = await res.json();
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.total).toBe(0);
  });
});
