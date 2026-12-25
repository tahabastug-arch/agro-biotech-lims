import fs from 'node:fs/promises';
import path from 'node:path';

export interface DesktopPaths {
  userDataRoot: string;
  pgDataDir: string;
  pgSocketDir: string;
  storageDir: string;
  backupsDir: string;
  logsDir: string;
  secretsDir: string;
  stateDir: string;
  setupStateFile: string;
  resourcesRoot: string;
  pgRuntimeDir: string;
  pgBinDir: string;
  pgLibDir: string;
  pgShareDir: string;
  backendEntryFile: string;
  backendMigrationsDir: string;
  frontendDistDir: string;
}

export function resolveDesktopPaths(options: {
  userDataRoot: string;
  resourcesRoot: string;
}): DesktopPaths {
  const userDataRoot = path.resolve(options.userDataRoot);
  const resourcesRoot = path.resolve(options.resourcesRoot);

  // Guard: user data must NEVER be placed inside the read-only application bundle/resources directory
  if (
    userDataRoot === resourcesRoot ||
    userDataRoot.startsWith(resourcesRoot + path.sep) ||
    userDataRoot.includes('.app/Contents')
  ) {
    throw new Error(
      `FATAL_PATH_VIOLATION: Kullanıcı veri dizini (${userDataRoot}) uygulama paketi veya kaynak dizini (${resourcesRoot}) içinde yer alamaz.`
    );
  }

  const dataRoot = path.join(userDataRoot, 'data');
  const pgRuntimeDir = path.join(resourcesRoot, 'runtime', 'postgresql');

  return {
    userDataRoot,
    pgDataDir: path.join(dataRoot, 'pgdata'),
    pgSocketDir: path.join(dataRoot, 'pgsocket'),
    storageDir: path.join(dataRoot, 'storage'),
    backupsDir: path.join(dataRoot, 'backups'),
    logsDir: path.join(dataRoot, 'logs'),
    secretsDir: path.join(dataRoot, 'secrets'),
    stateDir: path.join(dataRoot, 'state'),
    setupStateFile: path.join(dataRoot, 'state', 'setup-state.json'),
    resourcesRoot,
    pgRuntimeDir,
    pgBinDir: path.join(pgRuntimeDir, 'bin'),
    pgLibDir: path.join(pgRuntimeDir, 'lib'),
    pgShareDir: path.join(pgRuntimeDir, 'share', 'postgresql'),
    backendEntryFile: path.join(resourcesRoot, 'backend', 'dist', 'index.js'),
    backendMigrationsDir: path.join(resourcesRoot, 'backend', 'migrations'),
    frontendDistDir: path.join(resourcesRoot, 'frontend', 'dist'),
  };
}

export async function ensureUserDataDirectories(paths: DesktopPaths): Promise<void> {
  const dirs = [
    paths.userDataRoot,
    path.join(paths.userDataRoot, 'data'),
    paths.pgDataDir,
    paths.pgSocketDir,
    paths.storageDir,
    paths.backupsDir,
    paths.logsDir,
    paths.secretsDir,
    paths.stateDir,
  ];
  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.chmod(dir, 0o700);
  }
}
