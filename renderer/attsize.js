'use strict';
/* プレビューの画像と PDF の枠の大きさを、右下のつまみで変える。
   - 画像: つまみは1つを使い回し、マウスを乗せた画像の右下の角に出す(画面に重ねるだけで、プレビューの中身は変えない)。縦横の比は変えない。
   - PDF: 枠の下の帯の右端に、いつも出しておく(枠の中は別の文書で、マウスの動きが分からないため)。幅と高さを別々に変える。
     ページは枠の幅に合わせて出るので、縦横の比は原本のまま。枠は動かすだけなので、PDF は読み直さない。
   ドラッグの間は見た目だけを変え、離したときに commit を1回呼ぶ(本文を書き換えるのは app.js)。Esc でやめる。ダブルクリックで自動の大きさに戻す */
(() => {
  const MIN_IMG = 16, MIN_W = 260, MIN_H = 160, MAX = 9999;
  let T = k => k, pv = null, allowed = () => false, commit = () => false;
  let grip = null, tip = null, img = null, drag = null;

  const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
  function hide() { img = null; if (grip) grip.hidden = true; }
  /* つまみを、今の画像の右下の角に置く。角が見えていなければ出さない */
  function place() {
    if (!img || !img.isConnected || !allowed()) { hide(); return; }
    const r = img.getBoundingClientRect(), b = pv.getBoundingClientRect();
    const on = r.width > 0 && r.bottom > b.top && r.bottom <= b.bottom + 6 && r.right > b.left && r.right <= b.right + 6;
    grip.hidden = !on;
    if (on) { grip.style.left = (r.right - 15) + 'px'; grip.style.top = (r.bottom - 15) + 'px'; }
  }
  function say(e, text) {
    tip.hidden = false;
    tip.textContent = text;
    tip.style.left = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.min(e.clientY + 18, window.innerHeight - tip.offsetHeight - 8) + 'px';
  }
  function start(e, el, handle) {
    if (e.button !== 0 || drag || !allowed()) return;
    e.preventDefault();
    const pdf = el.classList.contains('pdf-box'), frame = pdf ? PdfView.frameSize(el) : { w: el.offsetWidth, h: el.offsetHeight };
    const align = getComputedStyle(el.parentElement).textAlign;
    drag = { el: el, pdf: pdf, handle: handle, id: e.pointerId, x: e.clientX, y: e.clientY, top: pv.scrollTop, w: frame.w, h: frame.h, now: null,
      // 中央揃えの画像は両側に広がるので、つまみの動きの2倍変える
      k: !pdf && /center/.test(align) ? 2 : 1, css: el.getAttribute('style'), cls: el.className };
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('att-sizing');
  }
  function move(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag, dx = (e.clientX - d.x) * d.k, dy = e.clientY - d.y + pv.scrollTop - d.top;
    if (!d.now && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    if (d.pdf) {
      const cs = getComputedStyle(pv), room = pv.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
      PdfView.setSize(d.el, clamp(d.w + dx, MIN_W, Math.max(MIN_W, room)), clamp(d.h + dy, MIN_H, MAX));
      d.now = PdfView.frameSize(d.el);
    } else {
      // 横と縦の、大きく動いた方に合わせる(右揃えの画像は、右の端が動かないので縦だけ)
      const ry = dy * d.w / Math.max(1, d.h), right = /right|end/.test(getComputedStyle(d.el.parentElement).textAlign);
      const w = clamp(d.w + (right || Math.abs(ry) > Math.abs(dx) ? ry : dx), MIN_IMG, MAX);
      d.el.classList.add('sized');
      d.el.style.width = w + 'px';
      d.now = { w: d.el.offsetWidth, h: d.el.offsetHeight };   // 表示の幅などの上限で止まった、実際の大きさ
      place();
    }
    say(e, d.now.w + ' × ' + d.now.h);
  }
  function restore(d) {
    d.el.className = d.cls;
    if (d.css == null) d.el.removeAttribute('style'); else d.el.setAttribute('style', d.css);
  }
  function end(ok) {
    const d = drag;
    if (!d) return;
    drag = null;
    document.body.classList.remove('att-sizing');
    tip.hidden = true;
    try { d.handle.releasePointerCapture(d.id); } catch (e) { /* もう離れている */ }
    const same = !d.now || (d.now.w === d.w && d.now.h === d.h);
    if (same || !ok) { if (d.now) restore(d); place(); return; }
    if (!commit(d.el, d.pdf ? d.now : { w: d.now.w })) restore(d);
    place();
  }
  function wire(el, target) {
    el.addEventListener('pointerdown', e => { const t = target(e); if (t) start(e, t, e.target); });
    el.addEventListener('dblclick', e => { const t = target(e); if (t && allowed()) { e.preventDefault(); commit(t, null); place(); } });
  }
  /* o: { T, view(プレビューの要素), allowed() → 編集できるか, commit(画像か PDF の枠, { w, h } か null) → 書き換えたか } */
  function init(o) {
    T = o.T; pv = o.view; allowed = o.allowed; commit = o.commit;
    grip = document.createElement('div');
    grip.className = 'att-grip';
    grip.hidden = true;
    grip.title = T('attGrip');
    tip = document.createElement('div');
    tip.className = 'att-size';
    tip.hidden = true;
    document.body.append(grip, tip);
    wire(grip, () => img);
    wire(pv, e => { const g = e.target.closest && e.target.closest('.pdf-grip'); return g ? g.closest('.pdf-box') : null; });
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) end(true); });
    document.addEventListener('pointercancel', () => end(false));
    window.addEventListener('blur', () => end(false));
    document.addEventListener('keydown', e => { if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); } }, true);
    // スライドの中の画像は、大きさの上限が枠で決まるので対象にしない
    pv.addEventListener('mouseover', e => {
      if (drag) return;
      const t = e.target.closest && e.target.closest('img.att-img');
      if (!t || t.closest('.slide')) { hide(); return; }
      img = t;
      place();
    });
    pv.addEventListener('mouseleave', e => { if (!drag && e.relatedTarget !== grip) hide(); });
    grip.addEventListener('mouseleave', e => { if (!drag && e.relatedTarget !== img) hide(); });
    grip.addEventListener('wheel', e => { pv.scrollTop += e.deltaY; }, { passive: true });
    pv.addEventListener('scroll', () => { if (img && !drag) place(); }, { passive: true });
    window.addEventListener('resize', hide);
  }
  window.AttSize = { init, hide };
})();
