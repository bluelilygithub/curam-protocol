// Games listen for keys on the whole window. Skip keys meant for something else: a text box (the guide chat, search), an open dialog,
// or a shortcut with Ctrl/Cmd/Alt.
export function ignoreKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  const t = e.target;
  if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return true;
  return !!document.querySelector('[role="dialog"], [role="alertdialog"]');
}
