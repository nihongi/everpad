'use strict';
/* その場に表示した PDF に、ビューアのペンで書き込んだものを保存する(Electron に依存しないので、テストできる)。
   Chromium の PDF ビューアは、書き込みの入った PDF を window.showSaveFilePicker で選んだファイルに書こうとするが、EverPad の枠の中では
   書く許可が得られず、選んだ場所に空のファイルだけが残る。そこで、ビューアの中の showSaveFilePicker を置き換えて、ふつうのダウンロードとして受け取る。
   1. ビューアが書いた中身をためておき、書き終わったら blob: の URL にしてダウンロードする。
   2. main.js が will-download で一時ファイルに受け取り、メモの PDF を置き換えるか、別のファイルに保存するかを尋ねて、結果を doneScript でビューアに知らせる。
   3. 保存できたときだけ、ビューアは「保存した」とみなす(やめたときや失敗したときは、書き込みは未保存のまま残る)。 */
const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

/* ビューアの中で動く。main.js の変数は使えない */
function hook(win) {
  if (win.everpadSaved) return;
  const waiting = new Map();
  win.everpadSaved = (url, ok) => { const f = waiting.get(url); if (f) { waiting.delete(url); f(ok); } };
  win.everpadSaving = url => waiting.has(url);
  win.showSaveFilePicker = async o => {
    const parts = [];
    return {
      createWritable: async () => ({
        write: async data => { parts.push(data); },
        close: async () => {
          const a = win.document.createElement('a');
          a.href = win.URL.createObjectURL(new win.Blob(parts, { type: 'application/pdf' }));
          a.download = (o && o.suggestedName) || 'PDF.pdf';
          const ok = await new Promise(done => { waiting.set(a.href, done); a.click(); });
          win.URL.revokeObjectURL(a.href);
          // ビューアは AbortError を「保存をやめた」として扱う
          if (!ok) throw new win.DOMException('not saved', 'AbortError');
        }
      })
    };
  };
}

const isViewer = url => String(url || '').startsWith(VIEWER);
const isInkDownload = url => String(url || '').startsWith('blob:' + VIEWER);
const HOOK_SCRIPT = '(' + hook + ')(window)';
const doneScript = (url, ok) => 'window.everpadSaved && window.everpadSaved(' + JSON.stringify(String(url)) + ', ' + !!ok + ')';

/* その URL のダウンロードを始めたビューアか(PDF がいくつも出ているときに、どの PDF の書き込みかを調べる) */
const askScript = url => '!!(window.everpadSaving && window.everpadSaving(' + JSON.stringify(String(url)) + '))';
/* 保存していない書き込みがあるか。ビューアは、ページを離れるとき(beforeunload)に、あれば止めようとするので、それを起こして調べる */
const DIRTY_SCRIPT = '(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()';
/* ビューアの枠の親の URL(everpad-file://pdf/<メモID>/<ファイルID>/<名前>)から、どの添付かを読む */
function attachOf(url) {
  const m = /^everpad-file:\/\/pdf\/([^/?#]+)\/([^/?#]+)\//.exec(String(url || ''));
  try { return m ? { note: decodeURIComponent(m[1]), file: decodeURIComponent(m[2]) } : null; } catch (e) { return null; }
}

module.exports = { hook, isViewer, isInkDownload, HOOK_SCRIPT, doneScript, askScript, DIRTY_SCRIPT, attachOf };
