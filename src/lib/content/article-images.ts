// Đặt ảnh vào thân bài Markdown. Hàm THUẦN để test được.
// Thứ tự ưu tiên chỗ đặt: (1) mục có tiêu đề khớp afterHeading; (2) ô ảnh trống (placeholder) do AI
// viết bài chừa sẵn; (3) rải đều vào các mục H2/H3 chưa có ảnh; (4) cuối bài.
import { insertImageMarkdown, replaceImagePlaceholder } from './insert-image';
import { isRealImageSrc } from './markdown';

export interface ArticleImage {
  url: string;
  alt: string;
  afterHeading?: string;
}

interface Section {
  heading: string;
  insertAt: number; // ngay sau khối nội dung đầu tiên của mục
  hasImage: boolean;
}

const IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

export function countPlaceholders(markdown: string): number {
  return [...markdown.matchAll(IMAGE_RE)].filter((m) => !isRealImageSrc(m[1])).length;
}

export function hasRealImage(markdown: string): boolean {
  return [...markdown.matchAll(IMAGE_RE)].some((m) => isRealImageSrc(m[1]));
}

function parseSections(markdown: string): Section[] {
  const lines = markdown.split('\n');
  const offsets: number[] = [];
  let pos = 0;
  for (const line of lines) {
    offsets.push(pos);
    pos += line.length + 1;
  }

  // Dòng tiêu đề H2/H3 nằm NGOÀI khối code.
  const headings: number[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (!fenced && /^#{2,3}\s+/.test(line.trim())) headings.push(i);
  });

  return headings.map((start, n) => {
    const end = headings[n + 1] ?? lines.length;
    let i = start + 1;
    while (i < end && !lines[i].trim()) i++;
    // Hết khối đầu tiên: dòng trống đầu tiên, không cắt ngang khối code.
    let inCode = false;
    while (i < end && (inCode || lines[i].trim())) {
      if (/^\s*```/.test(lines[i])) inCode = !inCode;
      i++;
    }
    const body = lines.slice(start + 1, end).join('\n');
    return {
      heading: lines[start].replace(/^\s*#{2,3}\s+/, '').trim(),
      insertAt: i < lines.length ? offsets[i] : markdown.length,
      hasImage: hasRealImage(body),
    };
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

export function addImagesToMarkdown(
  markdown: string,
  images: ArticleImage[],
): { markdown: string; placed: number } {
  let md = markdown.replace(/\r\n/g, '\n');
  let placed = 0;
  const loose: ArticleImage[] = [];

  const clean = images
    // Ngoặc vuông trong alt làm vỡ cú pháp ![alt](url) khi render.
    .map((i) => ({ ...i, alt: i.alt.replace(/[[\]\r\n]+/g, ' ').trim() }))
    .filter((i) => !md.includes(`](${i.url})`));

  const insert = (at: number, img: ArticleImage) => {
    md = insertImageMarkdown(md, at, img).markdown;
    placed++;
  };

  for (const img of clean) {
    const wanted = img.afterHeading ? norm(img.afterHeading) : '';
    const section = wanted
      ? parseSections(md).find((s) => norm(s.heading).includes(wanted))
      : undefined;
    if (section) insert(section.insertAt, img);
    else loose.push(img);
  }

  const rest: ArticleImage[] = [];
  for (const img of loose) {
    if (countPlaceholders(md) > 0) {
      md = replaceImagePlaceholder(md, 0, img);
      placed++;
    } else rest.push(img);
  }

  // Chọn trước các mục trống rải đều, rồi chèn từ CUỐI lên để vị trí phía trước không bị xê dịch.
  const free = parseSections(md).filter((s) => !s.hasImage);
  const picked = rest.slice(0, free.length).map((img, i) => ({
    img,
    at: free[Math.floor((i * free.length) / Math.min(rest.length, free.length))].insertAt,
  }));
  for (const { img, at } of picked.reverse()) insert(at, img);
  for (const img of rest.slice(free.length)) insert(md.length, img);

  return { markdown: md, placed };
}
