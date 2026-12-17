// OAuth 2.1 cho MCP server (/api/mcp): cho các client như Claude (custom connector), ChatGPT, Cursor
// tự đăng ký (Dynamic Client Registration), đưa người dùng tới trang đồng ý, rồi nhận access token
// gắn với MỘT biz. Theo đặc tả MCP Authorization (2025-06-18): RFC 9728 (protected resource metadata),
// RFC 8414 (authorization server metadata), RFC 7591 (DCR), PKCE S256 bắt buộc, RFC 7009 (revoke).
//
// File này: hằng số, metadata, kiểm tra redirect_uri, PKCE - hàm THUẦN để dễ test.
import { createHash } from 'node:crypto';

export const OAUTH_SCOPE = 'mcp';
export const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 giờ
export const REFRESH_TOKEN_TTL_SEC = 60 * 60 * 24 * 30; // 30 ngày, trượt theo mỗi lần làm mới
export const AUTH_CODE_TTL_SEC = 10 * 60; // 10 phút, dùng 1 lần

export const ACCESS_TOKEN_PREFIX = 'sgo_';
export const REFRESH_TOKEN_PREFIX = 'sgr_';

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

// Địa chỉ resource (MCP server) mà token cấp ra dùng được.
export const mcpResourceUrl = (base: string) => `${base}/api/mcp`;
export const protectedResourceMetadataUrl = (base: string) =>
  `${base}/.well-known/oauth-protected-resource/api/mcp`;

// RFC 9728 - client đọc để biết authorization server nào cấp token cho /api/mcp.
export function protectedResourceMetadata(base: string) {
  return {
    resource: mcpResourceUrl(base),
    authorization_servers: [base],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'SEO-GEO Platform MCP',
    resource_documentation: `${base}/api/mcp`,
  };
}

// RFC 8414 - các endpoint OAuth của app.
export function authorizationServerMetadata(base: string) {
  const authMethods = ['none', 'client_secret_post', 'client_secret_basic'];
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    revocation_endpoint: `${base}/api/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: authMethods,
    revocation_endpoint_auth_methods_supported: authMethods,
    scopes_supported: [OAUTH_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// Scheme nguy hiểm hoặc vô nghĩa cho redirect (chống XSS / mở file / chuyển hướng lạ).
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:']);

// redirect_uri hợp lệ khi đăng ký: https; http CHỈ cho loopback (app desktop/CLI, RFC 8252);
// hoặc scheme riêng của app native (vd cursor://...). Không cho fragment.
export function isAllowedRedirectUri(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return Boolean(u.hostname);
  if (u.protocol === 'http:') return LOOPBACK_HOSTS.has(u.hostname);
  if (BLOCKED_SCHEMES.has(u.protocol)) return false;
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
}

// redirect_uri trong request phải KHỚP CHÍNH XÁC một URI đã đăng ký. Ngoại lệ RFC 8252 §7.3:
// loopback http được đổi cổng (app CLI mở cổng ngẫu nhiên mỗi lần).
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let r: URL;
  try {
    r = new URL(requested);
  } catch {
    return false;
  }
  if (r.protocol !== 'http:' || !LOOPBACK_HOSTS.has(r.hostname)) return false;
  return registered.some((reg) => {
    try {
      const g = new URL(reg);
      return (
        g.protocol === 'http:' &&
        g.hostname === r.hostname &&
        g.pathname === r.pathname &&
        g.search === r.search
      );
    } catch {
      return false;
    }
  });
}

// PKCE (RFC 7636) - chỉ hỗ trợ S256.
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/; // base64url(sha256) = 43 ký tự, không padding

export const isValidCodeChallenge = (c: string) => CHALLENGE_RE.test(c);

export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER_RE.test(verifier)) return false;
  return pkceS256(verifier) === challenge;
}

// Thêm tham số vào redirect_uri (giữ query sẵn có của client).
export function withParams(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

// resource (RFC 8707) client gửi lên: chấp nhận URL MCP hoặc gốc app (bỏ dấu / cuối); khác → từ chối.
export function resourceAllowed(base: string, resource: string | undefined): boolean {
  if (!resource) return true;
  const r = resource.replace(/\/+$/, '');
  return r === mcpResourceUrl(base) || r === base;
}
