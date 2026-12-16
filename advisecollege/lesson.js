(() => {
  const post = document.getElementById('sat-3');
  const player = post.querySelector('.player');
  const play = player.querySelector('button');
  const thumbnail = play.querySelector('img');
  thumbnail.onerror = () => {
    if (thumbnail.src.endsWith('/maxresdefault.jpg')) {
      thumbnail.src = thumbnail.src.replace('maxresdefault.jpg', 'mqdefault.jpg');
    } else {
      thumbnail.hidden = true;
    }
  };
  const bar = post.querySelector('.transport');
  const toggle = bar.querySelector('.toggle');
  const seek = bar.querySelector('input');
  const clock = bar.querySelector('.clock');
  const cc = bar.querySelector('.cc');
  const feedback = post.querySelector('.feedback');
  let api, video, timer, watchdog, dragging = false;
  const format = n => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');

  function loadAPI() {
    if (window.YT?.Player) return Promise.resolve();
    if (!api) api = new Promise((resolve, reject) => {
      window.onYouTubeIframeAPIReady = () => resolve();
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = reject;
      document.head.append(script);
    });
    return api;
  }

  function update() {
    const duration = video.getDuration() || 0;
    const state = video.getPlayerState();
    const active = state === 1 || state === 3;
    toggle.textContent = active ? 'Ⅱ' : '▶';
    toggle.setAttribute('aria-label', active ? '일시정지' : '재생');
    seek.disabled = !duration;
    seek.max = duration || 1;
    if (!dragging) seek.value = video.getCurrentTime() || 0;
    clock.textContent = format(+seek.value) + ' / ' + format(duration);
    seek.setAttribute('aria-valuetext', clock.textContent);
    cc.setAttribute('aria-pressed', !!video.getOption('captions', 'track')?.languageCode);
  }

  toggle.onclick = () => {
    if ([1, 3].includes(video.getPlayerState())) video.pauseVideo();
    else video.playVideo();
  };
  seek.oninput = () => { dragging = true; update(); };
  seek.onchange = () => {
    video.seekTo(+seek.value, true);
    dragging = false;
  };
  seek.onblur = seek.onpointercancel = () => { dragging = false; };

  function reset() {
    clearInterval(timer);
    clearTimeout(watchdog);
    video?.destroy();
    video = null;
    dragging = false;
    bar.hidden = true;
    feedback.textContent = '';
    player.replaceChildren(play);
  }

  function start(native = false) {
    reset();
    const frame = document.createElement('iframe');
    frame.title = 'Testing · BluDragon';
    frame.src = 'https://www.youtube-nocookie.com/embed/-4W3LMMTg28?' +
      new URLSearchParams({autoplay: 1, playsinline: 1, controls: +native,
        enablejsapi: +!native, origin: location.origin, cc_load_policy: 1, cc_lang_pref: 'en'});
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    player.replaceChildren(frame);
    if (native) {
      feedback.textContent = 'YouTube 기본 컨트롤에서 자막을 조절할 수 있습니다.';
      return;
    }
    feedback.textContent = '영상을 불러오는 중입니다.';
    function fallback() {
      if (player.contains(frame) && post.open) start(true);
    }
    watchdog = setTimeout(fallback, 12000);
    loadAPI().then(() => {
      if (!player.contains(frame) || !post.open) return;
      video = new YT.Player(frame, {events: {
        onReady(event) {
          if (event.target !== video) return;
          clearTimeout(watchdog);
          feedback.textContent = '';
          bar.hidden = false;
          update();
          timer = setInterval(update, 300);
          toggle.focus({preventScroll:true});
        },
        onError: fallback
      }});
    }).catch(fallback);
  }
  let savedTrack = {languageCode: 'en'};
  cc.onclick = () => {
    const track = video.getOption('captions', 'track');
    if (track?.languageCode) savedTrack = track;
    video.setOption('captions', 'track', track?.languageCode ? {} : savedTrack);
    feedback.textContent = '';
    const current = video;
    setTimeout(() => {
      if (video !== current) return;
      if (!!video.getOption('captions', 'track')?.languageCode === !!track?.languageCode) {
        feedback.textContent = '자막을 전환할 수 없다면 YouTube에서 보기로 열어 주세요.';
      }
    }, 1500);
  };
  play.onclick = () => start();
  post.addEventListener('toggle', () => { if (!post.open) reset(); });
})();
