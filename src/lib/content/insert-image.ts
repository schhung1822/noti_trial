// Chèn cú pháp ảnh Markdown vào một vị trí trong bài. Hàm THUẦN (không đụng DOM) để test được.
//
// Ảnh trong Markdown phải đứng RIÊNG MỘT ĐOẠN thì mới render thành <img> khối; nếu dính vào dòng
// đang có chữ thì nó thành ảnh inline giữa câu. Vì vậy hàm tự thêm dòng trống khi cần — và chỉ khi
// cần, để không đẻ ra một loạt dòng trống thừa khi chèn liên tiếp.
import { isRealImageSrc } from './markdown';

export interface InsertImageResult {
  markdown: string; // nội dung sau khi chèn
  caret: number; // vị trí con trỏ NGAY SAU đoạn vừa chèn
}

// Escape ký tự phá cú pháp ![alt](url): ngoặc vuông trong alt và ngoặc đơn/khoảng trắng trong URL.
function safeAlt(alt: string): string {
  return alt.replace(/\r?\n/g, ' ').replace(/([[\]])/g, '\\$1').trim();
}
function safeUrl(url: string): string {
  const u = url.trim();
  // URL có khoảng trắng hoặc ngoặc → bọc <> (cú pháp hợp lệ của Markdown).
  return /[\s()]/.test(u) ? `<${u}>` : u;
}

export function insertImageMarkdown(
  markdown: string,
  pos: number,
  img: { url: string; alt: string },
): InsertImageResult {
  const at = Math.max(0, Math.min(pos, markdown.length));
  const before = markdown.slice(0, at);
  const after = markdown.slice(at);

  // Chỉ thêm đúng số xuống dòng còn THIẾU để ảnh nằm riêng một đoạn.
  const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';

  const snippet = `${lead}![${safeAlt(img.alt)}](${safeUrl(img.url)})${trail}`;
  return { markdown: before + snippet + after, caret: at + snippet.length };
}

// ─── Thay một ô ảnh trống (placeholder) bằng ảnh thật ───
// Dùng khi user bấm vào khung ảnh trong popup Xem trước: `index` là thứ tự placeholder trong bài
// (0-based) — CÙNG cách đếm với data-img-ph mà markdownToHtml sinh ra, nên vị trí luôn khớp kể cả
// khi bài có nhiều ô trống giống nhau.
//
// Nếu không tìm thấy placeholder thứ `index` (bài đã đổi sau khi mở popup) → trả markdown NGUYÊN
// VẸN, không đoán, không ghi bừa lên ảnh khác.
export function replaceImagePlaceholder(
  markdown: string,
  index: number,
  img: { url: string; alt: string },
): string {
  let seen = -1;
  let done = false;
  return markdown.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt: string, src: string) => {
    if (done || isRealImageSrc(src)) return m;
    seen += 1;
    if (seen !== index) return m;
    done = true;
    // Alt trống → giữ mô tả cũ của placeholder (thường là gợi ý ảnh do AI viết, tốt cho SEO).
    return `![${safeAlt(img.alt || alt)}](${safeUrl(img.url)})`;
  });
}
