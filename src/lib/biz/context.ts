// Ngữ cảnh "biz đang hoạt động" theo TỪNG REQUEST, dùng AsyncLocalStorage (an toàn đồng thời:
// mỗi request là một async-context riêng, không lẫn sang request khác). guard() sẽ nạp ngữ cảnh
// này; các store dữ liệu-thuộc-biz đọc bizId từ đây để trỏ đúng thư mục .data/biz/<bizId>/.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface BizContext {
  userId: string;
  bizId: string;
}

export const bizContext = new AsyncLocalStorage<BizContext>();

export function currentBizId(): string | undefined {
  return bizContext.getStore()?.bizId || undefined;
}

// Đặt ngữ cảnh cho phần còn lại của request hiện tại. CHỈ dùng được khi gọi ĐỒNG BỘ trong đúng
// async-frame cần ảnh hưởng — xem enterBizSlot() bên dưới để hiểu vì sao.
export function setBizContext(ctx: BizContext): void {
  bizContext.enterWith(ctx);
}

// Đặt một SLOT RỖNG vào async-context của người gọi, rồi trả về để điền sau.
//
// VÌ SAO PHẢI LÀM VẬY: enterWith() chỉ gắn store vào async-frame ĐANG chạy. Nếu route handler gọi
// `await guard()` và guard chỉ enterWith SAU vài await, store nằm ở frame con của guard — handler
// resume ở frame đã chụp trước đó nên KHÔNG thấy gì (đã đo thực tế trên Next 16: giá trị trả về
// null). Cách đúng: gọi enterWith NGAY trong frame của handler (tức đồng bộ, trước mọi await) với
// một object mutable, rồi điền bizId vào chính object đó khi resolve xong — handler và mọi lời gọi
// sau đó đều đọc được vì cùng trỏ tới một object.
export function enterBizSlot(): BizContext {
  const slot: BizContext = { userId: '', bizId: '' };
  bizContext.enterWith(slot);
  return slot;
}

// Chạy fn TRONG ngữ cảnh biz (bao trọn - đáng tin cậy hơn enterWith khi cần cô lập chắc chắn).
// Dùng cho luồng không có cookie sg_biz nhưng vẫn cần store trỏ đúng biz (vd: quên mật khẩu).
export function runWithBiz<T>(ctx: BizContext, fn: () => Promise<T>): Promise<T> {
  return bizContext.run(ctx, fn);
}
