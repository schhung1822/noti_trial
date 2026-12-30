// Xác thực API công khai bằng Bearer token (thay cho session cookie). Dùng cho /api/v1/*.
// Tra token → ra biz; các handler sau đó chạy trong runWithBiz(bizId) để store trỏ đúng biz.
import { NextResponse } from 'next/server';
import { bizHasFeature } from '../billing/entitlement';
import { bizEligibility } from '../oauth/authorize';
import { ACCESS_TOKEN_PREFIX } from '../oauth/config';
import { resolveAccessToken, touchGrant } from '../oauth/store';
import { resolveToken, touchToken, type ApiTokenRecord } from '../store/api-tokens';
import { getBiz } from '../store/biz';

export type BearerAuth = { token: ApiTokenRecord } | { response: NextResponse };

// Lấy token từ header Authorization: "Bearer sg_...".
function readBearer(req: Request): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
  return m ? m[1] : null;
}

// Danh tính tối thiểu mà MCP server cần: dùng chung cho API token (sg_) và OAuth access token (sgo_).
export interface McpPrincipal {
  id: string; // tok_... hoặc grt_...
  bizId: string;
  createdBy: string; // userId
  kind: 'api_token' | 'oauth';
}

export type McpAuth = { principal: McpPrincipal } | { response: NextResponse };

// Cho /api/mcp: nhận API token của biz (Claude Code, curl) HOẶC OAuth access token (connector của
// Claude/ChatGPT...). Token OAuth được kiểm LẠI mỗi request: người cấp vẫn là chủ/quản trị biz, biz
// không bị khóa, gói còn API → hạ quyền / xóa khỏi biz / hạ gói là token ngừng tác dụng ngay.
export async function mcpBearerAuth(req: Request): Promise<McpAuth> {
  const raw = readBearer(req);
  if (raw?.startsWith(ACCESS_TOKEN_PREFIX)) {
    const grant = await resolveAccessToken(raw);
    if (!grant || (await bizEligibility(grant.bizId, grant.userId)) !== 'ok') {
      return {
        response: NextResponse.json({ error: 'Token không hợp lệ, đã hết hạn hoặc đã thu hồi.' }, { status: 401 }),
      };
    }
    void touchGrant(grant);
    return { principal: { id: grant.id, bizId: grant.bizId, createdBy: grant.userId, kind: 'oauth' } };
  }
  const a = await bearerAuth(req);
  if ('response' in a) return a;
  // Biz bị quản trị nền tảng tạm khóa → API token cũng không dùng MCP được (giống token OAuth).
  if ((await getBiz(a.token.bizId))?.suspended) {
    return { response: NextResponse.json({ error: 'Biz đang bị tạm khóa.' }, { status: 403 }) };
  }
  return { principal: { id: a.token.id, bizId: a.token.bizId, createdBy: a.token.createdBy, kind: 'api_token' } };
}

// Dùng trong route công khai: const a = await bearerAuth(req); if ('response' in a) return a.response;
export async function bearerAuth(req: Request): Promise<BearerAuth> {
  const raw = readBearer(req);
  if (!raw) {
    return {
      response: NextResponse.json(
        { error: 'Thiếu token. Gửi header Authorization: Bearer <token>.' },
        { status: 401 },
      ),
    };
  }
  const token = await resolveToken(raw);
  if (!token) {
    return {
      response: NextResponse.json({ error: 'Token không hợp lệ hoặc đã thu hồi.' }, { status: 401 }),
    };
  }
  // Gói của biz phải còn cho phép API (biz hạ gói → token cũ ngừng tác dụng).
  if (!(await bizHasFeature(token.bizId, 'api'))) {
    return {
      response: NextResponse.json(
        { error: 'Gói của biz không còn hỗ trợ API. Nâng cấp gói để tiếp tục dùng.' },
        { status: 403 },
      ),
    };
  }
  void touchToken(token.id); // best-effort, không chờ
  return { token };
}
