// Fills each place's rail and phone bar from their templates, and shows the screen the hash names.
for (const rail of document.querySelectorAll('.rail')) rail.append(document.getElementById('rail-template').content.cloneNode(true));
for (const slot of document.querySelectorAll('.phone-bar-slot')) {
  const bar = document.getElementById('phone-bar-template').content.cloneNode(true);
  bar.querySelector('.title').textContent = slot.dataset.title;
  bar.querySelector('.sub').textContent = slot.dataset.sub;
  if ('more' in slot.dataset) bar.querySelector('.more').hidden = false;
  if (slot.dataset.back) bar.querySelector('.back').href = slot.dataset.back;
  slot.append(bar);
}
const show = () => {
  const name = location.hash.slice(1) || 'overview';
  document.body.dataset.screen = name === 'details' ? 'session' : name;
  document.body.classList.toggle('with-details', name === 'details');
};
addEventListener('hashchange', show);
show();
