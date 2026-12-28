/*
 * pdf-ui.js - BTPdfUI: shared UI helpers for BlueTEXT PDF tool pages. Plain ES2020, no modules.
 * Exposes window.BTPdfUI (and module.exports under Node for the pure helpers).
 * Text follows <html lang> (en, es, pt, id).
 *
 *   await BTPdfUI.openPdf(fileOrBytes, {name?, onStatus?}) -> {doc, bytes, password}
 *       Loads with BTPdf.load; when the PDF needs a password, shows a password dialog and retries
 *       until it opens or the user cancels (then throws an Error with code 'CANCELLED').
 *   await BTPdfUI.askPassword({name, wrong}) -> string | null   (null = cancelled)
 *   BTPdfUI.parseRanges('1-3, 5, 8-', pageCount) -> {pages: number[] (0-based, in order, unique), error: string|null}
 *   await BTPdfUI.readFile(file) -> Uint8Array
 *   BTPdfUI.download(data: Uint8Array|Blob, filename, mime?)
 *   BTPdfUI.fmtBytes(n) -> '1.2 MB'      BTPdfUI.baseName('a.b.pdf') -> 'a.b'
 *   BTPdfUI.errorText(err) -> friendly sentence for BTPdf/BTOffice errors
 *   BTPdfUI.nextFrame() -> Promise that resolves after the browser had a chance to paint
 *   BTPdfUI.t(key) -> UI string in the page language
 */
(function (root) {
  'use strict';

  const STR = {
    en: {
      pwTitle: 'This PDF is password-protected', pwBody: 'Enter the password to open {name}. The password stays on your device.',
      pwLabel: 'Password', pwOpen: 'Open PDF', pwCancel: 'Cancel', pwClose: 'Close', pwShow: 'Show password', pwHide: 'Hide password',
      pwWrong: 'That password is not correct. Try again.', pwEmpty: 'Enter the password first.',
      cancelled: 'Cancelled.', encrypted: 'This PDF is password-protected.', unsupportedEnc: 'This PDF uses a kind of encryption that browsers cannot open (for example a certificate). Open it in the app that created it.',
      notPdf: 'This is not a PDF file.', badZip: 'This file is damaged or is not the expected type.', readFail: 'Could not read this file.',
      rangeEmpty: 'Enter at least one page or range, for example 1-3,5.', rangeBad: 'Could not understand "{x}". Use numbers and ranges like 1-3,5.',
      rangeOut: 'Page {x} does not exist. This PDF has {n} pages.', rangeBack: 'Range "{x}" runs backwards. Write it as {y}.',
    },
    es: {
      pwTitle: 'Este PDF está protegido con contraseña', pwBody: 'Escribe la contraseña para abrir {name}. La contraseña no sale de tu dispositivo.',
      pwLabel: 'Contraseña', pwOpen: 'Abrir PDF', pwCancel: 'Cancelar', pwClose: 'Cerrar', pwShow: 'Mostrar contraseña', pwHide: 'Ocultar contraseña',
      pwWrong: 'La contraseña no es correcta. Inténtalo de nuevo.', pwEmpty: 'Primero escribe la contraseña.',
      cancelled: 'Cancelado.', encrypted: 'Este PDF está protegido con contraseña.', unsupportedEnc: 'Este PDF usa un cifrado que los navegadores no pueden abrir (por ejemplo, un certificado). Ábrelo en la aplicación que lo creó.',
      notPdf: 'Este archivo no es un PDF.', badZip: 'El archivo está dañado o no es del tipo esperado.', readFail: 'No se pudo leer este archivo.',
      rangeEmpty: 'Escribe al menos una página o un rango, por ejemplo 1-3,5.', rangeBad: 'No se entiende "{x}". Usa números y rangos como 1-3,5.',
      rangeOut: 'La página {x} no existe. Este PDF tiene {n} páginas.', rangeBack: 'El rango "{x}" va al revés. Escríbelo como {y}.',
    },
    pt: {
      pwTitle: 'Este PDF está protegido por senha', pwBody: 'Digite a senha para abrir {name}. A senha fica no seu dispositivo.',
      pwLabel: 'Senha', pwOpen: 'Abrir PDF', pwCancel: 'Cancelar', pwClose: 'Fechar', pwShow: 'Mostrar senha', pwHide: 'Ocultar senha',
      pwWrong: 'A senha não está correta. Tente de novo.', pwEmpty: 'Digite a senha primeiro.',
      cancelled: 'Cancelado.', encrypted: 'Este PDF está protegido por senha.', unsupportedEnc: 'Este PDF usa um tipo de criptografia que os navegadores não abrem (por exemplo, um certificado). Abra-o no aplicativo que o criou.',
      notPdf: 'Este arquivo não é um PDF.', badZip: 'O arquivo está danificado ou não é do tipo esperado.', readFail: 'Não foi possível ler este arquivo.',
      rangeEmpty: 'Digite pelo menos uma página ou intervalo, por exemplo 1-3,5.', rangeBad: 'Não entendi "{x}". Use números e intervalos como 1-3,5.',
      rangeOut: 'A página {x} não existe. Este PDF tem {n} páginas.', rangeBack: 'O intervalo "{x}" está invertido. Escreva {y}.',
    },
    id: {
      pwTitle: 'PDF ini dilindungi kata sandi', pwBody: 'Masukkan kata sandi untuk membuka {name}. Kata sandi tetap di perangkat Anda.',
      pwLabel: 'Kata sandi', pwOpen: 'Buka PDF', pwCancel: 'Batal', pwClose: 'Tutup', pwShow: 'Tampilkan kata sandi', pwHide: 'Sembunyikan kata sandi',
      pwWrong: 'Kata sandi salah. Coba lagi.', pwEmpty: 'Masukkan kata sandi terlebih dahulu.',
      cancelled: 'Dibatalkan.', encrypted: 'PDF ini dilindungi kata sandi.', unsupportedEnc: 'PDF ini memakai enkripsi yang tidak bisa dibuka browser (misalnya sertifikat). Buka di aplikasi yang membuatnya.',
      notPdf: 'Ini bukan file PDF.', badZip: 'File rusak atau bukan jenis yang diharapkan.', readFail: 'File ini tidak dapat dibaca.',
      rangeEmpty: 'Masukkan setidaknya satu halaman atau rentang, misalnya 1-3,5.', rangeBad: 'Tidak dapat memahami "{x}". Gunakan angka dan rentang seperti 1-3,5.',
      rangeOut: 'Halaman {x} tidak ada. PDF ini memiliki {n} halaman.', rangeBack: 'Rentang "{x}" terbalik. Tulis sebagai {y}.',
    },
  };
  function lang() {
    const l = (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang || 'en').slice(0, 2).toLowerCase();
    return STR[l] ? l : 'en';
  }
  function t(key, vars) {
    let s = (STR[lang()] && STR[lang()][key]) || STR.en[key] || key;
    if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
    return s;
  }

  const P = () => (root && root.BTPdf) || (typeof require === 'function' ? require('./pdf-core.js') : null);

  function readFile(file) {
    if (file instanceof Uint8Array) return Promise.resolve(file);
    if (file instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(file));
    if (file && file.arrayBuffer) return file.arrayBuffer().then((b) => new Uint8Array(b));
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(new Uint8Array(r.result));
      r.onerror = () => rej(new Error(t('readFail')));
      r.readAsArrayBuffer(file);
    });
  }

  function nextFrame() {
    // rAF is paused in background tabs; the timer fallback keeps long jobs running there.
    return new Promise((r) => {
      let done = false;
      const fin = () => { if (!done) { done = true; r(); } };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(fin, 0));
      setTimeout(fin, 100);
    });
  }

  function fmtBytes(n) {
    n = +n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function baseName(name) { return String(name || 'document').replace(/\.[^./\\]+$/, '') || 'document'; }

  function errorText(e) {
    if (!e) return t('readFail');
    if (e.code === 'CANCELLED') return t('cancelled');
    if (e.code === 'ENCRYPTED') return e.unsupported ? t('unsupportedEnc') : t('encrypted');
    if (e.code === 'BAD_PASSWORD') return t('pwWrong');
    if (e.code === 'NOT_PDF') return t('notPdf');
    if (e.code === 'BAD_ZIP') return e.message || t('badZip');
    return e.message || t('readFail');
  }

  function parseRanges(str, count) {
    const s = String(str || '').trim();
    if (!s) return { pages: [], error: t('rangeEmpty') };
    const out = [], seen = new Set();
    for (const raw of s.split(/[,;\s]+/).filter(Boolean)) {
      const m = raw.match(/^(\d+)?\s*(?:(-|–|to)\s*(\d+)?)?$/i);
      if (!m || (!m[1] && !m[3])) return { pages: [], error: t('rangeBad', { x: raw }) };
      let a = m[1] ? +m[1] : 1, b = m[2] ? (m[3] ? +m[3] : count) : a;
      if (a < 1 || a > count) return { pages: [], error: t('rangeOut', { x: a, n: count }) };
      if (b < 1 || b > count) return { pages: [], error: t('rangeOut', { x: b, n: count }) };
      if (b < a) return { pages: [], error: t('rangeBack', { x: raw, y: b + '-' + a }) };
      for (let i = a; i <= b; i++) if (!seen.has(i)) { seen.add(i); out.push(i - 1); }
    }
    return { pages: out, error: null };
  }

  function download(data, filename, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename || 'download';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ---------- password dialog ----------
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const X = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const LOCK = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const CSS = '.bt-pw{border:1px solid var(--border,#ccc);border-radius:var(--r-lg,12px);padding:0;max-width:min(420px,calc(100vw - 2rem));width:100%;background:var(--surface,#fff);color:var(--fg,#111);box-shadow:0 20px 60px rgba(0,0,0,.35)}' +
    '.bt-pw::backdrop{background:rgba(15,23,42,.55)}.bt-pw form{padding:1.25rem 1.25rem 1rem;position:relative}' +
    '.bt-pw h2{font-size:1.15rem;margin:.4rem 2.2rem .5rem 0;display:flex;gap:.5rem;align-items:center}.bt-pw h2 svg{color:var(--accent,#2563eb);flex:0 0 auto}' +
    '.bt-pw p{margin:0 0 .8rem;color:var(--muted,#555);overflow-wrap:anywhere}.bt-pw label{font-weight:600;display:block;margin-bottom:.3rem}' +
    '.bt-pw-row{display:flex;gap:.4rem}.bt-pw-row input{flex:1 1 auto;min-width:0;min-height:44px;padding:.5rem .7rem;font:inherit;border:1px solid var(--border-bright,#999);border-radius:var(--r,8px);background:var(--surface,#fff);color:inherit}' +
    '.bt-pw-ib{flex:0 0 auto;width:44px;height:44px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--border-bright,#999);border-radius:var(--r,8px);background:var(--surface,#fff);color:inherit;cursor:pointer}' +
    '.bt-pw-x{position:absolute;top:.6rem;right:.6rem;border:0;background:transparent}.bt-pw-err{color:var(--danger,#b91c1c);font-weight:600;min-height:1.4em;margin:.5rem 0 0}' +
    '.bt-pw-actions{display:flex;gap:.5rem;justify-content:flex-end;flex-wrap:wrap;margin-top:.8rem}.bt-pw-actions .btn{min-height:44px;padding:.5rem 1rem}';
  let dlg = null;
  function ensureDialog() {
    if (dlg) return dlg;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    dlg = document.createElement('dialog'); dlg.className = 'bt-pw'; dlg.setAttribute('aria-labelledby', 'bt-pw-title');
    dlg.innerHTML = '<form method="dialog" novalidate>' +
      '<button type="button" class="bt-pw-ib bt-pw-x" data-act="cancel">' + X + '</button>' +
      '<h2 id="bt-pw-title">' + LOCK + '<span></span></h2><p class="bt-pw-body"></p>' +
      '<label for="bt-pw-input"></label><div class="bt-pw-row"><input id="bt-pw-input" type="password" autocomplete="current-password" spellcheck="false">' +
      '<button type="button" class="bt-pw-ib" data-act="eye">' + EYE + '</button></div><p class="bt-pw-err" role="alert"></p>' +
      '<div class="bt-pw-actions"><button type="button" class="btn btn-outline-secondary" data-act="cancel"></button><button type="submit" class="btn btn-primary" data-act="ok"></button></div></form>';
    document.body.appendChild(dlg);
    return dlg;
  }
  function askPassword(opts) {
    opts = opts || {};
    if (typeof document === 'undefined') return Promise.resolve(null);
    const d = ensureDialog();
    const input = d.querySelector('input'), err = d.querySelector('.bt-pw-err'), eye = d.querySelector('[data-act="eye"]');
    d.querySelector('h2 span').textContent = t('pwTitle');
    const body = d.querySelector('.bt-pw-body'); body.textContent = '';
    const parts = t('pwBody').split('{name}'); body.append(parts[0]); const b = document.createElement('strong'); b.textContent = opts.name || 'PDF'; body.append(b, parts[1] || '');
    d.querySelector('label').textContent = t('pwLabel');
    d.querySelector('.bt-pw-x').setAttribute('aria-label', t('pwClose'));
    d.querySelector('.bt-pw-actions [data-act="cancel"]').textContent = t('pwCancel');
    d.querySelector('[data-act="ok"]').textContent = t('pwOpen');
    eye.setAttribute('aria-label', t('pwShow')); eye.setAttribute('aria-pressed', 'false'); input.type = 'password';
    input.value = ''; err.textContent = opts.wrong ? t('pwWrong') : '';
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return; done = true;
        d.removeEventListener('click', onClick); d.removeEventListener('cancel', onCancel); d.querySelector('form').removeEventListener('submit', onSubmit);
        if (d.open) d.close();
        resolve(v);
      };
      const onClick = (e) => {
        const act = e.target.closest && e.target.closest('[data-act]');
        if (e.target === d) { finish(null); return; } // backdrop click
        if (!act) return;
        if (act.dataset.act === 'cancel') finish(null);
        else if (act.dataset.act === 'eye') {
          const show = input.type === 'password'; input.type = show ? 'text' : 'password';
          act.setAttribute('aria-pressed', String(show)); act.setAttribute('aria-label', show ? t('pwHide') : t('pwShow')); input.focus();
        }
      };
      const onCancel = (e) => { e.preventDefault(); finish(null); };
      const onSubmit = (e) => { e.preventDefault(); if (!input.value) { err.textContent = t('pwEmpty'); input.focus(); return; } finish(input.value); };
      d.addEventListener('click', onClick); d.addEventListener('cancel', onCancel); d.querySelector('form').addEventListener('submit', onSubmit);
      if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
      setTimeout(() => input.focus(), 30);
    });
  }

  async function openPdf(src, opts) {
    opts = opts || {};
    const name = opts.name || (src && src.name) || 'PDF';
    const bytes = await readFile(src);
    try {
      return { doc: await P().load(bytes), bytes, password: null };
    } catch (e) {
      if (!(e && e.code === 'ENCRYPTED' && e.needsPassword)) throw e;
    }
    let wrong = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (opts.onStatus) opts.onStatus(t('encrypted'));
      const pw = await askPassword({ name, wrong });
      if (pw == null) { const c = new Error(t('cancelled')); c.code = 'CANCELLED'; throw c; }
      try {
        return { doc: await P().load(bytes, { password: pw }), bytes, password: pw };
      } catch (e) {
        if (e && (e.code === 'BAD_PASSWORD' || (e.code === 'ENCRYPTED' && e.needsPassword))) { wrong = true; continue; }
        throw e;
      }
    }
    const c = new Error(t('cancelled')); c.code = 'CANCELLED'; throw c;
  }

  const BTPdfUI = { openPdf, askPassword, parseRanges, readFile, download, fmtBytes, baseName, errorText, nextFrame, t, STRINGS: STR };
  if (typeof module !== 'undefined' && module.exports) module.exports = BTPdfUI;
  if (root) root.BTPdfUI = BTPdfUI;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
