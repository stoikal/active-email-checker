const express = require('express');
const path = require('path');
const verifier = require('./verifier');
const gmailChecker = require('./gmailChecker');

const app = express();
const PORT = process.env.PORT || 3000;

const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = LOG_LEVELS[process.env.LOG_LEVEL] ?? LOG_LEVELS.info;

function log(level, msg, meta) {
  if (LOG_LEVELS[level] > currentLevel) return;
  const ts = new Date().toISOString();
  const entry = { level, ts, msg };
  if (meta) Object.assign(entry, meta);
  console.log(JSON.stringify(entry));
}

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    log('info', `${req.method} ${req.originalUrl}`, { status: res.statusCode, duration: Date.now() - start, ip: req.ip });
  });
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

const disclaimerAccepted = new Set();

app.get('/', (req, res) => {
  res.render('index', { title: 'Active Email Checker' });
});

app.get('/openapi.yaml', (req, res) => {
  res.sendFile(path.join(__dirname, 'openapi.yaml'));
});

app.post('/api/check', async (req, res) => {
  const { email } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Email address is required' });
  }

  const trimmed = email.trim().toLowerCase();
  log('info', 'Email check', { email: trimmed });

  if (!verifier.validateSyntax(trimmed)) {
    log('warn', 'Invalid email syntax', { email: trimmed });
    return res.json({ email: trimmed, status: 'invalid', detail: 'Invalid email syntax' });
  }

  try {
    if (verifier.isGmail(trimmed)) {
      if (req.body.gmailDisclaimer !== true && !disclaimerAccepted.has(req.ip)) {
        log('warn', 'Gmail disclaimer not accepted', { email: trimmed, ip: req.ip });
        return res.status(403).json({
          error: 'GMAIL_DISCLAIMER_REQUIRED',
          message: 'You must accept the Gmail disclaimer before checking Gmail addresses.',
        });
      }
      disclaimerAccepted.add(req.ip);
      log('info', 'Gmail check starting', { email: trimmed });
      const result = await gmailChecker.checkGmail(trimmed);
      log('info', 'Gmail check complete', { email: trimmed, status: result.status, detail: result.detail });
      return res.json(result);
    } else {
      log('info', 'SMTP verification starting', { email: trimmed });
      const result = await verifier.verify(trimmed);
      log('info', 'SMTP verification complete', { email: trimmed, status: result.status, detail: result.detail });
      return res.json(result);
    }
  } catch (err) {
    log('error', 'Email check failed', { email: trimmed, error: err.message });
    return res.json({ email: trimmed, status: 'uncertain', detail: `Error: ${err.message}` });
  }
});

app.post('/api/disclaimer-accept', (req, res) => {
  log('info', 'Disclaimer accepted', { ip: req.ip });
  disclaimerAccepted.add(req.ip);
  res.json({ accepted: true });
});

app.get('/api/export', (req, res) => {
  const results = JSON.parse(req.query.results || '[]');

  log('info', 'CSV export', { count: results.length });

  const header = 'Email,Status,Detail\n';
  const rows = results.map(r =>
    `"${r.email}","${r.status}","${r.detail}"`
  ).join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="email-check-results.csv"');
  res.send(header + rows);
});

process.on('SIGINT', async () => {
  await gmailChecker.shutdown();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await gmailChecker.shutdown();
  process.exit(0);
});

app.listen(PORT, () => {
  log('info', `Active Email Checker running at http://localhost:${PORT}`);
});