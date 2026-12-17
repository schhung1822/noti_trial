// Kho OAuth (TOÀN CỤC, như api-tokens: khi có token ta chưa biết biz nào). Qua json-store nên chạy
// được cả driver file lẫn prisma (JsonBlob). CHỈ lưu HASH của client secret / mã / token.
//  - oauth-clients.json : client đăng ký động (RFC 7591)
//  - oauth-codes.json   : mã cấp quyền (10 phút, dùng 1 lần)
//  - oauth-grants.json  : mỗi lần người dùng bấm "Cho phép" = 1 grant (access + refresh token)
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { globalFile } from '../data/biz-path';
import { mutateJson, readJson } from '../data/json-store';
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_SEC,
  AUTH_CODE_TTL_SEC,
  OAUTH_SCOPE,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_SEC,
  sha256Hex,
} from './config';

export type ClientAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface OAuthClient {
  id: string; // mcpc_<hex>
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  secretHash?: string; // chỉ khi authMethod khác 'none'
  createdAt: string;
  lastUsedAt?: string;
}

export interface OAuthCode {
  hash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  userId: string;
  bizId: string;
  scope: string;
  resource: string;
  expiresAt: number; // epoch ms
}

export interface OAuthGrant {
  id: string; // grt_<hex>
  clientId: string;
  clientName: string;
  bizId: string;
  userId: string;
  scope: string;
  resource: string;
  accessHash: string;
  accessExpiresAt: number;
  refreshHash: string;
  refreshExpiresAt: number;
  prevRefreshHash?: string; // refresh token vừa bị thay - dùng lại = dấu hiệu bị đánh cắp
  createdAt: string;
  lastUsedAt?: string;
  revoked?: boolean;
}

// Bản công khai cho UI quản lý biz.
export interface OAuthGrantPublic {
  id: string;
  clientName: string;
  userId: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface IssuedTokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const CLIENTS = 'oauth-clients.json';
const CODES = 'oauth-codes.json';
const GRANTS = 'oauth-grants.json';

const MAX_CLIENTS = 5000;
const MAX_GRANTS_PER_BIZ = 50;
const TOUCH_EVERY_MS = 5 * 60_000; // ghi lastUsedAt tối đa 5 phút/lần (tránh ghi mỗi request)

const rand = (bytes: number) => randomBytes(bytes).toString('hex');

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

// ─────────────────────────────── Client ───────────────────────────────

export async function registerClient(input: {
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
}): Promise<{ client: OAuthClient; secret?: string }> {
  const secret = input.authMethod === 'none' ? undefined : 'mcps_' + rand(24);
  const client: OAuthClient = {
    id: 'mcpc_' + rand(12),
    name: input.name,
    redirectUris: input.redirectUris,
    authMethod: input.authMethod,
    secretHash: secret ? sha256Hex(secret) : undefined,
    createdAt: new Date().toISOString(),
  };
  await mutateJson<OAuthClient[], void>(globalFile(CLIENTS), [], (rows) => {
    let next = [...rows, client];
    // Giới hạn kích thước (DCR mở cho mọi người): bỏ client cũ nhất CHƯA từng dùng trước.
    if (next.length > MAX_CLIENTS) {
      const unused = next.filter((c) => !c.lastUsedAt && c.id !== client.id);
      const drop = new Set(unused.slice(0, next.length - MAX_CLIENTS).map((c) => c.id));
      next = next.filter((c) => !drop.has(c.id));
      if (next.length > MAX_CLIENTS) next = next.slice(next.length - MAX_CLIENTS);
    }
    return [next, undefined];
  });
  return { client, secret };
}

export async function getClient(id: string): Promise<OAuthClient | undefined> {
  if (!id || id.length > 100) return undefined;
  return (await readJson<OAuthClient[]>(globalFile(CLIENTS), [])).find((c) => c.id === id);
}

// Xác thực client ở token/revoke endpoint. Client công khai ('none') không cần secret.
export function clientSecretOk(client: OAuthClient, secret: string | undefined): boolean {
  if (client.authMethod === 'none') return true;
  if (!secret || !client.secretHash) return false;
  return safeEqualHex(sha256Hex(secret), client.secretHash);
}

// ─────────────────────────────── Mã cấp quyền ───────────────────────────────

export async function createAuthCode(input: Omit<OAuthCode, 'hash' | 'expiresAt'>): Promise<string> {
  const code = 'mcpa_' + rand(24);
  const now = Date.now();
  const rec: OAuthCode = { ...input, hash: sha256Hex(code), expiresAt: now + AUTH_CODE_TTL_SEC * 1000 };
  await mutateJson<OAuthCode[], void>(globalFile(CODES), [], (rows) => [
    [...rows.filter((r) => r.expiresAt > now), rec],
    undefined,
  ]);
  return code;
}

// Lấy và XÓA mã (atomic) → mã chỉ dùng được 1 lần kể cả khi 2 request đến cùng lúc.
export async function consumeAuthCode(code: string): Promise<OAuthCode | null> {
  if (!code || code.length > 200) return null;
  const h = sha256Hex(code);
  const now = Date.now();
  return mutateJson<OAuthCode[], OAuthCode | null>(globalFile(CODES), [], (rows) => {
    const found = rows.find((r) => r.hash === h) ?? null;
    const rest = rows.filter((r) => r.hash !== h && r.expiresAt > now);
    return [rest, found && found.expiresAt > now ? found : null];
  });
}

// ─────────────────────────────── Grant / token ───────────────────────────────

function newTokens() {
  const access = ACCESS_TOKEN_PREFIX + rand(24);
  const refresh = REFRESH_TOKEN_PREFIX + rand(24);
  const now = Date.now();
  return {
    access,
    refresh,
    fields: {
      accessHash: sha256Hex(access),
      accessExpiresAt: now + ACCESS_TOKEN_TTL_SEC * 1000,
      refreshHash: sha256Hex(refresh),
      refreshExpiresAt: now + REFRESH_TOKEN_TTL_SEC * 1000,
    },
  };
}

function issued(access: string, refresh: string, scope: string): IssuedTokens {
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SEC, refresh_token: refresh, scope };
}

const alive = (g: OAuthGrant, now: number) => !g.revoked && g.refreshExpiresAt > now;

export async function createGrant(input: {
  clientId: string;
  clientName: string;
  bizId: string;
  userId: string;
  scope?: string;
  resource: string;
}): Promise<IssuedTokens> {
  const t = newTokens();
  const scope = input.scope || OAUTH_SCOPE;
  const grant: OAuthGrant = {
    id: 'grt_' + rand(8),
    clientId: input.clientId,
    clientName: input.clientName,
    bizId: input.bizId,
    userId: input.userId,
    scope,
    resource: input.resource,
    ...t.fields,
    createdAt: new Date().toISOString(),
  };
  const now = Date.now();
  await mutateJson<OAuthGrant[], void>(globalFile(GRANTS), [], (rows) => {
    // Bỏ grant đã hết hạn/thu hồi. Cùng client + biz + user cấp lại → grant cũ thay bằng grant mới.
    let next = rows.filter(
      (g) =>
        alive(g, now) &&
        !(g.clientId === input.clientId && g.bizId === input.bizId && g.userId === input.userId),
    );
    next.push(grant);
    const ofBiz = next.filter((g) => g.bizId === input.bizId);
    if (ofBiz.length > MAX_GRANTS_PER_BIZ) {
      const drop = new Set(ofBiz.slice(0, ofBiz.length - MAX_GRANTS_PER_BIZ).map((g) => g.id));
      next = next.filter((g) => !drop.has(g.id));
    }
    return [next, undefined];
  });
  await touchClient(input.clientId);
  return issued(t.access, t.refresh, scope);
}

export type RefreshResult =
  | { ok: true; tokens: IssuedTokens; grant: OAuthGrant }
  | { ok: false; reason: 'invalid' | 'reused' };

// Đổi refresh token (xoay vòng: refresh cũ hết hiệu lực). Refresh CŨ bị dùng lại → thu hồi cả grant.
export async function rotateRefreshToken(clientId: string, refresh: string): Promise<RefreshResult> {
  if (!refresh || refresh.length > 200) return { ok: false, reason: 'invalid' };
  const h = sha256Hex(refresh);
  const now = Date.now();
  return mutateJson<OAuthGrant[], RefreshResult>(globalFile(GRANTS), [], (rows) => {
    const reused = rows.find((g) => g.prevRefreshHash === h && g.clientId === clientId && !g.revoked);
    if (reused) {
      reused.revoked = true;
      return [rows, { ok: false, reason: 'reused' }];
    }
    const g = rows.find((x) => x.refreshHash === h);
    if (!g || g.clientId !== clientId || !alive(g, now)) return [rows, { ok: false, reason: 'invalid' }];
    const t = newTokens();
    g.prevRefreshHash = g.refreshHash;
    Object.assign(g, t.fields);
    g.lastUsedAt = new Date().toISOString();
    return [rows, { ok: true, tokens: issued(t.access, t.refresh, g.scope), grant: { ...g } }];
  });
}

// Tra access token → grant còn hiệu lực (chưa thu hồi, chưa hết hạn).
export async function resolveAccessToken(token: string): Promise<OAuthGrant | null> {
  if (!token.startsWith(ACCESS_TOKEN_PREFIX) || token.length > 200) return null;
  const h = sha256Hex(token);
  const now = Date.now();
  const rows = await readJson<OAuthGrant[]>(globalFile(GRANTS), []);
  const g = rows.find((x) => safeEqualHex(x.accessHash, h));
  if (!g || g.revoked || g.accessExpiresAt <= now) return null;
  return g;
}

// Cập nhật lastUsedAt (best-effort, tối đa 5 phút/lần).
export async function touchGrant(g: OAuthGrant): Promise<void> {
  if (g.lastUsedAt && Date.now() - Date.parse(g.lastUsedAt) < TOUCH_EVERY_MS) return;
  await mutateJson<OAuthGrant[], void>(globalFile(GRANTS), [], (rows) => {
    const x = rows.find((r) => r.id === g.id);
    if (x) x.lastUsedAt = new Date().toISOString();
    return [rows, undefined];
  }).catch(() => {});
}

async function touchClient(id: string): Promise<void> {
  await mutateJson<OAuthClient[], void>(globalFile(CLIENTS), [], (rows) => {
    const c = rows.find((r) => r.id === id);
    if (c) c.lastUsedAt = new Date().toISOString();
    return [rows, undefined];
  }).catch(() => {});
}

// RFC 7009: thu hồi theo access HOẶC refresh token. clientId (nếu có) phải khớp chủ grant.
export async function revokeByToken(token: string, clientId?: string): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const h = sha256Hex(token);
  return mutateJson<OAuthGrant[], boolean>(globalFile(GRANTS), [], (rows) => {
    const g = rows.find((x) => x.accessHash === h || x.refreshHash === h);
    if (!g || (clientId && g.clientId !== clientId)) return [rows, false];
    g.revoked = true;
    return [rows, true];
  });
}

// ─────────────────────────────── Quản lý theo biz ───────────────────────────────

export async function listGrantsForBiz(bizId: string): Promise<OAuthGrantPublic[]> {
  const now = Date.now();
  return (await readJson<OAuthGrant[]>(globalFile(GRANTS), []))
    .filter((g) => g.bizId === bizId && alive(g, now))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((g) => ({ id: g.id, clientName: g.clientName, userId: g.userId, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt }));
}

// Thu hồi grant - CHỈ khi grant thuộc đúng biz (chống thu hồi chéo biz).
export async function revokeGrant(bizId: string, grantId: string): Promise<boolean> {
  return mutateJson<OAuthGrant[], boolean>(globalFile(GRANTS), [], (rows) => {
    const g = rows.find((x) => x.id === grantId && x.bizId === bizId);
    if (!g || g.revoked) return [rows, false];
    g.revoked = true;
    return [rows, true];
  });
}
