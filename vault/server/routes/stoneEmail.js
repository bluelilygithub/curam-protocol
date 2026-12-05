'use strict';

// Email a Stone Visualiser design PDF to the signed-in person's own address (the envelope icon, shown only inside the Vault /stone page).
// The PDF is made in the browser; this only checks it is a PDF and sends it. Never to a typed address. 10 an hour per person.
// Mounted at /api/stone/email-pdf behind requireAdmin (the page is admin only). docs/stone-visualiser.md.

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const router = express.Router();

const MAX_BYTES = 8 * 1024 * 1024;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

router.use(rateLimit({ windowMs: 60 * 60 * 1000, max: 10, keyGenerator: (req) => String(req.user?.id), standardHeaders: true, legacyHeaders: false,
  message: { error: 'You have emailed a lot of designs this hour. Try again later.' } }));

async function sendDesignPdf(user, body, deps = {}) {
  const sendEmail = deps.sendEmail || require('../utils/sendEmail');
  const to = String(user?.email || '').trim();
  if (!to) throw Object.assign(new Error('Your account has no email address to send to.'), { status: 400 });
  const pdf = Buffer.from(String(body.pdf || ''), 'base64');
  if (pdf.length < 100 || pdf.length > MAX_BYTES || pdf.subarray(0, 5).toString() !== '%PDF-') throw Object.assign(new Error('That is not a design PDF.'), { status: 400 });
  const title = String(body.title || 'Stone design').slice(0, 120);
  const link = /^https?:\/\/[^\s]+$/.test(String(body.link || '')) ? String(body.link).slice(0, 2000) : '';
  const name = `${title.replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '-') || 'stone-design'}.pdf`;
  await sendEmail({
    to, subject: `Stone design: ${title}`,
    html: `<p>Your Stone Visualiser design is attached as a PDF.</p>${link ? `<p><a href="${esc(link)}">Open this view again</a></p>` : ''}<p style="color:#6b6359">Colours are indicative. See the slab in person.</p>`,
    attachments: [{ filename: name, content: pdf, contentType: 'application/pdf' }],
  });
  return { sentTo: to };
}

router.post('/', async (req, res) => {
  try { res.json(await sendDesignPdf(req.user, req.body || {})); }
  catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The email could not be sent.' }); }
});

module.exports = router;
module.exports.sendDesignPdf = sendDesignPdf;
