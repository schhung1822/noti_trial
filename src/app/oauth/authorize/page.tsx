import type { Metadata } from 'next';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { OAuthConsent, OAuthError } from '@/components/OAuthConsent';
import { pickHomeLocale } from '@/app/home-strings';
import { getCurrentUser } from '@/lib/auth/current';
import { baseUrlFromHeaders } from '@/lib/base-url';
import { AUTHORIZE_PARAM_KEYS, checkAuthorizeRequest, eligibleBizes, type AuthorizeParams } from '@/lib/oauth/authorize';
import { ensureMigrated } from '@/lib/store/biz';

// Trang đồng ý cấp quyền OAuth (authorization_endpoint) cho MCP client như Claude, ChatGPT, Cursor.
// Nằm NGOÀI [locale] (URL cố định cho metadata OAuth) → tự chọn ngôn ngữ theo ?lang / cookie
// NEXT_LOCALE / Accept-Language, chuỗi lấy từ src/messages/{locale}.json (namespace "oauth").
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { robots: { index: false, follow: false } };

async function translator(lang?: string) {
  const [c, h] = await Promise.all([cookies(), headers()]);
  const locale = pickHomeLocale(lang, c.get('NEXT_LOCALE')?.value, h.get('accept-language') ?? undefined);
  const messages = (await import(`@/messages/${locale}.json`)).default as AbstractIntlMessages;
  // Message nạp động nên không suy được kiểu key/placeholder → khai kiểu hàm dịch tối giản.
  const t = createTranslator({ locale, messages, namespace: 'oauth' }) as unknown as (
    key: string,
    values?: Record<string, string>,
  ) => string;
  return { locale, t };
}

export default async function OAuthAuthorizePage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const params: AuthorizeParams = {};
  for (const k of AUTHORIZE_PARAM_KEYS) {
    const v = one(sp[k]);
    if (v !== undefined) params[k] = v.slice(0, 2000);
  }

  const { t } = await translator(one(sp.lang));
  const base = baseUrlFromHeaders(await headers());
  const chk = await checkAuthorizeRequest(params, base);
  if (!chk.ok) {
    if (!chk.fatal) redirect(chk.redirect);
    return (
      <OAuthError
        title={t('errorTitle')}
        message={chk.code === 'invalid_client' ? t('errInvalidClient') : t('errInvalidRedirect')}
      />
    );
  }

  // Chưa đăng nhập → qua /login rồi quay lại đúng trang này (giữ nguyên tham số OAuth).
  const user = await getCurrentUser();
  if (!user) {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${qs}`)}`);
  }

  await ensureMigrated();
  const bizes = await eligibleBizes(user.id);
  const redirectHost = (() => {
    const u = new URL(chk.redirectUri);
    return u.host || u.protocol.replace(/:$/, '');
  })();

  return (
    <OAuthConsent
      params={params}
      bizes={bizes}
      strings={{
        title: t('title', { app: chk.client.name }),
        signedInAs: t('signedInAs', { email: user.email }),
        switchAccount: t('switchAccount'),
        bizLabel: t('bizLabel'),
        canTitle: t('canTitle'),
        can: [t('canRead'), t('canScore'), t('canDraft'), t('canActions')],
        cannotTitle: t('cannotTitle'),
        cannot: [t('cannotDelete'), t('cannotEdit')],
        redirectNote: t('redirectNote', { host: redirectHost }),
        trustNote: t('trustNote'),
        allow: t('allow'),
        deny: t('deny'),
        noBizTitle: t('noBizTitle'),
        noBizBody: t('noBizBody'),
        errGeneric: t('errGeneric'),
      }}
    />
  );
}
