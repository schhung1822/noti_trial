// Chèn cú pháp ảnh Markdown vào ô soạn thảo: ảnh phải nằm RIÊNG MỘT ĐOẠN, và chỉ thêm đúng số
// xuống dòng còn thiếu (chèn liên tiếp không được đẻ ra dòng trống thừa).
import { describe, expect, it } from 'vitest';
import { insertImageMarkdown, replaceImagePlaceholder } from '@/lib/content/insert-image';
import { markdownToHtml } from '@/lib/content/markdown';

const IMG = { url: '/generated/anh-abc123.webp', alt: 'Ảnh minh họa' };
const TAG = `![Ảnh minh họa](/generated/anh-abc123.webp)`;

describe('insertImageMarkdown', () => {
  it('chèn vào GIỮA một dòng có chữ → tách thành đoạn riêng cả hai phía', () => {
    const r = insertImageMarkdown('Câu đầu.Câu sau.', 9, IMG);
    expect(r.markdown).toBe(`Câu đầu.C\n\n${TAG}\n\nâu sau.`);
  });

  it('chèn vào bài RỖNG → không thêm xuống dòng thừa', () => {
    const r = insertImageMarkdown('', 0, IMG);
    expect(r.markdown).toBe(TAG);
  });

  it('chèn ở CUỐI bài sau một đoạn → chỉ thêm dòng trống phía trước', () => {
    const r = insertImageMarkdown('Đoạn văn.', 9, IMG);
    expect(r.markdown).toBe(`Đoạn văn.\n\n${TAG}`);
  });

  it('chèn vào chỗ ĐÃ có dòng trống sẵn → không thêm gì nữa', () => {
    const r = insertImageMarkdown('Trên.\n\n\n\nDưới.', 7, IMG);
    expect(r.markdown).toBe(`Trên.\n\n${TAG}\n\nDưới.`);
  });

  it('chèn khi mới xuống 1 dòng → bù đúng 1 dòng nữa', () => {
    const r = insertImageMarkdown('Trên.\n', 6, IMG);
    expect(r.markdown).toBe(`Trên.\n\n${TAG}`);
  });

  it('caret trả về nằm NGAY SAU đoạn vừa chèn', () => {
    const r = insertImageMarkdown('Đoạn văn.', 9, IMG);
    expect(r.markdown.slice(0, r.caret)).toBe(`Đoạn văn.\n\n${TAG}`);
    expect(r.caret).toBe(r.markdown.length);
  });

  it('vị trí ngoài phạm vi được kẹp về [0, độ dài]', () => {
    expect(insertImageMarkdown('abc', 999, IMG).markdown).toBe(`abc\n\n${TAG}`);
    expect(insertImageMarkdown('abc', -5, IMG).markdown).toBe(`${TAG}\n\nabc`);
  });

  it('alt có ngoặc vuông / xuống dòng → escape để không vỡ cú pháp', () => {
    const r = insertImageMarkdown('', 0, { url: '/a.webp', alt: 'Biểu đồ [2026]\nquý 1' });
    expect(r.markdown).toBe('![Biểu đồ \\[2026\\] quý 1](/a.webp)');
  });

  it('URL có khoảng trắng hoặc ngoặc → bọc <> cho hợp lệ', () => {
    expect(insertImageMarkdown('', 0, { url: '/anh (1).webp', alt: 'x' }).markdown).toBe(
      '![x](</anh (1).webp>)',
    );
  });

  it('alt rỗng vẫn ra cú pháp hợp lệ', () => {
    expect(insertImageMarkdown('', 0, { url: '/a.webp', alt: '' }).markdown).toBe('![](/a.webp)');
  });
});

// Bấm vào ô ảnh trống ở popup Xem trước → thay ĐÚNG ô đó. Index phải khớp data-img-ph mà
// markdownToHtml sinh ra, kể cả khi bài đã có ảnh thật xen giữa.
describe('replaceImagePlaceholder', () => {
  const MD = [
    '# Bài',
    '',
    '![Ảnh đầu bài](image-placeholder)',
    '',
    'Đoạn văn.',
    '',
    '![Đã có ảnh](/generated/co-roi.webp)',
    '',
    '- ![Ảnh trong danh sách](image-placeholder)',
    '',
    '> ![Ảnh trong blockquote](image-placeholder)',
  ].join('\n');

  it('thay ô trống thứ 0 (chỉ ô đó, các ô khác giữ nguyên)', () => {
    const out = replaceImagePlaceholder(MD, 0, IMG);
    expect(out).toContain(`![Ảnh minh họa](/generated/anh-abc123.webp)`);
    expect(out.match(/image-placeholder/g)).toHaveLength(2);
    expect(out).toContain('![Đã có ảnh](/generated/co-roi.webp)'); // ảnh thật không bị đụng
  });

  it('KHÔNG đếm ảnh thật → ô trống thứ 1 là ảnh trong danh sách', () => {
    const out = replaceImagePlaceholder(MD, 1, IMG);
    expect(out).toContain(`- ![Ảnh minh họa](/generated/anh-abc123.webp)`);
    expect(out).toContain('![Ảnh đầu bài](image-placeholder)');
  });

  it('alt rỗng → giữ lại mô tả cũ của ô trống', () => {
    const out = replaceImagePlaceholder(MD, 2, { url: '/a.webp', alt: '' });
    expect(out).toContain('> ![Ảnh trong blockquote](/a.webp)');
  });

  it('index không tồn tại → trả markdown nguyên vẹn', () => {
    expect(replaceImagePlaceholder(MD, 9, IMG)).toBe(MD);
    expect(replaceImagePlaceholder('Không có ảnh.', 0, IMG)).toBe('Không có ảnh.');
  });

  it('index trong data-img-ph của preview khớp với index khi thay', () => {
    const html = markdownToHtml(MD, { pickLabel: 'Chèn ảnh' });
    const idx = [...html.matchAll(/data-img-ph="(\d+)"/g)].map((m) => m[1]);
    expect(idx).toEqual(['0', '1', '2']); // đúng 3 ô trống, đánh số theo thứ tự trong bài

    // Thay cả 3 ô → không còn ô trống nào. Đi từ index CAO xuống thấp vì mỗi lần thay là các ô
    // còn lại được đánh số lại (trong app thì preview render lại sau mỗi lần chèn nên luôn khớp).
    let md = MD;
    for (const i of [2, 1, 0]) md = replaceImagePlaceholder(md, i, IMG);
    expect(md).not.toContain('image-placeholder');
  });
});
