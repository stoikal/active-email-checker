const express = require('express');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const verifier = require('./verifier');
const gmailChecker = require('./gmailChecker');

const app = express();
const PORT = process.env.PORT || 3000;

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
  if (!verifier.validateSyntax(trimmed)) {
    return res.json({ email: trimmed, status: 'invalid', detail: 'Invalid email syntax' });
  }

  try {
    if (verifier.isGmail(trimmed)) {
      if (req.body.gmailDisclaimer !== true && !disclaimerAccepted.has(req.ip)) {
        return res.status(403).json({
          error: 'GMAIL_DISCLAIMER_REQUIRED',
          message: 'You must accept the Gmail disclaimer before checking Gmail addresses.',
        });
      }
      disclaimerAccepted.add(req.ip);
      const result = await gmailChecker.checkGmail(trimmed);
      return res.json(result);
    } else {
      const result = await verifier.verify(trimmed);
      return res.json(result);
    }
  } catch (err) {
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
    } catch (err) {
      task.results.push({ email, status: 'uncertain', detail: `Error: ${err.message}` });
    }
    task.completed++;
  }

  task.status = 'completed';
  task.endTime = Date.now();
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

  const header = 'Email,Status,Detail\n';
  const rows = task.results.map(r =>
    `"${r.email}","${r.status}","${r.detail}"`
  ).join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="email-check-results-${task.id}.csv"`);
  res.send(header + rows);
});

app.post('/api/disclaimer-accept', (req, res) => {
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
  console.log(`Active Email Checker running at http://localhost:${PORT}`);
});