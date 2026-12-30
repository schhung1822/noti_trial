import { describe, expect, it } from 'vitest';
import { addImagesToMarkdown, countPlaceholders } from '@/lib/content/article-images';
import { toCmsHtml } from '@/lib/content/to-cms-html';

const MD = `Mở bài.

## Pha cà phê

Đoạn một.

Đoạn hai.

\`\`\`
## không phải tiêu đề
\`\`\`

## Chọn hạt

Đoạn ba.`;

const img = (n: number, afterHeading?: string) => ({ url: `/generated/a${n}.webp`, alt: `ảnh ${n}`, afterHeading });

describe('addImagesToMarkdown', () => {
  it('chèn đúng mục theo afterHeading, sau đoạn đầu tiên', () => {
    const r = addImagesToMarkdown(MD, [img(1, 'chọn hạt')]);
    expect(r.placed).toBe(1);
    expect(r.markdown).toContain('Đoạn ba.\n\n![ảnh 1](/generated/a1.webp)');
  });

  it('không chỉ định mục → rải đều vào các mục H2, bỏ qua tiêu đề trong khối code', () => {
    const r = addImagesToMarkdown(MD, [img(1), img(2)]);
    expect(r.markdown).toContain('Đoạn một.\n\n![ảnh 1](/generated/a1.webp)\n\nĐoạn hai.');
    expect(r.markdown).toContain('Đoạn ba.\n\n![ảnh 2](/generated/a2.webp)');
    expect(r.markdown).toContain('```\n## không phải tiêu đề\n```');
  });

  it('lấp ô ảnh trống trước', () => {
    const md = 'A\n\n![gợi ý](image-placeholder)\n\nB';
    const r = addImagesToMarkdown(md, [img(1)]);
    expect(r.markdown).toBe('A\n\n![ảnh 1](/generated/a1.webp)\n\nB');
    expect(countPlaceholders(r.markdown)).toBe(0);
  });

  it('không chèn lại ảnh đã có; alt không làm vỡ cú pháp', () => {
    const once = addImagesToMarkdown(MD, [{ url: '/generated/x.webp', alt: 'a [1]' }]).markdown;
    expect(addImagesToMarkdown(once, [{ url: '/generated/x.webp', alt: 'a' }]).placed).toBe(0);
    expect(toCmsHtml(once)).toContain('<img src="/generated/x.webp"');
  });
});

describe('toCmsHtml', () => {
  it('bỏ ô ảnh trống', () => {
    expect(toCmsHtml('![gợi ý](image-placeholder)')).not.toContain('gợi ý');
  });
});
