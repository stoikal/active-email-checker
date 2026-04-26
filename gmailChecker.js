const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const fs = require('fs');
const path = require('path');

puppeteer.use(StealthPlugin());

const GMAIL_DELAY_MS = 5000;
const MAX_RETRIES = 0;
const DEBUG_DIR = path.join(__dirname, 'debug');
const PROFILE_DIR = path.join(__dirname, '.browser-profile');
const DEBUG = process.env.DEBUG === '1';
const HEADED = process.env.HEADED === '1';
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome-stable';

const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = LOG_LEVELS[process.env.LOG_LEVEL] ?? LOG_LEVELS.info;

function log(level, msg, meta) {
  if (LOG_LEVELS[level] > currentLevel) return;
  const ts = new Date().toISOString();
  const entry = { level, ts, msg };
  if (meta) Object.assign(entry, meta);
  console.log(JSON.stringify(entry));
}

function normalizeGmail(email) {
  let [local, domain] = email.split('@');
  local = local.replace(/\./g, '');
  local = local.replace(/\+.*$/, '');
  return `${local}@${domain.toLowerCase()}`;
}

async function saveDebug(page, email, suffix) {
  if (!DEBUG && !suffix.includes('error')) return;
  try {
    if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR, { recursive: true });
    const safeName = email.replace(/[^a-zA-Z0-9]/g, '_');
    const ts = Date.now();
    const prefix = path.join(DEBUG_DIR, `${safeName}_${suffix}_${ts}`);
    await page.screenshot({ path: `${prefix}.png`, fullPage: true });
    const html = await page.content();
    fs.writeFileSync(`${prefix}.html`, html);
    log('debug', 'Debug artifacts saved', { prefix, suffix });
  } catch (err) {
    log('warn', 'Failed to save debug artifacts', { error: err.message });
  }
}

class GmailChecker {
  constructor() {
    this.browser = null;
    this.page = null;
    this.initialized = false;
    this.lastCheckTime = 0;
    this.checkCount = 0;
  }

  async init() {
    if (this.initialized) return;

    const hasProfile = fs.existsSync(path.join(PROFILE_DIR, 'Default', 'Preferences'));

    log('info', 'Launching Chrome with stealth plugin', {
      headed: HEADED,
      chromePath: CHROME_PATH,
      profileDir: PROFILE_DIR,
      hasProfile,
    });

    if (!hasProfile) {
      log('warn', 'No browser profile found. Run "npm run setup" first to create a warmed-up session.');
    }

    this.browser = await puppeteer.launch({
      headless: HEADED ? false : 'new',
      executablePath: CHROME_PATH,
      userDataDir: PROFILE_DIR,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-infobars',
        '--window-size=1280,800',
        '--disable-blink-features=AutomationControlled',
        `--user-data-dir=${PROFILE_DIR}`,
      ],
      defaultViewport: { width: 1280, height: 800 },
    });

    const pages = await this.browser.pages();
    this.page = pages.length > 0 ? pages[0] : await this.browser.newPage();

    await this.page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
    });

    if (hasProfile) {
      log('info', 'Warming up: visiting google.com to load session cookies');
      try {
        await this.page.goto('https://www.google.com/', { waitUntil: 'networkidle2', timeout: 15000 });
        await this.page.waitForTimeout(1000);
      } catch {
        log('warn', 'Warmup visit to google.com failed (non-fatal)');
      }
    }

    this.initialized = true;
    log('info', 'Chrome initialized with stealth and persistent profile');
  }

  async _wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async _enforceDelay() {
    const elapsed = Date.now() - this.lastCheckTime;
    if (elapsed < GMAIL_DELAY_MS) {
      const remaining = GMAIL_DELAY_MS - elapsed;
      log('debug', 'Rate limiting', { delayMs: remaining });
      await this._wait(remaining);
    }
  }

  async _getPageText() {
    return this.page.evaluate(() => {
      const body = document.body;
      if (!body) return '';
      const clone = body.cloneNode(true);
      clone.querySelectorAll('script, style, noscript').forEach(el => el.remove());
      return clone.innerText || '';
    });
  }

  async _detectResult(email) {
    const url = this.page.url();
    const visibleText = await this._getPageText();
    const html = await this.page.content();
    const lowerText = visibleText.toLowerCase();
    const lowerHtml = html.toLowerCase();

    log('info', 'Page after submit', {
      email,
      url,
      textSnippet: lowerText.substring(0, 500),
    });

    await saveDebug(this.page, email, 'detect');

    const notFoundSignals = [
      "couldn\u2019t find your google account",
      "couldn't find your google account",
      "no account found",
      "couldn\u2019t find",
      "couldn't find",
      "no google account",
      "sorry, google doesn\u2019t recognize",
      "sorry, google doesn't recognize",
      "there\u2019s no google account",
      "there's no google account",
      "find your email",
      "enter an email",
      "create a google account",
      "sign up for a google account",
      "account deleted",
      "account has been deleted",
      "this account has been deleted",
      "this account was deleted",
      "deleted account",
      "account is deleted",
    ];

    for (const signal of notFoundSignals) {
      if (lowerText.includes(signal) || lowerHtml.includes(signal)) {
        return { status: 'invalid', detail: `Gmail account does not exist (matched: "${signal}")` };
      }
    }

    const hasPasswordField = await this.page.$('input[type="password"]');
    if (hasPasswordField) {
      return { status: 'verified', detail: 'Gmail account exists (password prompt)' };
    }

    const episodeEl = await this.page.$('[data-episode-id]');
    if (episodeEl) {
      const episodeId = await this.page.evaluate(el => el?.getAttribute('data-episode-id'), episodeEl);
      if (episodeId) {
        log('debug', 'Found episode element', { email, episodeId });
        if (episodeId.includes('password') || episodeId.includes('signin') || episodeId.includes('challenge') || episodeId.includes('identifier')) {
          return { status: 'verified', detail: `Gmail account exists (episode: ${episodeId})` };
        }
      }
    }

    if (lowerText.includes('enter your password') || (lowerText.includes('password') && lowerText.includes('google'))) {
      return { status: 'verified', detail: 'Gmail account exists (password step)' };
    }

    if (lowerHtml.includes('type="password"')) {
      return { status: 'verified', detail: 'Gmail account exists (password field in HTML)' };
    }

    if (url.includes('/signin/v2') || url.includes('/signin/challenge') || url.includes('/signin/sl')) {
      return { status: 'verified', detail: `Gmail account exists (redirected to: ${url})` };
    }

    const notSecureSignals = ['this browser or app may not be secure', 'browser or app may not be secure', 'not secure'];
    for (const signal of notSecureSignals) {
      if (lowerText.includes(signal)) {
        log('warn', 'Google detected automation', { email, signal });
        return { status: 'uncertain', detail: `Google blocked access: "${signal}". Run "npm run setup" to warm up the browser profile.`, retryable: false, blocked: true };
      }
    }

    const captchaSignals = ['captcha', 'recaptcha', 'unusual traffic', 'automated requests', "verify you\u2019re human", "verify you're human", 'robot', 'not a robot'];
    for (const signal of captchaSignals) {
      if (lowerText.includes(signal) || lowerHtml.includes(signal)) {
        return { status: 'uncertain', detail: `CAPTCHA or rate limit (matched: "${signal}")`, retryable: true };
      }
    }

    log('warn', 'Could not detect result from page', {
      email,
      url,
      textSnippet: lowerText.substring(0, 1000),
    });

    return { status: 'unknown', detail: 'Could not determine account status', url, textSnippet: lowerText.substring(0, 300) };
  }

  async _checkViaMethod(email, startUrl, methodName) {
    log('info', `${methodName} check starting`, { email });

    let attempts = 0;
    while (attempts <= MAX_RETRIES) {
      attempts++;
      log('info', `${methodName} attempt`, { email, attempt: attempts });
      try {
        await this.page.goto(startUrl, { waitUntil: 'networkidle2', timeout: 30000 });

        await this.page.waitForSelector('input[type="email"], input[name="identifier"], input#identifierId', { timeout: 15000 });

        const emailInput = await this.page.$('input[type="email"], input[name="identifier"], input#identifierId');
        if (!emailInput) {
          log('warn', 'Email input not found', { email, method: methodName });
          await saveDebug(this.page, email, `${methodName}_no_input`);
          throw new Error('Email input field not found');
        }

        await emailInput.click();
        await emailInput.evaluate(el => el.value = '');
        for (const char of email) {
          await emailInput.type(char, { delay: 30 + Math.random() * 70 });
        }

        await this._wait(500 + Math.random() * 500);

        const nextBtn = await this.page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const next = buttons.find(b => /next/i.test(b.textContent || b.getAttribute('aria-label') || ''));
          return next ? true : false;
        });

        if (!nextBtn) {
          log('warn', 'Next button not found', { email, method: methodName });
          await saveDebug(this.page, email, `${methodName}_no_next`);
          throw new Error('Next button not found');
        }

        await Promise.all([
          this.page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          this.page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const next = buttons.find(b => /next/i.test(b.textContent || b.getAttribute('aria-label') || ''));
            if (next) next.click();
          }),
        ]);

        await this._wait(3000);

        try {
          await this.page.waitForSelector(
            'input[type="password"], [data-episode-id], .o6cuMc, [aria-live="assertive"], #profileIdentifier',
            { timeout: 8000 }
          );
        } catch {
          log('debug', 'Waiting for page settle', { email, method: methodName });
          await this._wait(2000);
        }

        const result = await this._detectResult(email);

        if (result.blocked) {
          log('warn', `${methodName} method blocked by Google`, { email });
          return { email, status: 'uncertain', detail: result.detail, method: methodName, blocked: true };
        }

        if (result.status === 'invalid') {
          this.lastCheckTime = Date.now();
          log('info', `${methodName} result: invalid`, { email, detail: result.detail });
          return { email, status: 'invalid', detail: result.detail, method: methodName };
        }

        if (result.status === 'verified') {
          this.lastCheckTime = Date.now();
          log('info', `${methodName} result: verified`, { email, detail: result.detail });
          return { email, status: 'verified', detail: result.detail, method: methodName };
        }

        if (result.status === 'uncertain' && result.retryable && attempts <= MAX_RETRIES) {
          log('warn', `${methodName} CAPTCHA/rate limit, retrying`, { email, attempt: attempts });
          await saveDebug(this.page, email, `${methodName}_captcha_${attempts}`);
          await this._wait(2000 * attempts);
          continue;
        }

        if (result.status === 'unknown') {
          log('warn', `${methodName} unknown result`, { email, detail: result.detail });
          await saveDebug(this.page, email, `${methodName}_unknown_${attempts}`);
          this.lastCheckTime = Date.now();
          return { email, status: 'uncertain', detail: result.detail, method: methodName };
        }

        this.lastCheckTime = Date.now();
        return { email, status: result.status, detail: result.detail, method: methodName };
      } catch (err) {
        log('error', `${methodName} error`, { email, attempt: attempts, error: err.message });
        await saveDebug(this.page, email, `${methodName}_error_${attempts}`).catch(() => {});
        if (attempts > MAX_RETRIES) {
          this.lastCheckTime = Date.now();
          return { email, status: 'uncertain', detail: `Error during check: ${err.message}`, method: methodName };
        }
        await this._wait(2000 * attempts);
      }
    }

    this.lastCheckTime = Date.now();
    return { email, status: 'uncertain', detail: `${methodName} max retries exceeded`, method: methodName };
  }

  async check(email) {
    await this.init();
    await this._enforceDelay();
    this.checkCount++;

    const recoveryResult = await this._checkViaMethod(
      email,
      'https://accounts.google.com/signin/recovery',
      'Recovery'
    );

    if (recoveryResult.status === 'invalid' || recoveryResult.status === 'verified') {
      return recoveryResult;
    }

    if (recoveryResult.blocked) {
      log('warn', 'Recovery method blocked, skipping Signin fallback', { email });
      this.lastCheckTime = Date.now();
      return recoveryResult;
    }

    log('info', 'Recovery uncertain, trying Signin fallback', { email, recoveryDetail: recoveryResult.detail });

    await this._enforceDelay();

    const signinResult = await this._checkViaMethod(
      email,
      'https://accounts.google.com/signin',
      'Signin'
    );

    if (signinResult.status === 'invalid' || signinResult.status === 'verified') {
      return signinResult;
    }

    log('warn', 'Both methods uncertain', { email, recoveryDetail: recoveryResult.detail, signinDetail: signinResult.detail });

    return {
      email,
      status: 'uncertain',
      detail: `Uncertain via both methods (Recovery: ${recoveryResult.detail}; Signin: ${signinResult.detail})`,
      method: 'both',
    };
  }

  async close() {
    if (this.browser) {
      log('info', 'Closing browser');
      await this.browser.close();
      this.browser = null;
      this.initialized = false;
    }
  }
}

let checkerInstance = null;

async function getChecker() {
  if (!checkerInstance) {
    checkerInstance = new GmailChecker();
  }
  await checkerInstance.init();
  return checkerInstance;
}

async function checkGmail(email) {
  const checker = await getChecker();
  return checker.check(email);
}

async function setup() {
  log('info', 'Opening browser for profile warmup. Browse around, then close it.');

  if (!fs.existsSync(PROFILE_DIR)) {
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
  }

  const browser = await puppeteer.launch({
    headless: false,
    executablePath: CHROME_PATH,
    userDataDir: PROFILE_DIR,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1280,800',
      '--disable-blink-features=AutomationControlled',
    ],
    defaultViewport: { width: 1280, height: 800 },
  });

  const page = (await browser.pages())[0] || await browser.newPage();
  await page.goto('https://www.google.com/', { waitUntil: 'networkidle2' });

  log('info', 'Browser is open. Please:');
  log('info', '  1. Browse some websites (google.com, youtube.com, etc.)');
  log('info', '  2. Optionally sign into a Google account');
  log('info', '  3. Close the browser window when done');

  await new Promise((resolve) => {
    browser.on('disconnected', resolve);
  });

  log('info', 'Browser closed. Profile saved to: ' + PROFILE_DIR);
  log('info', 'You can now run "npm start" and Gmail checks will use this profile.');
}

async function shutdown() {
  if (checkerInstance) {
    await checkerInstance.close();
    checkerInstance = null;
  }
}

module.exports = { checkGmail, normalizeGmail, getChecker, shutdown, setup, PROFILE_DIR };