import { redirect } from 'next/navigation';
import type { Locale } from '@/i18n/config';

export default async function LocaleIndex(props: { params: Promise<{ locale: Locale }> }) {
  const params = await props.params;

  const {
    locale
  } = params;

  redirect(`/${locale}/dashboard`);
}
