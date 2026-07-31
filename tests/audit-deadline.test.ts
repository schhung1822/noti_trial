// Chặn thời gian cho khâu KHÔNG bắt buộc của audit (quét bài CMS + AI mô tả cho llms.txt).
//
// Bối cảnh: mỗi lời gọi mạng lẻ đã có timeout, nhưng một khâu gồm NHIỀU lời gọi tuần tự thì tổng
// thời gian không có trần — WordPress `all: true` từng quét tới 50 trang × 60s = ~50 phút, giữ
// request treo và người dùng chỉ thấy nút quay mãi.
import { describe, expect, it, vi } from 'vitest';
import { DeadlineError, withDeadline } from '@/lib/audit/deadline';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('withDeadline', () => {
  it('xong trước hạn → trả đúng kết quả', async () => {
    await expect(withDeadline(200, async () => 'ok')).resolves.toBe('ok');
  });

  it('quá hạn → ném DeadlineError (không treo theo công việc bên trong)', async () => {
    const p = withDeadline(20, async () => {
      await sleep(5_000);
      return 'muộn';
    });
    await expect(p).rejects.toBeInstanceOf(DeadlineError);
  });

  it('lỗi bên trong được ném nguyên vẹn, KHÔNG bị đổi thành DeadlineError', async () => {
    const boom = new Error('CMS trả 500');
    await expect(
      withDeadline(500, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it('dọn timer sau khi xong → không giữ tiến trình sống thêm', async () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const before = clear.mock.calls.length;
    await withDeadline(5_000, async () => 'xong');
    expect(clear.mock.calls.length).toBeGreaterThan(before);
    clear.mockRestore();
  });

  it('hạn 0 → coi như quá hạn ngay, không chờ', async () => {
    await expect(
      withDeadline(0, () => sleep(1_000).then(() => 'x')),
    ).rejects.toBeInstanceOf(DeadlineError);
  });
});
