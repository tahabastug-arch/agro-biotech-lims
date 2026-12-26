import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../config/env.js';
import { resolveRequestLocale } from '../shared/locale.js';
import { renderOfflineOpenApiDocsHtml } from './openapi-docs.html.js';
import {
  buildOpenApiDocument,
  type OpenApiRouteRegistry,
} from './openapi.service.js';

export async function registerOpenApiRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; routeRegistry: OpenApiRouteRegistry; specUrl: string }
): Promise<void> {
  app.get('/openapi.json', async (_request, reply) => {
    const doc = buildOpenApiDocument(deps.routeRegistry, deps.config);
    return reply.type('application/json; charset=utf-8').send(doc);
  });

  app.get('/docs', async (request, reply) => {
    const locale = resolveRequestLocale(request);
    const html = renderOfflineOpenApiDocsHtml(deps.specUrl, locale);
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
