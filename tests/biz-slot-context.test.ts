// CANH GÁC lan truyền ngữ cảnh biz qua ranh giới `await guard()`.
//
// Bối cảnh (hồi quy 07-2026): guard() từng gọi enterWith() SAU vài await. enterWith chỉ gắn store
// vào async-frame ĐANG chạy, nên store nằm ở frame con của guard còn route handler resume ở frame
// đã chụp trước đó → handler KHÔNG thấy bizId → mọi thao tác dữ liệu thuộc-biz hỏng.
// Cách đúng (đang dùng): guard() KHÔNG async, đặt slot rỗng đồng bộ trong frame của handler rồi
// phần async điền bizId vào chính object đó.
import { describe, expect, it } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { bizContext, currentBizId, enterBizSlot, runWithBiz, type BizContext } from '@/lib/biz/context';

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('enterBizSlot — ngữ cảnh biz xuyên qua await', () => {
  it('handler thấy bizId sau `await guardGiả()` và cả sau các await tiếp theo', async () => {
    // Hình dạng y hệt guard(): sync đặt slot → async điền.
    const guardLike = () => fill(enterBizSlot());
    async function fill(slot: BizContext) {
      await tick();
      await tick();
      slot.userId = 'u1';
      slot.bizId = 'biz_slot1';
    }

    await bizContext.run({ userId: '', bizId: '' }, async () => {
      await guardLike();
      expect(currentBizId()).toBe('biz_slot1');
      await tick();
      expect(currentBizId()).toBe('biz_slot1'); // vẫn còn sau await khác
    });
  });

  it('slot chưa điền → currentBizId() trả undefined, KHÔNG trả chuỗi rỗng', async () => {
    await bizContext.run({ userId: '', bizId: '' }, async () => {
      enterBizSlot();
      expect(currentBizId()).toBeUndefined();
    });
  });

  it('hai "request" chạy song song không lẫn ngữ cảnh của nhau', async () => {
    const request = async (id: string, delay: number) => {
      const slot = enterBizSlot();
      await new Promise((r) => setTimeout(r, delay));
      slot.bizId = id;
      await tick();
      return currentBizId();
    };
    // Mỗi "request" chạy trong async-context riêng, giống cách Next bọc từng lời gọi handler.
    const [a, b] = await Promise.all([
      bizContext.run({ userId: '', bizId: '' }, () => request('biz_a', 5)),
      bizContext.run({ userId: '', bizId: '' }, () => request('biz_b', 1)),
    ]);
    expect([a, b]).toEqual(['biz_a', 'biz_b']);
  });

  it('runWithBiz vẫn cô lập đúng phạm vi (luồng worker / share công khai)', async () => {
    const inside = await runWithBiz({ userId: 'u', bizId: 'biz_run' }, async () => {
      await tick();
      return currentBizId();
    });
    expect(inside).toBe('biz_run');
  });

  it('ĐỐI CHỨNG: enterWith gọi sau await KHÔNG lan ngược ra người gọi (lý do có bug)', async () => {
    const als = new AsyncLocalStorage<{ v: string }>();
    async function lateEnter() {
      await tick();
      als.enterWith({ v: 'x' });
    }
    await als.run({ v: '' }, async () => {
      await lateEnter();
      expect(als.getStore()?.v).toBe(''); // không thấy 'x' → đúng như đo trên Next 16
    });
  });
});
