// サービス名の置き場所。値は .env（VITE_SERVICE_*）で決める。
// index.html では %VITE_SERVICE_NAME% のように書くと、ビルド時に同じ値へ置き換わる。
export const SERVICE = {
  name: import.meta.env.VITE_SERVICE_NAME ?? 'TOKYO SCHOOL ROUTE',
  slug: import.meta.env.VITE_SERVICE_SLUG ?? 'tokyo-school-route',
} as const;
