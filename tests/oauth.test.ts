// OAuth 2.1 cho MCP: metadata, DCR, trang đồng ý (POST quyết định), token (PKCE), refresh xoay vòng +
// phát hiện dùng lại, thu hồi, và dùng access token gọi /api/mcp. Store OAuth ghi vào thư mục tạm
// (mock globalFile) để không đụng .data thật; biz/gói được mock.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const TMP = path.join(os.tmpdir(), `oauth-test-${process.pid}-${Date.now()}`);

vi.mock('@/lib/data/biz-path', async (orig) => {
  const real = await orig<typeof import('@/lib/data/biz-path')>();
  return { ...real, globalFile: (name: string) => path.join(TMP, name) };
});

// u1 là chủ biz1, chỉ là viewer ở biz2. biz3: u1 là chủ nhưng gói không có API.
vi.mock('@/lib/store/biz', () => ({
  memberRole: async (bizId: string, userId: string) =>
    userId !== 'u1' ? null : bizId === 'biz1' || bizId === 'biz3' ? 'owner' : bizId === 'biz2' ? 'viewer' : null,
  getBiz: async (id: string) => ({ id, suspended: false }),
  listBizesForUser: async () => [
    { id: 'biz1', name: 'Biz 1' },
    { id: 'biz2', name: 'Biz 2' },
    { id: 'biz3', name: 'Biz 3' },
  ],
}));
vi.mock('@/lib/billing/entitlement', () => ({ bizHasFeature: async (bizId: string) => bizId !== 'biz3' }));
vi.mock('@/lib/auth/current', () => ({
  guard: async () => ({ user: { id: 'u1' }, bizId: 'biz1', permissions: [] }),
}));

const {
  isAllowedRedirectUri,
  pkceS256,
  redirectUriMatches,
} = await import('@/lib/oauth/config');
const { eligibleBizes } = await import('@/lib/oauth/authorize');
const { mcpBearerAuth } = await import('@/lib/auth/bearer');
const { listGrantsForBiz, revokeGrant } = await import('@/lib/oauth/store');
const register = await import('@/app/api/oauth/register/route');
const authorize = await import('@/app/api/oauth/authorize/route');
const token = await import('@/app/api/oauth/token/route');
const revoke = await import('@/app/api/oauth/revoke/route');
const prMeta = await import('@/app/api/oauth/metadata/protected-resource/route');
const asMeta = await import('@/app/api/oauth/metadata/authorization-server/route');
const mcp = await import('@/app/api/mcp/route');

afterAll(async () => {
  await fs.rm(TMP, { recursive: true, force: true });
});

const BASE = 'https://app.test';
const H = { host: 'app.test', 'x-forwarded-proto': 'https' };
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(20) + 'abcdefghijklmnopqrstuvwxyz0123'; // 50 ký tự hợp lệ
const CHALLENGE = pkceS256(VERIFIER);

let ip = 0; // mỗi request một IP → không dính rate limit giữa các test
const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': `10.0.0.${++ip}`, ...H, ...headers },
    body: JSON.stringify(body),
  });
const form = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': `10.0.1.${++ip}`, ...H, ...headers },
    body: new URLSearchParams(body).toString(),
  });

async function registerClient(extra: Record<string, unknown> = {}) {
  const res = await register.POST(
    json(`${BASE}/api/oauth/register`, {
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      ...extra,
    }),
  );
  return { status: res.status, body: await res.json() };
}

async function getCode(clientId: string, over: Record<string, unknown> = {}) {
  const res = await authorize.POST(
    json(`${BASE}/api/oauth/authorize`, {
      decision: 'allow',
      bizId: 'biz1',
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: CHALLENGE,
      code_challenge_method: 'S256',
      state: 'st123',
      resource: `${BASE}/api/mcp`,
      ...over,
    }),
  );
  return { status: res.status, body: await res.json() };
}

const exchange = (clientId: string, code: string, verifier = VERIFIER, extra: Record<string, string> = {}) =>
  token.POST(
    form(`${BASE}/api/oauth/token`, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      ...extra,
    }),
  );

const bearer = (t: string) => new Request(`${BASE}/api/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}` } });

describe('OAuth config', () => {
  it('redirect_uri: https, loopback http, scheme app native; chặn javascript:/data:/http thường', () => {
    expect(isAllowedRedirectUri(REDIRECT)).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:33418/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://127.0.0.1:9/cb')).toBe(true);
    expect(isAllowedRedirectUri('cursor://anysphere.cursor-retrieval/oauth/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.com/cb')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirectUri('data:text/html,x')).toBe(false);
    expect(isAllowedRedirectUri('https://a.com/cb#frag')).toBe(false);
  });

  it('redirect loopback được đổi cổng, còn lại phải khớp chính xác', () => {
    expect(redirectUriMatches(['http://127.0.0.1:1000/cb'], 'http://127.0.0.1:5555/cb')).toBe(true);
    expect(redirectUriMatches(['http://127.0.0.1:1000/cb'], 'http://127.0.0.1:5555/other')).toBe(false);
    expect(redirectUriMatches([REDIRECT], REDIRECT + '?x=1')).toBe(false);
    expect(redirectUriMatches(['https://a.com/cb'], 'https://a.com:8443/cb')).toBe(false);
  });

  it('chỉ liệt kê biz mà user là chủ/quản trị và gói có API', async () => {
    expect((await eligibleBizes('u1')).map((b) => b.id)).toEqual(['biz1']);
  });
});

describe('OAuth endpoints', () => {
  it('metadata RFC 9728 + RFC 8414', async () => {
    const pr = await (await prMeta.GET(new Request(`${BASE}/x`, { headers: H }))).json();
    expect(pr.resource).toBe(`${BASE}/api/mcp`);
    expect(pr.authorization_servers).toEqual([BASE]);
    const as = await (await asMeta.GET(new Request(`${BASE}/x`, { headers: H }))).json();
    expect(as.issuer).toBe(BASE);
    expect(as.authorization_endpoint).toBe(`${BASE}/oauth/authorize`);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.registration_endpoint).toBe(`${BASE}/api/oauth/register`);
  });

  it('DCR: đăng ký client công khai; từ chối redirect nguy hiểm', async () => {
    const ok = await registerClient();
    expect(ok.status).toBe(201);
    expect(ok.body.client_id).toMatch(/^mcpc_/);
    expect(ok.body.client_secret).toBeUndefined();
    const bad = await registerClient({ redirect_uris: ['javascript:alert(1)'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_redirect_uri');
  });

  it('luồng đầy đủ: cấp quyền → đổi mã → gọi MCP → refresh → phát hiện dùng lại → thu hồi', async () => {
    const { body: c } = await registerClient();

    // Cho phép → redirect về client kèm code, state, iss.
    const a = await getCode(c.client_id);
    expect(a.status).toBe(200);
    const back = new URL(a.body.redirect);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st123');
    expect(back.searchParams.get('iss')).toBe(BASE);
    const code = back.searchParams.get('code')!;

    // Sai PKCE → invalid_grant (và mã đã bị tiêu, không dùng lại được).
    const wrong = await exchange(c.client_id, code, 'x'.repeat(50));
    expect((await wrong.json()).error).toBe('invalid_grant');
    expect((await (await exchange(c.client_id, code)).json()).error).toBe('invalid_grant');

    // Mã mới, đổi đúng.
    const code2 = new URL((await getCode(c.client_id)).body.redirect).searchParams.get('code')!;
    const res = await exchange(c.client_id, code2);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const t1 = await res.json();
    expect(t1.token_type).toBe('Bearer');
    expect(t1.access_token).toMatch(/^sgo_/);
    expect(t1.refresh_token).toMatch(/^sgr_/);
    expect(t1.scope).toBe('mcp');
    // Mã chỉ dùng 1 lần.
    expect((await (await exchange(c.client_id, code2)).json()).error).toBe('invalid_grant');

    // Access token dùng được cho MCP, đúng biz.
    const p = await mcpBearerAuth(bearer(t1.access_token));
    expect('principal' in p && p.principal).toMatchObject({ bizId: 'biz1', createdBy: 'u1', kind: 'oauth' });
    const list = await mcp.POST(
      new Request(`${BASE}/api/mcp`, {
        method: 'POST',
        headers: {
          ...H,
          authorization: `Bearer ${t1.access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    expect(list.status).toBe(200);
    expect((await list.json()).result.tools.length).toBe(10);

    // Refresh → token mới; access cũ hết hiệu lực.
    const r1 = await token.POST(
      form(`${BASE}/api/oauth/token`, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t1.refresh_token }),
    );
    const t2 = await r1.json();
    expect(t2.access_token).toMatch(/^sgo_/);
    expect(t2.access_token).not.toBe(t1.access_token);
    expect('response' in (await mcpBearerAuth(bearer(t1.access_token)))).toBe(true);
    expect('principal' in (await mcpBearerAuth(bearer(t2.access_token)))).toBe(true);

    // Dùng lại refresh CŨ → coi như bị đánh cắp: thu hồi cả grant.
    const reuse = await token.POST(
      form(`${BASE}/api/oauth/token`, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t1.refresh_token }),
    );
    expect((await reuse.json()).error).toBe('invalid_grant');
    expect('response' in (await mcpBearerAuth(bearer(t2.access_token)))).toBe(true);
  });

  it('từ chối → access_denied; biz không đủ điều kiện → 403; redirect lạ → 400', async () => {
    const { body: c } = await registerClient();
    const deny = await getCode(c.client_id, { decision: 'deny' });
    expect(new URL(deny.body.redirect).searchParams.get('error')).toBe('access_denied');
    expect((await getCode(c.client_id, { bizId: 'biz2' })).status).toBe(403); // chỉ là viewer
    expect((await getCode(c.client_id, { bizId: 'biz3' })).status).toBe(403); // gói không có API
    const badRedirect = await getCode(c.client_id, { redirect_uri: 'https://evil.com/cb' });
    expect(badRedirect.status).toBe(400);
    expect(badRedirect.body.error).toBe('invalid_redirect_uri');
    const noPkce = await getCode(c.client_id, { code_challenge: undefined });
    expect(new URL(noPkce.body.redirect).searchParams.get('error')).toBe('invalid_request');
  });

  it('client bí mật: phải gửi đúng secret (Basic); sai → 401', async () => {
    const { body: c } = await registerClient({ token_endpoint_auth_method: 'client_secret_basic' });
    expect(c.client_secret).toMatch(/^mcps_/);
    const code = new URL((await getCode(c.client_id)).body.redirect).searchParams.get('code')!;
    const basic = (secret: string) => 'Basic ' + Buffer.from(`${c.client_id}:${secret}`).toString('base64');
    const bad = await token.POST(
      form(`${BASE}/api/oauth/token`, { grant_type: 'authorization_code', code, code_verifier: VERIFIER, redirect_uri: REDIRECT }, { authorization: basic('nope') }),
    );
    expect(bad.status).toBe(401);
    const ok = await token.POST(
      form(`${BASE}/api/oauth/token`, { grant_type: 'authorization_code', code, code_verifier: VERIFIER, redirect_uri: REDIRECT }, { authorization: basic(c.client_secret) }),
    );
    expect(ok.status).toBe(200);
  });

  it('revoke (RFC 7009) và ngắt kết nối từ app, không thu hồi chéo biz', async () => {
    const { body: c } = await registerClient();
    const code = new URL((await getCode(c.client_id)).body.redirect).searchParams.get('code')!;
    const t = await (await exchange(c.client_id, code)).json();

    const grants = await listGrantsForBiz('biz1');
    const mine = grants.find((g) => g.clientName === 'Claude')!;
    expect(mine).toBeTruthy();
    expect(await revokeGrant('biz2', mine.id)).toBe(false); // sai biz

    const r = await revoke.POST(form(`${BASE}/api/oauth/revoke`, { client_id: c.client_id, token: t.access_token }));
    expect(r.status).toBe(200);
    expect('response' in (await mcpBearerAuth(bearer(t.access_token)))).toBe(true);
    const refreshed = await token.POST(
      form(`${BASE}/api/oauth/token`, { grant_type: 'refresh_token', client_id: c.client_id, refresh_token: t.refresh_token }),
    );
    expect((await refreshed.json()).error).toBe('invalid_grant');
  });
});
