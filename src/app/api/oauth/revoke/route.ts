import { corsPreflight, oauthError, oauthJson, readClientCredentials, readParams } from '@/lib/oauth/http';
import { clientSecretOk, getClient, revokeByToken } from '@/lib/oauth/store';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

// RFC 7009: client thu hồi access/refresh token (vd khi người dùng ngắt kết nối connector).
// Luôn trả 200 kể cả token không tồn tại (không cho dò token).
export async function POST(req: Request) {
  const rl = rateLimit(`oauth-revoke:${clientIp(req)}`, 60, 60_000);
  if (!rl.ok) return oauthError('temporarily_unavailable', 'Too many requests.', 429);
  const p = await readParams(req);
  const cred = readClientCredentials(req, p);
  const client = cred.clientId ? await getClient(cred.clientId) : undefined;
  if (!client || !clientSecretOk(client, cred.clientSecret)) {
    return oauthError('invalid_client', 'Client authentication failed.', 401);
  }
  if (!p.token) return oauthError('invalid_request', 'token is required.');
  await revokeByToken(p.token, client.id);
  return oauthJson({});
}

export const OPTIONS = corsPreflight;
