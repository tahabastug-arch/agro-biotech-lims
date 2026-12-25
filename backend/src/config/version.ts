import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ReleaseVersionInfo {
  service: string;
  version: string;
  releaseChannel: 'production' | 'development' | 'test';
  buildDate: string | null;
  gitCommit: string | null;
}

let cachedPackageVersion: string | null = null;

export function getPackageVersion(): string {
  if (cachedPackageVersion) {
    return cachedPackageVersion;
  }
  try {
    const pkgPath = path.resolve(__dirname, '../../package.json');
    const raw = readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
      cachedPackageVersion = parsed.version.trim();
      return cachedPackageVersion;
    }
  } catch {
    // fallback below
  }
  return '1.0.0-rc.6';
}

export function getReleaseVersionInfo(nodeEnv = process.env.NODE_ENV): ReleaseVersionInfo {
  const explicitVersion = process.env.APP_RELEASE_VERSION?.trim();
  const buildDate = process.env.APP_BUILD_DATE?.trim() || null;
  // Never fabricate a fake commit hash when git metadata is unavailable
  const gitCommit = process.env.APP_GIT_COMMIT?.trim() || null;

  const releaseChannel: ReleaseVersionInfo['releaseChannel'] =
    nodeEnv === 'production' ? 'production' : nodeEnv === 'test' ? 'test' : 'development';

  return {
    service: 'agro-biotech-lims-api',
    version: explicitVersion && explicitVersion.length > 0 ? explicitVersion : getPackageVersion(),
    releaseChannel,
    buildDate,
    gitCommit,
  };
}
