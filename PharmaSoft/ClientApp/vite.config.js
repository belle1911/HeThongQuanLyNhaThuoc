import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

// Khi build trên Vercel (biến VERCEL=1) thì xuất ra "dist" để Vercel phục vụ trang tĩnh.
// Build ở máy / Docker thì xuất vào wwwroot để backend ASP.NET Core phục vụ chung một địa chỉ.
const onVercel = Boolean(process.env.VERCEL)

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: { outDir: onVercel ? 'dist' : '../PharmaSoft.Web/wwwroot', emptyOutDir: true },
  // npm run dev: chuyển /api và /api-docs sang backend đang chạy ở cổng 5080
  server: { port: 5173, proxy: { '/api': 'http://localhost:5080', '/api-docs': 'http://localhost:5080' } },
})
