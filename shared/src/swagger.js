import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const assetDirectory = dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));

// Serve bundled assets locally; opening the documentation needs no CDN.
const html = `<!doctype html>
<html lang="sl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Bookify API – Swagger UI</title>
  <link rel="stylesheet" href="/docs/swagger-ui.css">
</head>
<body style="margin:0">
  <div id="swagger-ui"></div>
  <script src="/docs/swagger-ui-bundle.js"></script>
  <script>
    SwaggerUIBundle({
      url: '/openapi.json',
      dom_id: '#swagger-ui',
      deepLinking: true,
      validatorUrl: null,
      presets: [SwaggerUIBundle.presets.apis],
      layout: 'BaseLayout'
    });
  </script>
</body>
</html>`;

export const swaggerRoutes = [
  { path: '/docs', type: 'text/html; charset=utf-8', body: html },
  { path: '/docs/', type: 'text/html; charset=utf-8', body: html },
  ...[
    ['swagger-ui.css', 'text/css; charset=utf-8'],
    ['swagger-ui-bundle.js', 'application/javascript; charset=utf-8'],
  ].map(([file, type]) => ({ path: `/docs/${file}`, type, body: readFileSync(join(assetDirectory, file)) })),
];
