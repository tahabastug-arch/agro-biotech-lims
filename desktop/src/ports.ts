import net from 'node:net';

const RESERVED_DEV_PORTS = new Set([5432, 54329]);

export async function isLoopbackPortFree(port: number): Promise<boolean> {
  if (RESERVED_DEV_PORTS.has(port) || port < 1024 || port > 65535) {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

export async function allocateLoopbackPort(
  preferredPort?: number,
  excludePorts: Iterable<number> = []
): Promise<number> {
  const excluded = new Set<number>([...RESERVED_DEV_PORTS, ...excludePorts]);

  if (preferredPort && !excluded.has(preferredPort)) {
    if (await isLoopbackPortFree(preferredPort)) {
      return preferredPort;
    }
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const chosen = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close((err) => {
          if (err) reject(err);
          else resolve(chosen);
        });
      });
    });

    if (port > 1024 && !excluded.has(port)) {
      return port;
    }
  }

  throw new Error('PORT_ALLOCATION_FAILED: Uygun bir 127.0.0.1 loopback portu bulunamadı.');
}
