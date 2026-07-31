'use client';

// Thư viện ảnh: xem ảnh của BIZ HIỆN TẠI (AI tạo + tải lên), đổi tên, xóa, tải lên, copy URL.
// Ảnh cô lập theo biz (index metadata riêng mỗi biz); gate content:write + kiểm chủ ở API.
//
// BỐ CỤC: lưới thẻ LẤY ẢNH LÀM CHÍNH — ảnh tràn hết bề ngang thẻ theo tỉ lệ 4:3, checkbox chọn và
// nhãn loại ảnh nổi ĐÈ lên ảnh (không chiếm thêm dòng). Bấm vào ảnh mở popup xem cỡ lớn, KHÔNG mở
// tab mới.
import {
  Badge,
  BlockStack,
  Box,
  Button,
  Card,
  Checkbox,
  InlineGrid,
  InlineStack,
  Modal,
  Page,
  Spinner,
  Text,
  TextField,
  Toast,
} from '@shopify/polaris';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyHint } from '@/components/ui';

interface LibImage {
  file: string;
  url: string;
  name: string;
  kind: 'ai' | 'upload' | 'other';
  size: number;
  createdAt: string;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const KIND_TONE: Record<LibImage['kind'], 'info' | 'success' | undefined> = {
  ai: 'info',
  upload: 'success',
  other: undefined,
};

export default function ImageLibraryPage() {
  const t = useTranslations('imageLibrary');
  const [images, setImages] = useState<LibImage[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<LibImage | null>(null);
  const [lightbox, setLightbox] = useState<LibImage | null>(null); // popup xem ảnh cỡ lớn
  const [toast, setToast] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Chọn nhiều để xóa hàng loạt.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const kindLabel = (k: LibImage['kind']) =>
    k === 'ai' ? t('kindAi') : k === 'upload' ? t('kindUpload') : t('kindOther');

  const toggleSel = (file: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(file)) n.delete(file);
      else n.add(file);
      return n;
    });
  const selectAll = () => setSelected(new Set((images ?? []).map((i) => i.file)));
  const clearSel = () => setSelected(new Set());

  async function bulkDelete() {
    const files = [...selected];
    if (!files.length) return;
    setBulkBusy(true);
    try {
      const res = await fetch('/api/image-library', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      const d = (await res.json().catch(() => null)) as { deleted?: number } | null;
      if (res.ok) {
        const gone = new Set(files);
        setImages((list) => (list ? list.filter((i) => !gone.has(i.file)) : list));
        setToast(t('toastDeletedN', { n: d?.deleted ?? files.length }));
        clearSel();
      } else setToast(t('toastDeleteFailed'));
    } finally {
      setBulkBusy(false);
      setBulkOpen(false);
      setConfirmText('');
    }
  }

  const load = useCallback(async () => {
    const r = await fetch('/api/image-library');
    const d = (await r.json().catch(() => null)) as { images?: LibImage[] } | null;
    const imgs = d?.images ?? [];
    setImages(imgs);
    setNames(Object.fromEntries(imgs.map((i) => [i.file, i.name])));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const dataUri = await new Promise<string>((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result || ''));
        rd.onerror = () => reject(new Error('read'));
        rd.readAsDataURL(file);
      });
      const res = await fetch('/api/image-library/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUri, name: file.name.replace(/\.[^.]+$/, '') }),
      });
      const d = (await res.json().catch(() => null)) as { error?: string } | null;
      if (res.ok) {
        setToast(t('toastUploaded'));
        await load();
      } else setToast(d?.error ?? t('toastUploadFailed'));
    } catch {
      setToast(t('toastUploadFailed'));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function saveName(img: LibImage) {
    const name = (names[img.file] ?? '').trim();
    if (name === img.name) return;
    setBusy(img.file);
    try {
      const res = await fetch('/api/image-library', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: img.file, name }),
      });
      if (res.ok) {
        setImages((list) =>
          list ? list.map((i) => (i.file === img.file ? { ...i, name } : i)) : list,
        );
        setToast(t('toastSaved'));
      } else setToast(t('toastSaveFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function doDelete(img: LibImage) {
    setBusy(img.file);
    try {
      const res = await fetch('/api/image-library', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: img.file }),
      });
      if (res.ok) {
        setImages((list) => (list ? list.filter((i) => i.file !== img.file) : list));
        setLightbox((cur) => (cur?.file === img.file ? null : cur)); // ảnh đang xem bị xóa → đóng popup
        setToast(t('toastDeleted'));
      } else setToast(t('toastDeleteFailed'));
    } finally {
      setBusy(null);
      setPendingDelete(null);
    }
  }

  async function copyUrl(url: string) {
    const abs = `${window.location.origin}${url}`;
    try {
      await navigator.clipboard.writeText(abs);
      setToast(t('toastCopied'));
    } catch {
      setToast(abs);
    }
  }

  return (
    <Page
      title={t('title')}
      subtitle={t('subtitle')}
      primaryAction={{
        content: t('upload'),
        loading: uploading,
        onAction: () => fileRef.current?.click(),
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void upload(e.target.files?.[0])}
      />

      {images === null ? (
        <Box padding="600">
          <InlineStack align="center">
            <Spinner size="small" />
          </InlineStack>
        </Box>
      ) : images.length === 0 ? (
        <Card>
          <EmptyHint heading={t('emptyTitle')}>{t('emptyDesc')}</EmptyHint>
        </Card>
      ) : (
        <BlockStack gap="400">
          <InlineStack align="space-between" blockAlign="center" wrap gap="200">
            <Text as="p" tone="subdued" variant="bodySm">
              {t('count', { n: images.length })}
              {selected.size > 0 ? ` · ${t('selectedCount', { n: selected.size })}` : ''}
            </Text>
            <InlineStack gap="200" blockAlign="center">
              <Button
                variant="plain"
                onClick={selected.size === images.length ? clearSel : selectAll}
              >
                {selected.size === images.length ? t('clearAll') : t('selectAll')}
              </Button>
              {selected.size > 0 ? (
                <Button
                  tone="critical"
                  variant="primary"
                  onClick={() => {
                    setConfirmText('');
                    setBulkOpen(true);
                  }}
                >
                  {t('deleteSelected', { n: selected.size })}
                </Button>
              ) : null}
            </InlineStack>
          </InlineStack>

          <InlineGrid columns={{ xs: 1, sm: 2, md: 3, lg: 4, xl: 5 }} gap="400">
            {images.map((img) => {
              const on = selected.has(img.file);
              const dirty = (names[img.file] ?? '').trim() !== img.name;
              return (
                <Card key={img.file} padding="0">
                  <div style={{ position: 'relative' }}>
                    {/* Bấm ảnh → popup xem lớn (không mở tab mới). */}
                    <button
                      type="button"
                      onClick={() => setLightbox(img)}
                      aria-label={t('viewLarge')}
                      style={{
                        display: 'block',
                        width: '100%',
                        padding: 0,
                        border: 0,
                        background: 'none',
                        cursor: 'zoom-in',
                      }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={img.url}
                        alt={img.name}
                        loading="lazy"
                        style={{
                          display: 'block',
                          width: '100%',
                          aspectRatio: '4 / 3',
                          objectFit: 'cover',
                          background: 'var(--p-color-bg-surface-secondary)',
                        }}
                      />
                    </button>

                    {/* Ô chọn nổi trên ảnh — nền mờ để nhìn rõ trên mọi ảnh. */}
                    <div
                      style={{
                        position: 'absolute',
                        top: 8,
                        left: 8,
                        display: 'flex',
                        alignItems: 'center',
                        height: 24,
                        padding: '0 6px',
                        borderRadius: 6,
                        background: 'rgba(255,255,255,0.92)',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
                      }}
                    >
                      <Checkbox
                        label={t('selectThis')}
                        labelHidden
                        checked={on}
                        onChange={() => toggleSel(img.file)}
                      />
                    </div>

                    <div style={{ position: 'absolute', top: 8, right: 8 }}>
                      <Badge tone={KIND_TONE[img.kind]}>{kindLabel(img.kind)}</Badge>
                    </div>

                    {/* Viền nhấn khi ảnh đang được chọn. */}
                    {on ? (
                      <div
                        aria-hidden
                        style={{
                          position: 'absolute',
                          inset: 0,
                          border: '3px solid var(--p-color-border-emphasis)',
                          pointerEvents: 'none',
                        }}
                      />
                    ) : null}
                  </div>

                  <Box padding="300">
                    <BlockStack gap="200">
                      {/* Nút Lưu CHỈ hiện khi tên đã đổi → trạng thái thường gọn, không nhiễu. */}
                      <TextField
                        label={t('nameLabel')}
                        labelHidden
                        value={names[img.file] ?? ''}
                        onChange={(v) => setNames((n) => ({ ...n, [img.file]: v }))}
                        autoComplete="off"
                        connectedRight={
                          dirty ? (
                            <Button
                              loading={busy === img.file}
                              onClick={() => void saveName(img)}
                            >
                              {t('save')}
                            </Button>
                          ) : undefined
                        }
                      />
                      <InlineStack align="space-between" blockAlign="center" gap="200">
                        <Text as="span" tone="subdued" variant="bodySm">
                          {fmtBytes(img.size)}
                        </Text>
                        <InlineStack gap="100" blockAlign="center">
                          <Button variant="plain" onClick={() => void copyUrl(img.url)}>
                            {t('copyUrl')}
                          </Button>
                          <Button
                            variant="plain"
                            tone="critical"
                            onClick={() => setPendingDelete(img)}
                          >
                            {t('delete')}
                          </Button>
                        </InlineStack>
                      </InlineStack>
                    </BlockStack>
                  </Box>
                </Card>
              );
            })}
          </InlineGrid>
        </BlockStack>
      )}

      {/* Popup XEM ẢNH CỠ LỚN — thay cho việc mở ảnh sang tab mới. */}
      {lightbox ? (
        <Modal
          open
          onClose={() => setLightbox(null)}
          title={lightbox.name || lightbox.file}
          size="large"
          primaryAction={{ content: t('close'), onAction: () => setLightbox(null) }}
          secondaryActions={[
            { content: t('copyUrl'), onAction: () => void copyUrl(lightbox.url) },
            {
              content: t('delete'),
              destructive: true,
              onAction: () => setPendingDelete(lightbox),
            },
          ]}
        >
          <Modal.Section>
            <BlockStack gap="300">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  background: 'var(--p-color-bg-surface-secondary)',
                  borderRadius: 8,
                  padding: 8,
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={lightbox.url}
                  alt={lightbox.name}
                  style={{
                    display: 'block',
                    maxWidth: '100%',
                    maxHeight: '68vh',
                    objectFit: 'contain',
                  }}
                />
              </div>
              <InlineStack gap="200" blockAlign="center" wrap>
                <Badge tone={KIND_TONE[lightbox.kind]}>{kindLabel(lightbox.kind)}</Badge>
                <Text as="span" tone="subdued" variant="bodySm">
                  {fmtBytes(lightbox.size)}
                </Text>
                <Text as="span" tone="subdued" variant="bodySm" breakWord>
                  {lightbox.file}
                </Text>
              </InlineStack>
            </BlockStack>
          </Modal.Section>
        </Modal>
      ) : null}

      {pendingDelete ? (
        <Modal
          open
          onClose={() => setPendingDelete(null)}
          title={t('deleteTitle')}
          primaryAction={{
            content: t('delete'),
            destructive: true,
            loading: busy === pendingDelete.file,
            onAction: () => void doDelete(pendingDelete),
          }}
          secondaryActions={[
            { content: t('cancel'), onAction: () => setPendingDelete(null) },
          ]}
        >
          <Modal.Section>
            <Text as="p">{t('deleteBody')}</Text>
          </Modal.Section>
        </Modal>
      ) : null}

      {bulkOpen ? (
        <Modal
          open
          onClose={() => {
            setBulkOpen(false);
            setConfirmText('');
          }}
          title={t('bulkTitle', { n: selected.size })}
          primaryAction={{
            content: t('bulkAction', { n: selected.size }),
            destructive: true,
            loading: bulkBusy,
            // Xóa NHIỀU ảnh (>1) bắt buộc gõ đúng "DELETE" mới cho phép.
            disabled: selected.size > 1 && confirmText.trim() !== 'DELETE',
            onAction: () => void bulkDelete(),
          }}
          secondaryActions={[
            {
              content: t('cancel'),
              onAction: () => {
                setBulkOpen(false);
                setConfirmText('');
              },
            },
          ]}
        >
          <Modal.Section>
            <BlockStack gap="300">
              <Text as="p">{t('bulkBody', { n: selected.size })}</Text>
              {selected.size > 1 ? (
                <TextField
                  label={t('confirmLabel')}
                  value={confirmText}
                  onChange={setConfirmText}
                  autoComplete="off"
                  placeholder="DELETE"
                  error={
                    confirmText.length > 0 && confirmText.trim() !== 'DELETE'
                      ? t('confirmError')
                      : undefined
                  }
                />
              ) : null}
            </BlockStack>
          </Modal.Section>
        </Modal>
      ) : null}

      {toast ? <Toast content={toast} onDismiss={() => setToast('')} /> : null}
    </Page>
  );
}
