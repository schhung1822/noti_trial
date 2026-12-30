'use client';

// Popup CHỌN ẢNH để chèn vào bài. Hai tab:
//   • Thư viện — ảnh của biz hiện tại (AI tạo + đã tải lên), lấy từ /api/image-library.
//   • Tải lên  — chọn file từ máy; server tự nén sang WebP (q72, rộng tối đa 1600px) rồi thêm vào
//     thư viện, nên không cần xử lý ảnh ở client.
// Chọn xong trả về { url, alt } cho nơi gọi tự quyết định chèn thế nào. Dùng được cho ẢNH BÌA:
// truyền title / insertLabel đã dịch và withAlt={false}.
import {
  Banner,
  BlockStack,
  Box,
  Button,
  InlineStack,
  Modal,
  Spinner,
  Tabs,
  Text,
  TextField,
} from '@shopify/polaris';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface LibraryImage {
  file: string;
  url: string;
  name: string;
  kind: 'ai' | 'upload' | 'other';
  size: number;
}

// Giới hạn phía client. Endpoint nhận data URI tối đa ~12M ký tự base64 ≈ 9MB nhị phân; chặn ở 8MB
// để báo lỗi thân thiện thay vì để request 400.
const MAX_UPLOAD_MB = 8;

export function ImageLibraryModal({
  open,
  onClose,
  onInsert,
  defaultAlt = '',
  title,
  insertLabel,
  withAlt = true,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (img: { url: string; alt: string }) => void;
  /** Alt gợi ý sẵn (vd mô tả của ô ảnh trống đang thay) — ưu tiên hơn tên file trong thư viện. */
  defaultAlt?: string;
  /** Tiêu đề / nhãn nút chọn (đã dịch) - mặc định là "Chèn ảnh vào bài". */
  title?: string;
  insertLabel?: string;
  /** false → ẩn ô mô tả ảnh (ảnh bìa dùng tiêu đề bài làm alt). */
  withAlt?: boolean;
}) {
  const t = useTranslations('editor');
  const [tab, setTab] = useState(0);
  const [images, setImages] = useState<LibraryImage[] | null>(null);
  const [picked, setPicked] = useState<LibraryImage | null>(null);
  const [alt, setAlt] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/image-library');
      const d = (await r.json().catch(() => null)) as { images?: LibraryImage[] } | null;
      setImages(d?.images ?? []);
    } catch {
      setImages([]);
    }
  }, []);

  // Mở popup → nạp lại danh sách và dọn trạng thái của lần mở trước.
  useEffect(() => {
    if (!open) return;
    setTab(0);
    setPicked(null);
    setAlt(defaultAlt);
    setError(null);
    setImages(null);
    void load();
  }, [open, load, defaultAlt]);

  function pick(img: LibraryImage) {
    setPicked(img);
    // Alt mặc định: mô tả có sẵn (ô ảnh trống) > tên ảnh trong thư viện. Sửa được trước khi chèn.
    setAlt(defaultAlt || img.name || '');
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(t('imgPickTooLarge', { mb: MAX_UPLOAD_MB }));
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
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
      const d = (await res.json().catch(() => null)) as
        | { url?: string; file?: string; error?: string }
        | null;
      if (!res.ok || !d?.url) {
        setError(d?.error ?? t('imgPickFailed'));
        return;
      }
      // Tải xong → về tab Thư viện với ảnh vừa tải đã được chọn sẵn.
      const name = file.name.replace(/\.[^.]+$/, '');
      const fresh: LibraryImage = {
        file: d.file ?? '',
        url: d.url,
        name,
        kind: 'upload',
        size: file.size,
      };
      setImages((cur) => [fresh, ...(cur ?? [])]);
      pick(fresh);
      setTab(0);
    } catch {
      setError(t('imgPickFailed'));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const tabs = [
    { id: 'lib', content: t('imgPickLibrary') },
    { id: 'up', content: t('imgPickUpload') },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title ?? t('imgPickTitle')}
      size="large"
      primaryAction={{
        content: insertLabel ?? t('imgPickInsert'),
        disabled: !picked,
        onAction: () => {
          if (!picked) return;
          onInsert({ url: picked.url, alt: alt.trim() });
          onClose();
        },
      }}
      secondaryActions={[{ content: t('imgPickCancel'), onAction: onClose }]}
    >
      <Tabs tabs={tabs} selected={tab} onSelect={setTab}>
        <Modal.Section>
          {error ? (
            <Box paddingBlockEnd="300">
              <Banner tone="critical" onDismiss={() => setError(null)}>
                {error}
              </Banner>
            </Box>
          ) : null}

          {tab === 0 ? (
            images === null ? (
              <Box padding="600">
                <InlineStack align="center">
                  <Spinner size="small" />
                </InlineStack>
              </Box>
            ) : images.length === 0 ? (
              <Box padding="600">
                <BlockStack gap="300" inlineAlign="center">
                  <Text as="p" tone="subdued" alignment="center">
                    {t('imgPickEmpty')}
                  </Text>
                  <Button onClick={() => setTab(1)}>{t('imgPickUpload')}</Button>
                </BlockStack>
              </Box>
            ) : (
              <BlockStack gap="300">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))',
                    gap: 12,
                    maxHeight: 380,
                    overflowY: 'auto',
                  }}
                >
                  {images.map((img) => {
                    const on = picked?.url === img.url;
                    return (
                      <button
                        key={img.url}
                        type="button"
                        onClick={() => pick(img)}
                        title={img.name || img.file}
                        style={{
                          padding: 0,
                          cursor: 'pointer',
                          background: 'none',
                          borderRadius: 8,
                          overflow: 'hidden',
                          border: on
                            ? '2px solid var(--p-color-border-emphasis)'
                            : '1px solid var(--p-color-border)',
                          outline: on ? '2px solid var(--p-color-border-emphasis)' : 'none',
                          outlineOffset: -2,
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={img.url}
                          alt={img.name || ''}
                          loading="lazy"
                          style={{
                            display: 'block',
                            width: '100%',
                            height: 100,
                            objectFit: 'cover',
                          }}
                        />
                        <div
                          style={{
                            padding: '4px 6px',
                            fontSize: 11,
                            lineHeight: 1.3,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            color: 'var(--p-color-text-subdued)',
                          }}
                        >
                          {img.name || img.file}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {picked && withAlt ? (
                  <TextField
                    label={t('imgPickAltLabel')}
                    value={alt}
                    onChange={setAlt}
                    autoComplete="off"
                    helpText={t('imgPickAltHelp')}
                  />
                ) : null}
              </BlockStack>
            )
          ) : (
            <BlockStack gap="300">
              <Text as="p" tone="subdued">
                {t('imgPickUploadHint')}
              </Text>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => void upload(e.target.files?.[0])}
              />
              <InlineStack>
                <Button
                  loading={uploading}
                  onClick={() => fileRef.current?.click()}
                  variant="primary"
                >
                  {t('imgPickUploadBtn')}
                </Button>
              </InlineStack>
            </BlockStack>
          )}
        </Modal.Section>
      </Tabs>
    </Modal>
  );
}
