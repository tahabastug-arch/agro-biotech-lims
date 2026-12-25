import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');
const distDir = path.resolve(__dirname, '../dist');

await fs.mkdir(distDir, { recursive: true });
await fs.copyFile(path.join(srcDir, 'preload.cjs'), path.join(distDir, 'preload.cjs'));
await fs.copyFile(path.join(srcDir, 'splash.html'), path.join(distDir, 'splash.html'));
