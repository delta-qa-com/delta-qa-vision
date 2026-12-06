/*
 * The logo reveal of the Delta-QA brand guidelines v2 (section 03b): Record · Replay · Compare, ~11 s.
 * The circle is drawn (Record), the arrow completes it (Replay), the triangle is cut out (Compare).
 * Load brand.css and logo-animation.css first, then:
 *   var anim = DeltaQaLogoAnimation.mount(element);  // draws the stage inside element
 *   anim.play();                                      // plays (again) from the start
 * Source: delta-qa-landing/brand/, copied by npm run brand:sync.
 */
(function () {
  var MARKUP = '<div class="logo-anim-stage">\n  <div class="logo-anim-container" id="laContainer">\n    <div class="logo-anim-frame logo-anim-frame-stroke" id="laF1s">\n      <svg viewBox="0 0 898 879" xmlns="http://www.w3.org/2000/svg"><ellipse class="la-stroke" cx="449" cy="439.5" rx="449" ry="439.5"/></svg>\n    </div>\n    <div class="la-rec-ring" id="laRecRing"></div>\n    <div class="logo-anim-frame" id="laF1f">\n      <svg viewBox="0 0 898 879" xmlns="http://www.w3.org/2000/svg"><ellipse class="la-fill" cx="449" cy="439.5" rx="449" ry="439.5"/></svg>\n    </div>\n    <div class="logo-anim-frame logo-anim-frame-stroke" id="laF2s">\n      <svg viewBox="0 0 898 881" xmlns="http://www.w3.org/2000/svg"><path class="la-stroke" d="M897.768 880.965H459L895.57 440L897.768 880.965Z"/></svg>\n    </div>\n    <div class="logo-anim-frame" id="laF2f">\n      <svg viewBox="0 0 879 881" xmlns="http://www.w3.org/2000/svg">\n        <defs><linearGradient id="laGrad2" x1="439.5" y1="0" x2="439.5" y2="880" gradientUnits="userSpaceOnUse"><stop class="la-top" offset="0"/><stop class="la-bottom" offset="1"/></linearGradient></defs>\n        <path fill="url(#laGrad2)" d="M439.5 0C682.229 6.5974e-05 879 196.771 879 439.5V879H443.147L441.697 880.465L441.69 879H439.5L436.657 878.991C195.236 877.462 6.57504e-05 681.281 0 439.5C0 196.771 196.771 0 439.5 0Z"/>\n      </svg>\n    </div>\n    <div class="logo-anim-frame logo-anim-frame-stroke" id="laF3s">\n      <svg viewBox="0 0 879 879" xmlns="http://www.w3.org/2000/svg"><path class="la-stroke" d="M439.5 0C682.229 6.5974e-05 879 196.771 879 439.5V879H443.147L878.268 439.5H439.5L441.69 879H439.5L436.657 878.991C195.236 877.462 6.57504e-05 681.281 0 439.5C0 196.771 196.771 0 439.5 0Z"/></svg>\n    </div>\n    <div class="logo-anim-frame" id="laF3f">\n      <svg viewBox="0 0 879 879" xmlns="http://www.w3.org/2000/svg">\n        <defs><linearGradient id="laGrad3" x1="439.5" y1="0" x2="439.5" y2="879" gradientUnits="userSpaceOnUse"><stop class="la-top" offset="0"/><stop class="la-bottom" offset="1"/></linearGradient></defs>\n        <path fill="url(#laGrad3)" d="M439.5 0C682.229 6.5974e-05 879 196.771 879 439.5V879H443.147L878.268 439.5H439.5L441.69 879H439.5L436.657 878.991C195.236 877.462 6.57504e-05 681.281 0 439.5C0 196.771 196.771 0 439.5 0Z"/>\n      </svg>\n    </div>\n    <div class="la-rec-indicator" id="laRecInd"><div class="la-rec-dot"></div><div class="la-rec-label">REC</div></div>\n    <div class="la-replay-indicator" id="laReplayInd">\n      <svg class="la-replay-icon" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path class="la-fill" d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>\n      <div class="la-replay-label">REPLAY</div>\n    </div>\n  </div>\n  <div class="logo-anim-slogan-area">\n    <div class="logo-anim-word" id="laWordRecord">Record</div>\n    <div class="logo-anim-word" id="laWordReplay">Replay</div>\n    <div class="logo-anim-word" id="laWordCompare">Compare</div>\n    <div class="logo-anim-full" id="laSloganFull"><span>Record</span><span class="la-dot">·</span><span>Replay</span><span class="la-dot">·</span><span>Compare</span></div>\n  </div>\n  <div class="logo-anim-brand" id="laBrand">Delta-<span class="la-accent">QA</span></div>\n</div>';

  // The timeline of the brand guidelines, unchanged; only the glow takes the brand colour.
  function play(root) {
    var $ = function (id) { return root.querySelector('#' + id); };
    var frames = ['laF1s', 'laF1f', 'laF2s', 'laF2f', 'laF3s', 'laF3f'].map($);
    var wR = $('laWordRecord'), wP = $('laWordReplay'), wC = $('laWordCompare'), sf = $('laSloganFull'), br = $('laBrand'),
        ri = $('laRecInd'), rr = $('laRecRing'), pi = $('laReplayInd'), lc = $('laContainer');
    var glow = function (pct, px) { return 'drop-shadow(0 0 ' + px + 'px color-mix(in srgb, var(--brand-primary) ' + pct + '%, transparent))'; };
    lc.classList.remove('active');
    frames.forEach(function (el) { el.style.opacity = '0'; el.style.filter = 'none'; el.style.transition = 'none'; el.style.animation = 'none'; });
    ri.className = 'la-rec-indicator'; rr.className = 'la-rec-ring'; rr.style.opacity = ''; pi.className = 'la-replay-indicator';
    var s1 = frames[0].querySelector('ellipse'), s2 = frames[2].querySelector('path'), s3 = frames[4].querySelector('path');
    [s1, s2, s3].forEach(function (el) { el.style.transition = 'none'; el.style.strokeDashoffset = '3000'; });
    [wR, wP, wC].forEach(function (w) { w.className = 'logo-anim-word'; w.style.display = 'block'; });
    sf.className = 'logo-anim-full'; br.className = 'logo-anim-brand';
    var at = function (ms, fn) { setTimeout(fn, ms); };
    at(100, function () { lc.classList.add('active'); });
    at(500, function () {
      frames[0].style.transition = 'opacity 0.6s cubic-bezier(0.16,1,0.3,1)'; frames[0].style.opacity = '1';
      at(60, function () { s1.style.transition = 'stroke-dashoffset 1.4s cubic-bezier(0.25,0.1,0.25,1)'; s1.style.strokeDashoffset = '0'; });
      wR.classList.add('la-visible');
    });
    at(1600, function () { ri.classList.add('la-visible'); });
    at(2200, function () { rr.classList.add('la-pulsing'); });
    at(2100, function () {
      frames[1].style.transition = 'opacity 0.7s cubic-bezier(0.16,1,0.3,1)'; frames[1].style.opacity = '1';
      frames[0].style.transition = 'opacity 0.5s cubic-bezier(0.4,0,1,1)'; frames[0].style.opacity = '0';
    });
    at(3300, function () {
      ri.classList.remove('la-visible'); ri.classList.add('la-faded');
      rr.classList.remove('la-pulsing'); rr.style.opacity = '0';
      wR.classList.remove('la-visible'); wR.classList.add('la-faded');
    });
    at(3500, function () {
      frames[2].style.transition = 'opacity 0.5s cubic-bezier(0.16,1,0.3,1)'; frames[2].style.opacity = '1';
      at(60, function () { s2.style.transition = 'stroke-dashoffset 1s cubic-bezier(0.25,0.1,0.25,1)'; s2.style.strokeDashoffset = '0'; });
      wP.classList.add('la-visible');
    });
    at(4300, function () { pi.classList.add('la-visible'); });
    at(4700, function () {
      frames[3].style.transition = 'opacity 0.7s cubic-bezier(0.16,1,0.3,1)'; frames[3].style.opacity = '1';
      frames[2].style.transition = 'opacity 0.4s cubic-bezier(0.4,0,1,1)'; frames[2].style.opacity = '0';
      at(200, function () { frames[1].style.transition = 'opacity 0.5s cubic-bezier(0.4,0,1,1)'; frames[1].style.opacity = '0'; });
    });
    at(6000, function () {
      pi.classList.remove('la-visible'); pi.classList.add('la-faded');
      wP.classList.remove('la-visible'); wP.classList.add('la-faded');
    });
    at(6200, function () {
      frames[4].style.transition = 'opacity 0.5s cubic-bezier(0.16,1,0.3,1)'; frames[4].style.opacity = '1';
      at(60, function () { s3.style.transition = 'stroke-dashoffset 1.6s cubic-bezier(0.25,0.1,0.25,1)'; s3.style.strokeDashoffset = '0'; });
      wC.classList.add('la-visible');
    });
    at(8000, function () {
      frames[5].style.transition = 'opacity 0.7s cubic-bezier(0.16,1,0.3,1)'; frames[5].style.opacity = '1';
      frames[4].style.transition = 'opacity 0.4s cubic-bezier(0.4,0,1,1)'; frames[4].style.opacity = '0';
      at(200, function () { frames[3].style.transition = 'opacity 0.5s cubic-bezier(0.4,0,1,1)'; frames[3].style.opacity = '0'; });
    });
    at(9400, function () {
      frames[5].style.transition = 'filter 1.2s cubic-bezier(0.16,1,0.3,1)'; frames[5].style.filter = glow(50, 28);
      wR.style.display = 'none'; wP.style.display = 'none'; wC.style.display = 'none';
      sf.classList.add('la-visible');
    });
    at(10000, function () { br.classList.add('la-visible'); });
    at(10600, function () {
      frames[5].style.transition = 'filter 1.5s ease'; frames[5].style.filter = glow(20, 10);
      frames[5].style.animation = 'laBreath 4s ease-in-out infinite';
    });
  }

  window.DeltaQaLogoAnimation = {
    mount: function (element) {
      element.innerHTML = MARKUP;
      var root = element;
      return { play: function () { play(root); } };
    }
  };
})();
