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
  if (location.pathname.endsWith('/library.html') && /^sat(-[0-9]+)?$/.test(id)) {
    location.replace('sat.html' + location.hash);
    return;
  }
  const post = document.getElementById(id);
  if (post?.matches('details')) {
    post.closest('section').querySelector('button').click();
    openPost(post);
    post.scrollIntoView({block:'center'});
  }
}
addEventListener('hashchange', reveal);
reveal();
