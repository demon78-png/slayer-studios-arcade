import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.get('/sw.js', (_req, res) => {
  res
    .type('application/javascript')
    .send(
      'self.addEventListener("install", () => self.skipWaiting());\nself.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));\n',
    );
});

app.get(['/manifest.json', '/manifest.webmanifest'], (_req, res) => {
  res.json({
    name: 'Slayer Arcade',
    short_name: 'Slayer Arcade',
    description: 'Play. Compete. Conquer. Official gaming platform of Slayer Studios.',
    start_url: '/',
    display: 'standalone',
    theme_color: '#6c5ce7',
    background_color: '#0b0b12',
  });
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.use((_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.use((_req, res) => {
    res.status(503).send('Build output not found. Run "npm run build" first.');
  });
}

app.listen(PORT, HOST, () => {
  console.log(`Slayer Arcade server running at http://${HOST}:${PORT}`);
});
