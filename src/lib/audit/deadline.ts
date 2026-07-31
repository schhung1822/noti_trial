// Chặn thời gian cho một khâu KHÔNG bắt buộc của audit.
//
// Vì sao cần: audit gọi ra hạ tầng của khách (CMS, PageSpeed, AI). Mỗi lời gọi lẻ đã có timeout,
// nhưng một khâu gồm NHIỀU lời gọi tuần tự thì tổng thời gian vẫn không có trần — đủ để giữ request
// hàng chục phút, người dùng chỉ thấy nút quay mãi mà không có lỗi. Bọc khâu đó bằng withDeadline
// để nó luôn kết thúc, quá hạn thì bỏ qua phần làm giàu và vẫn trả báo cáo.
//
// LƯU Ý: đây là hạn ở phía NGƯỜI GỌI — công việc bên trong có thể vẫn chạy tiếp trong nền (không
// hủy được fetch đã phát đi). Đổi lại, người dùng luôn nhận được phản hồi đúng hạn.

export class DeadlineError extends Error {
  constructor(ms: number) {
    super(`Quá hạn ${ms}ms`);
    this.name = 'DeadlineError';
  }
}

export async function withDeadline<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineError(ms)), ms);
      }),
    ]);
  } finally {
    // Dọn timer để tiến trình không bị giữ sống thêm sau khi fn() đã xong.
    if (timer) clearTimeout(timer);
  }
}
