(() => {
  const options = Array.from(document.querySelectorAll('[data-choice]'));
  const key = 'advisecollege.preview';
  const url = new URL(location.href);
  let selected = url.searchParams.get('view');
  try { selected ||= localStorage.getItem(key); } catch {}
  function choose(index) {
    const button = options[(index + options.length) % options.length];
    const view = button.dataset.choice;
    document.body.dataset.view = view;
    options.forEach(item => item.setAttribute('aria-pressed', item === button));
    document.title = '미주대학닷컴 | ' + button.textContent;
    try { localStorage.setItem(key, view); } catch {}
    const current = new URL(location.href);
    current.searchParams.set('view', view);
    current.hash = '';
    history.replaceState(null, '', current);
    window.scrollTo(0, 0);
  }
  function cycle(direction) {
    choose(options.findIndex(item => item.dataset.choice === document.body.dataset.view) + direction);
  }
  document.querySelector('#prev').onclick = () => cycle(-1);
  document.querySelector('#next').onclick = () => cycle(1);
  options.forEach((item, i) => item.onclick = () => choose(i));
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowLeft') cycle(-1);
    if (event.key === 'ArrowRight') cycle(1);
  });
  choose(Math.max(0, options.findIndex(item => item.dataset.choice === selected)));
  if (url.hash === '#program') document.querySelector('#program').scrollIntoView();
})();

document.querySelectorAll('.board').forEach(board => {
  const buttons = board.querySelectorAll('.filters button');
  const entries = board.querySelectorAll('.entry');
  buttons.forEach((button, index) => {
    button.onclick = () => {
      buttons.forEach(item => item.setAttribute('aria-pressed', item === button));
      entries.forEach((entry, position) => {
        entry.hidden = index === 0 ? position >= 3 : entry.dataset.category !== button.textContent;
      });
    };
  });
});
