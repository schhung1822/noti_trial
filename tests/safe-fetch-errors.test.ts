// safeFetch phải nói rõ NGUYÊN NHÂN lỗi mạng (undici chỉ báo "fetch failed") và cho biết request
// đã chắc chắn chưa tới site hay chưa. Giả lập tầng undici, không gọi ra mạng.
import { describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('undici', async (orig) => ({ ...(await orig<typeof import('undici')>()), fetch: fetchMock }));

import { SafeFetchNetworkError, safeFetch } from '../src/lib/security/safe-fetch';

// IP công khai dạng literal → không cần DNS.
const URL_ = 'https://93.184.216.34/wp-json/wp/v2/posts';

function fetchFailed(cause: unknown) {
  return Object.assign(new TypeError('fetch failed'), { cause });
}

describe('safeFetch - lỗi mạng', () => {
  it('bóc AggregateError của happy-eyeballs: liệt kê từng địa chỉ, đánh dấu chưa gửi', async () => {
    const agg = Object.assign(new AggregateError([], 'connect failed'), {
      code: 'ETIMEDOUT',
      errors: [
        Object.assign(new Error('x'), { code: 'ENETUNREACH', address: '2a02:4780::1', port: 443 }),
        Object.assign(new Error('y'), { code: 'ETIMEDOUT', address: '145.79.24.161', port: 443 }),
      ],
    });
    fetchMock.mockRejectedValueOnce(fetchFailed(agg));
    const err = await safeFetch(URL_, { method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(SafeFetchNetworkError);
    expect(err.message).toContain('ENETUNREACH 2a02:4780::1:443');
    expect(err.message).toContain('145.79.24.161:443');
    expect(err.notSent).toBe(true);
  });

  it('lỗi chứng chỉ → chưa gửi; đứt kết nối giữa chừng → không chắc', async () => {
    fetchMock.mockRejectedValueOnce(fetchFailed(Object.assign(new Error('cert'), { code: 'CERT_HAS_EXPIRED' })));
    const cert = await safeFetch(URL_).catch((e) => e);
    expect(cert.message).toContain('CERT_HAS_EXPIRED');
    expect(cert.notSent).toBe(true);

    fetchMock.mockRejectedValueOnce(fetchFailed(Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' })));
    const socket = await safeFetch(URL_, { method: 'POST' }).catch((e) => e);
    expect(socket).toBeInstanceOf(SafeFetchNetworkError);
    expect(socket.message).toContain('UND_ERR_SOCKET');
    expect(socket.notSent).toBe(false);
  });
});
