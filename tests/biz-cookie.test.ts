import { describe, expect, it } from 'vitest';

// Từ Next 16, cookies() là async → bizFile KHÔNG đọc cookie đồng bộ được nữa. Nguồn duy nhất của
// bizId đang hoạt động là ngữ cảnh ALS (guard() gọi setBizContext, luồng không cookie dùng
// runWithBiz). Test này canh gác: bizFile trỏ đúng .data/biz/<bizId>/, globalFile ở .data gốc.
import { setBizContext, runWithBiz } from '../src/lib/biz/context';
import { bizFile, globalFile } from '../src/lib/data/biz-path';

describe('bizFile lấy biz đang hoạt động từ ngữ cảnh ALS', () => {
  it('trỏ vào thư mục riêng của biz khi có ngữ cảnh', () => {
    setBizContext({ userId: 'u_mock', bizId: 'biz_mock123' });
    expect(bizFile('connections.json')).toMatch(/[\\/]biz[\\/]biz_mock123[\\/]connections\.json$/);
    expect(bizFile('articles.json')).toMatch(/[\\/]biz[\\/]biz_mock123[\\/]articles\.json$/);
  });

  it('runWithBiz cô lập ngữ cảnh trong phạm vi lời gọi', async () => {
    const inside = await runWithBiz({ userId: 'u_other', bizId: 'biz_other456' }, async () =>
      bizFile('articles.json'),
    );
    expect(inside).toMatch(/[\\/]biz[\\/]biz_other456[\\/]articles\.json$/);
    // Ngoài phạm vi run(), ngữ cảnh cũ (đặt bằng enterWith ở test trên) không bị ghi đè.
    expect(bizFile('articles.json')).toMatch(/[\\/]biz[\\/]biz_mock123[\\/]articles\.json$/);
  });

  it('globalFile stays at .data root (không theo biz)', () => {
    expect(globalFile('users.json')).toMatch(/[\\/]\.data[\\/]users\.json$/);
    expect(globalFile('users.json')).not.toMatch(/biz/);
  });
});
