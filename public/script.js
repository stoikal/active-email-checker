(function () {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  let disclaimerAccepted = false;
  let allResults = [];

  const disclaimerBanner = $('#disclaimerBanner');
  const acceptBtn = $('#acceptDisclaimerBtn');

  if (acceptBtn) {
    acceptBtn.addEventListener('click', () => {
      disclaimerAccepted = true;
      disclaimerBanner.classList.add('hidden');
      fetch('/api/disclaimer-accept', { method: 'POST' });
    });
  }

  $$('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.tab').forEach(t => t.classList.remove('active'));
      $$('.tab-content').forEach(c => c.classList.remove('active'));
      tab.classList.add('active');
      $(`#tab-${tab.dataset.tab}`).classList.add('active');
    });
  });

  const checkBtn = $('#checkBtn');
  const singleEmail = $('#singleEmail');
  const singleResult = $('#singleResult');

  checkBtn.addEventListener('click', async () => {
    const email = singleEmail.value.trim();
    if (!email) return;

    checkBtn.disabled = true;
    checkBtn.textContent = 'Checking...';
    singleResult.style.display = 'block';
    singleResult.innerHTML = '<div class="result-badge uncertain"><span class="loading"></span> Verifying...</div>';

    try {
      const res = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, gmailDisclaimer: disclaimerAccepted }),
      });

      const data = await res.json();

      if (data.error === 'GMAIL_DISCLAIMER_REQUIRED') {
        singleResult.innerHTML = `<div class="result-badge uncertain">Please accept the Gmail disclaimer above before checking Gmail addresses.</div>`;
      } else {
        singleResult.innerHTML = renderResult(data);
      }
    } catch (err) {
      singleResult.innerHTML = `<div class="result-badge uncertain">Error: ${err.message}</div>`;
    } finally {
      checkBtn.disabled = false;
      checkBtn.textContent = 'Check';
    }
  });

  singleEmail.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') checkBtn.click();
  });

  const bulkCheckBtn = $('#bulkCheckBtn');
  const clearBtn = $('#clearBtn');
  const bulkEmails = $('#bulkEmails');
  const progressArea = $('#progressArea');
  const progressFill = $('#progressFill');
  const progressText = $('#progressText');
  const progressCurrent = $('#progressCurrent');
  const progressETA = $('#progressETA');
  const progressDots = $('#progressDots');
  const bulkResults = $('#bulkResults');
  const summaryBadges = $('#summaryBadges');
  const resultsTableBody = $('#resultsTable tbody');
  const exportBtn = $('#exportBtn');
  let checking = false;

  bulkCheckBtn.addEventListener('click', async () => {
    if (checking) return;
    const text = bulkEmails.value.trim();
    if (!text) return;

    const emails = [...new Set(text.split(/[\n,;]+/).map(e => e.trim().toLowerCase()).filter(Boolean))];
    if (emails.length === 0) return;

    checking = true;
    bulkCheckBtn.disabled = true;
    bulkCheckBtn.textContent = 'Checking...';
    clearBtn.disabled = true;
    allResults = [];

    progressArea.style.display = 'block';
    bulkResults.style.display = 'block';
    resultsTableBody.innerHTML = '';
    summaryBadges.innerHTML = '';

    const total = emails.length;
    const startTime = Date.now();

    for (let i = 0; i < total; i++) {
      const email = emails[i];
      progressFill.style.width = Math.round((i / total) * 100) + '%';
      progressText.textContent = `${i} / ${total} checked`;
      progressCurrent.textContent = `Checking: ${email}...`;
      progressDots.textContent = '.';

      try {
        const res = await fetch('/api/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, gmailDisclaimer: disclaimerAccepted }),
        });

        const data = await res.json();

        if (data.error === 'GMAIL_DISCLAIMER_REQUIRED') {
          addResultRow({ email, status: 'uncertain', detail: 'Gmail disclaimer not accepted' });
          allResults.push({ email, status: 'uncertain', detail: 'Gmail disclaimer not accepted' });
          break;
        }

        addResultRow(data);
        allResults.push(data);
      } catch (err) {
        addResultRow({ email, status: 'uncertain', detail: `Error: ${err.message}` });
        allResults.push({ email, status: 'uncertain', detail: `Error: ${err.message}` });
      }

      updateSummary(allResults);

      const elapsed = Date.now() - startTime;
      if (i > 0) {
        const estimatedTotal = (elapsed / (i + 1)) * total;
        const remaining = Math.max(0, Math.round((estimatedTotal - elapsed) / 1000));
        const mins = Math.floor(remaining / 60);
        const secs = remaining % 60;
        progressETA.textContent = `Estimated time remaining: ${mins > 0 ? mins + 'm ' : ''}${secs}s`;
      }
    }

    progressFill.style.width = '100%';
    progressText.textContent = `${total} / ${total} checked`;
    progressCurrent.textContent = 'Done!';
    progressETA.textContent = '';
    progressDots.textContent = '';

    checking = false;
    bulkCheckBtn.disabled = false;
    bulkCheckBtn.textContent = 'Check All';
    clearBtn.disabled = false;
  });

  clearBtn.addEventListener('click', () => {
    if (checking) return;
    bulkEmails.value = '';
    progressArea.style.display = 'none';
    bulkResults.style.display = 'none';
    resultsTableBody.innerHTML = '';
    summaryBadges.innerHTML = '';
    allResults = [];
  });

  function updateSummary(results) {
    let verified = 0, invalid = 0, uncertain = 0;
    results.forEach(r => {
      if (r.status === 'verified') verified++;
      else if (r.status === 'invalid') invalid++;
      else uncertain++;
    });
    summaryBadges.innerHTML = `
      <span class="summary-badge verified">${verified} Verified</span>
      <span class="summary-badge invalid">${invalid} Invalid</span>
      <span class="summary-badge uncertain">${uncertain} Uncertain</span>
    `;
  }

  function addResultRow(result) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(result.email)}</td>
      <td><span class="result-badge ${result.status}">${badgeIcon(result.status)} ${capitalize(result.status)}</span></td>
      <td>${escapeHtml(result.detail)}</td>
    `;
    resultsTableBody.appendChild(tr);
  }

  exportBtn.addEventListener('click', () => {
    if (allResults.length === 0) return;
    const csv = allResults.map(r =>
      `"${r.email}","${r.status}","${r.detail}"`
    ).join('\n');
    const header = 'Email,Status,Detail\n';
    const blob = new Blob([header + csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'email-check-results.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  function renderResult(data) {
    return `<div class="result-badge ${data.status}">
      <strong>${escapeHtml(data.email)}</strong>
      ${badgeIcon(data.status)} ${capitalize(data.status)} — ${escapeHtml(data.detail)}
    </div>`;
  }

  function badgeIcon(status) {
    if (status === 'verified') return '✅';
    if (status === 'invalid') return '❌';
    return '⚠️';
  }

  function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
})();