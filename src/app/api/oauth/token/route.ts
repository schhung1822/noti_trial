import { baseUrlFromHeaders } from '@/lib/base-url';
import { bizEligibility } from '@/lib/oauth/authorize';
import { redirectUriMatches, resourceAllowed, verifyPkce } from '@/lib/oauth/config';
import { corsPreflight, oauthError, oauthJson, readClientCredentials, readParams } from '@/lib/oauth/http';
import { clientSecretOk, consumeAuthCode, createGrant, getClient, rotateRefreshToken } from '@/lib/oauth/store';
import { clientIp, rateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

// Token endpoint (RFC 6749 §3.2): đổi mã cấp quyền (kèm PKCE) hoặc refresh token lấy access token.
export async function POST(req: Request) {
  const rl = rateLimit(`oauth-token:${clientIp(req)}`, 60, 60_000);
  if (!rl.ok) {
    return oauthError('temporarily_unavailable', 'Too many requests.', 429, { 'Retry-After': String(rl.retryAfter) });
  }
  const p = await readParams(req);
  const cred = readClientCredentials(req, p);
  const client = cred.clientId ? await getClient(cred.clientId) : undefined;
  if (!client || !clientSecretOk(client, cred.clientSecret)) {
    return oauthError(
      'invalid_client',
      'Client authentication failed.',
      401,
      cred.via === 'basic' ? { 'WWW-Authenticate': 'Basic realm="oauth"' } : undefined,
    );
  }

  if (p.grant_type === 'authorization_code') {
    if (!p.code || !p.code_verifier) return oauthError('invalid_request', 'code and code_verifier are required.');
    const code = await consumeAuthCode(p.code);
    if (!code || code.clientId !== client.id) return oauthError('invalid_grant', 'Invalid or expired code.');
    // redirect_uri phải trùng với lúc xin mã (OAuth 2.1: bắt buộc khi đã gửi ở bước authorize).
    if (p.redirect_uri !== undefined && !redirectUriMatches([code.redirectUri], p.redirect_uri)) {
      return oauthError('invalid_grant', 'redirect_uri mismatch.');
    }
    if (!verifyPkce(p.code_verifier, code.codeChallenge)) {
      return oauthError('invalid_grant', 'PKCE verification failed.');
    }
    if (!resourceAllowed(baseUrlFromHeaders(req.headers), p.resource)) {
      return oauthError('invalid_target', 'Unknown resource.');
    }
    // Kiểm lại quyền tại thời điểm đổi mã (người dùng có thể vừa bị hạ quyền / biz hạ gói).
    if ((await bizEligibility(code.bizId, code.userId)) !== 'ok') {
      return oauthError('invalid_grant', 'The user can no longer authorize this workspace.');
    }
    const tokens = await createGrant({
      clientId: client.id,
      clientName: client.name,
      bizId: code.bizId,
      userId: code.userId,
      scope: code.scope,
      resource: code.resource,
    });
    return oauthJson(tokens);
  }

  if (p.grant_type === 'refresh_token') {
    if (!p.refresh_token) return oauthError('invalid_request', 'refresh_token is required.');
    const r = await rotateRefreshToken(client.id, p.refresh_token);
    if (!r.ok) {
      return oauthError(
        'invalid_grant',
        r.reason === 'reused' ? 'Refresh token was already used; access revoked.' : 'Invalid or expired refresh token.',
      );
    }
    return oauthJson(r.tokens);
  }

  return oauthError('unsupported_grant_type', 'Supported: authorization_code, refresh_token.');
}

export const OPTIONS = corsPreflight;
