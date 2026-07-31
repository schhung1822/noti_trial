// Đường dẫn file dữ liệu, phân biệt:
//  - bizFile(name): dữ liệu THUỘC BIZ → .data/biz/<bizId>/<name> (cô lập theo biz).
//  - globalFile(name): dữ liệu TOÀN CỤC (users, sessions, bizes, email) → .data/<name>.
//
// bizId lấy từ ngữ cảnh ALS. Hai đường nạp, cả hai đều đã kiểm chứng trên Next 16:
//   • Route handler: guard() đặt slot ĐỒNG BỘ (enterBizSlot) rồi điền bizId sau khi resolve.
//   • Luồng không có cookie (share công khai, worker, API token): bọc bằng runWithBiz().
// KHÔNG còn fallback đọc cookie ở đây: từ Next 16 cookies() là async nên không đọc đồng bộ được.
// Vì vậy MỌI luồng chạm dữ liệu-thuộc-biz PHẢI đi qua guard() hoặc runWithBiz().
// Ngoài ngữ cảnh request (worker/test/script) → không có ALS → fallback .data gốc.
import path from 'node:path';
import { currentBizId } from '../biz/context';

const DATA = path.join(process.cwd(), '.data');

// Định dạng bizId hợp lệ: 'biz_' + chữ/số (thực tế là hex, xem store/biz genId). Mục tiêu chính là
// CHẶN path traversal (loại mọi '.', '/', '\\', null byte) phòng khi bizId bẩn lọt vào (cookie giả /
// lời gọi bỏ qua guard trong tương lai). Defense-in-depth: hôm nay guard đã kiểm membership.
const BIZ_ID_RE = /^biz_[a-zA-Z0-9]+$/;

// bizId đang hoạt động của request (từ ALS). Export để lớp cưỡng chế (quota/gói) lấy đúng biz.
// Trả undefined nếu chưa có ngữ cảnh hoặc bizId dị dạng.
export function activeBizId(): string | undefined {
  const raw = currentBizId();
  if (!raw) return undefined;
  return BIZ_ID_RE.test(raw) ? raw : undefined;
}

export function bizFile(name: string): string {
  const bizId = activeBizId();
  return bizId ? path.join(DATA, 'biz', bizId, name) : path.join(DATA, name);
}

export function globalFile(name: string): string {
  return path.join(DATA, name);
}

export function bizDir(bizId: string): string {
  // Chặn traversal: bizId phải đúng định dạng trước khi ghép vào path.
  if (!BIZ_ID_RE.test(bizId)) throw new Error('bizId không hợp lệ');
  return path.join(DATA, 'biz', bizId);
}
