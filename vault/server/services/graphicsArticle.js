'use strict';

// Graphics -> "Article images": reading an article from a public URL through the Web Extractor's article reader. Planning the pictures
// follows the genai-image-workflow skill and lives in services/imageWorkflow/article.js (docs/image-workflow.md).

const TITLE_MAX = 200;
const clip = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Reads a public article page: { title, text, notice }. Same safe fetch and reader as the Web Extractor's "Article content". */
async function readArticleUrl(url, deps = {}) {
  const runExtraction = deps.runExtraction || require('./webExtractorService').runExtraction;
  const out = await runExtraction(url, 'article');
  return { title: clip(out.title, TITLE_MAX), text: String(out.text || '').trim(), notice: out.notice || '' };
}

module.exports = { readArticleUrl };
