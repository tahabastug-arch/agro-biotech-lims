import { randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type {
  SmtpConnectionConfig,
  SmtpMessagePayload,
  SmtpSendResult,
  SmtpTransport,
} from './integrations.types.js';

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function dotStuffBody(text: string): string {
  return text
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

interface SmtpResponse {
  code: number;
  lines: string[];
  raw: string;
}

class SmtpSocketSession {
  private buffer = '';
  private pendingResolve: ((res: SmtpResponse) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private currentLines: string[] = [];

  constructor(private socket: net.Socket | tls.TLSSocket) {
    this.attachListeners(socket);
  }

  private attachListeners(sock: net.Socket | tls.TLSSocket) {
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.processBuffer();
    });
    sock.on('error', (err) => {
      this.rejectPending(err);
    });
    sock.on('close', () => {
      this.rejectPending(new Error('SMTP bağlantısı beklenmedik şekilde kapandı.'));
    });
    sock.on('timeout', () => {
      this.rejectPending(new Error('SMTP bağlantı zaman aşımı oluştu.'));
      sock.destroy();
    });
  }

  private processBuffer() {
    while (true) {
      const idx = this.buffer.indexOf('\r\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      this.currentLines.push(line);

      if (/^\d{3} /.test(line)) {
        const code = Number.parseInt(line.slice(0, 3), 10);
        const lines = this.currentLines;
        this.currentLines = [];
        const resolve = this.pendingResolve;
        this.pendingResolve = null;
        this.pendingReject = null;
        resolve?.({ code, lines, raw: lines.join('\n') });
      }
    }
  }

  private rejectPending(err: Error) {
    const reject = this.pendingReject;
    this.pendingResolve = null;
    this.pendingReject = null;
    reject?.(err);
  }

  readResponse(): Promise<SmtpResponse> {
    return new Promise((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      this.processBuffer();
    });
  }

  async command(cmd: string, expectedCodes: number[]): Promise<SmtpResponse> {
    const responsePromise = this.readResponse();
    this.socket.write(`${cmd}\r\n`);
    const res = await responsePromise;
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP hatası (${res.code}): ${res.raw}`);
    }
    return res;
  }

  async upgradeToTls(host: string): Promise<void> {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');
    this.socket.removeAllListeners('timeout');

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const sock = tls.connect(
        {
          socket: this.socket as net.Socket,
          servername: host,
          rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false',
        },
        () => resolve(sock)
      );
      sock.once('error', reject);
    });

    this.socket = tlsSocket;
    this.buffer = '';
    this.currentLines = [];
    this.attachListeners(tlsSocket);
  }

  close() {
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Pure TypeScript SMTP transport over Node built-in `net` / `tls`
 * supporting implicit TLS (465) and STARTTLS (587) with zero external dependencies.
 */
export class NativeSmtpTransport implements SmtpTransport {
  async sendMail(
    config: SmtpConnectionConfig,
    message: SmtpMessagePayload
  ): Promise<SmtpSendResult> {
    const timeoutMs = config.timeoutMs ?? 12_000;
    const rawSocket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const sock = config.secure
        ? tls.connect(
            {
              host: config.host,
              port: config.port,
              servername: config.host,
              rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false',
            },
            () => resolve(sock)
          )
        : net.createConnection({ host: config.host, port: config.port }, () => resolve(sock));

      sock.setTimeout(timeoutMs);
      sock.once('error', reject);
      sock.once('timeout', () => {
        sock.destroy();
        reject(new Error('SMTP sunucusuna bağlanırken zaman aşımı oluştu.'));
      });
    });

    const session = new SmtpSocketSession(rawSocket);
    try {
      const greeting = await session.readResponse();
      if (greeting.code !== 220) {
        throw new Error(`SMTP karşılama hatası (${greeting.code}): ${greeting.raw}`);
      }

      let ehlo = await session.command('EHLO agrolims.local', [250]);
      const supportsStartTls = ehlo.lines.some((l) => /STARTTLS/i.test(l));
      if (!config.secure && supportsStartTls) {
        await session.command('STARTTLS', [220]);
        await session.upgradeToTls(config.host);
        ehlo = await session.command('EHLO agrolims.local', [250]);
      }

      if (config.username && config.password) {
        const supportsPlain = ehlo.lines.some((l) => /AUTH.*\bPLAIN\b/i.test(l));
        if (supportsPlain) {
          const authB64 = Buffer.from(`\u0000${config.username}\u0000${config.password}`, 'utf8').toString('base64');
          await session.command(`AUTH PLAIN ${authB64}`, [235]);
        } else {
          await session.command('AUTH LOGIN', [334]);
          await session.command(Buffer.from(config.username, 'utf8').toString('base64'), [334]);
          await session.command(Buffer.from(config.password, 'utf8').toString('base64'), [235]);
        }
      }

      const fromAddr = sanitizeHeaderValue(message.fromEmail);
      await session.command(`MAIL FROM:<${fromAddr}>`, [250]);

      const accepted: string[] = [];
      for (const recipient of message.to) {
        const cleanRcpt = sanitizeHeaderValue(recipient);
        if (!cleanRcpt) continue;
        await session.command(`RCPT TO:<${cleanRcpt}>`, [250, 251]);
        accepted.push(cleanRcpt);
      }

      await session.command('DATA', [354]);
      const messageId = `<${randomUUID()}@agrolims.local>`;
      const fromHeader = message.fromName
        ? `"${sanitizeHeaderValue(message.fromName).replace(/"/g, '')}" <${fromAddr}>`
        : `<${fromAddr}>`;
      const subjectB64 = `=?UTF-8?B?${Buffer.from(sanitizeHeaderValue(message.subject), 'utf8').toString('base64')}?=`;

      const mimePayload = [
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${messageId}`,
        `From: ${fromHeader}`,
        `To: ${accepted.join(', ')}`,
        `Subject: ${subjectB64}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        dotStuffBody(message.text),
        '.',
      ].join('\r\n');

      const dataRes = await session.command(mimePayload, [250]);
      await session.command('QUIT', [221]).catch(() => undefined);

      return {
        accepted,
        messageId,
        serverResponse: dataRes.raw,
      };
    } finally {
      session.close();
    }
  }
}

let activeSmtpTransport: SmtpTransport = new NativeSmtpTransport();

export function getSmtpTransport(): SmtpTransport {
  return activeSmtpTransport;
}

export function setSmtpTransportForTests(transport: SmtpTransport | null): void {
  activeSmtpTransport = transport ?? new NativeSmtpTransport();
}
