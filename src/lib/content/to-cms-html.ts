// Markdown → HTML gửi lên CMS: bỏ ảnh placeholder chưa thay bằng URL thật.
// Dùng chung cho trang Đăng bài và MCP để hai đường đăng ra cùng một HTML.
import { markdownToHtml } from './markdown';

export function toCmsHtml(md: string): string {
  return markdownToHtml(md).replace(/<span class="md-img-ph"[\s\S]*?<\/span>/g, '');
}
