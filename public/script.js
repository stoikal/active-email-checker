(function () {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  let disclaimerAccepted = false;
  let currentTaskId = null;
  let pollInterval = null;
  let lastSeenCount = 0;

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

  bulkCheckBtn.addEventListener('click', async () => {
    const text = bulkEmails.value.trim();
    if (!text) return;

    const emails = text.split(/[\n,;]+/).map(e => e.trim()).filter(Boolean);
    if (emails.length === 0) return;

    bulkCheckBtn.disabled = true;
    bulkCheckBtn.textContent = 'Starting...';
    lastSeenCount = 0;

    progressArea.style.display = 'block';
    bulkResults.style.display = 'block';
    resultsTableBody.innerHTML = '';
    summaryBadges.innerHTML = '';

    try {
      const res = await fetch('/api/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails, gmailDisclaimer: disclaimerAccepted }),
      });

      const data = await res.json();

      if (data.error === 'GMAIL_DISCLAIMER_REQUIRED') {
        alert('Please accept the Gmail disclaimer above before checking Gmail addresses.');
        return;
      }

      currentTaskId = data.taskId;
      startPolling();
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      bulkCheckBtn.disabled = false;
      bulkCheckBtn.textContent = 'Check All';
    }
  });

  clearBtn.addEventListener('click', () => {
    bulkEmails.value = '';
    progressArea.style.display = 'none';
    bulkResults.style.display = 'none';
    resultsTableBody.innerHTML = '';
    if (pollInterval) clearInterval(pollInterval);
  });

  let dotCount = 0;
  function startPolling() {
    if (pollInterval) clearInterval(pollInterval);

    pollInterval = setInterval(async () => {
      try {
        const res = await fetch(`/api/status/${currentTaskId}`);
        const data = await res.json();

        const pct = data.progress || 0;
        progressFill.style.width = pct + '%';
        progressText.textContent = `${data.completed} / ${data.total} checked`;
        progressCurrent.textContent = data.currentEmail ? `Currently checking: ${data.currentEmail}...` : '';

        if (data.estimatedRemaining > 0) {
          const mins = Math.floor(data.estimatedRemaining / 60);
          const secs = data.estimatedRemaining % 60;
          progressETA.textContent = `Estimated time remaining: ${mins > 0 ? mins + 'm ' : ''}${secs}s`;
        }

        dotCount = (dotCount + 1) % 4;
        progressDots.textContent = '.'.repeat(dotCount);

        if (data.results && data.results.length > lastSeenCount) {
          for (let i = lastSeenCount; i < data.results.length; i++) {
            addResultRow(data.results[i]);
          }
          lastSeenCount = data.results.length;
          updateSummary(data.results);
        }

        if (data.status === 'completed') {
          clearInterval(pollInterval);
          pollInterval = null;
          progressDots.textContent = '';
          progressCurrent.textContent = 'Done!';
          progressETA.textContent = '';
        }
      } catch (err) {
        console.error('Polling error:', err);
      }
    }, 1000);
  }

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
    if (currentTaskId) {
      window.location.href = `/api/export/${currentTaskId}`;
    }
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