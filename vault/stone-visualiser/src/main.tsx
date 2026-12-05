import { createRoot } from 'react-dom/client';
import App from './App';
import './ui.css';

document.body.style.margin = '0';
createRoot(document.getElementById('root')!).render(<App />);

// Embedded in another site: tell only that site our content height, so its frame can grow to fit (a frame can't scroll-stick anything inside it).
// We accept no messages back. Copied in spirit from cellar-planner/lite-wordpress/cellar-lite-fill.js (auto-height only).
if (window.parent !== window) {
  const parent = location.ancestorOrigins?.[0] ?? (document.referrer ? new URL(document.referrer).origin : '');
  if (parent) {
    let last = 0;
    new ResizeObserver(() => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      if (height !== last) { last = height; window.parent.postMessage({ type: 'stone-vis:height', version: 1, height }, parent); }
    }).observe(document.body);
  }
}
