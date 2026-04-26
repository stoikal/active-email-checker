const dns = require('dns').promises;
const nodemailer = require('nodemailer');

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function isGmail(email) {
  const domain = email.split('@')[1].toLowerCase();
  return domain === 'gmail.com' || domain === 'googlemail.com';
}

function validateSyntax(email) {
  return EMAIL_REGEX.test(email);
}

async function lookupMX(domain) {
  try {
    const records = await dns.resolveMx(domain);
    records.sort((a, b) => a.priority - b.priority);
    return records;
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') {
      return null;
    }
    throw err;
  }
}

async function verifySMTP(email, mxRecords) {
  const domain = email.split('@')[1];
  const mxHost = mxRecords[0].exchange;

  return new Promise((resolve) => {
    const transporter = nodemailer.createTransport({
      host: mxHost,
      port: 25,
      secure: false,
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10000,
      greetingTimeout: 5000,
      socketTimeout: 5000,
    });

    transporter.verify((err) => {
      if (err) {
        transporter.close();
        resolve({ status: 'uncertain', detail: 'Could not connect to mail server' });
        return;
      }

      transporter.sendMail({
        from: 'checker@localhost.local',
        to: email,
        subject: 'Test',
        text: 'Test',
      }, (err, info) => {
        transporter.close();
        if (err) {
          const msg = (err.message || '').toLowerCase();
          if (msg.includes('does not exist') || msg.includes('no such user') || msg.includes('invalid') || msg.includes('not found') || msg.includes('rejected') || msg.includes('undeliverable') || msg.includes('no mailbox') || msg.includes('relay') === false) {
            resolve({ status: 'invalid', detail: 'Mailbox does not exist' });
          } else if (msg.includes('greylist') || msg.includes('try again') || msg.includes('temporar') || msg.includes('quota') || msg.includes('rate limit')) {
            resolve({ status: 'uncertain', detail: 'Server returned temporary error' });
          } else {
            resolve({ status: 'uncertain', detail: 'Could not verify mailbox' });
          }
        } else {
          resolve({ status: 'verified', detail: 'Server accepted the address' });
        }
      });
    });
  });
}

async function verify(email) {
  if (!validateSyntax(email)) {
    return { email, status: 'invalid', detail: 'Invalid email syntax' };
  }

  const domain = email.split('@')[1];
  const mxRecords = await lookupMX(domain);

  if (!mxRecords) {
    return { email, status: 'invalid', detail: 'Domain has no MX records' };
  }

  const smtpResult = await verifySMTP(email, mxRecords);
  return { email, ...smtpResult, mxRecords: mxRecords.map(r => r.exchange) };
}

module.exports = { verify, isGmail, validateSyntax };