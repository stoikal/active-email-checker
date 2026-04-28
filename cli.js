#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const verifier = require('./verifier');
const gmailChecker = require('./gmailChecker');

const INPUT_DIR = path.join(__dirname, 'input');
const OUTPUT_DIR = path.join(__dirname, 'output');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Active Email Checker — CLI Mode

Usage:
  node cli.js                  Process all CSVs in input/ folder
  node cli.js file.csv         Process a specific CSV file
  npm run check                Same as: node cli.js

Resume:
  Ctrl+C to pause at any time. Progress is saved automatically.
  Re-run the same command to continue where you left off.

Output:
  Results are written to output/ folder with the same filename
  (e.g. input/emails.csv → output/emails.csv)

Options:
  -h, --help    Show this help message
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
  fs.writeFileSync(statePath(inputPath), JSON.stringify(state, null, 2));
}

function deleteState(inputPath) {
  const sp = statePath(inputPath);
  if (fs.existsSync(sp)) fs.unlinkSync(sp);
}

function writeOutput(inputPath, headers, rows) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const op = outputPath(inputPath);
  const outHeaders = [...headers, 'status', 'detail'];
  const lines = [outHeaders.map(formatCsvValue).join(',')];
  rows.forEach(row => lines.push(row.map(formatCsvValue).join(',')));
  fs.writeFileSync(op, lines.join('\n') + '\n');
}

let shuttingDown = false;

async function processFile(inputPath) {
  const filename = path.basename(inputPath);

  if (!fs.existsSync(inputPath)) {
    console.error(`File not found: ${inputPath}`);
    return;
  }

  console.log(`Processing: ${filename}`);

  const text = fs.readFileSync(inputPath, 'utf8');
  const { headers, rows, emailIdx } = parseCsv(text);

  if (emailIdx === undefined || emailIdx < 0) {
    console.error(`No "email" column found in ${filename}. Add a header row with "email" as a column name.`);
    return;
  }

  if (rows.length === 0) {
    console.error(`No rows found in ${filename}`);
    return;
  }

  const state = loadState(inputPath);
  let startIndex = 0;
  let completedRows = [];

  if (state) {
    startIndex = state.completed || 0;
    completedRows = state.results || [];
    console.log(`Resuming from row ${startIndex + 1}/${rows.length}`);
  }

  for (let i = startIndex; i < rows.length; i++) {
    if (shuttingDown) {
      console.log(`\nPaused at row ${i + 1}/${rows.length}. Re-run to continue.`);
      saveState(inputPath, { completed: i, total: rows.length, results: completedRows });
      writeOutput(inputPath, headers, completedRows);
      return false;
    }

    const email = (rows[i][emailIdx] || '').replace(/^["']|["']$/g, '').trim().toLowerCase();

    if (!email) {
      completedRows.push([...rows[i], '', '']);
      writeOutput(inputPath, headers, completedRows);
      continue;
    }

    console.log(`  [${i + 1}/${rows.length}] ${email}`);

    try {
      let result;
      if (verifier.isGmail(email)) {
        result = await gmailChecker.checkGmail(email);
      } else {
        result = await verifier.verify(email);
      }
      completedRows.push([...rows[i], result.status, result.detail]);
      const icon = result.status === 'verified' ? '✅' : result.status === 'invalid' ? '❌' : '⚠️';
      console.log(`    ${icon} ${result.status} — ${result.detail}`);
    } catch (err) {
      completedRows.push([...rows[i], 'uncertain', `Error: ${err.message}`]);
      console.log(`    ⚠️ uncertain — ${err.message}`);
    }

    writeOutput(inputPath, headers, completedRows);
    saveState(inputPath, { completed: i + 1, total: rows.length, results: completedRows });

    if (shuttingDown) {
      console.log(`\nPaused after row ${i + 1}/${rows.length}. Re-run to continue.`);
      return false;
    }
  }

  deleteState(inputPath);

  const verified = completedRows.filter(r => r[r.length - 2] === 'verified').length;
  const invalid = completedRows.filter(r => r[r.length - 2] === 'invalid').length;
  const uncertain = completedRows.filter(r => r[r.length - 2] === 'uncertain').length;

  console.log(`\nDone! ${verified} ✅ verified, ${invalid} ❌ invalid, ${uncertain} ⚠️ uncertain`);
  console.log(`Output: ${outputPath(inputPath)}`);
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
  if (args.length > 0 && !args[0].startsWith('-')) {
    const inputPath = path.resolve(args[0]);
    await processFile(inputPath);
  } else {
    if (!fs.existsSync(INPUT_DIR)) {
      fs.mkdirSync(INPUT_DIR, { recursive: true });
      console.log(`Created input/ folder. Place CSV files there and run again.`);
      console.log(`  Input:  ${INPUT_DIR}`);
      console.log(`  Output: ${OUTPUT_DIR}`);
      return;
    }

    const files = fs.readdirSync(INPUT_DIR).filter(f => f.endsWith('.csv'));

    if (files.length === 0) {
      console.log(`No CSV files found in ${INPUT_DIR}`);
      console.log(`Place your CSV files with an "email" column in that folder and run again.`);
      return;
    }

    for (const file of files) {
      const done = await processFile(path.join(INPUT_DIR, file));
      if (!done && shuttingDown) break;
      console.log('');
    }
  }

  await gmailChecker.shutdown();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('Fatal error:', err);
  await gmailChecker.shutdown();
  process.exit(1);
});