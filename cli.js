#!/usr/bin/env node

process.env.LOG_LEVEL = 'error';

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const Table = require('cli-table3');
const verifier = require('./verifier');
const gmailChecker = require('./gmailChecker');

const INPUT_DIR = path.join(__dirname, 'input');
const OUTPUT_DIR = path.join(__dirname, 'output');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`
${chalk.bold('Active Email Checker')} — CLI Mode

${chalk.bold('Usage:')}
  node cli.js                  Process all CSVs in input/ folder
  node cli.js file.csv         Process a specific CSV file
  npm run check                Same as: node cli.js

${chalk.bold('Resume:')}
  Ctrl+C to pause at any time. Progress is saved automatically.
  Re-run the same command to continue where you left off.

${chalk.bold('Output:')}
  Results are written to output/ folder with the same filename
  (e.g. input/emails.csv → output/emails.csv)
`);
  process.exit(0);
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return { headers: [], rows: [] };

  const delimiter = lines[0].includes('\t') ? '\t' : ',';

  const headers = parseLine(lines[0], delimiter);
  const emailIdx = headers.findIndex(h => h.toLowerCase().trim() === 'email' || h.toLowerCase().trim() === 'e-mail' || h.toLowerCase().trim() === 'email address');

  let rows = [];
  if (emailIdx >= 0) {
    for (let i = 1; i < lines.length; i++) {
      const cols = parseLine(lines[i], delimiter);
      if (cols[0]) rows.push(cols);
    }
    return { headers, rows, emailIdx, delimiter };
  }

  rows = [];
  for (let i = 0; i < lines.length; i++) {
    const email = lines[i].replace(/^["']|["']$/g, '').trim();
    if (email) rows.push([email]);
  }
  return { headers: ['email'], rows, emailIdx: 0, delimiter };
}

function parseLine(line, delimiter) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function formatCsvValue(val) {
  const s = String(val || '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function statePath(inputPath) {
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  return path.join(OUTPUT_DIR, `${base}_state.json`);
}

function outputPath(inputPath) {
  return path.join(OUTPUT_DIR, path.basename(inputPath));
}

function loadState(inputPath) {
  const sp = statePath(inputPath);
  if (fs.existsSync(sp)) {
    try {
      return JSON.parse(fs.readFileSync(sp, 'utf8'));
    } catch {
      return null;
    }
  }
  return null;
}

function saveState(inputPath, state) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const sp = statePath(inputPath);
  const tmp = sp + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, sp);
}

function deleteState(inputPath) {
  const sp = statePath(inputPath);
  if (fs.existsSync(sp)) fs.unlinkSync(sp);
}

function initOutput(inputPath, headers) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const op = outputPath(inputPath);
  const outHeaders = [...headers, 'status', 'detail'];
  fs.writeFileSync(op, outHeaders.map(formatCsvValue).join(',') + '\n');
}

function appendRow(inputPath, row) {
  const op = outputPath(inputPath);
  fs.appendFileSync(op, row.map(formatCsvValue).join(',') + '\n');
}

let shuttingDown = false;

function statusBadge(status) {
  switch (status) {
    case 'verified': return chalk.green(' ✓ VERIFIED ');
    case 'invalid': return chalk.red(' ✗ INVALID ');
    case 'uncertain': return chalk.yellow(' ? UNCERTAIN ');
    default: return chalk.gray(' - SKIPPED  ');
  }
}

function drawUI(filename, total, completed, verified, invalid, uncertain, currentEmail, currentStatus, startTime) {
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const barLen = 30;
  const filled = Math.round((completed / total) * barLen);
  const bar = chalk.cyan('█').repeat(filled) + chalk.gray('░').repeat(barLen - filled);

  const elapsed = startTime ? Math.round((Date.now() - startTime) / 1000) : 0;
  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  const timeStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  const eta = completed > 0 && completed < total
    ? Math.round(((elapsed / completed) * (total - completed)))
    : 0;
  const etaMins = Math.floor(eta / 60);
  const etaSecs = eta % 60;
  const etaStr = eta > 0 ? `${etaMins > 0 ? etaMins + 'm ' : ''}${etaSecs}s` : '—';

  const remaining = total - completed;

  const lines = [
    '',
    chalk.bold.cyan(`  ${filename}`),
    '',
    `  ${bar}  ${chalk.bold(pct + '%')}  ${chalk.dim(`${completed}/${total}`)}`,
    '',
    `  ${chalk.green('✓ Verified:')}   ${chalk.bold.green(String(verified).padStart(String(total).length))}${chalk.dim(` / ${total}`)}`,
    `  ${chalk.red('✗ Invalid:')}    ${chalk.bold.red(String(invalid).padStart(String(total).length))}${chalk.dim(` / ${total}`)}`,
    `  ${chalk.yellow('? Uncertain:')}  ${chalk.bold.yellow(String(uncertain).padStart(String(total).length))}${chalk.dim(` / ${total}`)}`,
    `  ${chalk.gray('· Remaining:')}  ${chalk.bold.gray(String(remaining).padStart(String(total).length))}${chalk.dim(` / ${total}`)}`,
    '',
    `  ${chalk.dim('Elapsed:')} ${chalk.bold(timeStr)}   ${chalk.dim('ETA:')} ${chalk.bold(etaStr)}`,
  ];

  if (currentEmail) {
    lines.push('');
    lines.push(`  ${chalk.dim('Checking:')} ${chalk.white(currentEmail)}${currentStatus ? ' ' + statusBadge(currentStatus) : ''}`);
  }

  lines.push('');

  process.stdout.write('\x1B[?25l');
  process.stdout.write('\x1B[0J');
  for (const line of lines) {
    process.stdout.write(line + '\n');
  }

  const tableRows = 8;
  process.stdout.write('\x1B[' + lines.length + 'A');
}

function clearUI(lines) {
  process.stdout.write('\x1B[' + lines + 'B');
  for (let i = 0; i < lines; i++) {
    process.stdout.write('\x1B[2K\x1B[1A');
  }
}

async function processFile(inputPath) {
  const filename = path.basename(inputPath);

  if (!fs.existsSync(inputPath)) {
    console.error(chalk.red(`File not found: ${inputPath}`));
    return;
  }

  const text = fs.readFileSync(inputPath, 'utf8');
  const { headers, rows, emailIdx } = parseCsv(text);

  if (emailIdx === undefined || emailIdx < 0) {
    console.error(chalk.red(`No "email" column found in ${filename}.`));
    return;
  }

  if (rows.length === 0) {
    console.error(chalk.red(`No rows found in ${filename}`));
    return;
  }

const state = loadState(inputPath);
  const op = outputPath(inputPath);
  let startIndex = 0;
  let verified = 0;
  let invalid = 0;
  let uncertain = 0;

  if (state && state.completed > 0) {
    startIndex = state.completed;
    if (fs.existsSync(op)) {
      const outText = fs.readFileSync(op, 'utf8');
      const outLines = outText.split('\n').filter(l => l.trim());
      verified = 0; invalid = 0; uncertain = 0;
      for (let li = 1; li < outLines.length; li++) {
        const cols = parseLine(outLines[li], outLines[li].includes('\t') ? '\t' : ',');
        const s = cols[cols.length - 2];
        if (s === 'verified') verified++;
        else if (s === 'invalid') invalid++;
        else if (s === 'uncertain') uncertain++;
      }
    }
    console.log(chalk.cyan(`  Resuming from row ${startIndex + 1}/${rows.length} (${verified + invalid + uncertain} already processed)`));
  } else if (!state && fs.existsSync(op)) {
    const outText = fs.readFileSync(op, 'utf8');
    const outLines = outText.split('\n').filter(l => l.trim());
    const dataLines = outLines.length - 1;
    if (dataLines > 0) {
      startIndex = dataLines;
      for (let li = 1; li < outLines.length; li++) {
        const cols = parseLine(outLines[li], outLines[li].includes('\t') ? '\t' : ',');
        const s = cols[cols.length - 2];
        if (s === 'verified') verified++;
        else if (s === 'invalid') invalid++;
        else if (s === 'uncertain') uncertain++;
      }
      console.log(chalk.cyan(`  No state file found — recovering from output (${dataLines} rows already processed)`));
    }
  }

  if (startIndex >= rows.length) {
    console.log(chalk.green(`  Already complete! ${verified} verified, ${invalid} invalid, ${uncertain} uncertain (${rows.length} total)`));
    console.log(chalk.dim(`  Output: ${op}`));
    console.log('');
    return true;
  }

  const needsHeader = startIndex === 0 || !fs.existsSync(op);
  if (needsHeader) {
    initOutput(inputPath, headers);
  }

  const startTime = Date.now();
  let lastTableRows = [];

  for (let i = startIndex; i < rows.length; i++) {
    if (shuttingDown) {
      saveState(inputPath, { completed: i, total: rows.length, results: [] });
      console.log('');
      console.log(chalk.yellow(`  Paused at row ${i + 1}/${rows.length}. Re-run to continue.`));
      console.log(chalk.dim(`  ✅ ${verified}  ❌ ${invalid}  ⚠️ ${uncertain}`));
      return false;
    }

    const email = (rows[i][emailIdx] || '').replace(/^["']|["']$/g, '').trim().toLowerCase();

    if (!email) {
      const row = [...rows[i], '', ''];
      appendRow(inputPath, row);
      saveState(inputPath, { completed: i + 1, total: rows.length, results: [] });
      drawUI(filename, rows.length, i + 1, verified, invalid, uncertain, null, null, startTime);
      continue;
    }

    drawUI(filename, rows.length, i, verified, invalid, uncertain, email, null, startTime);

    try {
      let result;
      if (verifier.isGmail(email)) {
        result = await gmailChecker.checkGmail(email);
      } else {
        result = await verifier.verify(email);
      }
      const row = [...rows[i], result.status, result.detail];
      appendRow(inputPath, row);
      if (result.status === 'verified') verified++;
      else if (result.status === 'invalid') invalid++;
      else uncertain++;
      lastTableRows.push({ email, status: result.status, detail: result.detail });
      if (lastTableRows.length > 5) lastTableRows.shift();
    } catch (err) {
      const row = [...rows[i], 'uncertain', `Error: ${err.message}`];
      appendRow(inputPath, row);
      uncertain++;
      lastTableRows.push({ email, status: 'uncertain', detail: err.message });
      if (lastTableRows.length > 5) lastTableRows.shift();
    }

    saveState(inputPath, { completed: i + 1, total: rows.length, results: [] });

    if (shuttingDown) {
      console.log('');
      console.log(chalk.yellow(`  Paused after row ${i + 1}/${rows.length}. Re-run to continue.`));
      console.log(chalk.dim(`  ✅ ${verified}  ❌ ${invalid}  ⚠️ ${uncertain}`));
      return false;
    }
  }

  deleteState(inputPath);

  drawUI(filename, rows.length, rows.length, verified, invalid, uncertain, null, null, startTime);

  console.log('');
  console.log(chalk.bold.green(`  ✓ Done!`) + chalk.dim(` ${verified} verified, ${invalid} invalid, ${uncertain} uncertain (${rows.length} total)`));
  console.log(chalk.dim(`  Output: ${outputPath(inputPath)}`));
  console.log('');
  return true;
}

process.on('SIGINT', () => {
  if (shuttingDown) {
    console.log('\nForce quitting...');
    process.exit(1);
  }
  shuttingDown = true;
  console.log('\nPausing... (press Ctrl+C again to force quit)');
});

process.on('SIGTERM', () => {
  shuttingDown = true;
});

async function main() {
  console.log('');
  console.log(chalk.bold.cyan('  Active Email Checker'));
  console.log(chalk.dim('  ─────────────────────────────────'));
  console.log('');

  if (args.length > 0 && !args[0].startsWith('-')) {
    const inputPath = path.resolve(args[0]);
    await processFile(inputPath);
  } else {
    if (!fs.existsSync(INPUT_DIR)) {
      fs.mkdirSync(INPUT_DIR, { recursive: true });
      console.log(chalk.dim(`  Created ${chalk.white(INPUT_DIR)}`));
      console.log(chalk.dim(`  Place CSV files there and run ${chalk.white('npm run check')}`));
      return;
    }

    const files = fs.readdirSync(INPUT_DIR).filter(f => f.endsWith('.csv'));

    if (files.length === 0) {
      console.log(chalk.dim(`  No CSV files found in ${chalk.white(INPUT_DIR)}`));
      console.log(chalk.dim(`  Place your CSV files with an "email" column there and run again.`));
      return;
    }

    for (const file of files) {
      const done = await processFile(path.join(INPUT_DIR, file));
      if (!done && shuttingDown) break;
    }
  }

  await gmailChecker.shutdown();
  process.stdout.write('\x1B[?25h');
  process.exit(0);
}

main().catch(async (err) => {
  console.error(chalk.red('Fatal error:'), err);
  process.stdout.write('\x1B[?25h');
  await gmailChecker.shutdown();
  process.exit(1);
});