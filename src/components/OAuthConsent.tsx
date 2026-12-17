'use client';

import { Banner, BlockStack, Box, Button, Card, Icon, InlineStack, Select, Text } from '@shopify/polaris';
import { CheckIcon, LockIcon, XIcon } from '@shopify/polaris-icons';
import { useState, type ReactNode } from 'react';
import { PolarisProvider } from '@/components/PolarisProvider';

// Màn đồng ý cấp quyền OAuth cho MCP client. Chuỗi đã dịch sẵn ở server (src/app/oauth/authorize).

export interface OAuthConsentStrings {
  title: string;
  signedInAs: string;
  switchAccount: string;
  bizLabel: string;
  canTitle: string;
  can: string[];
  cannotTitle: string;
  cannot: string[];
  redirectNote: string;
  trustNote: string;
  allow: string;
  deny: string;
  noBizTitle: string;
  noBizBody: string;
  errGeneric: string;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <PolarisProvider>
      <div style={{ minHeight: '100vh', display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
        <div style={{ width: '100%', maxWidth: 480 }}>{children}</div>
      </div>
    </PolarisProvider>
  );
}

function Line({ icon, tone, text }: { icon: typeof CheckIcon; tone: 'success' | 'critical'; text: string }) {
  return (
    <InlineStack gap="200" wrap={false} blockAlign="start">
      <div style={{ flexShrink: 0 }}>
        <Icon source={icon} tone={tone} />
      </div>
      <Text as="span" variant="bodyMd">
        {text}
      </Text>
    </InlineStack>
  );
}

export function OAuthError({ title, message }: { title: string; message: string }) {
  return (
    <Shell>
      <Card>
        <Banner tone="critical" title={title}>
          <p>{message}</p>
        </Banner>
      </Card>
    </Shell>
  );
}

export function OAuthConsent({
  params,
  bizes,
  strings: s,
}: {
  params: Record<string, string | undefined>;
  bizes: { id: string; name: string }[];
  strings: OAuthConsentStrings;
}) {
  const [bizId, setBizId] = useState(bizes[0]?.id ?? '');
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'allow' | 'deny') {
    setBusy(decision);
    setError(null);
    try {
      const res = await fetch('/api/oauth/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, decision, bizId: decision === 'allow' ? bizId : undefined }),
      });
      const d = (await res.json().catch(() => null)) as { redirect?: string } | null;
      if (d?.redirect) {
        window.location.assign(d.redirect);
        return; // giữ trạng thái busy trong lúc trình duyệt chuyển trang
      }
      setError(s.errGeneric);
    } catch {
      setError(s.errGeneric);
    }
    setBusy(null);
  }

  async function switchAccount() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    window.location.reload(); // trang tự chuyển sang /login rồi quay lại đây
  }

  const noBiz = bizes.length === 0;

  return (
    <Shell>
      <Card>
        <BlockStack gap="400">
          <BlockStack gap="200">
            <InlineStack gap="200" blockAlign="center" wrap={false}>
              <div style={{ flexShrink: 0 }}>
                <Icon source={LockIcon} tone="subdued" />
              </div>
              <Text as="h1" variant="headingLg">
                {s.title}
              </Text>
            </InlineStack>
            <InlineStack gap="200" blockAlign="center">
              <Text as="span" tone="subdued" variant="bodySm">
                {s.signedInAs}
              </Text>
              <Button variant="plain" size="slim" onClick={() => void switchAccount()}>
                {s.switchAccount}
              </Button>
            </InlineStack>
          </BlockStack>

          {error ? <Banner tone="critical">{error}</Banner> : null}

          {noBiz ? (
            <Banner tone="warning" title={s.noBizTitle}>
              <p>{s.noBizBody}</p>
            </Banner>
          ) : (
            <Select
              label={s.bizLabel}
              options={bizes.map((b) => ({ label: b.name, value: b.id }))}
              value={bizId}
              onChange={setBizId}
              disabled={bizes.length === 1}
            />
          )}

          <BlockStack gap="200">
            <Text as="h2" variant="headingSm">
              {s.canTitle}
            </Text>
            {s.can.map((x) => (
              <Line key={x} icon={CheckIcon} tone="success" text={x} />
            ))}
          </BlockStack>

          <BlockStack gap="200">
            <Text as="h2" variant="headingSm">
              {s.cannotTitle}
            </Text>
            {s.cannot.map((x) => (
              <Line key={x} icon={XIcon} tone="critical" text={x} />
            ))}
          </BlockStack>

          <Box background="bg-surface-secondary" padding="300" borderRadius="200">
            <BlockStack gap="100">
              <Text as="p" variant="bodySm">
                {s.redirectNote}
              </Text>
              <Text as="p" variant="bodySm" tone="subdued">
                {s.trustNote}
              </Text>
            </BlockStack>
          </Box>

          <InlineStack align="end" gap="200">
            <Button onClick={() => void decide('deny')} loading={busy === 'deny'} disabled={busy !== null}>
              {s.deny}
            </Button>
            <Button
              variant="primary"
              onClick={() => void decide('allow')}
              loading={busy === 'allow'}
              disabled={noBiz || !bizId || busy !== null}
            >
              {s.allow}
            </Button>
          </InlineStack>
        </BlockStack>
      </Card>
    </Shell>
  );
}
