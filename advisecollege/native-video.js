(() => {
  const post = document.querySelector('#sat-4');
  const find = selector => post.querySelector(selector);
  const video = find('video');
  const cover = find('.play');
  const bar = find('.transport');
  const toggle = find('.toggle');
  const seek = find('input');
  const cc = find('.cc');
  const captions = find('.translation');
  const feedback = find('.feedback');
  const track = find('track').track;
  const format = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  function update() {
    const duration = video.duration || 0;
    toggle.textContent = video.paused ? '▶' : 'Ⅱ';
    toggle.setAttribute('aria-label', video.paused ? '재생' : '일시정지');
    seek.disabled = !duration;
    seek.max = duration || 1;
    seek.value = video.currentTime;
    const time = format(video.currentTime) + ' / ' + format(duration);
    find('.clock').textContent = time;
    seek.setAttribute('aria-valuetext', time);
  }
  function renderText() {
    captions.textContent = Array.from(track.activeCues || [], cue => cue.text).join(' ');
  }
  function setCaptions(enabled) {
    captions.hidden = !enabled;
    cc.setAttribute('aria-pressed', String(enabled));
    track.mode = enabled ? 'hidden' : 'disabled';
    renderText();
  }
  track.oncuechange = renderText;
  find('track').onerror = () => {
    setCaptions(false);
    feedback.textContent = '한글 자막을 불러오지 못했습니다.';
  };
  cc.onclick = () => setCaptions(captions.hidden);
  function play() {
    feedback.textContent = '';
    video.play().catch(error => {
      if (error.name !== 'AbortError') feedback.textContent = '영상을 재생할 수 없습니다. 다시 시도해 주세요.';
    });
  }
  cover.onclick = () => {
    cover.hidden = true;
    video.hidden = bar.hidden = false;
    video.src = 'sat-vocab.mp4';
    setCaptions(true);
    update();
    play();
    toggle.focus({preventScroll:true});
  };
  video.onclick = toggle.onclick = () => video.paused ? play() : video.pause();
  seek.oninput = () => { video.currentTime = Number(seek.value); };
  for (const event of ['play','pause','timeupdate','loadedmetadata','ended','seeked']) {
    video.addEventListener(event, update);
  }
  post.addEventListener('toggle', () => {
    if (post.open || video.hidden) return;
    video.pause();
    setCaptions(false);
    video.removeAttribute('src');
    video.load();
    video.hidden = bar.hidden = true;
    cover.hidden = false;
    feedback.textContent = '';
  });
})();
