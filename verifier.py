import re
import smtplib
import dns.resolver


EMAIL_REGEX = re.compile(r"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$")


def check_syntax(email):
    return bool(EMAIL_REGEX.match(email))


def get_mx_records(domain):
    try:
        answers = dns.resolver.resolve(domain, "MX")
        records = sorted(answers, key=lambda r: r.preference)
        return [(r.exchange.to_text().rstrip("."), r.preference) for r in records]
    except (dns.resolver.NoAnswer, dns.resolver.NXDOMAIN, dns.resolver.NoNameservers, dns.exception.DNSException):
        return []


def verify_smtp(email, mx_records):
    domain = email.split("@")[1]
    if not mx_records:
        mx_records = get_mx_records(domain)
    if not mx_records:
        return {"status": "invalid", "detail": "No MX records found for domain"}

    for mx_host, _ in mx_records:
        try:
            server = smtplib.SMTP(timeout=10)
            server.connect(mx_host, 25)
            server.ehlo_or_helo_if_needed()
            server.mail("verify@example.com")
            code, message = server.rcpt(email)
            server.quit()
            if code == 250:
                return {"status": "verified", "detail": "Mailbox confirmed by server"}
            elif code == 550:
                return {"status": "invalid", "detail": "Mailbox does not exist"}
            else:
                return {"status": "uncertain", "detail": f"Server returned {code}: {message.decode(errors='replace')}"}
        except smtplib.SMTPServerDisconnected:
            continue
        except smtplib.SMTPConnectError:
            continue
        except smtplib.SMTPRecipientsRefused:
            return {"status": "invalid", "detail": "Recipient rejected by server"}
        except Exception as e:
            continue

    return {"status": "uncertain", "detail": "Could not verify via SMTP - all servers refused connection"}


def verify_email(email):
    if not check_syntax(email):
        return {"email": email, "status": "invalid", "detail": "Invalid email syntax"}

    domain = email.split("@")[1]
    mx_records = get_mx_records(domain)
    if not mx_records:
        return {"email": email, "status": "invalid", "detail": "No MX records found for domain"}

    return {"email": email, **verify_smtp(email, mx_records)}