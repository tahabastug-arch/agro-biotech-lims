import { DEFAULT_LOCALE, type SupportedLocale } from '../shared/locale.js';

/**
 * Offline, zero-CDN, dual-theme (Precision Lab / Instrument Studio), bilingual (TR / EN)
 * HTML API documentation and interactive endpoint explorer served at GET /api/v1/docs.
 */
export function renderOfflineOpenApiDocsHtml(
  specUrl: string,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  const safeSpecUrl = specUrl.replace(/["'<>]/g, '');
  const isEn = locale === 'en';
  const copy = isEn
    ? {
        pageTitle: 'Agro-Biotech LIMS — OpenAPI 3.1 Documentation',
        offlineBadge: 'OpenAPI 3.1 · Offline',
        searchPlaceholder: 'Search endpoint or tag...',
        allMethods: 'All Methods',
        toggleTheme: 'Toggle Theme',
        loadingSchema: 'Loading OpenAPI 3.1 schema...',
        securityLabel: 'Security:',
        securityPublic: 'Public',
        securityProtected: 'Session Cookie or Bearer PAT',
        noMatches: 'No matching endpoints found.',
        defaultTag: 'General API',
        statsEndpoints: 'endpoints',
        statsSchemas: 'data schemas',
        statsTotalPrefix: 'Total',
        loadError: 'Failed to load schema:',
        langAria: 'Language selection',
      }
    : {
        pageTitle: 'Agro-Biotech LIMS — OpenAPI 3.1 Belgeleri',
        offlineBadge: 'OpenAPI 3.1 · Çevrimdışı',
        searchPlaceholder: 'Uç nokta veya etiket ara...',
        allMethods: 'Tüm Metotlar',
        toggleTheme: 'Tema Değiştir',
        loadingSchema: 'OpenAPI 3.1 şeması yükleniyor...',
        securityLabel: 'Güvenlik:',
        securityPublic: 'Herkese Açık',
        securityProtected: 'Oturum Çerezi veya Bearer PAT',
        noMatches: 'Eşleşen uç nokta bulunamadı.',
        defaultTag: 'Genel API',
        statsEndpoints: 'uç nokta',
        statsSchemas: 'veri şeması',
        statsTotalPrefix: 'Toplam',
        loadError: 'Şema yüklenemedi:',
        langAria: 'Dil seçimi',
      };

  const clientCopyJson = JSON.stringify({
    securityLabel: copy.securityLabel,
    securityPublic: copy.securityPublic,
    securityProtected: copy.securityProtected,
    noMatches: copy.noMatches,
    defaultTag: copy.defaultTag,
    statsEndpoints: copy.statsEndpoints,
    statsSchemas: copy.statsSchemas,
    statsTotalPrefix: copy.statsTotalPrefix,
    loadError: copy.loadError,
  });

  return `<!DOCTYPE html>
<html lang="${locale}" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${copy.pageTitle}</title>
  <style>
    :root, html[data-theme="light"] {
      --bg: #f4f7f8;
      --surface: #ffffff;
      --surface-subtle: #eef3f5;
      --border: #d5e0e5;
      --text: #102027;
      --muted: #4b616c;
      --accent: #0f766e;
      --accent-soft: #e6f4f1;
      --get: #0f766e;
      --post: #1d4ed8;
      --patch: #b45309;
      --put: #6d28d9;
      --delete: #b91c1c;
      --code-bg: #102027;
      --code-fg: #e2f1f0;
    }
    html[data-theme="dark"] {
      --bg: #0c1218;
      --surface: #131c25;
      --surface-subtle: #1a2633;
      --border: #263647;
      --text: #e6eef4;
      --muted: #93a7b8;
      --accent: #2dd4bf;
      --accent-soft: rgba(45, 212, 191, 0.14);
      --get: #2dd4bf;
      --post: #60a5fa;
      --patch: #fbbf24;
      --put: #c084fc;
      --delete: #f87171;
      --code-bg: #090e13;
      --code-fg: #d9f3ef;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      position: sticky;
      top: 0;
      z-index: 10;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 0.9rem 1.5rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .brand { display: flex; align-items: center; gap: 0.75rem; }
    .badge {
      display: inline-block;
      padding: 0.18rem 0.55rem;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid var(--border);
    }
    .controls { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
    .lang-toggle {
      display: inline-flex;
      align-items: center;
      gap: 0.2rem;
      padding: 0.2rem 0.4rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      font-size: 0.8rem;
      font-weight: 600;
    }
    .lang-toggle a {
      text-decoration: none;
      color: var(--muted);
      padding: 0.15rem 0.4rem;
      border-radius: 5px;
    }
    .lang-toggle a.active {
      color: var(--accent);
      background: var(--accent-soft);
    }
    .lang-toggle span { color: var(--border); }
    input, select, button {
      font: inherit;
      padding: 0.42rem 0.7rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
    }
    button { cursor: pointer; font-weight: 600; }
    button.primary { background: var(--accent); color: #05201e; border-color: transparent; }
    main { max-width: 1180px; margin: 0 auto; padding: 1.25rem 1.5rem 3rem; }
    .summary-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1rem 1.2rem;
      margin-bottom: 1.25rem;
    }
    .tag-group { margin-bottom: 1.5rem; }
    .tag-title {
      margin: 0 0 0.65rem;
      font-size: 1.05rem;
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .endpoint {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-bottom: 0.55rem;
      overflow: hidden;
    }
    .endpoint-head {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.65rem 0.9rem;
      cursor: pointer;
      flex-wrap: wrap;
    }
    .method {
      min-width: 68px;
      text-align: center;
      font-weight: 700;
      font-size: 0.75rem;
      padding: 0.2rem 0.45rem;
      border-radius: 6px;
      color: #fff;
    }
    .method.GET { background: var(--get); color: #041d1b; }
    .method.POST { background: var(--post); }
    .method.PATCH { background: var(--patch); }
    .method.PUT { background: var(--put); }
    .method.DELETE { background: var(--delete); }
    .path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9rem; font-weight: 600; }
    .muted { color: var(--muted); font-size: 0.85rem; }
    .endpoint-body {
      display: none;
      border-top: 1px solid var(--border);
      padding: 0.9rem 1rem;
      background: var(--surface-subtle);
    }
    .endpoint.open .endpoint-body { display: block; }
    pre {
      background: var(--code-bg);
      color: var(--code-fg);
      padding: 0.75rem;
      border-radius: 8px;
      overflow-x: auto;
      font-size: 0.8rem;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <strong>Agro-Biotech LIMS API</strong>
      <span class="badge">${copy.offlineBadge}</span>
      <span id="version-badge" class="badge">v1</span>
    </div>
    <div class="controls">
      <input id="search-input" type="search" placeholder="${copy.searchPlaceholder}" />
      <select id="method-filter">
        <option value="">${copy.allMethods}</option>
        <option value="GET">GET</option>
        <option value="POST">POST</option>
        <option value="PATCH">PATCH</option>
        <option value="PUT">PUT</option>
        <option value="DELETE">DELETE</option>
      </select>
      <a href="${safeSpecUrl}" style="text-decoration:none;"><button type="button">openapi.json</button></a>
      <div class="lang-toggle" role="group" aria-label="${copy.langAria}">
        <a href="?lang=tr" data-lang-toggle="tr" class="${locale === 'tr' ? 'active' : ''}">TR</a>
        <span aria-hidden="true">|</span>
        <a href="?lang=en" data-lang-toggle="en" class="${locale === 'en' ? 'active' : ''}">EN</a>
      </div>
      <button id="theme-toggle" type="button">${copy.toggleTheme}</button>
    </div>
  </header>
  <main>
    <section class="summary-card">
      <div id="api-desc" class="muted">${copy.loadingSchema}</div>
      <div id="api-stats" class="muted" style="margin-top:0.4rem;"></div>
    </section>
    <div id="endpoints-root"></div>
  </main>
  <script>
    (function () {
      const i18n = ${clientCopyJson};
      const savedTheme = localStorage.getItem('agrolims-theme') || localStorage.getItem('agro-lims-theme') || 'light';
      document.documentElement.setAttribute('data-theme', savedTheme === 'dark' ? 'dark' : 'light');
      document.getElementById('theme-toggle').addEventListener('click', function () {
        const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('agrolims-theme', next);
        localStorage.setItem('agro-lims-theme', next);
      });

      document.querySelectorAll('[data-lang-toggle]').forEach(function (link) {
        link.addEventListener('click', function () {
          var nextLang = link.getAttribute('data-lang-toggle');
          if (nextLang === 'tr' || nextLang === 'en') {
            try { localStorage.setItem('agrolims.locale', nextLang); } catch (_) {}
          }
        });
      });

      let allEntries = [];
      const root = document.getElementById('endpoints-root');
      const searchEl = document.getElementById('search-input');
      const methodEl = document.getElementById('method-filter');

      function escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, function (c) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
      }

      function render() {
        const q = searchEl.value.trim().toLowerCase();
        const mFilter = methodEl.value.toUpperCase();
        const filtered = allEntries.filter(function (item) {
          if (mFilter && item.method !== mFilter) return false;
          if (!q) return true;
          return (
            item.path.toLowerCase().includes(q) ||
            item.tag.toLowerCase().includes(q) ||
            item.summary.toLowerCase().includes(q)
          );
        });

        const grouped = new Map();
        for (const item of filtered) {
          if (!grouped.has(item.tag)) grouped.set(item.tag, []);
          grouped.get(item.tag).push(item);
        }

        let html = '';
        for (const [tag, items] of grouped.entries()) {
          html += '<section class="tag-group"><h2 class="tag-title">' + escapeHtml(tag) +
            ' <span class="badge">' + items.length + '</span></h2>';
          for (const it of items) {
            const curlCmd = 'curl -X ' + it.method + ' "http://127.0.0.1:4000/api/v1' + it.path +
              '" -H "Authorization: Bearer agrolims_<TOKEN>"';
            html += '<div class="endpoint">' +
              '<div class="endpoint-head" onclick="this.parentElement.classList.toggle(\\'open\\')">' +
              '<span class="method ' + it.method + '">' + it.method + '</span>' +
              '<span class="path">/api/v1' + escapeHtml(it.path) + '</span>' +
              '<span class="muted">' + escapeHtml(it.summary) + '</span>' +
              '</div>' +
              '<div class="endpoint-body">' +
              '<div class="muted">' + escapeHtml(i18n.securityLabel) + ' ' + (it.public ? escapeHtml(i18n.securityPublic) : escapeHtml(i18n.securityProtected)) + '</div>' +
              '<pre>' + escapeHtml(curlCmd) + '</pre>' +
              '</div></div>';
          }
          html += '</section>';
        }
        root.innerHTML = html || '<p class="muted">' + escapeHtml(i18n.noMatches) + '</p>';
      }

      searchEl.addEventListener('input', render);
      methodEl.addEventListener('change', render);

      fetch('${safeSpecUrl}')
        .then(function (r) { return r.json(); })
        .then(function (spec) {
          document.getElementById('version-badge').textContent = 'v' + (spec.info && spec.info.version || '1.0');
          document.getElementById('api-desc').textContent = (spec.info && spec.info.description) || '';
          const entries = [];
          const paths = spec.paths || {};
          for (const pathKey of Object.keys(paths)) {
            const ops = paths[pathKey];
            for (const method of Object.keys(ops)) {
              const op = ops[method];
              entries.push({
                method: method.toUpperCase(),
                path: pathKey,
                tag: (op.tags && op.tags[0]) || i18n.defaultTag,
                summary: op.summary || '',
                public: Array.isArray(op.security) && op.security.length === 0,
              });
            }
          }
          allEntries = entries;
          document.getElementById('api-stats').textContent =
            i18n.statsTotalPrefix + ' ' + entries.length + ' ' + i18n.statsEndpoints + ' · ' +
            Object.keys(spec.components && spec.components.schemas || {}).length + ' ' + i18n.statsSchemas;
          render();
        })
        .catch(function (err) {
          document.getElementById('api-desc').textContent = i18n.loadError + ' ' + err.message;
        });
    })();
  </script>
</body>
</html>`;
}
