'use strict';
/* PDF をその場に表示する(プレビューと、履歴の整形した表示)。
   本文に ![名前](attach:….pdf) と書いた PDF は、md がファイルへのリンク(a.att-file.att-pdf)にする。ここでは、そのリンクの次に枠(.pdf-box)を置き、
   Chromium に入っている PDF ビューアで表示する(EverPad に PDF を読む処理は無い)。印刷・書き出し・スライドでは枠を置かないので、リンクのまま出る。

   - 枠の中身は、画面に近づいてから読み込む(PDF がたくさんあるメモや、履歴の再生で、見ていない PDF を読まないように)。
   - プレビューは編集のたびに作り直すので、そのままでは PDF も読み直して最初のページに戻る。作り直す前に枠を別の場所(#pdfPark)へ移し、
     作り直したあとで戻す。Element.moveBefore は、iframe を読み直さずに動かせる(append などで動かすと読み直しになる)。
   - プレビューと履歴の表示は、同時には見えないので、1つの枠を両方で使う(切り替えても、見ていたページのまま)。
   - URL は everpad-file://pdf/<メモID>/<ファイルID>/<名前>。main.js は、この形では PDF だけを返す。名前は、ビューアの題名と保存するときの名前になる。 */
(() => {
  const NEAR = '400px 0px';   // 画面からこの近さに来たら読み込む
  const WAIT = 250;           // 通り過ぎただけでは読み込まない(ms)
  // 幅に合わせて出す。縮小表示の一覧は閉じておく(ビューアのボタンで開ける)
  const VIEW = '#navpanes=0&view=FitH';
  const observers = new WeakMap(), timers = new WeakMap();
  let T = k => k, api = null;

  function lot() {
    let p = document.getElementById('pdfPark');
    if (!p) {
      p = document.createElement('div');
      p.id = 'pdfPark';
      p.setAttribute('aria-hidden', 'true');
      document.body.appendChild(p);
    }
    return p;
  }
  /* root を作り直す前に呼ぶ: 中の枠を別の場所へ移しておく */
  function park(root) {
    const p = lot();
    root.querySelectorAll('.pdf-box').forEach(b => p.moveBefore(b, null));
  }
  function load(box) {
    timers.delete(box);
    if (!box.isConnected || box.dataset.on) return;
    box.dataset.on = '1';
    const d = box.dataset;
    Promise.resolve(api.attachExists(d.note, d.file)).catch(() => false).then(ok => {
      if (!ok) { box.classList.add('pdf-missing'); box.textContent = T('pdfMissing', { name: d.name }); return; }
      const f = document.createElement('iframe');
      f.title = d.name;
      f.src = api.pdfUrl(d.note, d.file, d.name) + VIEW;
      box.appendChild(f);
    });
  }
  function watch(root, box) {
    let io = observers.get(root);
    if (!io) {
      io = new IntersectionObserver(list => {
        for (const e of list) {
          const b = e.target;
          clearTimeout(timers.get(b));
          timers.delete(b);
          if (b.dataset.on || !root.contains(b)) { io.unobserve(b); continue; }
          if (e.isIntersecting) timers.set(b, setTimeout(() => load(b), WAIT));
        }
      }, { root: root, rootMargin: NEAR });
      observers.set(root, io);
    }
    io.observe(box);
  }
  function make(noteId, fileId, name, key) {
    const box = document.createElement('span');
    box.className = 'pdf-box';
    Object.assign(box.dataset, { key: key, note: noteId, file: fileId, src: fileId, name: name });   // src: 枠に読み込むファイル(rename で file が変わっても、そのまま)
    const grip = document.createElement('span');   // 大きさを変えるつまみ(attsize.js)。編集できるプレビューでだけ見える
    grip.className = 'pdf-grip';
    grip.title = T('attGripPdf');
    box.appendChild(grip);
    return box;
  }
  /* 枠の大きさ(本文の width・height)。ビューアの見える部分の大きさで、下のつまみの帯は含まない。
     w・h は '600' か '50%'(h の % は使わない)。幅だけなら A4 縦の1ページが入る高さ、高さだけなら自動の幅。どちらも無ければ自動の大きさ */
  function setSize(box, w, h) {
    const px = v => (/^\d+$/.test(v || '') && +v > 0 ? +v : 0), W = String(w || ''), H = px(String(h || '')), pct = /^[1-9]\d{0,3}%$/.test(W);
    const on = px(W) > 0 || pct;
    box.classList.toggle('sized', !!H);
    box.classList.toggle('sized-w', on && !H);
    const less = H ? 0 : 25;   // 高さが自動のときは、スクロールバーの分の padding(25px)がある
    box.style.width = on ? (pct ? 'calc(' + W + ' - ' + (2 + less) + 'px)' : Math.max(1, px(W) - less) + 'px') : H ? '819px' : '';
    box.style.height = H ? H + 'px' : '';
  }
  /* 今の枠の大きさ(ビューアの見える部分) */
  function frameSize(box) {
    return { w: box.clientWidth, h: box.clientHeight - parseFloat(getComputedStyle(box).paddingBottom) };
  }
  /* root を作り直したあとで呼ぶ: PDF のリンクの次に枠を置く。同じメモの同じ PDF(何番目かも同じ)の枠があれば、それを使う */
  function place(root, noteId) {
    const pool = new Map(), nth = new Map();
    document.querySelectorAll('.pdf-box').forEach(b => { if (!root.contains(b)) pool.set(b.dataset.key, b); });
    root.querySelectorAll('a.att-pdf[data-att]').forEach(a => {
      if (a.closest('.slide')) return;   // スライドは大きさが決まっているので、リンクのまま
      const id = a.dataset.att, k = nth.get(id) || 0;
      nth.set(id, k + 1);
      const key = noteId + '/' + id + '/' + k;
      let box = pool.get(key);
      if (box && !box.classList.contains('pdf-missing')) {
        pool.delete(key);
        a.parentNode.moveBefore(box, a.nextSibling);
      } else {
        box = make(noteId, id, a.title || a.textContent, key);
        a.after(box);
      }
      setSize(box, a.dataset.w, a.dataset.h);
      if (!box.dataset.on) watch(root, box);
    });
    pool.forEach(b => b.remove());
  }
  /* 別のメモに移ったとき: 前のメモの PDF を閉じる(「テキスト」表示では作り直さないので、ここで消す) */
  function keep(noteId) {
    document.querySelectorAll('.pdf-box').forEach(b => { if (b.dataset.note !== noteId) b.remove(); });
  }
  /* 読み込んだ PDF があるか(書き込みがあるかどうかは、main.js が調べる) */
  const loaded = () => !!document.querySelector('.pdf-box iframe');
  /* ビューアの枠が読み込んだファイル src が、いま本文のどの添付にあたるか(置き換えたあとも、枠は元のファイルの URL のまま) */
  function current(noteId, src) {
    const b = [...document.querySelectorAll('.pdf-box')].filter(x => x.dataset.note === noteId && x.dataset.src === src);
    return b.length === 1 ? b[0].dataset.file : src;
  }
  /* 書き込みの入った PDF を、添付 to として保存したあと: 枠が1つなら、そのまま to の枠にする(中身は同じなので、読み直さずに、見ていたページのまま使う)。
     同じ PDF の枠がほかにもあれば、どれに書き込んだか分からないので、読み直す */
  function rename(noteId, from, to) {
    const all = [...document.querySelectorAll('.pdf-box')].filter(b => b.dataset.note === noteId);
    const old = all.filter(b => b.dataset.file === from);
    if (old.length !== 1 || all.some(b => b.dataset.file === to)) return;
    Object.assign(old[0].dataset, { file: to, key: noteId + '/' + to + '/0' });
  }
  function init(o) { T = o.T; api = o.api; }
  window.PdfView = { init, park, place, keep, loaded, current, rename, setSize, frameSize };
})();
