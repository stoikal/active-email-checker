const express = require('express');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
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

const bulkTasks = new Map();

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

const disclaimerAccepted = new Set();

app.get('/', (req, res) => {
  res.render('index', { title: 'Active Email Checker' });
});

app.post('/api/check', async (req, res) => {
  const { email } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Email address is required' });
  }

  const trimmed = email.trim().toLowerCase();
  log('info', 'Single email check', { email: trimmed });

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

app.post('/api/bulk', (req, res) => {
  let emails = [];

  if (req.body.emails) {
    if (Array.isArray(req.body.emails)) {
      emails = req.body.emails;
    } else {
      emails = req.body.emails.split(/[\n,;]+/).map(e => e.trim()).filter(Boolean);
    }
  }

  if (req.files && req.files.csv) {
    const csvContent = req.files.csv.data.toString('utf8');
    const csvEmails = csvContent.split(/[\n,;\r]+/).map(e => e.trim().replace(/^["']|["']$/g, '')).filter(e => verifier.validateSyntax(e));
    emails = [...emails, ...csvEmails];
  }

  emails = [...new Set(emails.map(e => e.trim().toLowerCase()).filter(Boolean))];

  if (emails.length === 0) {
    return res.status(400).json({ error: 'No valid emails provided' });
  }

  const hasGmail = emails.some(e => verifier.isGmail(e));
  if (hasGmail && req.body.gmailDisclaimer !== true && !disclaimerAccepted.has(req.ip)) {
    log('warn', 'Bulk check rejected: disclaimer not accepted', { count: emails.length, ip: req.ip });
    return res.status(403).json({
      error: 'GMAIL_DISCLAIMER_REQUIRED',
      message: 'You must accept the Gmail disclaimer before checking Gmail addresses.',
    });
  }

  disclaimerAccepted.add(req.ip);

  const taskId = uuidv4();
  const task = {
    id: taskId,
    emails,
    total: emails.length,
    completed: 0,
    results: [],
    status: 'pending',
    startTime: Date.now(),
  };

  bulkTasks.set(taskId, task);
  log('info', 'Bulk check started', { taskId, total: emails.length, gmailCount: emails.filter(e => verifier.isGmail(e)).length });

  processBulkTask(task);

  res.json({ taskId, total: emails.length });
});

async function processBulkTask(task) {
  task.status = 'processing';

  for (const email of task.emails) {
    try {
      let result;
      if (verifier.isGmail(email)) {
        result = await gmailChecker.checkGmail(email);
      } else {
        result = await verifier.verify(email);
      }
      task.results.push(result);
      log('debug', 'Bulk check result', { taskId: task.id, email, status: result.status });
    } catch (err) {
      task.results.push({ email, status: 'uncertain', detail: `Error: ${err.message}` });
      log('error', 'Bulk check error', { taskId: task.id, email, error: err.message });
    }
    task.completed++;
  }

  task.status = 'completed';
  task.endTime = Date.now();
  log('info', 'Bulk check completed', { taskId: task.id, total: task.total, duration: task.endTime - task.startTime });
}

app.get('/api/status/:taskId', (req, res) => {
  const task = bulkTasks.get(req.params.taskId);
  if (!task) {
    return res.status(404).json({ error: 'Task not found' });
  }

  const progress = task.total > 0 ? Math.round((task.completed / task.total) * 100) : 0;
  const elapsed = Date.now() - task.startTime;
  const estimatedTotal = task.completed > 0 ? (elapsed / task.completed) * task.total : 0;
  const estimatedRemaining = Math.max(0, estimatedTotal - elapsed);

  res.json({
    taskId: task.id,
    status: task.status,
    total: task.total,
    completed: task.completed,
    progress,
    estimatedRemaining: Math.round(estimatedRemaining / 1000),
    currentEmail: task.completed < task.total ? task.emails[task.completed] : null,
    results: task.results,
  });
});

app.get('/api/results/:taskId', (req, res) => {
  const task = bulkTasks.get(req.params.taskId);
  if (!task) {
    return res.status(404).json({ error: 'Task not found' });
  }
  res.json({ taskId: task.id, total: task.total, completed: task.completed, results: task.results });
});

app.get('/api/export/:taskId', (req, res) => {
  const task = bulkTasks.get(req.params.taskId);
  if (!task) {
    return res.status(404).json({ error: 'Task not found' });
  }

  log('info', 'CSV export', { taskId: task.id, count: task.results.length });

  const header = 'Email,Status,Detail\n';
  const rows = task.results.map(r =>
    `"${r.email}","${r.status}","${r.detail}"`
  ).join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="email-check-results-${task.id}.csv"`);
  res.send(header + rows);
});

app.post('/api/disclaimer-accept', (req, res) => {
  log('info', 'Disclaimer accepted', { ip: req.ip });
  disclaimerAccepted.add(req.ip);
  res.json({ accepted: true });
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