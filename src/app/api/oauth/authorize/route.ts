import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guard } from '@/lib/auth/current';
import { baseUrlFromHeaders } from '@/lib/base-url';
import { bizEligibility, checkAuthorizeRequest, errorRedirect } from '@/lib/oauth/authorize';
import { withParams } from '@/lib/oauth/config';
import { createAuthCode } from '@/lib/oauth/store';

export const dynamic = 'force-dynamic';

// Nhận quyết định từ trang đồng ý (/oauth/authorize): "Cho phép" → tạo mã cấp quyền rồi trả URL
// chuyển về client; "Từ chối" → trả URL kèm error=access_denied. Dùng cookie phiên → guard() lo
// đăng nhập + chống CSRF (Origin phải khớp). Mọi tham số được KIỂM LẠI ở đây, không tin trang.
const s = z.string().max(2000).optional();
const Schema = z.object({
  decision: z.enum(['allow', 'deny']),
  bizId: z.string().max(100).optional(),
  response_type: s,
  client_id: s,
  redirect_uri: s,
  code_challenge: s,
  code_challenge_method: s,
  scope: s,
  state: s,
  resource: s,
});

export async function POST(req: Request) {
  const g = await guard();
  if ('response' in g) return g.response;
  const parsed = Schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400 });
  const { decision, bizId, ...params } = parsed.data;

  const base = baseUrlFromHeaders(req.headers);
  const chk = await checkAuthorizeRequest(params, base);
  if (!chk.ok) {
    if (chk.fatal) return NextResponse.json({ error: chk.code }, { status: 400 });
    return NextResponse.json({ redirect: chk.redirect });
  }

  if (decision === 'deny') {
    return NextResponse.json({
      redirect: errorRedirect(chk.redirectUri, base, 'access_denied', 'The user denied access.', chk.state),
    });
  }

  if (!bizId) return NextResponse.json({ error: 'biz_required' }, { status: 400 });
  const elig = await bizEligibility(bizId, g.user.id);
  if (elig !== 'ok') return NextResponse.json({ error: elig }, { status: 403 });

  const code = await createAuthCode({
    clientId: chk.client.id,
    redirectUri: chk.redirectUri,
    codeChallenge: chk.codeChallenge,
    userId: g.user.id,
    bizId,
    scope: chk.scope,
    resource: chk.resource,
  });
  return NextResponse.json({ redirect: withParams(chk.redirectUri, { code, state: chk.state, iss: base }) });
}
