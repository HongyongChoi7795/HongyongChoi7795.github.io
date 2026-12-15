(() => {
  const brand = 'Advise College';
  const consultation = 'consult.html';
  const menu = [
    ['./#program', '입시 로드맵'],
    ['library.html', '공지사항'],
    ['columns.html', '입시 칼럼'],
    ['guide.html', '입시 가이드'],
    ['sat.html', 'SAT 학습법']
  ];

  const header = document.querySelector('header');
  header.innerHTML = `
    <a class="brand" href="./">${brand}</a>
    <nav aria-label="주 메뉴">
      ${menu.map(([url, label]) => `<a href="${url}">${label}</a>`).join('')}
    </nav>
    <a class="cta" href="${consultation}">1:1 상담 문의 →</a>`;

  function markCurrentPage() {
    const page = location.pathname.split('/').pop() || 'index.html';
    header.querySelectorAll('nav a, .cta').forEach(link => {
      const url = link.getAttribute('href');
      const active = url === page ||
        (url === './#program' && page === 'index.html' && location.hash === '#program');
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }
  markCurrentPage();
  window.addEventListener('hashchange', markCurrentPage);

  document.querySelectorAll('.labels').forEach(row => {
    row.innerHTML = '<span>분류</span><span>제목</span><span>요약</span><span>작성일</span>';
  });

  const banner = document.querySelector('[data-consult-banner]');
  if (banner) {
    banner.innerHTML = `
      <div class="row banner">
        <div>
          <strong>학생에게 맞는 입시 계획이 필요하신가요?</strong>
          <p>방문 상담에서 궁금한 점을 함께 살펴보세요.</p>
        </div>
        <a class="cta" href="${consultation}">1:1 상담 신청하기 →</a>
      </div>`;
  }

  document.querySelector('footer').innerHTML = `
    <a href="./">${brand} · 2027</a>테스트 사이트 · 모든 게시글은 예시입니다.`;
})();
