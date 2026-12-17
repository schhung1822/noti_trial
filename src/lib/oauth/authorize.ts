// Kiểm tra yêu cầu cấp quyền (authorization request) + điều kiện biz. Dùng chung cho trang đồng ý
// (/oauth/authorize) và API nhận quyết định (POST /api/oauth/authorize) - kiểm lại ở server mỗi lần.
import { bizHasFeature } from '../billing/entitlement';
import { getBiz, listBizesForUser, memberRole } from '../store/biz';
import {
  OAUTH_SCOPE,
  isValidCodeChallenge,
  mcpResourceUrl,
  redirectUriMatches,
  resourceAllowed,
  withParams,
} from './config';
import { getClient, type OAuthClient } from './store';

export type AuthorizeParams = {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  resource?: string;
};

export const AUTHORIZE_PARAM_KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'scope',
  'state',
  'resource',
] as const;

export type AuthorizeCheck =
  | {
      ok: true;
      client: OAuthClient;
      redirectUri: string;
      codeChallenge: string;
      scope: string;
      state?: string;
      resource: string;
    }
  // Lỗi khi CHƯA tin được redirect_uri → hiện trang lỗi, KHÔNG chuyển hướng (chống open redirect).
  | { ok: false; fatal: true; code: 'invalid_client' | 'invalid_redirect_uri' }
  // Lỗi sau khi redirect_uri đã hợp lệ → trả lỗi về client theo chuẩn OAuth.
  | { ok: false; fatal: false; redirect: string };

export function errorRedirect(
  redirectUri: string,
  base: string,
  error: string,
  description: string,
  state?: string,
): string {
  return withParams(redirectUri, { error, error_description: description, state, iss: base });
}

export async function checkAuthorizeRequest(p: AuthorizeParams, base: string): Promise<AuthorizeCheck> {
  const client = p.client_id ? await getClient(p.client_id) : undefined;
  if (!client) return { ok: false, fatal: true, code: 'invalid_client' };

  // Thiếu redirect_uri chỉ chấp nhận khi client đăng ký đúng 1 URI.
  const redirectUri = p.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) {
    return { ok: false, fatal: true, code: 'invalid_redirect_uri' };
  }

  const fail = (error: string, description: string): AuthorizeCheck => ({
    ok: false,
    fatal: false,
    redirect: errorRedirect(redirectUri, base, error, description, p.state),
  });

  if (p.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported.');
  if (!p.code_challenge || !isValidCodeChallenge(p.code_challenge)) {
    return fail('invalid_request', 'PKCE code_challenge is required.');
  }
  if ((p.code_challenge_method ?? 'plain') !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be S256.');
  }
  // Server chỉ có một scope 'mcp' và luôn cấp đúng scope đó. Scope client gửi kèm bị bỏ qua (nhiều
  // client gửi scope mặc định của chúng); token trả về ghi rõ scope thực tế.
  if (!resourceAllowed(base, p.resource)) {
    return fail('invalid_target', 'Unknown resource.');
  }
  if (p.state && p.state.length > 1000) return fail('invalid_request', 'state is too long.');

  return {
    ok: true,
    client,
    redirectUri,
    codeChallenge: p.code_challenge,
    scope: OAUTH_SCOPE,
    state: p.state,
    resource: mcpResourceUrl(base),
  };
}

// Người dùng cấp được quyền cho biz nào: là CHỦ hoặc QUẢN TRỊ (như tạo API token), biz không bị
// tạm khóa, và gói của biz có tính năng API.
export type BizEligibility = 'ok' | 'not_manager' | 'suspended' | 'no_api';

export async function bizEligibility(bizId: string, userId: string): Promise<BizEligibility> {
  const role = await memberRole(bizId, userId);
  if (role !== 'owner' && role !== 'admin') return 'not_manager';
  if ((await getBiz(bizId))?.suspended) return 'suspended';
  if (!(await bizHasFeature(bizId, 'api'))) return 'no_api';
  return 'ok';
}

export async function eligibleBizes(userId: string): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  for (const b of await listBizesForUser(userId)) {
    if ((await bizEligibility(b.id, userId)) === 'ok') out.push({ id: b.id, name: b.name });
  }
  return out;
}
