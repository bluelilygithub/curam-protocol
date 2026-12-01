const nodemailer = require('nodemailer');
const https = require('https');
const { runtimeConfig } = require('../config/runtime');
const { htmlToText } = require('../services/emailFollowUp/htmlText');

function configuredValue(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^(missing|not configured|your_|changeme|example)/i.test(text)) return null;
  return text;
}

function envMailChannelKey() {
  return configuredValue(
    process.env.MAIL_CHANNEL_API_KEY ||
    process.env.MAILCHANNELS_API_KEY ||
    process.env.MAILCHANNEL_API_KEY
  );
}

async function getStoredMailChannelKey() {
  try {
    const { pool } = require('../db');
    const { rows } = await pool.query("SELECT value FROM workspace_settings WHERE key='MAIL_CHANNEL_API_KEY' LIMIT 1");
    const key = configuredValue(rows[0]?.value);
    if (key) return key;
  } catch (_) {
    /* Older deployments may not have workspace_settings yet. */
  }

  try {
    const { pool } = require('../db');
    const { rows } = await pool.query(`
      SELECT s.value
      FROM settings s
      LEFT JOIN users u ON u.id = s."userId"
      WHERE s.key='MAIL_CHANNEL_API_KEY'
      ORDER BY COALESCE(u."isAdmin", FALSE) DESC, s."userId" ASC NULLS LAST
      LIMIT 1
    `);
    return configuredValue(rows[0]?.value);
  } catch (_) {
    /* Fall through to legacy global settings table shape. */
  }

  try {
    const { pool } = require('../db');
    const { rows } = await pool.query("SELECT value FROM settings WHERE key='MAIL_CHANNEL_API_KEY' LIMIT 1");
    return configuredValue(rows[0]?.value);
  } catch (_) {
    return null;
  }
}

async function getMailChannelKey() {
  return envMailChannelKey() || await getStoredMailChannelKey();
}

function defaultFromAddress(from) {
  return configuredValue(from) ||
    configuredValue(process.env.MAIL_FROM) ||
    configuredValue(process.env.SMTP_FROM) ||
    configuredValue(process.env.SMTP_USER) ||
    'noreply@curam-ai.com.au';
}

function smtpConfig() {
  const host = configuredValue(process.env.SMTP_HOST);
  const user = configuredValue(process.env.SMTP_USER);
  const pass = configuredValue(process.env.SMTP_PASS);
  if (!host || !user || !pass) return null;
  return {
    host,
    port: parseInt(process.env.SMTP_PORT || '587'),
    secure: process.env.SMTP_PORT === '465',
    auth: { user, pass },
  };
}

/** Monitored inbox for replies (MAIL_REPLY_TO); also receives List-Unsubscribe requests. */
function defaultReplyTo() {
  return configuredValue(process.env.MAIL_REPLY_TO);
}

/** Bulk-sender headers Gmail/Yahoo look for. Unsubscribe requests go to the monitored reply address, else the From address. */
function listHeaders(fromAddress, replyTo) {
  const box = replyTo || String(fromAddress).replace(/^.*<([^>]+)>.*$/, '$1');
  return { 'List-Unsubscribe': `<mailto:${box}?subject=unsubscribe>` };
}

/** Turn "a@x.com, b@y.com" (or an array) into a clean, de-duplicated array of addresses. */
function splitAddresses(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,;\n]+/);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const a = String(raw || '').trim();
    if (!a || seen.has(a.toLowerCase())) continue;
    seen.add(a.toLowerCase());
    out.push(a);
  }
  return out;
}

/**
 * Send an email via MailChannels (if key configured) or SMTP nodemailer.
 * Always sends text/plain + text/html (text derived from html when not given), Reply-To (MAIL_REPLY_TO by default) and List-Unsubscribe.
 * @param {{ to: string|string[], subject: string, html: string, text?: string, from?: string, cc?: string|string[], replyTo?: string, attachments?: Array<{filename: string, content: Buffer, contentType: string}> }} opts
 */
async function sendEmail({ to, subject, html, text, from, cc, replyTo, attachments }) {
  if (runtimeConfig.disableEmail) {
    const reason = `Email disabled by DISABLE_EMAIL; skipped "${subject}" to ${to}`;
    console.log(`[runtime] ${reason}`);
    return { ok: false, skipped: true, reason };
  }

  const toList = splitAddresses(to);
  // An address already in To is not repeated in Cc
  const ccList = splitAddresses(cc).filter(a => !toList.some(t => t.toLowerCase() === a.toLowerCase()));

  const fromAddress = defaultFromAddress(from);
  replyTo = replyTo || defaultReplyTo();
  // Both parts make the message multipart/alternative; HTML-only mail scores worse with spam filters
  const plain = text || htmlToText(html);
  const headers = listHeaders(fromAddress, replyTo);

  const mailChannelKey = await getMailChannelKey();

  if (mailChannelKey) {
    const personalization = { to: toList.map(email => ({ email })) };
    if (ccList.length) personalization.cc = ccList.map(email => ({ email }));

    const payload = JSON.stringify({
      personalizations: [personalization],
      from: { email: fromAddress },
      ...(replyTo ? { reply_to: { email: replyTo } } : {}),
      subject,
      headers,
      // MailChannels requires text/plain before text/html
      content: [{ type: 'text/plain', value: plain }, { type: 'text/html', value: html }],
      ...(attachments && attachments.length ? {
        attachments: attachments.map(a => ({
          filename:    a.filename,
          content:     a.content.toString('base64'),
          type:        a.contentType || 'application/octet-stream',
          disposition: 'attachment',
        })),
      } : {}),
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'api.mailchannels.net',
          path: '/tx/v1/send',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Api-Key': mailChannelKey,
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const messageId = res.headers['x-message-id'] || null;
              resolve({ ok: true, provider: 'mailchannels', messageId, accepted: toList.concat(ccList), rejected: [] });
            } else {
              reject(new Error(`MailChannels error ${res.statusCode}: ${Buffer.concat(chunks).toString()}`));
            }
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  // Fallback: SMTP via nodemailer
  const smtp = smtpConfig();
  if (!smtp) {
    throw new Error('Email delivery is not configured. Set MAIL_CHANNEL_API_KEY, or set SMTP_HOST, SMTP_USER, and SMTP_PASS.');
  }
  const transporter = nodemailer.createTransport(smtp);

  const info = await transporter.sendMail({
    from: fromAddress,
    to: toList,
    cc: ccList.length ? ccList : undefined,
    replyTo: replyTo || undefined,
    subject,
    text: plain,
    html,
    headers,
    attachments: attachments && attachments.length
      ? attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType }))
      : undefined,
  });
  return { ok: true, provider: 'smtp', messageId: info?.messageId || null, accepted: info?.accepted || [], rejected: info?.rejected || [], response: info?.response || null };
}

/** Is email set up on this server (a MailChannels key or SMTP settings, and not switched off)? For screens that offer to send something. */
sendEmail.splitAddresses = splitAddresses;

sendEmail.isConfigured = async function isConfigured() {
  if (runtimeConfig.disableEmail) return false;
  return !!((await getMailChannelKey()) || smtpConfig());
};

module.exports = sendEmail;
