'use strict';

// node server/routes/stoneEmail.test.js   (the Stone Visualiser email). No email is sent; sendEmail is faked.

const assert = require('assert');
const { sendDesignPdf } = require('./stoneEmail');

const okPdf = Buffer.from('%PDF-1.4\n' + 'x'.repeat(200));

(async () => {
  let sent = null;
  const deps = { sendEmail: async (opts) => { sent = opts; } };

  // a real PDF to an account with an address sends it as an attachment
  await sendDesignPdf({ email: 'a@b.com' }, { pdf: okPdf.toString('base64'), title: 'Breccia island' }, deps);
  assert.ok(sent && sent.to === 'a@b.com', 'sends to the person');
  assert.strictEqual(sent.attachments[0].contentType, 'application/pdf');
  assert.match(sent.attachments[0].filename, /Breccia-island\.pdf/);

  // no account email
  await assert.rejects(sendDesignPdf({ email: '' }, { pdf: okPdf.toString('base64') }, deps), /no email address/);

  // not a PDF
  await assert.rejects(sendDesignPdf({ email: 'a@b.com' }, { pdf: Buffer.from('not a pdf').toString('base64') }, deps), /not a design PDF/);

  // oversized
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(9 * 1024 * 1024)]);
  await assert.rejects(sendDesignPdf({ email: 'a@b.com' }, { pdf: big.toString('base64') }, deps), /not a design PDF/);

  console.log('stoneEmail tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
