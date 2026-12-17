import { z } from 'zod';
import { isAllowedRedirectUri } from '@/lib/oauth/config';
import { corsPreflight, oauthError, oauthJson } from '@/lib/oauth/http';
import { registerClient } from '@/lib/oauth/store';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

// RFC 7591 Dynamic Client Registration: client (Claude, ChatGPT, Cursor...) tự đăng ký để lấy
// client_id. Mở công khai theo đặc tả MCP → giới hạn tần suất + giới hạn số client trong store.
const Schema = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).optional(),
  grant_types: z.array(z.string().max(100)).max(10).optional(),
  response_types: z.array(z.string().max(100)).max(10).optional(),
});

const GRANTS = new Set(['authorization_code', 'refresh_token']);

export async function POST(req: Request) {
  const rl = rateLimit(`oauth-register:${clientIp(req)}`, 20, 60 * 60_000);
  if (!rl.ok) {
    return oauthError('temporarily_unavailable', 'Too many registrations. Try again later.', 429, {
      'Retry-After': String(rl.retryAfter),
    });
  }
  const raw = await req.json().catch(() => null);
  const parsed = Schema.safeParse(raw);
  if (!parsed.success) return oauthError('invalid_client_metadata', 'Invalid client metadata.');
  const m = parsed.data;

  const bad = m.redirect_uris.find((u) => !isAllowedRedirectUri(u));
  if (bad) {
    return oauthError(
      'invalid_redirect_uri',
      'redirect_uris must be https, http on localhost, or a native app scheme.',
    );
  }
  if (m.grant_types && m.grant_types.some((g) => !GRANTS.has(g))) {
    return oauthError('invalid_client_metadata', 'Supported grant_types: authorization_code, refresh_token.');
  }
  if (m.response_types && m.response_types.some((r) => r !== 'code')) {
    return oauthError('invalid_client_metadata', 'Supported response_types: code.');
  }

  // Mặc định RFC 7591 là client_secret_basic.
  const authMethod = m.token_endpoint_auth_method ?? 'client_secret_basic';
  const name = (m.client_name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || 'MCP client';
  const { client, secret } = await registerClient({
    name,
    redirectUris: [...new Set(m.redirect_uris)],
    authMethod,
  });

  return oauthJson(
    {
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: client.authMethod,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    201,
  );
}

export const OPTIONS = corsPreflight;
