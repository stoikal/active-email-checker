import asyncio
import re
import sys
import threading
import time
from playwright.async_api import async_playwright


GMAIL_DOMAINS = {"gmail.com", "googlemail.com"}

RATE_LIMIT_SECONDS = 5

_last_check_time = 0.0
_lock = threading.Lock()
_loop = None
_loop_lock = threading.Lock()
_browser = None
_playwright_instance = None


def normalize_gmail(email):
    local, domain = email.rsplit("@", 1)
    local = local.replace(".", "")
    local = re.sub(r"\+.*$", "", local)
    return f"{local}@{domain}"


def is_gmail(email):
    try:
        domain = email.rsplit("@", 1)[1].lower()
        return domain in GMAIL_DOMAINS
    except (ValueError, IndexError):
        return False


def _get_loop():
    global _loop
    with _loop_lock:
        if _loop is None or _loop.is_closed():
            if sys.platform == "win32":
                _loop = asyncio.ProactorEventLoop()
            else:
                _loop = asyncio.new_event_loop()
            asyncio.set_event_loop(_loop)
        return _loop


async def _ensure_browser():
    global _browser, _playwright_instance
    if _browser is None or not _browser.is_connected():
        if _playwright_instance:
            try:
                await _playwright_instance.stop()
            except Exception:
                pass
        _playwright_instance = await async_playwright().start()
        _browser = await _playwright_instance.chromium.launch(headless=True)


async def _close_browser():
    global _browser, _playwright_instance
    if _browser:
        try:
            await _browser.close()
        except Exception:
            pass
        _browser = None
    if _playwright_instance:
        try:
            await _playwright_instance.stop()
        except Exception:
            pass
        _playwright_instance = None


async def check_gmail(email):
    global _last_check_time

    normalized = normalize_gmail(email)

    with _lock:
        elapsed = time.time() - _last_check_time
        if elapsed < RATE_LIMIT_SECONDS:
            await asyncio.sleep(RATE_LIMIT_SECONDS - elapsed)

    await _ensure_browser()

    page = None
    try:
        page = await _browser.new_page()
        await page.goto("https://accounts.google.com/signin/recovery", timeout=30000)
        await page.wait_for_load_state("networkidle", timeout=15000)

        email_input = page.locator('input[type="email"], input[name="identifier"]')
        await email_input.wait_for(state="visible", timeout=10000)
        await email_input.fill(email)
        await page.keyboard.press("Enter")

        await page.wait_for_load_state("networkidle", timeout=15000)
        await asyncio.sleep(3)

        page_text = (await page.inner_text("body")).lower()
        page_url = page.url.lower()

        no_account_indicators = [
            "couldn't find your google account",
            "couldn't find your account",
            "no account found",
            "find a google account",
            "try again",
        ]
        for indicator in no_account_indicators:
            if indicator in page_text:
                return {"email": email, "normalized": normalized, "status": "invalid", "detail": "Gmail account does not exist"}

        captcha_indicators = ["captcha", "recaptcha", "unusual traffic", "verify you are human"]
        for indicator in captcha_indicators:
            if indicator in page_text or indicator in page_url:
                return {"email": email, "normalized": normalized, "status": "uncertain", "detail": "CAPTCHA encountered - try again later"}

        password_indicators = ["enter your password", "sign in", "password"]
        for indicator in password_indicators:
            if indicator in page_text:
                return {"email": email, "normalized": normalized, "status": "verified", "detail": "Gmail account exists"}

        if "challenge" in page_url or "signin" in page_url:
            return {"email": email, "normalized": normalized, "status": "verified", "detail": "Gmail account exists (redirected to sign-in)"}

        return {"email": email, "normalized": normalized, "status": "uncertain", "detail": "Could not determine account status"}

    except Exception as e:
        return {"email": email, "normalized": normalized, "status": "uncertain", "detail": f"Error during check: {str(e)}"}
    finally:
        with _lock:
            _last_check_time = time.time()
        if page:
            try:
                await page.close()
            except Exception:
                pass


def check_gmail_sync(email):
    loop = _get_loop()
    if loop.is_running():
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(asyncio.run, check_gmail(email))
            return future.result()
    return loop.run_until_complete(check_gmail(email))


def shutdown():
    loop = _get_loop()
    try:
        loop.run_until_complete(_close_browser())
    except Exception:
        pass