/*
 * Lightweight YouTube embeds for the Billiard Labs website.
 *
 * Markup: an element with [data-youtube-video] containing a poster <img>,
 * a hidden .video-play-button and data attributes:
 *   data-video-id     YouTube video ID
 *   data-video-title  Accessible title for the player iframe
 *   data-video-mode   "click"   - load the player only when Play is pressed
 *                     "visible" - muted autoplay while at least half visible
 *
 * Nothing is requested from YouTube until the player is actually needed.
 * Each embed keeps its own state, so instances never affect each other.
 */
(() => {
  'use strict';

  const EMBED_HOST = 'https://www.youtube-nocookie.com';
  const API_SRC = 'https://www.youtube.com/iframe_api';
  const API_TIMEOUT_MS = 15000;
  const AUTOPLAY_CHECK_MS = 4000;
  const PLAYER_READY_TIMEOUT_MS = 20000;
  const PLAY_RATIO = 0.5;
  const PAUSE_RATIO = 0.2;
  const IFRAME_ALLOW = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';

  // YT.PlayerState values.
  const ENDED = 0;
  const PLAYING = 1;
  const PAUSED = 2;
  const BUFFERING = 3;

  let apiPromise = null;

  function loadYouTubeApi() {
    if (window.YT && typeof window.YT.Player === 'function') {
      return Promise.resolve(window.YT);
    }
    if (apiPromise) {
      return apiPromise;
    }

    apiPromise = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('YouTube API timed out')), API_TIMEOUT_MS);
      const previousReady = window.onYouTubeIframeAPIReady;

      window.onYouTubeIframeAPIReady = () => {
        window.clearTimeout(timer);
        if (typeof previousReady === 'function') {
          previousReady();
        }
        resolve(window.YT);
      };

      const script = document.createElement('script');
      script.src = API_SRC;
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('YouTube API failed to load'));
      };
      document.head.appendChild(script);
    });

    return apiPromise;
  }

  function watchUrl(videoId) {
    return `https://youtu.be/${encodeURIComponent(videoId)}`;
  }

  function showFallback(frame, videoId) {
    if (frame.querySelector('.video-fallback')) {
      return;
    }
    frame.classList.remove('has-player');
    frame.classList.add('has-error');
    frame.querySelectorAll('iframe').forEach((iframe) => iframe.remove());

    const fallback = document.createElement('div');
    fallback.className = 'video-fallback';
    fallback.setAttribute('role', 'status');

    const message = document.createElement('p');
    message.textContent = 'The video could not be loaded here.';

    const link = document.createElement('a');
    link.className = 'button button-secondary';
    link.href = watchUrl(videoId);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Watch on YouTube';

    fallback.append(message, link);
    frame.appendChild(fallback);
  }

  /* Click-to-play: a plain privacy-enhanced iframe, created on demand. */
  function initClickToPlay(frame, videoId, title, button) {
    button.addEventListener('click', () => {
      const params = new URLSearchParams({ autoplay: '1', rel: '0', playsinline: '1' });
      const iframe = document.createElement('iframe');
      iframe.src = `${EMBED_HOST}/embed/${encodeURIComponent(videoId)}?${params}`;
      iframe.title = title;
      iframe.allow = IFRAME_ALLOW;
      iframe.allowFullscreen = true;
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.appendChild(iframe);
      frame.classList.add('has-player');
      iframe.focus();
    }, { once: true });
  }

  /* Visible autoplay: muted playback while on screen, via the IFrame API. */
  function initVisibleAutoplay(frame, videoId, title, button) {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const state = {
      player: null,
      ready: false,
      creating: false,
      intent: null, // 'auto' (muted, scroll-triggered) or 'user' (Play pressed)
      visible: false,
      ratio: 1, // Treated as on screen until the observer reports otherwise.
      hasPlayed: false,
      userPaused: false,
      pausedByScroll: false,
      expectPause: false,
      ended: false,
      autoplayBlocked: false,
      autoplayPending: false, // playVideo() issued by scroll, not yet playing
      deferredUserPlay: false, // Play pressed, but scrolled away before ready
      failed: false,
      autoplayTimer: 0,
      readyTimer: 0,
    };

    const canAutoplay = () => !reducedMotion.matches
      && !state.userPaused
      && !state.ended
      && !state.autoplayBlocked
      && !state.failed;

    function fail() {
      state.failed = true;
      window.clearTimeout(state.autoplayTimer);
      window.clearTimeout(state.readyTimer);
      if (state.player && typeof state.player.destroy === 'function') {
        try {
          state.player.destroy();
        } catch (error) {
          // The player is being discarded; nothing else to clean up.
        }
      }
      state.player = null;
      showFallback(frame, videoId);
    }

    function autoPlay() {
      state.autoplayPending = true;
      state.player.playVideo();
      window.clearTimeout(state.autoplayTimer);
      state.autoplayTimer = window.setTimeout(() => {
        if (!state.player || !state.visible || state.userPaused) {
          return;
        }
        const playerState = state.player.getPlayerState();
        if (playerState !== PLAYING && playerState !== BUFFERING && playerState !== ENDED) {
          // The browser refused to start playback. Leave YouTube's own Play
          // button available and stop trying to autoplay.
          state.autoplayBlocked = true;
        }
      }, AUTOPLAY_CHECK_MS);
    }

    function onReady() {
      state.ready = true;
      window.clearTimeout(state.readyTimer);
      const iframe = state.player.getIframe();
      iframe.title = title;

      if (state.intent === 'user') {
        if (state.ratio === 0) {
          // The visitor scrolled the video away while it loaded; start their
          // requested playback once it is back on screen.
          state.deferredUserPlay = true;
        } else {
          state.player.playVideo();
        }
        iframe.focus({ preventScroll: true });
      } else if (state.visible && canAutoplay()) {
        autoPlay();
      }
    }

    function onStateChange(event) {
      switch (event.data) {
        case PLAYING:
          window.clearTimeout(state.autoplayTimer);
          state.hasPlayed = true;
          state.userPaused = false;
          state.pausedByScroll = false;
          state.expectPause = false;
          state.ended = false;
          state.autoplayBlocked = false;
          if (state.autoplayPending && state.ratio < PAUSE_RATIO) {
            // Autoplay took effect after the visitor scrolled away; do not
            // play offscreen. Visitor-initiated playback is left alone.
            pauseForScroll();
          }
          state.autoplayPending = false;
          break;
        case PAUSED:
          state.autoplayPending = false;
          if (state.expectPause) {
            state.expectPause = false;
            state.pausedByScroll = true;
          } else {
            state.userPaused = true;
            state.pausedByScroll = false;
          }
          break;
        case ENDED:
          state.ended = true;
          state.pausedByScroll = false;
          state.expectPause = false;
          break;
        default:
          break;
      }
    }

    function createPlayer(intent) {
      if (state.creating || state.failed) {
        return;
      }
      state.creating = true;
      state.intent = intent;

      loadYouTubeApi().then((YT) => {
        const target = document.createElement('div');
        frame.appendChild(target);
        const buttonHadFocus = document.activeElement === button;
        frame.classList.add('has-player');
        state.readyTimer = window.setTimeout(() => {
          if (!state.ready) {
            fail(); // The player iframe never loaded (blocked or offline).
          }
        }, PLAYER_READY_TIMEOUT_MS);
        state.player = new YT.Player(target, {
          host: EMBED_HOST,
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            // Scroll-triggered playback must start muted; Play pressed by the
            // visitor starts with sound.
            mute: state.intent === 'user' ? 0 : 1,
            playsinline: 1,
            rel: 0,
          },
          events: {
            onReady,
            onStateChange,
            onError: fail,
          },
        });
        if (buttonHadFocus) {
          // The focused Play button is now hidden; keep keyboard focus in the
          // video instead of letting it fall back to the top of the page.
          state.player.getIframe().focus({ preventScroll: true });
        }
      }).catch(fail);
    }

    function pauseForScroll() {
      if (!state.player || !state.ready) {
        return;
      }
      const playerState = state.player.getPlayerState();
      if (playerState === PLAYING || playerState === BUFFERING) {
        state.expectPause = true;
        state.player.pauseVideo();
      }
    }

    function onBecameVisible() {
      if (!canAutoplay()) {
        return;
      }
      if (!state.player) {
        createPlayer('auto');
        return;
      }
      // expectPause: scrolled back before the scroll-pause was confirmed.
      if (state.ready && (state.pausedByScroll || state.expectPause || !state.hasPlayed)) {
        autoPlay();
      }
    }

    button.addEventListener('click', () => {
      if (state.player) {
        return;
      }
      // A click while the API is still loading upgrades the pending player to
      // user-initiated playback with sound.
      state.intent = 'user';
      // Bring a partly offscreen video into view so the visitor sees it start.
      // Instant, so an in-progress smooth focus scroll cannot cancel it.
      frame.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      createPlayer('user');
    });

    if (!('IntersectionObserver' in window)) {
      return; // No visibility tracking: behave as click-to-play.
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
        state.ratio = ratio;
        if (ratio > 0 && state.deferredUserPlay && state.ready) {
          state.deferredUserPlay = false;
          state.player.playVideo();
        }
        if (ratio >= PLAY_RATIO) {
          if (!state.visible) {
            state.visible = true;
            onBecameVisible();
          }
        } else if (ratio < PAUSE_RATIO) {
          state.visible = false;
          window.clearTimeout(state.autoplayTimer);
          pauseForScroll();
        }
      });
    }, { threshold: [0, PAUSE_RATIO, PLAY_RATIO] });

    observer.observe(frame);
  }

  function init(frame) {
    const videoId = frame.dataset.videoId;
    const button = frame.querySelector('.video-play-button');
    if (!videoId || !button) {
      return;
    }
    const title = frame.dataset.videoTitle || 'YouTube video';
    button.hidden = false;

    if (frame.dataset.videoMode === 'visible') {
      initVisibleAutoplay(frame, videoId, title, button);
    } else {
      initClickToPlay(frame, videoId, title, button);
    }
  }

  document.querySelectorAll('[data-youtube-video]').forEach(init);
})();
