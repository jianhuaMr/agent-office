/**
 * (v0.3.0) The static fallback page (fallback.html): English text for `?lang=en`, the compact
 * card for `?kind=widget`. Nothing else: the page must work when everything else does not.
 */
const params = new URLSearchParams(location.search);

const EN: Record<string, string> = {
  title: 'This window ran into a problem',
  body: 'It was reloaded a few times automatically and still could not be shown. Your sessions are not affected; the office keeps working in the background.',
  reopen: 'Reopen'
};

if (params.get('kind') === 'widget') document.body.classList.add('widget');
if (params.get('lang') === 'en') {
  document.documentElement.lang = 'en';
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-i18n]'))) {
    const text = EN[el.dataset.i18n ?? ''];
    if (text) el.textContent = text;
  }
}
