'use client';

import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  Card,
  Divider,
  Icon,
  InlineGrid,
  InlineStack,
  Modal,
  Page,
  ProgressBar,
  Spinner,
  Text,
  TextField,
} from '@shopify/polaris';
import { CheckIcon } from '@shopify/polaris-icons';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { contactCycles, type ContactCycle, type Plan, type PlanId } from '@/lib/billing/plans';
import { SUB_STATUS_TONE, type SubStatus } from '@/lib/billing/order-ui';

// Đọc UTM từ URL, lưu localStorage để giữ khi điều hướng nội bộ. Trả object utm (có thể rỗng).
function readUtm(): Record<string, string> {
  try {
    const q = new URLSearchParams(window.location.search);
    const keys = ['source', 'medium', 'campaign', 'content', 'term'];
    const fromUrl: Record<string, string> = {};
    for (const k of keys) {
      const v = q.get(`utm_${k}`);
      if (v) fromUrl[k] = v.slice(0, 120);
    }
    if (Object.keys(fromUrl).length) {
      window.localStorage.setItem('utm', JSON.stringify(fromUrl));
      return fromUrl;
    }
    const saved = window.localStorage.getItem('utm');
    return saved ? (JSON.parse(saved) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

interface Me {
  planId: PlanId;
  plan?: Plan;
  sub: {
    status: string;
    trialEndsAt?: string;
    currentPeriodEnd?: string;
    billingCycle: string;
    overageArticles: number;
    unlimitedArticles?: boolean;
  } | null;
  quota: { articlesUsed: number; articlesCap: number; over: boolean } | null;
  lastPayment?: { paidAt?: string | null; plan?: string | null; months?: number | null; total: number; currency: string } | null;
  isSuperadmin: boolean;
}

export default function BillingPage() {
  const t = useTranslations('billing');
  const locale = useLocale();
  const [me, setMe] = useState<Me | null>(null);
  // Bắt đầu = null (đang tải) → KHÔNG hiện giá mặc định có thể lệch với giá admin đã cấu hình.
  const [plans, setPlans] = useState<Record<PlanId, Plan> | null>(null);

  // ─── Đăng ký GÓI LIÊN HỆ: chọn chu kỳ → điền form → lưu DB + thông báo cho đội sales ───
  const cycles = useMemo(() => contactCycles(), []);
  const [utm, setUtm] = useState<Record<string, string>>({});
  // Chu kỳ đang đăng ký (null = popup đóng).
  const [reqCycle, setReqCycle] = useState<ContactCycle | null>(null);
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    company: '',
    website: '',
    note: '',
  });
  const [reqBusy, setReqBusy] = useState(false);
  const [reqErr, setReqErr] = useState<string | null>(null);
  const [reqDone, setReqDone] = useState(false);
  // Yêu cầu gần nhất đã gửi (hiện banner "đang chờ liên hệ").
  const [lastReq, setLastReq] = useState<{ months: number; createdAt: string } | null>(null);

  const setField = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  function openRequest(cycle: ContactCycle) {
    setReqCycle(cycle);
    setReqErr(null);
    setReqDone(false);
  }
  function closeRequest() {
    setReqCycle(null);
    setReqDone(false);
  }

  async function submitRequest() {
    if (!reqCycle) return;
    setReqBusy(true);
    setReqErr(null);
    try {
      const r = await fetch('/api/billing/plan-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          months: reqCycle.months,
          name: form.name.trim(),
          email: form.email.trim(),
          phone: form.phone.trim(),
          company: form.company.trim() || undefined,
          website: form.website.trim() || undefined,
          note: form.note.trim() || undefined,
          locale,
          utm: Object.keys(utm).length ? utm : undefined,
        }),
      });
      const d = await r.json().catch(() => null);
      if (r.ok) {
        setReqDone(true);
        setLastReq({ months: reqCycle.months, createdAt: d?.request?.createdAt ?? new Date().toISOString() });
      } else {
        setReqErr(d?.error ?? t('reqErr'));
      }
    } catch {
      setReqErr(t('reqErr'));
    } finally {
      setReqBusy(false);
    }
  }

  // Bắt buộc: tên + email + số điện thoại (đủ để sales liên hệ lại).
  const formValid =
    form.name.trim().length > 0 &&
    /^\S+@\S+\.\S+$/.test(form.email.trim()) &&
    form.phone.trim().length >= 6;

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/billing/me');
      if (res.ok) setMe(await res.json());
      const pr = await fetch('/api/billing/plans');
      // Chỉ đặt khi có dữ liệu thật; lỗi mạng → giữ trạng thái trước (không tụt về giá mặc định).
      if (pr.ok) {
        const pj = await pr.json().catch(() => null);
        if (pj?.plans) setPlans(pj.plans);
      }
      const rq = await fetch('/api/billing/plan-request');
      if (rq.ok) {
        const rj = await rq.json().catch(() => null);
        if (rj?.request) setLastReq({ months: rj.request.months, createdAt: rj.request.createdAt });
      }
    })();
  }, []);

  useEffect(() => {
    setUtm(readUtm());
  }, []);

  const nf = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  // Giá gói Liên hệ báo bằng VND cho mọi ngôn ngữ (bảng giá bán hàng chốt theo VND).
  const vnd = (n: number) => `${nf.format(n)}đ`;
  const lim = (n: number) => (n >= 999999 ? '∞' : nf.format(n));
  const fmtDate = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(locale);
  };
  // 1 dòng "nhãn — giá trị" trong thẻ chi tiết gói.
  const detailRow = (label: string, value: string) => (
    <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
      <Text as="span" tone="subdued" variant="bodySm">
        {label}
      </Text>
      <Text as="span" variant="bodySm" fontWeight="medium">
        {value}
      </Text>
    </InlineStack>
  );

  const featureLines = (p: Plan) => {
    const f = p.features;
    return [
      t('feat.articles', { n: lim(p.articlesPerMonth) }),
      // Báo cáo Social: gói không bật đủ kênh → ghi rõ chỉ fanpage Facebook.
      f.socialAllChannels
        ? t('feat.socialReports', { n: lim(p.socialReportsPerMonth) })
        : t('feat.socialReportsFbOnly', { n: lim(p.socialReportsPerMonth) }),
      t('feat.seats', { n: lim(p.maxSeats) }),
      t('feat.biz', { n: lim(p.maxBiz) }),
      f.approval ? t('feat.approval') : null,
      f.brandVoice ? t('feat.brandVoice') : null,
      f.api ? t('feat.api') : null,
      f.factCheck ? t('feat.factCheck') : null,
      f.humanize ? t('feat.humanize') : null,
      f.whiteLabel ? t('feat.whiteLabel') : null,
    ].filter(Boolean) as string[];
  };

  return (
    <Page title={t('title')} subtitle={t('subtitle')}>
      <BlockStack gap="500">
        {/* Gói hiện tại + usage */}
        {me == null ? (
          <Box padding="400">
            <Spinner size="small" />
          </Box>
        ) : (
          <Card>
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" wrap gap="200">
                <InlineStack gap="200" blockAlign="center">
                  <Text as="h2" variant="headingSm">
                    {t('currentPlan')}:
                  </Text>
                  <Badge tone="success">{t(`plan.${me.planId}`)}</Badge>
                  {me.sub?.status === 'trialing' ? (
                    <Badge tone="attention">
                      {me.sub.trialEndsAt
                        ? t('trialEnds', { date: new Date(me.sub.trialEndsAt).toLocaleDateString() })
                        : t('trial')}
                    </Badge>
                  ) : null}
                </InlineStack>
                {me.isSuperadmin ? (
                  <Button url={`/${locale}/admin`} variant="plain">
                    {t('adminLink')}
                  </Button>
                ) : null}
              </InlineStack>

              {me.quota ? (
                <BlockStack gap="150">
                  <ProgressBar
                    progress={
                      me.quota.articlesCap < 0
                        ? 0
                        : Math.min(100, Math.round((me.quota.articlesUsed / Math.max(1, me.quota.articlesCap)) * 100))
                    }
                    tone={me.quota.over ? 'critical' : 'primary'}
                    size="small"
                  />
                  <Text as="span" variant="bodySm" tone={me.quota.over ? 'critical' : 'subdued'}>
                    {me.quota.articlesCap < 0
                      ? t('usageUnlimited', { used: nf.format(me.quota.articlesUsed) })
                      : t('usage', {
                          used: nf.format(me.quota.articlesUsed),
                          cap: nf.format(me.quota.articlesCap),
                        })}
                  </Text>
                </BlockStack>
              ) : null}
            </BlockStack>
          </Card>
        )}

        {/* Chi tiết gói cước hiện tại: trạng thái, chu kỳ, ngày thanh toán/hết hạn, tài nguyên. */}
        {me && me.sub ? (
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingSm">
                {t('detailsTitle')}
              </Text>
              <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
                <BlockStack gap="200">
                  <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                    <Text as="span" tone="subdued" variant="bodySm">
                      {t('statusLabel')}
                    </Text>
                    <Badge tone={SUB_STATUS_TONE[me.sub.status as SubStatus]}>
                      {t(`status_${me.sub.status}`)}
                    </Badge>
                  </InlineStack>
                  {/* Chu kỳ chỉ có nghĩa với gói TRẢ PHÍ: free/dùng thử/liên hệ không có chu kỳ. */}
                  {me.planId !== 'free' && me.planId !== 'trial' && me.planId !== 'enterprise'
                    ? detailRow(t('cycleLabel'), t(`cycle_${me.sub.billingCycle}`))
                    : null}
                  {me.lastPayment?.paidAt
                    ? detailRow(t('lastPaymentAt'), fmtDate(me.lastPayment.paidAt))
                    : null}
                  {detailRow(
                    t('expiresAt'),
                    me.planId === 'free' || me.planId === 'enterprise'
                      ? t('noExpiry')
                      : me.sub.status === 'trialing'
                        ? fmtDate(me.sub.trialEndsAt)
                        : fmtDate(me.sub.currentPeriodEnd),
                  )}
                </BlockStack>
                <BlockStack gap="200">
                  <Text as="h3" variant="headingXs" tone="subdued">
                    {t('resourcesTitle')}
                  </Text>
                  {me.quota
                    ? detailRow(
                        t('resArticles'),
                        me.quota.articlesCap < 0
                          ? '∞'
                          : `${nf.format(me.quota.articlesUsed)} / ${nf.format(me.quota.articlesCap)}`,
                      )
                    : null}
                  {me.plan ? detailRow(t('resSocial'), lim(me.plan.socialReportsPerMonth)) : null}
                  {me.plan ? detailRow(t('resBiz'), lim(me.plan.maxBiz)) : null}
                  {me.plan ? detailRow(t('resSeats'), lim(me.plan.maxSeats)) : null}
                  {me.plan ? detailRow(t('resCms'), lim(me.plan.maxCmsConnections)) : null}
                  {me.sub.overageArticles > 0
                    ? detailRow(t('resOverage'), `+${nf.format(me.sub.overageArticles)}`)
                    : null}
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Card>
        ) : null}

        {/* ── BẢNG GIÁ GÓI LIÊN HỆ ──
          Chỉ còn MỘT gói (Liên hệ), bán theo 3 chu kỳ 3/6/12 tháng. Mỗi chu kỳ là một thẻ có giá +
          nút "Đăng ký gói" → popup điền thông tin (không thanh toán tại chỗ; sales liên hệ lại).
          .plan-grid ép thẻ cao 100% để nút ghim đáy & THẲNG HÀNG. */}
        {plans == null ? (
          <Box padding="400">
            <Spinner size="small" />
          </Box>
        ) : (
          <BlockStack gap="300">
            <BlockStack gap="100">
              <Text as="h2" variant="headingMd">
                {t('contactPlanTitle')}
              </Text>
              <Text as="p" tone="subdued" variant="bodySm">
                {t('contactPlanSubtitle')}
              </Text>
            </BlockStack>

            {/* Đã gửi yêu cầu trước đó → nhắc để khách không gửi trùng. */}
            {lastReq ? (
              <Banner tone="info">
                {t('reqPending', {
                  n: lastReq.months,
                  date: fmtDate(lastReq.createdAt),
                })}
              </Banner>
            ) : null}

            <div className="plan-grid">
              <InlineGrid columns={{ xs: 1, sm: 1, md: 3 }} gap="300">
                {cycles.map((c) => (
                  <div
                    key={c.months}
                    className={`plan-card${c.featured ? ' plan-card--featured' : ''}`}
                  >
                    <div className="plan-card__body">
                      <BlockStack gap="200">
                        <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                          <Text as="h3" variant="headingSm">
                            {t('cyclePlanTitle', { n: c.months })}
                          </Text>
                          {c.featured ? <Badge tone="success">{t('featuredBadge')}</Badge> : null}
                        </InlineStack>
                        <Text as="span" variant="headingLg">
                          {vnd(c.priceVnd)}
                        </Text>
                        <Text as="span" variant="bodySm" tone="subdued">
                          {t('perMonthApprox', { amount: vnd(c.perMonthVnd) })}
                        </Text>
                        {c.savePct > 0 ? (
                          <InlineStack gap="150" blockAlign="center" wrap>
                            <Badge tone="attention">{t('saveBadge', { pct: c.savePct })}</Badge>
                            <Text as="span" variant="bodySm" tone="subdued">
                              <s>{vnd(c.listPriceVnd)}</s>
                            </Text>
                          </InlineStack>
                        ) : (
                          <Text as="span" variant="bodySm" tone="subdued">
                            {t('standardPrice')}
                          </Text>
                        )}
                        <Divider />
                        <BlockStack gap="100">
                          {featureLines(plans.enterprise).map((line, i) => (
                            <Text as="span" variant="bodySm" key={i}>
                              • {line}
                            </Text>
                          ))}
                        </BlockStack>
                      </BlockStack>
                    </div>
                    <div className="plan-card__foot">
                      <Button
                        variant={c.featured ? 'primary' : 'secondary'}
                        fullWidth
                        onClick={() => openRequest(c)}
                      >
                        {t('registerPlan')}
                      </Button>
                    </div>
                  </div>
                ))}
              </InlineGrid>
            </div>
          </BlockStack>
        )}

        {/* Popup ĐĂNG KÝ GÓI: điền thông tin liên hệ → lưu DB + thông báo cho đội sales.
          KHÔNG thu tiền ở đây (gói Liên hệ chốt qua tư vấn). */}
        <Modal
          open={!!reqCycle}
          onClose={closeRequest}
          title={reqCycle ? t('reqTitle', { n: reqCycle.months }) : ''}
          secondaryActions={[{ content: t('close'), onAction: closeRequest }]}
        >
          <Modal.Section>
            {reqDone ? (
              /* Đã gửi xong → xác nhận, không hiện lại form (tránh gửi trùng). */
              <Box paddingBlock="400">
                <BlockStack gap="400" inlineAlign="center">
                  <span
                    style={{
                      width: 72,
                      height: 72,
                      borderRadius: '50%',
                      background: 'var(--p-color-bg-fill-success-secondary, #d7f0e0)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    aria-hidden
                  >
                    <span style={{ display: 'inline-flex', transform: 'scale(1.9)' }}>
                      <Icon source={CheckIcon} tone="success" />
                    </span>
                  </span>
                  <BlockStack gap="150" inlineAlign="center">
                    <Text as="p" variant="headingLg" alignment="center">
                      {t('reqSuccessTitle')}
                    </Text>
                    <Text as="p" tone="subdued" alignment="center">
                      {t('reqSuccessBody')}
                    </Text>
                  </BlockStack>
                  <Button variant="primary" size="large" fullWidth onClick={closeRequest}>
                    {t('close')}
                  </Button>
                </BlockStack>
              </Box>
            ) : (
              <BlockStack gap="300">
                {reqErr ? <Banner tone="critical">{reqErr}</Banner> : null}
                {reqCycle ? (
                  <Banner tone="info">
                    {t('reqSelected', {
                      n: reqCycle.months,
                      amount: vnd(reqCycle.priceVnd),
                    })}
                  </Banner>
                ) : null}
                <TextField
                  label={t('reqName')}
                  value={form.name}
                  onChange={setField('name')}
                  autoComplete="name"
                  requiredIndicator
                />
                <TextField
                  label={t('reqEmail')}
                  type="email"
                  value={form.email}
                  onChange={setField('email')}
                  autoComplete="email"
                  requiredIndicator
                />
                <TextField
                  label={t('phoneLabel')}
                  type="tel"
                  value={form.phone}
                  onChange={setField('phone')}
                  autoComplete="tel"
                  placeholder={t('phonePlaceholder')}
                  requiredIndicator
                />
                <TextField
                  label={t('reqCompany')}
                  value={form.company}
                  onChange={setField('company')}
                  autoComplete="organization"
                />
                <TextField
                  label={t('reqWebsite')}
                  value={form.website}
                  onChange={setField('website')}
                  autoComplete="url"
                  placeholder="https://"
                />
                <TextField
                  label={t('reqNote')}
                  value={form.note}
                  onChange={setField('note')}
                  autoComplete="off"
                  multiline={3}
                />
                <Button
                  variant="primary"
                  loading={reqBusy}
                  disabled={!formValid}
                  onClick={() => void submitRequest()}
                >
                  {t('reqSubmit')}
                </Button>
                <Text as="p" tone="subdued" variant="bodySm">
                  {t('reqHint')}
                </Text>
              </BlockStack>
            )}
          </Modal.Section>
        </Modal>
      </BlockStack>
    </Page>
  );
}
