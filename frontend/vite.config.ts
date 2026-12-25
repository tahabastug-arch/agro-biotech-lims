import { readFileSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const rootPkg = JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as {
  version: string;
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', '');
  const backendPort = env.PORT || '4000';
  const backendHost = env.HOST && env.HOST !== '0.0.0.0' ? env.HOST : '127.0.0.1';
  const proxyTarget = env.VITE_DEV_API_PROXY_TARGET || `http://${backendHost}:${backendPort}`;

  return {
    plugins: [react()],
    define: {
      __APP_VERSION__: JSON.stringify(rootPkg.version),
      __APP_BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        '/api/v1': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/health': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/auth': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/me': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/projects': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/samples': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/experiments': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/eln': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/protocols': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/inventory': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/equipment': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/datasets': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/analyses': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/plant-materials': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/quality': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/admin': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/ops': {
          target: proxyTarget,
          changeOrigin: false,
        },
        '/workflows': {
          target: proxyTarget,
          changeOrigin: false,
        },
      },
    },
  };
});
