// Runs in the main frame's isolated WebKit content world. Only WebKit handles credentials.
const here = __EXPECTED_URL__;
const route = new URL(here);
if (location.href !== here || location.origin !== 'https://github.com') return null;
const root = route.pathname.replace(/\/(?:changes|files)\/?$/, '');
function stats() {
  const link = Array.from(document.querySelectorAll('a[href]')).find(a => [root+'/changes', root+'/files'].includes(a.pathname) && /Files changed/i.test(a.textContent));
  const count = link?.textContent.match(/Files changed\s*([\d,]+)/i)?.[1];
  const text = Array.from(document.querySelectorAll('.sr-only,[class*=VisuallyHidden],[aria-label^="Lines changed:"]')).map(e => e.getAttribute('aria-label') || e.textContent).find(t => t && /[\d,]+ additions?\s*(?:&|and)\s*[\d,]+ deletions?/i.test(t));
  const totals = text?.match(/([\d,]+) additions?\s*(?:&|and)\s*([\d,]+) deletions?/i);
  const val = s => Number(s.replaceAll(',',''));
  return count && totals ? {count:val(count), added:val(totals[1]), removed:val(totals[2])} : null;
}
let expected;
for (let i=0; i<24 && location.href === here && !(expected=stats()); i++) await new Promise(r=>setTimeout(r,250));
return location.href === here && expected ? JSON.stringify(expected) : null;
