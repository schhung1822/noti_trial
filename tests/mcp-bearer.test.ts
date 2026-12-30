// API token (sg_) của biz bị tạm khóa không được dùng MCP.
import { describe, expect, it, vi } from 'vitest';
import { mcpBearerAuth } from '@/lib/auth/bearer';

const biz = { suspended: false };
vi.mock('@/lib/store/biz', () => ({ getBiz: async () => biz }));
vi.mock('@/lib/billing/entitlement', () => ({ bizHasFeature: async () => true }));
vi.mock('@/lib/store/api-tokens', () => ({
  resolveToken: async () => ({ id: 'tok_1', bizId: 'biz_x', createdBy: 'u_1' }),
  touchToken: async () => {},
}));

const req = new Request('http://localhost/api/mcp', { headers: { authorization: 'Bearer sg_test' } });

describe('mcpBearerAuth', () => {
  it('biz hoạt động → cho qua; biz bị khóa → 403', async () => {
    expect(await mcpBearerAuth(req)).toHaveProperty('principal');
    biz.suspended = true;
    const r = await mcpBearerAuth(req);
    expect('response' in r && r.response.status).toBe(403);
  });
});
