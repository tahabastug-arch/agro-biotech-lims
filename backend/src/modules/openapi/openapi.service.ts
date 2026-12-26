import type { AppConfig } from '../../config/env.js';
import { getPackageVersion } from '../../config/version.js';

export interface CollectedApiRoute {
  method: string;
  url: string;
}

export interface OpenApiRouteRegistry {
  routes: CollectedApiRoute[];
  recordRoute: (method: string | string[], url: string) => void;
}

export function createOpenApiRouteRegistry(): OpenApiRouteRegistry {
  const routes: CollectedApiRoute[] = [];
  const seen = new Set<string>();

  return {
    routes,
    recordRoute(method: string | string[], url: string) {
      if (!url.startsWith('/api/v1/')) {
        return;
      }
      const methods = Array.isArray(method) ? method : [method];
      for (const rawMethod of methods) {
        const m = rawMethod.toUpperCase();
        if (m === 'HEAD' || m === 'OPTIONS') continue;
        const key = `${m} ${url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push({ method: m, url });
      }
    },
  };
}

const TAG_MAP: Record<string, { name: string; description: string }> = {
  auth: { name: 'Kimlik Doğrulama', description: 'Oturum açma, kapatma, aktif laboratuvar seçimi ve kimlik bilgisi.' },
  me: { name: 'Kimlik Doğrulama', description: 'Oturum ve PAT kimlik bilgisi.' },
  'api-tokens': { name: 'API Anahtarları (PAT)', description: 'Kapsam kısıtlı Personal Access Token oluşturma, listeleme ve iptal.' },
  openapi: { name: 'OpenAPI & Belgeler', description: 'OpenAPI 3.1 şeması ve çevrimdışı etkileşimli API belgeleri.' },
  docs: { name: 'OpenAPI & Belgeler', description: 'OpenAPI 3.1 şeması ve çevrimdışı etkileşimli API belgeleri.' },
  integrations: { name: 'Webhook & SMTP Entegrasyonları', description: 'Giden HMAC-SHA256 webhook abonelikleri ve opsiyonel SMTP ayarları.' },
  scheduler: { name: 'Zamanlanmış Görevler', description: 'Periyodik uyarı özetleri ve otomatik Türkçe PDF rapor görevleri.' },
  projects: { name: 'Projeler', description: 'Araştırma projeleri ve proje üyelikleri.' },
  activities: { name: 'Laboratuvar Faaliyetleri', description: 'Proje dışı ve proje içi faaliyet kapsamları.' },
  samples: { name: 'Numuneler & Soy Ağacı', description: 'Numune yönetimi, alikot/havuzlama ve soy ağacı.' },
  experiments: { name: 'Deneyler & Mekansal Yerleşim', description: 'Deney tasarımları, gruplar, yinelemeler ve 2B sera/tarla yerleşimleri.' },
  eln: { name: 'ELN & Protokoller', description: 'Elektronik laboratuvar defteri ve protokol sürümleri.' },
  inventory: { name: 'Envanter & Depolama', description: 'Stok kalemleri, lotlar, 96-well plaka haritaları ve hareketler.' },
  equipment: { name: 'Cihaz & Kalibrasyon', description: 'Cihaz envanteri, rezervasyon, bakım ve kalibrasyon kayıtları.' },
  resources: { name: 'Oda / Kabin & Rezervasyon', description: 'Rezerve edilebilir odalar, laminer kabinler, büyüme odaları ve tekrarlayan rezervasyonlar.' },
  reservations: { name: 'Oda / Kabin & Rezervasyon', description: 'Takvim dışa aktarımı (.ics) ve tekrarlayan rezervasyon uçları.' },
  molecular: { name: 'Moleküler Biyoloji', description: 'Opsiyonel moleküler biyoloji modülü: IUPAC primerler, FASTA/GenBank plazmidler ve genetik konstrüktler.' },
  datasets: { name: 'Veri Setleri', description: 'Bilimsel veri setleri, değişkenler, gözlemler ve CSV/tidy dışa aktarım.' },
  analyses: { name: 'İstatistiksel Analizler', description: 'Yerleşik istatistik motoru ve sonuçlar.' },
  'plant-materials': { name: 'Bitki Materyalleri & Besi Ortamları', description: 'Germplazm, doku kültürü, MS/WPM/B5 reçeteleri ve kontaminasyon analitiği.' },
  'analytical-chemistry': { name: 'Analitik Kimya & CoA', description: 'Analitik metotlar, kalibrasyon eğrileri, sonuçlar ve CoA PDF.' },
  quality: { name: 'Kalite Yönetimi (QMS)', description: 'Uygunsuzluklar, CAPA, değişiklik kontrolü ve iç denetimler.' },
  worklists: { name: 'Çalışma Listeleri', description: 'Toplu analiz çalışma listeleri ve 96-well yerleşim.' },
  'instrument-parsers': { name: 'Cihaz Çıktı Ayrıştırıcıları', description: 'HPLC/GC/Spectro/PCR CSV/TSV ayrıştırma profilleri.' },
  labels: { name: 'Etiket & Barkod (PDF/ZPL)', description: 'A4 PDF ve termal ZPL barkod/QR etiket şablonları.' },
  compliance: { name: 'Uyumluluk & E-İmza', description: 'ISO/IEC 17025 Madde 7.11 veri kontrolü ve elektronik imzalar.' },
  notifications: { name: 'Bildirim Merkezi', description: 'Birleşik laboratuvar uyarı ve bildirim akışı.' },
  imports: { name: 'Toplu CSV İçe Aktarma', description: 'Doğrulamalı CSV/TSV toplu veri yükleme.' },
  workflows: { name: 'Bilimsel İş Akışları & Raporlar', description: 'Uçtan uca izlenebilirlik ve rapor sürümleri.' },
  admin: { name: 'Sistem Yönetimi', description: 'Kullanıcılar, roller, oturumlar, audit log ve ayarlar.' },
  ops: { name: 'Operasyon & Dosya Depolama', description: 'Dosya depolama, arka plan görev kuyruğu, yedekleme ve tanılama.' },
  health: { name: 'Sağlık & Sürüm', description: 'Canlılık, hazırlık ve sürüm uç noktaları.' },
  version: { name: 'Sağlık & Sürüm', description: 'Sunucu sürüm bilgisi.' },
  setup: { name: 'İlk Kurulum', description: 'İlk yönetici kurulum sihirbazı.' },
  license: { name: 'Lisans & Çevrimdışı Güncelleme', description: 'Çevrimdışı lisans doğrulama ve güncelleme paketleri.' },
  units: { name: 'Birimler & Özel Alanlar', description: 'SI birim tanımları ve boyut dönüşümleri.' },
  fields: { name: 'Birimler & Özel Alanlar', description: 'Tiplendirilmiş dinamik alan tanımları.' },
  registry: { name: 'Disiplin & Modül Kayıt Defteri', description: 'Laboratuvar modül ve disiplin yapılandırması.' },
};

function inferTag(relPath: string): string {
  const seg = relPath.replace(/^\//, '').split('/')[0] ?? 'general';
  const normalized = seg === 'openapi.json' ? 'openapi' : seg;
  return TAG_MAP[normalized]?.name ?? 'Genel API';
}

function toOpenApiPath(v1Url: string): { pathKey: string; pathParams: string[] } {
  const rel = v1Url.startsWith('/api/v1') ? v1Url.slice('/api/v1'.length) || '/' : v1Url;
  const params: string[] = [];
  const pathKey = rel.replace(/:([A-Za-z0-9_]+)/g, (_match, p1: string) => {
    params.push(p1);
    return `{${p1}}`;
  });
  return { pathKey, pathParams: params };
}

function isPublicPath(pathKey: string, method: string): boolean {
  if (method === 'GET' && (
    pathKey === '/health' ||
    pathKey === '/health/live' ||
    pathKey === '/health/ready' ||
    pathKey === '/version' ||
    pathKey === '/openapi.json' ||
    pathKey === '/docs' ||
    pathKey === '/setup/status'
  )) {
    return true;
  }
  if (method === 'POST' && (pathKey === '/auth/login' || pathKey === '/setup/bootstrap')) {
    return true;
  }
  return false;
}

function summarizeOperation(method: string, pathKey: string): string {
  const verbMap: Record<string, string> = {
    GET: 'Listele / Görüntüle',
    POST: 'Oluştur / Çalıştır',
    PATCH: 'Kısmi Güncelle',
    PUT: 'Güncelle / Tanımla',
    DELETE: 'Sil / Kaldır',
  };
  return `${verbMap[method] ?? method} ${pathKey}`;
}

export function buildOpenApiDocument(
  registry: OpenApiRouteRegistry,
  config: AppConfig
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  const usedTags = new Set<string>();

  const sortedRoutes = [...registry.routes].sort((a, b) => {
    if (a.url !== b.url) return a.url.localeCompare(b.url);
    return a.method.localeCompare(b.method);
  });

  for (const route of sortedRoutes) {
    const { pathKey, pathParams } = toOpenApiPath(route.url);
    const methodLower = route.method.toLowerCase();
    const tag = inferTag(pathKey);
    usedTags.add(tag);

    if (!paths[pathKey]) {
      paths[pathKey] = {};
    }

    const parameters = pathParams.map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: {
        type: 'string',
        ...(name.toLowerCase().endsWith('id') ? { format: 'uuid' } : {}),
      },
      description: `Yol parametresi: ${name}`,
    }));

    const operation: Record<string, unknown> = {
      tags: [tag],
      summary: summarizeOperation(route.method, pathKey),
      operationId: `${methodLower}_${pathKey.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'root'}`,
      ...(parameters.length > 0 ? { parameters } : {}),
      security: isPublicPath(pathKey, route.method)
        ? []
        : [{ cookieAuth: [] }, { bearerPat: [] }],
      responses: {
        '200': {
          description: 'Başarılı yanıt',
          content: {
            'application/json': {
              schema: { type: 'object', additionalProperties: true },
            },
          },
        },
        '400': {
          description: 'Geçersiz istek verisi',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        '401': {
          description: 'Kimlik doğrulama gerekli veya geçersiz',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
        '403': {
          description: 'Yetki veya PAT kapsamı (scope) yetersiz',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ErrorResponse' },
            },
          },
        },
      },
    };

    if (route.method === 'POST' || route.method === 'PATCH' || route.method === 'PUT') {
      operation.requestBody = {
        required: false,
        content: {
          'application/json': {
            schema: { type: 'object', additionalProperties: true },
          },
        },
      };
    }

    paths[pathKey]![methodLower] = operation;
  }

  // Enrich key Phase 4A endpoints with explicit schema references
  if (paths['/api-tokens']?.post) {
    (paths['/api-tokens'].post as Record<string, unknown>).requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateApiTokenRequest' },
        },
      },
    };
  }
  if (paths['/integrations/webhooks']?.post) {
    (paths['/integrations/webhooks'].post as Record<string, unknown>).requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateWebhookRequest' },
        },
      },
    };
  }
  if (paths['/integrations/smtp']?.patch) {
    (paths['/integrations/smtp'].patch as Record<string, unknown>).requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/UpdateSmtpSettingsRequest' },
        },
      },
    };
  }
  if (paths['/scheduler/jobs']?.post) {
    (paths['/scheduler/jobs'].post as Record<string, unknown>).requestBody = {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateScheduledJobRequest' },
        },
      },
    };
  }

  const tagObjects = [...usedTags]
    .sort((a, b) => a.localeCompare(b, 'tr'))
    .map((name) => {
      const found = Object.values(TAG_MAP).find((entry) => entry.name === name);
      return { name, description: found?.description ?? '' };
    });

  return {
    openapi: '3.1.0',
    info: {
      title: 'Agro-Biotech LIMS API',
      version: getPackageVersion(),
      summary: 'Tarımsal Biyoteknoloji LIMS — Çevrimdışı Öncelikli, FORCE RLS Korumalı REST API',
      description:
        'Agro-Biotech LIMS REST API sözleşmesi. Tarayıcı oturumları HttpOnly çerez + X-CSRF-Token ile; ' +
        'Python, R ve otomasyon istemcileri kapsam kısıtlı Personal Access Token (Authorization: Bearer agrolims_...) ile kimlik doğrular. ' +
        'Tüm çoklu laboratuvar veri erişimleri PostgreSQL FORCE RLS ile yalıtılmıştır.',
    },
    servers: [
      {
        url: '/api/v1',
        description: 'Aktif LIMS Sunucusu (v1)',
      },
    ],
    tags: tagObjects,
    paths,
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: config.SESSION_COOKIE_NAME,
          description: 'HttpOnly oturum çerezi (yazma isteklerinde X-CSRF-Token başlığı zorunludur).',
        },
        bearerPat: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'agrolims_PAT',
          description:
            'Kapsam kısıtlı Personal Access Token (Authorization: Bearer agrolims_...). ' +
            'Etkin yetki = Kullanıcı Rol İzinleri ∩ Token Scopes.',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
              },
            },
          },
        },
        Project: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            code: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'string' },
            accessLevel: { type: 'string', enum: ['lab_members', 'restricted'] },
          },
        },
        Sample: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            sampleCode: { type: 'string' },
            name: { type: 'string' },
            sampleType: { type: 'string' },
            status: { type: 'string' },
          },
        },
        Experiment: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            experimentCode: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'string' },
          },
        },
        ApiToken: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            labId: { type: 'string', format: 'uuid' },
            userId: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            tokenPrefix: { type: 'string', examples: ['agrolims_X7k'] },
            scopes: { type: 'array', items: { type: 'string' } },
            expiresAt: { type: ['string', 'null'], format: 'date-time' },
            lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        CreateApiTokenRequest: {
          type: 'object',
          required: ['name', 'scopes'],
          properties: {
            name: { type: 'string', minLength: 2, maxLength: 120 },
            scopes: { type: 'array', minItems: 1, items: { type: 'string' } },
            expiresInDays: { type: ['integer', 'null'], minimum: 1, maximum: 365 },
          },
        },
        WebhookSubscription: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            targetUrl: { type: 'string', format: 'uri' },
            eventTypes: { type: 'array', items: { type: 'string' } },
            isActive: { type: 'boolean' },
            hasSecret: { type: 'boolean' },
            lastTriggeredAt: { type: ['string', 'null'], format: 'date-time' },
            lastStatusCode: { type: ['integer', 'null'] },
          },
        },
        CreateWebhookRequest: {
          type: 'object',
          required: ['name', 'targetUrl', 'eventTypes'],
          properties: {
            name: { type: 'string' },
            targetUrl: { type: 'string', format: 'uri' },
            secretHmac: { type: 'string', minLength: 16 },
            eventTypes: { type: 'array', items: { type: 'string' } },
            isActive: { type: 'boolean', default: false },
          },
        },
        WebhookDelivery: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            subscriptionId: { type: 'string', format: 'uuid' },
            eventType: { type: 'string' },
            attemptCount: { type: 'integer' },
            status: { type: 'string', enum: ['queued', 'delivered', 'failed'] },
            httpStatus: { type: ['integer', 'null'] },
            responseExcerpt: { type: ['string', 'null'] },
            errorMessage: { type: ['string', 'null'] },
            createdAt: { type: 'string', format: 'date-time' },
            deliveredAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        SmtpSettings: {
          type: 'object',
          properties: {
            labId: { type: 'string', format: 'uuid' },
            enabled: { type: 'boolean', default: false },
            host: { type: ['string', 'null'] },
            port: { type: 'integer', default: 587 },
            secure: { type: 'boolean', default: false },
            username: { type: ['string', 'null'] },
            hasPassword: { type: 'boolean' },
            fromEmail: { type: ['string', 'null'] },
            fromName: { type: ['string', 'null'] },
            recipientEmails: { type: 'array', items: { type: 'string', format: 'email' } },
          },
        },
        UpdateSmtpSettingsRequest: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            host: { type: ['string', 'null'] },
            port: { type: 'integer', minimum: 1, maximum: 65535 },
            secure: { type: 'boolean' },
            username: { type: ['string', 'null'] },
            password: { type: ['string', 'null'], description: 'Yalnızca güncellemek için gönderin; asla düz metin dönmez.' },
            fromEmail: { type: ['string', 'null'] },
            fromName: { type: ['string', 'null'] },
            recipientEmails: { type: 'array', items: { type: 'string' } },
          },
        },
        ScheduledJob: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            code: { type: 'string' },
            name: { type: 'string' },
            jobType: {
              type: 'string',
              enum: [
                'alert_digest',
                'qms_summary_report',
                'inventory_expiry_report',
                'calibration_due_report',
              ],
            },
            intervalUnit: { type: 'string', enum: ['hourly', 'daily', 'weekly', 'monthly'] },
            intervalValue: { type: 'integer', minimum: 1 },
            runHourUtc: { type: 'integer', minimum: 0, maximum: 23 },
            runDayOfWeek: { type: ['integer', 'null'], minimum: 0, maximum: 6 },
            isActive: { type: 'boolean', default: false },
            lastRunAt: { type: ['string', 'null'], format: 'date-time' },
            nextRunAt: { type: ['string', 'null'], format: 'date-time' },
            lastStatus: { type: 'string', enum: ['idle', 'success', 'failed'] },
            lastError: { type: ['string', 'null'] },
          },
        },
        CreateScheduledJobRequest: {
          type: 'object',
          required: ['code', 'name', 'jobType', 'intervalUnit'],
          properties: {
            code: { type: 'string' },
            name: { type: 'string' },
            jobType: {
              type: 'string',
              enum: [
                'alert_digest',
                'qms_summary_report',
                'inventory_expiry_report',
                'calibration_due_report',
              ],
            },
            intervalUnit: { type: 'string', enum: ['hourly', 'daily', 'weekly', 'monthly'] },
            intervalValue: { type: 'integer', minimum: 1, default: 1 },
            runHourUtc: { type: 'integer', minimum: 0, maximum: 23, default: 8 },
            runDayOfWeek: { type: ['integer', 'null'], minimum: 0, maximum: 6 },
            isActive: { type: 'boolean', default: false },
          },
        },
        ScheduledJobRun: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            scheduledJobId: { type: 'string', format: 'uuid' },
            status: { type: 'string', enum: ['running', 'success', 'failed'] },
            summary: { type: 'object', additionalProperties: true },
            generatedFileId: { type: ['string', 'null'], format: 'uuid' },
            errorMessage: { type: ['string', 'null'] },
            startedAt: { type: 'string', format: 'date-time' },
            finishedAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
      },
    },
  };
}
