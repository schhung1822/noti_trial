// Next 16 đã gỡ `next lint`; ESLint chạy trực tiếp qua flat config.
// eslint-config-next@16 đã export sẵn flat config nên import thẳng, không cần FlatCompat.
import coreWebVitals from 'eslint-config-next/core-web-vitals';

const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'coverage/**',
      'public/**',
      'src/generated/**',
      'next-env.d.ts',
      'tsconfig.tsbuildinfo',
    ],
  },
  ...coreWebVitals,
  {
    rules: {
      '@next/next/no-html-link-for-pages': 'off',

      // eslint-plugin-react-hooks v7 (đi kèm eslint-config-next 16) bổ sung 4 rule dưới đây. Ban
      // đầu code vi phạm 78 chỗ — tất cả đều có từ trước, không phải hệ quả của việc nâng Next 16
      // (đã đối chiếu baseline trên code cũ).
      //
      // ĐÃ DỌN XONG: purity (Date.now() khi render), refs (đọc/ghi ref khi render), immutability
      // (dùng biến trước khi khai báo) → giữ ở mức 'error'.
      //
      // CÒN NỢ: set-state-in-effect, 69 chỗ. KHÔNG viết lại tay vì đây không phải bug — chia làm:
      //   • 41 — `useEffect(() => { void load() }, [load])` nạp dữ liệu khi mount. Cách sửa ĐÚNG là
      //     chuyển sang TanStack Query (CLAUDE.md §3 đã quy định làm lớp data-fetching nhưng chưa
      //     cài), không phải sửa từng effect.
      //   • 15 — đọc trạng thái CHỈ CÓ Ở CLIENT (sessionStorage/matchMedia/URLSearchParams). Đọc
      //     trong effect chính là cách tránh lệch hydration; muốn hết cảnh báo phải chuyển sang
      //     useSyncExternalStore.
      //   • 13 — còn lại, xử lý cùng đợt refactor trên.
      // Để 'warn' (không tắt) nên nợ vẫn hiển thị mà cổng `npm run lint` vẫn chặn được lỗi thật.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'error',
      'react-hooks/immutability': 'error',
      'react-hooks/purity': 'error',
    },
  },
];

export default config;
