(() => {
  const install = () => {
    if (document.getElementById('miaogit-file-tree-style')) return;
    const style = document.createElement('style');
    style.id = 'miaogit-file-tree-style';
    // GitLab replaces offscreen file rows with placeholders. WebKit's anchor
    // adjustment can move the viewport into another set of rows indefinitely.
    // Reserve each row's space while Vue removes its old child and inserts
    // the replacement, so the scroll range cannot temporarily collapse.
    style.textContent = `
      .repository-tree-list [role="tree"] { overflow-anchor: none !important; }
      .repository-tree-list [role="tree"] > li { min-height: var(--file-row-height, 32px); }
    `;
    document.head.append(style);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', install, { once: true });
  } else {
    install();
  }
})();
