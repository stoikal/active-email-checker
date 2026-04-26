const { chromium } = require('playwright');

const GMAIL_DELAY_MS = 5000;
const MAX_RETRIES = 2;

function normalizeGmail(email) {
  let [local, domain] = email.split('@');
  local = local.replace(/\./g, '');
  local = local.replace(/\+.*$/, '');
  return `${local}@${domain.toLowerCase()}`;
}

class GmailChecker {
  constructor() {
    this.browser = null;
    this.context = null;
    this.page = null;
    this.initialized = false;
    this.lastCheckTime = 0;
    this.disclaimerAccepted = false;
  }

  async init() {
    if (this.initialized) return;

    this.browser = await chromium.launch({ headless: true });
    this.context = await this.browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });
    this.page = await this.context.newPage();
    this.initialized = true;
  }

  async _enforceDelay() {
    const elapsed = Date.now() - this.lastCheckTime;
    if (elapsed < GMAIL_DELAY_MS) {
      const remaining = GMAIL_DELAY_MS - elapsed;
      await new Promise(resolve => setTimeout(resolve, remaining));
    }
  }

  async check(email) {
    await this.init();
    await this._enforceDelay();

    let attempts = 0;

    while (attempts <= MAX_RETRIES) {
      attempts++;
      try {
        await this.page.goto('https://accounts.google.com/signin/recovery', {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });

        await this.page.waitForSelector('input[type="email"]', { timeout: 10000 });
        await this.page.fill('input[type="email"]', email);
        await this.page.click('button:has-text("Next")');

        try {
          await this.page.waitForSelector('[data-episode-id], .o6cuMc, .dEOOab, .TMM5Ic', { timeout: 10000 });
        } catch {
          await this.page.waitForTimeout(3000);
        }

        const pageContent = await this.page.content();

        if (pageContent.includes('No account found') || pageContent.includes("couldn't find your Google Account") || pageContent.includes("找不到您的") || pageContent.includes('data-episode-id')) {
          const episodeId = await this.page.evaluate(() => {
            const el = document.querySelector('[data-episode-id]');
            return el ? el.getAttribute('data-episode-id') : null;
          });

          if (episodeId && (episodeId.includes('password') || episodeId.includes('signin'))) {
            this.lastCheckTime = Date.now();
            return { email, status: 'verified', detail: 'Gmail account exists (password prompt shown)' };
          }

          if (pageContent.includes("couldn't find your Google Account") || pageContent.includes('No account found')) {
            this.lastCheckTime = Date.now();
            return { email, status: 'invalid', detail: 'Gmail account does not exist' };
          }
        }

        const passwordField = await this.page.$('input[type="password"]');
        if (passwordField) {
          this.lastCheckTime = Date.now();
          return { email, status: 'verified', detail: 'Gmail account exists (password prompt shown)' };
        }

        const errorEl = await this.page.$('.o6cuMc');
        if (errorEl) {
          const errorText = (await errorEl.textContent()).toLowerCase();
          if (errorText.includes("couldn't find") || errorText.includes('no account') || errorText.includes('not found')) {
            this.lastCheckTime = Date.now();
            return { email, status: 'invalid', detail: 'Gmail account does not exist' };
          }
        }

        if (pageContent.includes('captcha') || pageContent.includes('recaptcha') || pageContent.includes('unusual traffic')) {
          if (attempts <= MAX_RETRIES) {
            await this.page.waitForTimeout(2000 * attempts);
            continue;
          }
          this.lastCheckTime = Date.now();
          return { email, status: 'uncertain', detail: 'CAPTCHA or rate limit encountered' };
        }

        this.lastCheckTime = Date.now();
        return { email, status: 'uncertain', detail: 'Could not determine account status' };
      } catch (err) {
        if (attempts > MAX_RETRIES) {
          this.lastCheckTime = Date.now();
          return { email, status: 'uncertain', detail: `Error during check: ${err.message}` };
        }
        await this.page.waitForTimeout(2000 * attempts);
      }
    }

    this.lastCheckTime = Date.now();
    return { email, status: 'uncertain', detail: 'Max retries exceeded' };
  }

  async close() {
    if (this.browser) {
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

async function shutdown() {
  if (checkerInstance) {
    await checkerInstance.close();
    checkerInstance = null;
  }
}

module.exports = { checkGmail, normalizeGmail, getChecker, shutdown };