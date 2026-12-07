import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [tailwindcss(), voidPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
