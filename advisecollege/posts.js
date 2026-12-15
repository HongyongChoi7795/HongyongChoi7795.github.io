const posts = document.querySelectorAll('details[name="posts"]');
function openPost(post) {
  posts.forEach(other => { other.open = other === post; });
  if (post && post.getBoundingClientRect().top < 0) {
    post.scrollIntoView({block: 'start'});
  }
}
posts.forEach(post => {
  post.querySelector('summary').onclick = event => {
    event.preventDefault();
    openPost(post.open ? null : post);
    history.replaceState(null, '', post.open ? '#' + post.id : location.pathname);
  };
});
document.querySelectorAll('.tabs button').forEach(button => {
  button.onclick = () => {
    const section = button.closest('section');
    section.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === button));
    section.querySelectorAll('details').forEach(d => {
      d.hidden = button.textContent !== '전체' && button.textContent !== d.dataset.tag;
      if (d.hidden && d.open) {
        d.open = false;
        history.replaceState(null, '', location.pathname);
      }
    });
  };
});
function reveal() {
  const id = location.hash.slice(1);
  if (location.pathname.endsWith('/library.html')) {
    let target;
    if (id === 'news-1') target = 'columns.html';
    if (id === 'news-2' || /^guide(-[0-9]+)?$/.test(id)) target = 'guide.html';
    if (/^sat(-[0-9]+)?$/.test(id)) target = 'sat.html';
    if (target) {
      location.replace(target + location.hash);
      return;
    }
  }
  const post = document.getElementById(id);
  if (post?.matches('details')) {
    post.closest('section').querySelector('.tabs button')?.click();
    openPost(post);
    post.scrollIntoView({block:'center'});
  }
}
addEventListener('hashchange', reveal);
reveal();
