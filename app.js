/* Aksaray'ın Hafızası – Editör Paneli */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const trUpper = t => String(t || '').toLocaleUpperCase('tr');
const AYLAR = ['OCAK', 'ŞUBAT', 'MART', 'NİSAN', 'MAYIS', 'HAZİRAN', 'TEMMUZ', 'AĞUSTOS', 'EYLÜL', 'EKİM', 'KASIM', 'ARALIK'];
const DURUMLAR = ['Taslak', 'Kontrol Bekliyor', 'Onaylandı', 'Yayına Hazır', 'Yayınlandı', 'Hata Oluştu'];
const ciltOf = sayi => Math.ceil(Number(sayi) / 12);
const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
const b64 = {
  enc(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
  dec(str) { const s = atob(str), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
};

/* ---------------- Veri deposu: Claude veritabanı, yoksa bu tarayıcı ---------------- */
const Store = {
  db: null, wix: false, mode: 'yerel', mem: new Map(), blobCache: new Map(), ready: false, failed: false,
  async init() {
    if (window.WIX_PANEL && window.WixKit) { WixAuth.init(); this.wix = true; this.mode = 'wix'; return; }
    try { if (window.claude && window.claude.use) this.db = await withTimeout(window.claude.use('db'), 12000); } catch (e) { this.db = null; }
    this.mode = this.db ? 'bulut' : 'yerel';
  },
  _lsKey(col, id) { return 'ah:' + col + '/' + id; },
  async list(col) {
    if (this.wix) return WixData.list(col);
    if (this.db) {
      const snap = await this.db.collection(col).limit(1000).get();
      return snap.docs.map(d => ({ id: d.id, ...JSON.parse(JSON.stringify(d.data())) }));
    }
    const out = [], pre = 'ah:' + col + '/';
    const take = (k, v) => { if (k.startsWith(pre) && !k.slice(pre.length).includes('/')) out.push({ id: k.slice(pre.length), ...JSON.parse(v) }); };
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); take(k, localStorage.getItem(k)); } } catch (e) { }
    for (const [k, v] of this.mem) if (!out.some(o => 'ah:' + col + '/' + o.id === k)) take(k, v);
    return out.sort((a, b) => a.id < b.id ? -1 : 1);
  },
  async get(col, id) {
    if (this.wix) return WixData.get(col, id);
    if (this.db) { const s = await this.db.doc(col + '/' + id).get(); return s.exists ? { id, ...JSON.parse(JSON.stringify(s.data())) } : null; }
    let v = null; try { v = localStorage.getItem(this._lsKey(col, id)); } catch (e) { }
    if (v == null) v = this.mem.get(this._lsKey(col, id)) ?? null;
    return v ? { id, ...JSON.parse(v) } : null;
  },
  async set(col, id, data) {
    const body = { ...data }; delete body.id;
    if (this.wix) return WixData.set(col, id, body);
    if (this.db) return this.db.doc(col + '/' + id).set(body);
    const v = JSON.stringify(body);
    try { localStorage.setItem(this._lsKey(col, id), v); } catch (e) { this.mem.set(this._lsKey(col, id), v); }
  },
  async del(col, id) {
    if (this.wix) return WixData.del(col, id);
    if (this.db) return this.db.doc(col + '/' + id).delete();
    try { localStorage.removeItem(this._lsKey(col, id)); } catch (e) { } this.mem.delete(this._lsKey(col, id));
  },
  /* İkili dosyalar (görsel, Word, içerik) 150 KB'lık parçalar hâlinde belgelerde saklanır. */
  async putBlob(bytes, mime) {
    const id = 'b' + uid(), CH = 150000, n = Math.max(1, Math.ceil(bytes.length / CH));
    for (let i = 0; i < n; i++) await this.set('dosyalar/' + id + '/p', String(i), { d: b64.enc(bytes.subarray(i * CH, (i + 1) * CH)) });
    await this.set('dosyalar', id, { mime, n, boyut: bytes.length, t: Date.now() });
    this.blobCache.set(id, { bytes, mime });
    return id;
  },
  async getBlob(id) {
    if (!id) return null;
    if (this.blobCache.has(id)) return this.blobCache.get(id);
    const head = await this.get('dosyalar', id);
    if (!head) return null;
    const parts = await Promise.all(Array.from({ length: head.n }, (_, i) => this.get('dosyalar/' + id + '/p', String(i))));
    if (parts.some(p => !p)) return null;
    const arrs = parts.map(p => b64.dec(p.d)), bytes = new Uint8Array(arrs.reduce((a, x) => a + x.length, 0));
    let o = 0; for (const a of arrs) { bytes.set(a, o); o += a.length; }
    const v = { bytes, mime: head.mime }; this.blobCache.set(id, v); return v;
  },
  async delBlob(id) {
    if (!id) return;
    const head = await this.get('dosyalar', id); if (!head) return;
    for (let i = 0; i < head.n; i++) await this.del('dosyalar/' + id + '/p', String(i));
    await this.del('dosyalar', id); this.blobCache.delete(id);
  },
  async putJSON(obj) { return this.putBlob(new TextEncoder().encode(JSON.stringify(obj)), 'application/json'); },
  async getJSON(id) { const b = await this.getBlob(id); return b ? JSON.parse(new TextDecoder().decode(b.bytes)) : null; }
};

/* ---------------- Durum ---------------- */
const VARSAYILAN = {
  kunye: {
    gyy: 'ŞABAN KUMCU',
    kurul: ['ŞABAN KUMCU-BAŞ EDİTÖR', 'ELİF HASRET KUMCU- YAZI İŞLERİ MÜDÜRÜ', 'SERPİL AHU SAĞDIÇ- SOSYAL MEDYA EDİTÖRÜ', 'OĞUZHAN DEMİRAY- İLETİŞİM VE HALKLA İLİŞKİLER MÜDÜRÜ', 'KÜBRA/MUSTAFA CANBULUT - MİZANPAJ'],
    adres: ['www.aksarayinhafizasi.com', 'aksarayinhafizasi@gmail.com']
  },
  kategoriler: ['Kültür', 'Sanat ve Felsefe', 'Edebiyat', 'Tarih'],
  olcek: 0.5
};
const State = { authors: [], articles: [], issues: [], ayar: structuredClone(VARSAYILAN), aktifSayi: 54, isOwner: true, pending: [], lastPdf: null };
const issueOf = no => State.issues.find(i => String(i.id) === String(no)) || { id: String(no), sayi: Number(no), ay: AYLAR[(7 + Number(no) - 1) % 12], yil: 2022 + Math.floor((7 + Number(no) - 1) / 12), ciltElle: null, kapakMod: 'auto', kapakGorsel: null, mansetler: [], durum: 'Taslak' };
const ciltFor = is => is.ciltElle ? Number(is.ciltElle) : ciltOf(is.sayi);
const authorById = id => State.authors.find(a => a.id === id);
const normName = s => String(s || '').toLocaleLowerCase('tr').replace(/\b(prof|doç|doc|dr|arş|ars|gör|gor|öğr|ogr|üyesi|uyesi|av|uzm)\b\.?/g, ' ').replace(/[^a-zçğıöşü\s]/g, ' ').replace(/\s+/g, ' ').trim();
const articlesOf = no => State.articles.filter(a => String(a.sayi) === String(no)).sort((a, b) => (a.sira ?? 0) - (b.sira ?? 0));

async function loadAll() {
  const [authors, articles, issues, ayar, genel] = await Promise.all([Store.list('yazarlar'), Store.list('yazilar'), Store.list('sayilar'), Store.get('ayarlar', 'genel'), Store.get('durum', 'genel')]);
  State.authors = authors.sort((a, b) => a.ad.localeCompare(b.ad, 'tr'));
  State.articles = articles; State.issues = issues;
  if (ayar) State.ayar = { ...structuredClone(VARSAYILAN), ...ayar, kunye: { ...VARSAYILAN.kunye, ...(ayar.kunye || {}) } };
  if (genel && genel.aktifSayi) State.aktifSayi = genel.aktifSayi;
}

/* ---------------- Bildirim, onay ---------------- */
function toast(msg, kind = 'ok') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg; t.setAttribute('role', 'status');
  $('#toasts').append(t); setTimeout(() => t.remove(), kind === 'err' ? 9000 : 4500);
}
function confirmBox(msg, yes = 'Evet') {
  return new Promise(res => {
    const d = $('#confirm'); $('#confirm-msg').textContent = msg; $('#confirm-yes').textContent = yes; d.hidden = false;
    const done = v => { d.hidden = true; $('#confirm-yes').onclick = $('#confirm-no').onclick = null; res(v); };
    $('#confirm-yes').onclick = () => done(true); $('#confirm-no').onclick = () => done(false);
  });
}
const busy = (on, msg) => { $('#busy').hidden = !on; if (msg) $('#busy-msg').textContent = msg; };
async function guard(fn, msg) {
  try { busy(true, msg || 'Lütfen bekleyin…'); return await fn(); }
  catch (e) { console.error(e); toast(hataMetni(e), 'err'); return undefined; }
  finally { busy(false); }
}
function hataMetni(e) {
  const c = e && e.code;
  if (c === 'quota_exceeded') return 'Depolama alanı doldu. Lütfen yöneticiye haber verin.';
  if (c === 'invalid_argument') return 'Kaydedilemedi: bu hesabın yazma yetkisi yok veya veri çok büyük.';
  if (c === 'unavailable' || c === 'resource_exhausted') return 'Bağlantı sorunu. Lütfen biraz sonra tekrar deneyin.';
  return (e && e.message) ? e.message : 'Beklenmeyen bir hata oluştu.';
}

/* ---------------- Görsel işleme ---------------- */
async function toJpeg(blob, maxDim = 1800, q = 0.86, crop = null) {
  const bmp = await createImageBitmap(blob);
  let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  if (crop) { sx = crop.x; sy = crop.y; sw = crop.w; sh = crop.h; }
  const k = Math.min(1, maxDim / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
  return new Uint8Array(await out.arrayBuffer());
}
const blobUrlCache = new Map();
async function blobUrl(id) {
  if (!id) return '';
  if (blobUrlCache.has(id)) return blobUrlCache.get(id);
  const b = await Store.getBlob(id); if (!b) return '';
  const u = URL.createObjectURL(new Blob([b.bytes], { type: b.mime })); blobUrlCache.set(id, u); return u;
}

/* ---------------- Mizanpaj motoru (tarayıcıda çalışır) ---------------- */
const Engine = {
  T: null, starting: null,
  async init() {
    if (this.T) return this.T;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      for (let i = 0; i < 200 && !window.TypstSnippet; i++) await new Promise(r => setTimeout(r, 50));
      if (!window.TypstSnippet) throw new Error('Mizanpaj motoru yüklenemedi. Sayfayı yenileyip tekrar deneyin.');
      const TS = window.TypstSnippet, T = new TS();
      const url = p => new URL(p, document.baseURI).href;
      T.setCompilerInitOptions({ getModule: () => url('lib/compiler.wasm') });
      T.setRendererInitOptions({ getModule: () => url('lib/renderer.wasm') });
      T.use(TS.disableDefaultFontAssets(), TS.preloadFonts(['texgyrepagella-regular.otf', 'texgyrepagella-bold.otf', 'texgyrepagella-italic.otf', 'texgyrepagella-bolditalic.otf', 'Lato-Bold.ttf', 'Lato-Black.ttf', 'texgyreheros-regular.otf', 'texgyreheros-bold.otf', 'texgyreheros-italic.otf', 'texgyreheros-bolditalic.otf', 'texgyretermes-bolditalic.otf'].map(f => url('fonts/' + f))));
      const bin = async p => { const r = await fetch(url(p)); if (!r.ok) throw new Error('Şablon dosyası yüklenemedi: ' + p); return new Uint8Array(await r.arrayBuffer()); };
      for (const a of ['logo.png', 'titleframe.png', 'masthead.jpg', 'masthead-sari.jpg', 'icindekiler.png']) await T.mapShadow('/assets/' + a, await bin('assets/' + a));
      await T.addSource('/dergi.typ', new TextDecoder().decode(await bin('dergi.typ.txt')));
      this.T = T; return T;
    })();
    try { return await this.starting; } finally { this.starting = null; }
  },
  async run(job, images, want) {
    const T = await this.init();
    for (const [path, bytes] of images) await T.mapShadow(path, bytes);
    await T.mapShadow('/job.json', new TextEncoder().encode(JSON.stringify(job)));
    const out = {};
    try {
      if (want.pdf) out.pdf = await T.pdf({ mainFilePath: '/dergi.typ', inputs: {} });
      if (want.svg) out.svg = await T.svg({ mainFilePath: '/dergi.typ', inputs: {} });
    } catch (e) {
      const m = String((e && e.message) || e);
      throw new Error('Mizanpaj oluşturulamadı. ' + (m.length > 400 ? m.slice(0, 400) + '…' : m));
    }
    if (want.pdf && (!out.pdf || !out.pdf.length)) throw new Error('Mizanpaj oluşturulamadı (boş çıktı).');
    return out;
  }
};

/* Bir yazıyı şablonun beklediği biçime çevirir. */
async function articleForJob(a, images) {
  const blocks = a._blocks || await Store.getJSON(a.icerik) || [];
  const out = [];
  for (const b of blocks) {
    if (b.type === 'imagefill') {
      const items = [];
      for (const it of b.items || []) { const bl = await Store.getBlob(it.blob); if (!bl) continue; const p = '/img/' + it.blob + '.jpg'; images.set(p, bl.bytes); items.push({ src: p, caption: it.caption || '' }); }
      if (items.length) out.push({ type: 'imagefill', items });
    } else if (b.type === 'image') {
      if (b.gizli) continue;
      const bl = b._bytes ? { bytes: b._bytes } : await Store.getBlob(b.blob);
      if (!bl) continue;
      const p = '/img/' + (b.blob || b.key) + '.jpg'; images.set(p, bl.bytes);
      out.push({ type: 'image', src: p, caption: b.caption || '', float: !!b.oto });
    } else out.push(b);
  }
  const au = authorById(a.yazarId);
  const name = au ? au.ad : (a.yazarAd || '');
  let photo = null;
  if (au && au.foto) { const bl = await Store.getBlob(au.foto); if (bl) { photo = '/img/' + au.foto + '.jpg'; images.set(photo, bl.bytes); } }
  const unvan = au && au.unvan ? au.unvan + ' ' : '';
  return { title: a.baslik || 'Başlıksız', author: trUpper(name), author_plain: unvan + name, photo, blocks: out };
}
async function buildArticlePreview(a) {
  const images = new Map(), is = issueOf(a.sayi || State.aktifSayi);
  const job = { scale: State.ayar.olcek, mode: 'article', first_page: 4, meta: { cilt: ciltFor(is), sayi: is.sayi, ay: is.ay, yil: is.yil }, articles: [await articleForJob(a, images)] };
  return Engine.run(job, images, { pdf: true, svg: true });
}
const KAPAKLAR = [[1, 'Sarı şerit', '47–49. sayılardaki gibi'], [2, 'Alt liste', '51. sayıdaki gibi'], [3, 'Mavi bant', '44. sayıdaki gibi'], [4, 'Koyu sayfa', '46. sayıdaki gibi'], [5, 'Büyük manşet', '52. sayıdaki gibi']];
const onayliYazilar = no => articlesOf(no).filter(a => ['Onaylandı', 'Yayına Hazır', 'Yayınlandı'].includes(a.durum));
const fotoFor = (is, v) => { const f = Array.isArray(is.kapakFotolar) ? is.kapakFotolar : []; return f.length ? f[(Number(v) - 1 + f.length) % f.length] : null; };
async function coverFor(is, list, images, variant, oneri) {
  const cover = { mode: is.kapakMod || 'auto', variant: Number(variant || is.kapakVaryant || 2), headlines: [] };
  const gorsel = oneri ? ((fotoFor(is, cover.variant) || {}).blob || is.kapakGorsel) : is.kapakGorsel;
  if (gorsel && cover.mode !== 'none') { const bl = await Store.getBlob(gorsel); if (bl) { cover.image = '/img/' + gorsel + '.jpg'; images.set(cover.image, bl.bytes); } }
  if (cover.mode === 'image' && !cover.image) throw new Error('Hazır kapak seçildi ama kapak görseli yüklenmedi.');
  let ids = (is.mansetler || []).filter(id => list.some(a => a.id === id));
  if (!ids.length) ids = list.slice(0, 4).map(a => a.id);
  for (const id of ids) {
    const a = list.find(x => x.id === id), au = authorById(a.yazarId), name = au ? au.ad : (a.yazarAd || '');
    cover.headlines.push({ t: a.baslik, a: trUpper(name), ap: (au && au.unvan ? au.unvan + ' ' : '') + name });
  }
  return cover;
}
async function buildCover(is, variant, want) {
  const images = new Map(), list = onayliYazilar(is.sayi);
  const cover = await coverFor({ ...is, kapakMod: 'auto' }, list, images, variant, true);
  const job = { scale: State.ayar.olcek, mode: 'cover', meta: { cilt: ciltFor(is), sayi: is.sayi, ay: is.ay, yil: is.yil }, cover, articles: [] };
  return Engine.run(job, images, want);
}
async function buildIssue(no, want) {
  const is = issueOf(no), images = new Map();
  const list = onayliYazilar(no);
  if (!list.length) throw new Error('Bu sayıda onaylanmış yazı yok. Önce yazıları onaylayın.');
  const arts = []; for (const a of list) arts.push(await articleForJob(a, images));
  const cover = await coverFor(is, list, images);
  const job = { scale: State.ayar.olcek, mode: 'issue', meta: { cilt: ciltFor(is), sayi: is.sayi, ay: is.ay, yil: is.yil }, kunye: (is.kapakKredi && cover.mode !== 'none') ? { ...State.ayar.kunye, adres: [...State.ayar.kunye.adres, is.kapakKredi] } : State.ayar.kunye, cover, articles: arts };
  const out = await Engine.run(job, images, want);
  out.count = list.length; out.authors = new Set(list.map(a => a.yazarId || a.yazarAd)).size; out.list = list; out.issue = is;
  return out;
}

/* ---------------- Ön izleme penceresi ---------------- */
const Viewer = {
  pages: [], i: 0, zoom: 1, pdf: null, name: 'dergi.pdf',
  open(svg, pdf, name, title) {
    const host = $('#viewer-page'); host.innerHTML = svg;
    const el = host.querySelector('svg'); if (!el) { toast('Ön izleme oluşturulamadı.', 'err'); return; }
    this.el = el; this.pages = [...el.querySelectorAll('.typst-page')].map(g => {
      const m = /translate\(\s*([-\d.]+)[ ,]+([-\d.]+)/.exec(g.getAttribute('transform') || '') || [0, 0, 0];
      return { x: +m[1], y: +m[2], w: +g.getAttribute('data-page-width'), h: +g.getAttribute('data-page-height') };
    });
    this.i = 0; this.zoom = 1; this.pdf = pdf; this.name = name; $('#viewer-title').textContent = title || 'Ön izleme';
    $('#viewer').hidden = false; this.show(); $('#viewer-close').focus();
  },
  show() {
    const p = this.pages[this.i]; if (!p) return;
    this.el.setAttribute('viewBox', `${p.x} ${p.y} ${p.w} ${p.h}`);
    this.el.removeAttribute('height'); this.el.setAttribute('width', '100%');
    this.el.style.cssText = `display:block;width:${Math.round(620 * this.zoom)}px;max-width:none;height:auto;background:#fff;box-shadow:0 4px 24px rgba(0,0,0,.35)`;
    $('#viewer-no').textContent = `Sayfa ${this.i + 1} / ${this.pages.length}`;
    $('#viewer-prev').disabled = this.i === 0; $('#viewer-next').disabled = this.i >= this.pages.length - 1;
    $('#viewer-scroll').scrollTop = 0;
  },
  step(d) { this.i = Math.max(0, Math.min(this.pages.length - 1, this.i + d)); this.show(); },
  zoomBy(f) { this.zoom = Math.max(0.6, Math.min(2.6, this.zoom * f)); this.show(); },
  close() { $('#viewer').hidden = true; $('#viewer-page').innerHTML = ''; this.pdf = null; }
};
async function savePdf(bytes, filename) {
  let dl = null;
  try { if (window.claude && window.claude.use) dl = await withTimeout(window.claude.use('downloads'), 8000); } catch (e) { }
  if (dl) {
    try { await dl.save({ filename, data: new Blob([bytes], { type: 'application/pdf' }) }); toast('PDF kaydedildi: ' + filename); }
    catch (e) { toast(e && e.code === 'declined' ? 'İndirme iptal edildi.' : 'PDF indirilemedi. Lütfen tekrar deneyin.', 'err'); }
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })); a.download = filename; a.id = 'last-download';
  document.body.append(a); a.click(); setTimeout(() => a.remove(), 4000);
}
const safeName = s => String(s).normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'dosya';

/* ---------------- Sayfalar ---------------- */
const Views = {};
const nav = hash => { location.hash = hash; };
function render() {
  const h = (location.hash || '#ana').slice(1);
  const v = Views[h] || Views.ana;
  const main = $('#main'); main.innerHTML = '';
  if (Store.wix && !WixAuth.loggedIn()) { Views.giris(main); return; }
  if (Store.failed) { main.innerHTML = '<div class="card warn"><h2>Veriler yüklenemedi</h2><p>Kayıtlı yazarlar ve yazılar şu anda okunamıyor. Yanlışlıkla üzerine yazmamak için kaydetme kapatıldı. Lütfen sayfayı yenileyin.</p></div>'; return; }
  v(main); if (h !== 'ana' && Views[h] && !$('.back', main)) { const parent = ['yazarlar', 'yazar-ekle', 'arsiv'].includes(h) ? ['#gelismis', 'Gelişmiş Düzenleme'] : h === 'yazi-duzenle' ? ['#yazilar', 'Yazıları Yönet'] : ['#ana', 'Ana sayfa']; main.insertAdjacentHTML('afterbegin', `<a class="btn small back" href="${parent[0]}">← ${parent[1]}</a>`); }
  if (State.navigated) main.focus({ preventScroll: true }); State.navigated = true; window.scrollTo(0, 0);
}

/* --- Giriş (yalnızca site sürümünde) --- */
Views.giris = main => {
  main.innerHTML = `<section class="card" style="max-width:560px;margin:30px auto"><h1 id="gr-baslik">Editör Girişi</h1>
    <div class="form"><label>E-posta adresi<input id="gr-eposta" type="email" autocomplete="username" value="${esc(WixAuth.email())}"></label>
    <label>Şifre<input id="gr-sifre" type="password" autocomplete="current-password"></label></div>
    <p id="gr-mesaj" class="meta" role="status"></p>
    <div class="row"><button class="btn primary" id="gr-gir">Giriş yap</button></div>
    <p class="hint"><a href="#" id="gr-unut">İlk girişim ya da şifremi unuttum: şifre belirleme bağlantısı gönder</a></p><a href="#" id="gr-kayit" hidden></a></section>`;
  let kayit = false;
  const say = (t, err) => { const m = $('#gr-mesaj'); m.textContent = t; m.style.color = err ? '#8a1c1c' : ''; };
  const vals = () => ({ email: $('#gr-eposta').value.trim(), password: $('#gr-sifre').value });
  $('#gr-kayit').onclick = e => { e.preventDefault(); kayit = !kayit; $('#gr-baslik').textContent = kayit ? 'Hesap Oluştur' : 'Editör Girişi'; $('#gr-gir').textContent = kayit ? 'Hesap oluştur' : 'Giriş yap'; $('#gr-kayit').textContent = kayit ? 'Hesabım var, giriş yap' : 'İlk kez giriyorum, hesap oluştur'; $('#gr-sifre').autocomplete = kayit ? 'new-password' : 'current-password'; say(kayit ? 'Kendinize bir şifre belirleyin (en az 6 karakter). Hesabınız site yöneticisi onayladıktan sonra açılır.' : ''); };
  $('#gr-unut').onclick = async e => { e.preventDefault(); const { email } = vals(); if (!email) { say('Önce e-posta adresinizi yazın.', true); return; } try { await WixAuth.reset(email); say('Şifre belirleme bağlantısı e-posta adresinize gönderildi. E-postadaki bağlantıyla şifrenizi belirleyip buraya dönün.'); } catch (x) { say('Şifre yenileme iletisi gönderilemedi.', true); } };
  const go = async () => {
    const { email, password } = vals();
    if (!email || !password) { say('E-posta adresinizi ve şifrenizi yazın.', true); return; }
    if (kayit && password.length < 6) { say('Şifre en az 6 karakter olmalı.', true); return; }
    $('#gr-gir').disabled = true; say('Kontrol ediliyor…');
    try { const r = kayit ? await WixAuth.register(email, password) : await WixAuth.login(email, password); if (!r.ok) say(r.msg, !r.pending); else say('Yönlendiriliyorsunuz…'); }
    catch (x) { console.error(x); say('Bağlantı kurulamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.', true); }
    $('#gr-gir').disabled = false;
  };
  $('#gr-gir').onclick = go; $('#gr-sifre').onkeydown = e => { if (e.key === 'Enter') go(); };
};

/* --- Ana sayfa --- */
Views.ana = main => {
  const is = issueOf(State.aktifSayi), arts = articlesOf(State.aktifSayi);
  const onay = arts.filter(a => ['Onaylandı', 'Yayına Hazır'].includes(a.durum)).length;
  main.innerHTML = `
  <p class="meta" style="font-size:19px;margin:0 0 18px">Hazırlanan sayı: <b>Sayı ${esc(is.sayi)}</b> · ${esc(is.ay)} ${esc(is.yil)} · Cilt ${esc(ciltFor(is))} — ${arts.length} yazı, ${onay} tanesi onaylı</p>
  <div class="tiles">
    <a class="tile" href="#yazi-yukle"><b>Yeni Yazı Yükle</b><span>Word dosyasını seçin, gerisini panel yapar</span></a>
    <a class="tile" href="#yazar-ekle"><b>Yeni Yazar Ekle</b><span>Ad, fotoğraf ve kısa özgeçmiş</span></a>
    <a class="tile" href="#yazilar"><b>Yazıları Yönet</b><span>Sırala, ön izle, onayla</span></a>
    <a class="tile" href="#kapak"><b>Dergi Kapağı Oluştur</b><span>Fotoğraf seçin, beş kapak önerisi gelsin</span></a>
    <a class="tile" href="#dergi"><b>Dergi Oluştur</b><span>Dergiyi oluşturun ve PDF olarak indirin</span></a>
    <a class="tile" href="#yayin"><b>Web Sitesini Yayına Al</b><span>Yayın adımları ve kontrol listesi</span></a>
  </div>
  <div class="tiles" style="margin-top:16px"><a class="tile quiet" href="#gelismis"><b>Gelişmiş Düzenleme</b><span>Yazarlar, arşiv, künye ve diğer ayarlar</span></a></div>
  ${Store.mode === 'yerel' ? '<p class="hint">Dikkat: kayıtlar yalnızca bu tarayıcıda tutuluyor.</p>' : ''}`;
};

/* --- Yeni yazı yükle --- */
Views['yazi-yukle'] = main => {
  main.innerHTML = `<h1>Yeni Yazı Yükle</h1>
  <label class="drop" id="drop"><input type="file" id="docx" accept=".docx,.doc" multiple>
    <b>Word dosyası yükle</b><span>Dosyaları buraya sürükleyin veya tıklayıp seçin. Birden fazla dosya seçebilirsiniz.</span></label>
  <div id="pending"></div>
  <div id="yukle-ozet"></div>`;
  const input = $('#docx'), drop = $('#drop');
  input.onchange = () => { addFiles([...input.files]); input.value = ''; };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); };
  drawPending();
};
async function addFiles(files) {
  for (const f of files) {
    await guard(async () => {
      const m = await DocxParser.parseDocx(f);
      const imgs = {};
      for (const im of m.images) {
        try { imgs[im.key] = await toJpeg(new Blob([im.bytes])); } catch (e) { m.warnings.push('Belgedeki bir görsel okunamadı ve alınmadı.'); }
      }
      const blocks = m.blocks.filter(b => b.type !== 'image' || imgs[b.key]).map(b => b.type === 'image' ? { ...b, _bytes: imgs[b.key] } : b);
      const match = m.author ? State.authors.find(a => !a.arsiv && normName(a.ad) === normName(m.author)) : null;
      State.pending.push({ pid: uid(), file: f, baslik: m.title, guven: m.titleConfidence, imza: m.author, yazarId: match ? match.id : '', kategori: (match && match.kategoriler && match.kategoriler[0]) || '', sayi: State.aktifSayi, _blocks: blocks, uyarilar: m.warnings, kelime: m.words });
    }, f.name + ' okunuyor…');
  }
  drawPending();
}
function authorOptions(sel) {
  return '<option value="">— Yazar seçin —</option>' + State.authors.filter(a => !a.arsiv || a.id === sel).map(a => `<option value="${esc(a.id)}"${a.id === sel ? ' selected' : ''}>${esc(a.ad)}</option>`).join('');
}
const catOptions = sel => '<option value="">— Kategori seçin —</option>' + State.ayar.kategoriler.map(k => `<option${k === sel ? ' selected' : ''}>${esc(k)}</option>`).join('');
/* Yükleme sayfasının altındaki özet: etkin sayıdaki yazıların onay durumu ve yazarları. */
function drawOzet() {
  const host = $('#yukle-ozet'); if (!host) return;
  const no = State.aktifSayi, arts = articlesOf(no);
  const onayli = arts.filter(a => ['Onaylandı', 'Yayına Hazır', 'Yayınlandı'].includes(a.durum));
  const bekleyen = arts.filter(a => !['Onaylandı', 'Yayına Hazır', 'Yayınlandı'].includes(a.durum));
  const satir = a => `<li><b>${esc(a.baslik)}</b> — ${esc((authorById(a.yazarId) || {}).ad || a.yazarAd || 'Yazar seçilmedi')} <small class="meta">(${esc(a.durum)})</small></li>`;
  host.innerHTML = `<section class="card" id="ozet-kart"><h2>${esc(no)}. sayıdaki yazılar</h2>
    <p><b id="ozet-onayli">${onayli.length}</b> onaylanmış yazı · <b id="ozet-bekleyen">${bekleyen.length}</b> onay bekleyen yazı${State.pending.length ? ` · <b>${State.pending.length}</b> yüklendi, henüz kaydedilmedi` : ''}</p>
    ${onayli.length ? `<h3>Onaylanmış yazılar</h3><ol>${onayli.map(satir).join('')}</ol>` : ''}
    ${bekleyen.length ? `<h3>Onay bekleyen yazılar</h3><ol>${bekleyen.map(satir).join('')}</ol>` : ''}
    ${arts.length ? '<div class="row"><a class="btn" href="#yazilar">Yazıları Yönet</a></div>' : '<p class="meta">Bu sayıya henüz yazı kaydedilmedi.</p>'}</section>`;
}
function drawPending() {
  const host = $('#pending'); if (!host) return;
  drawOzet();
  host.innerHTML = State.pending.map(p => `
  <section class="card" data-pid="${p.pid}">
    <h2>${esc(p.file.name)}</h2>
    ${p.guven === 'düşük' ? '<p class="note">Başlık belgeden kesin olarak anlaşılamadı. Lütfen aşağıdaki başlığı kontrol edin.</p>' : ''}
    ${p.uyarilar.map(u => `<p class="note">Uyarı: ${esc(u)}</p>`).join('')}
    <div class="form">
      <label>Yazı başlığı<input data-f="baslik" value="${esc(p.baslik)}"></label>
      <label>Yazar seç<select data-f="yazarId">${authorOptions(p.yazarId)}</select>
        <small>${p.imza ? (p.yazarId ? 'Belgedeki imza: ' + esc(p.imza) + ' — kayıtlı yazarla eşleşti.' : 'Belgedeki imza: ' + esc(p.imza) + ' — kayıtlı yazar bulunamadı.') : 'Belgede imza bulunamadı.'}</small></label>
      ${!p.yazarId && p.imza ? `<button class="btn ghost" data-act="yeni-yazar">Yeni yazar ekle: ${esc(p.imza)}</button>` : ''}
      <label>Kategori seç<select data-f="kategori">${catOptions(p.kategori)}</select></label>
      <label>Dergi sayısı seç<input data-f="sayi" type="number" min="1" value="${esc(p.sayi)}"></label>
    </div>
    <p class="meta">${p.kelime} kelime · ${p._blocks.filter(b => b.type === 'image').length} görsel</p>
    <div class="row">
      <button class="btn" data-act="onizle">Ön izle</button>
      <button class="btn" data-act="taslak">Taslak olarak kaydet</button>
      <button class="btn primary" data-act="onayla">Onayla</button>
      <button class="btn ghost" data-act="vazgec">Vazgeç</button>
    </div>
  </section>`).join('');
  $$('#pending .card').forEach(card => {
    const p = State.pending.find(x => x.pid === card.dataset.pid);
    $$('[data-f]', card).forEach(el => el.onchange = () => { p[el.dataset.f] = el.value; if (el.dataset.f === 'yazarId') drawPending(); });
    $$('[data-act]', card).forEach(btn => btn.onclick = () => pendingAct(p, btn.dataset.act));
  });
}
async function pendingAct(p, act) {
  if (act === 'vazgec') { State.pending = State.pending.filter(x => x !== p); return drawPending(); }
  if (act === 'yeni-yazar') {
    const dup = State.authors.find(a => normName(a.ad) === normName(p.imza));
    if (dup) { p.yazarId = dup.id; return drawPending(); }
    const a = { id: uid(), ad: p.imza, unvan: '', ozgecmis: '', kategoriler: p.kategori ? [p.kategori] : [], iletisim: '', web: '', foto: null, arsiv: false, t: Date.now() };
    const ok = await guard(async () => { await Store.set('yazarlar', a.id, a); return true; }, 'Yazar kaydediliyor…');
    if (ok) { State.authors.push(a); State.authors.sort((x, y) => x.ad.localeCompare(y.ad, 'tr')); p.yazarId = a.id; toast('Yazar eklendi. Fotoğrafı "Yazarları Yönet" bölümünden ekleyebilirsiniz.'); drawPending(); }
    return;
  }
  if (!p.baslik.trim()) return toast('Lütfen yazı başlığını yazın.', 'err');
  const tmp = { baslik: p.baslik.trim(), yazarId: p.yazarId, yazarAd: p.yazarId ? '' : (p.imza || ''), sayi: Number(p.sayi) || State.aktifSayi, _blocks: p._blocks };
  if (act === 'onizle') {
    const r = await guard(() => buildArticlePreview(tmp), 'Mizanpaj hazırlanıyor…');
    if (r) Viewer.open(r.svg, r.pdf, safeName(tmp.baslik) + '.pdf', tmp.baslik);
    return;
  }
  if (!p.yazarId) return toast('Lütfen yazarı seçin veya yeni yazar ekleyin.', 'err');
  if (!p.kategori) return toast('Lütfen kategoriyi seçin.', 'err');
  const saved = await guard(async () => {
    const r = await buildArticlePreview(tmp);                     // kaydetmeden önce mizanpajın oluştuğunu doğrula
    const pages = (r.svg.match(/class="typst-page"/g) || []).length;
    const blocks = [];
    for (const b of p._blocks) {
      if (b.type === 'image') blocks.push({ type: 'image', blob: await Store.putBlob(b._bytes, 'image/jpeg'), caption: b.caption || '' });
      else blocks.push(b);
    }
    const icerik = await Store.putJSON(blocks);
    let word = null, wordNot = '';
    if (p.file.size <= 8 * 1024 * 1024) word = await Store.putBlob(new Uint8Array(await p.file.arrayBuffer()), 'application/octet-stream');
    else wordNot = 'Özgün Word dosyası 8 MB sınırını aştığı için panelde saklanmadı; lütfen kendi bilgisayarınızda saklayın.';
    const a = { id: uid(), baslik: tmp.baslik, yazarId: p.yazarId, kategori: p.kategori, sayi: tmp.sayi, durum: act === 'onayla' ? 'Onaylandı' : 'Taslak', sira: Date.now(), icerik, word, wordAd: p.file.name, sayfa: pages, gorselSayisi: blocks.filter(b => b.type === 'image').length, kelime: p.kelime, uyarilar: p.uyarilar.concat(wordNot ? [wordNot] : []), surumler: [], t: Date.now(), g: Date.now() };
    await Store.set('yazilar', a.id, a);
    return a;
  }, 'Yazı kaydediliyor…');
  if (saved) {
    State.articles.push(saved); State.pending = State.pending.filter(x => x !== p);
    toast(act === 'onayla' ? 'Yazı onaylandı ve ' + saved.sayi + '. sayıya eklendi.' : 'Yazı taslak olarak kaydedildi.');
    drawPending();
  }
}

/* --- Yazarlar --- */
Views.yazarlar = main => {
  const q = (State.q_yazar || '').toLocaleLowerCase('tr');
  const list = State.authors.filter(a => !q || a.ad.toLocaleLowerCase('tr').includes(q));
  main.innerHTML = `<h1>Yazarları Yönet</h1>
  <div class="row"><a class="btn primary" href="#yazar-ekle">Yeni Yazar Ekle</a>
    <input id="q" class="search" placeholder="Yazar ara…" value="${esc(State.q_yazar || '')}" aria-label="Yazar ara"></div>
  <p class="meta">${State.authors.filter(a => !a.arsiv).length} etkin, ${State.authors.filter(a => a.arsiv).length} arşivlenmiş yazar</p>
  <div class="people">${list.map(a => `
    <div class="person${a.arsiv ? ' off' : ''}" data-id="${esc(a.id)}">
      <div class="ph" data-foto="${esc(a.foto || '')}">${a.foto ? '' : '<span>Fotoğraf yok</span>'}</div>
      <div><b>${esc(a.ad)}</b><small>${esc(a.unvan || '')}</small>
        <small>${State.articles.filter(x => x.yazarId === a.id).length} yazı${a.arsiv ? ' · Arşivde' : ''}</small></div>
      <div class="row"><button class="btn small" data-act="duzenle">Düzenle</button>
        <button class="btn small ghost" data-act="arsiv">${a.arsiv ? 'Geri al' : 'Arşivle'}</button></div>
    </div>`).join('') || '<p>Kayıt bulunamadı.</p>'}</div>`;
  $('#q').oninput = e => { State.q_yazar = e.target.value; clearTimeout(Views._t); Views._t = setTimeout(() => { render(); const i = $('#q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 350); };
  $$('.ph[data-foto]').forEach(async el => { if (el.dataset.foto) { const u = await blobUrl(el.dataset.foto); if (u) el.style.backgroundImage = `url("${u}")`; } });
  $$('.person').forEach(row => {
    const a = authorById(row.dataset.id);
    $('[data-act=duzenle]', row).onclick = () => { State.editAuthor = a.id; nav('#yazar-ekle'); };
    $('[data-act=arsiv]', row).onclick = async () => {
      const ok = await guard(async () => { a.arsiv = !a.arsiv; await Store.set('yazarlar', a.id, a); return true; });
      if (ok) { toast(a.arsiv ? 'Yazar arşivlendi. Eski yazıları silinmedi.' : 'Yazar yeniden etkin.'); render(); }
    };
  });
};
Views['yazar-ekle'] = main => {
  const ex = State.editAuthor ? authorById(State.editAuthor) : null; State.editAuthor = null;
  const a = ex ? { ...ex } : { id: uid(), ad: '', unvan: '', ozgecmis: '', kategoriler: [], iletisim: '', web: '', foto: null, arsiv: false, t: Date.now() };
  let crop = null;   // {bmp, zoom, ox, oy}
  main.innerHTML = `<h1>${ex ? 'Yazarı Düzenle' : 'Yeni Yazar Ekle'}</h1>
  <section class="card"><div class="form">
    <label>Adı ve soyadı (zorunlu)<input id="a-ad" value="${esc(a.ad)}" autocomplete="off"></label>
    <label>Akademik unvanı veya mesleği<input id="a-unvan" value="${esc(a.unvan)}" placeholder="Örn. Prof. Dr."></label>
    <div class="field"><span>Yazar fotoğrafı</span>
      <div class="cropwrap"><canvas id="crop" width="221" height="266" aria-label="Fotoğraf kırpma alanı"></canvas>
        <div><input type="file" id="a-foto" accept="image/*">
          <label class="mini">Yakınlaştır<input type="range" id="a-zoom" min="1" max="3" step="0.01" value="1" disabled></label>
          <small>Fotoğrafı sürükleyerek yüzü ortalayın. Aynı fotoğraf sonraki yazılarda otomatik kullanılır.</small></div></div></div>
    <label>Kısa özgeçmiş<textarea id="a-oz" rows="4">${esc(a.ozgecmis)}</textarea></label>
    <div class="field"><span>Kategori veya kategoriler</span><div class="checks">${State.ayar.kategoriler.map(k => `<label><input type="checkbox" value="${esc(k)}"${(a.kategoriler || []).includes(k) ? ' checked' : ''}> ${esc(k)}</label>`).join('')}</div></div>
    <label>İletişim bilgileri (yalnızca dahili kullanım, yayımlanmaz)<input id="a-il" value="${esc(a.iletisim)}"></label>
    <label>Web sitesi veya sosyal medya<input id="a-web" value="${esc(a.web)}" placeholder="https://"></label>
  </div>
  <div class="row"><button class="btn primary" id="a-kaydet">Kaydet</button><a class="btn ghost" href="#yazarlar">Vazgeç</a></div></section>`;
  const cv = $('#crop'), g = cv.getContext('2d');
  const draw = () => {
    g.fillStyle = '#e9e2d0'; g.fillRect(0, 0, 221, 266);
    if (!crop) { g.fillStyle = '#6b5f4f'; g.font = '14px sans-serif'; g.textAlign = 'center'; g.fillText('Fotoğraf yok', 110, 136); return; }
    const k = Math.max(221 / crop.bmp.width, 266 / crop.bmp.height) * crop.zoom, w = crop.bmp.width * k, h = crop.bmp.height * k;
    crop.ox = Math.min(0, Math.max(221 - w, crop.ox)); crop.oy = Math.min(0, Math.max(266 - h, crop.oy));
    g.drawImage(crop.bmp, crop.ox, crop.oy, w, h); crop.k = k;
  };
  const setImg = async blob => { const bmp = await createImageBitmap(blob); const k = Math.max(221 / bmp.width, 266 / bmp.height); crop = { bmp, zoom: 1, ox: (221 - bmp.width * k) / 2, oy: (266 - bmp.height * k) / 2, changed: true }; $('#a-zoom').disabled = false; $('#a-zoom').value = 1; draw(); };
  draw();
  if (a.foto) Store.getBlob(a.foto).then(async b => { if (b && !crop) { await setImg(new Blob([b.bytes], { type: 'image/jpeg' })); crop.changed = false; } });
  $('#a-foto').onchange = e => { const f = e.target.files[0]; if (f) setImg(f).catch(() => toast('Bu görsel açılamadı. JPG veya PNG deneyin.', 'err')); };
  $('#a-zoom').oninput = e => { if (!crop) return; const old = crop.k; crop.zoom = +e.target.value; const nk = Math.max(221 / crop.bmp.width, 266 / crop.bmp.height) * crop.zoom; crop.ox = 110.5 - (110.5 - crop.ox) * nk / old; crop.oy = 133 - (133 - crop.oy) * nk / old; crop.changed = true; draw(); };
  let dragging = null;
  cv.onpointerdown = e => { if (!crop) return; dragging = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = e => { if (!dragging) return; crop.ox += e.clientX - dragging.x; crop.oy += e.clientY - dragging.y; dragging = { x: e.clientX, y: e.clientY }; crop.changed = true; draw(); };
  cv.onpointerup = () => dragging = null;
  $('#a-kaydet').onclick = async () => {
    a.ad = $('#a-ad').value.trim().replace(/\s+/g, ' '); a.unvan = $('#a-unvan').value.trim(); a.ozgecmis = $('#a-oz').value.trim();
    a.kategoriler = $$('.checks input:checked').map(i => i.value); a.iletisim = $('#a-il').value.trim(); a.web = $('#a-web').value.trim();
    if (!a.ad) return toast('Lütfen yazarın adını ve soyadını yazın.', 'err');
    const dup = State.authors.find(x => x.id !== a.id && normName(x.ad) === normName(a.ad));
    if (dup && !(await confirmBox(`"${dup.ad}" adıyla kayıtlı bir yazar zaten var. Yine de ayrı bir kayıt oluşturulsun mu?`, 'Evet, ayrı kayıt oluştur'))) return;
    const ok = await guard(async () => {
      if (crop && crop.changed) {
        const c = document.createElement('canvas'); c.width = 663; c.height = 798; const cg = c.getContext('2d');
        cg.drawImage(crop.bmp, -crop.ox / crop.k, -crop.oy / crop.k, 221 / crop.k, 266 / crop.k, 0, 0, 663, 798);
        const bytes = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88))).arrayBuffer());
        const eski = a.foto; a.foto = await Store.putBlob(bytes, 'image/jpeg');
        await Store.set('yazarlar', a.id, a);
        if (eski) await Store.delBlob(eski).catch(() => { });
      } else await Store.set('yazarlar', a.id, a);
      return true;
    }, 'Yazar kaydediliyor…');
    if (ok) {
      const i = State.authors.findIndex(x => x.id === a.id); if (i >= 0) State.authors[i] = a; else State.authors.push(a);
      State.authors.sort((x, y) => x.ad.localeCompare(y.ad, 'tr')); toast('Yazar kaydedildi.'); nav('#yazarlar');
    }
  };
};

/* --- Yazıları yönet --- */
Views.yazilar = main => {
  const q = (State.q_yazi || '').toLocaleLowerCase('tr'), fs = State.f_sayi ?? String(State.aktifSayi);
  const sayilar = [...new Set(State.articles.map(a => String(a.sayi)).concat(String(State.aktifSayi)))].sort((a, b) => b - a);
  let list = State.articles.filter(a => (fs === 'hepsi' || String(a.sayi) === fs));
  list = list.filter(a => !q || (a.baslik + ' ' + ((authorById(a.yazarId) || {}).ad || '') + ' ' + a.kategori).toLocaleLowerCase('tr').includes(q));
  list.sort((a, b) => (b.sayi - a.sayi) || ((a.sira ?? 0) - (b.sira ?? 0)));
  main.innerHTML = `<h1>Yazıları Yönet</h1>
  <div class="row"><a class="btn primary" href="#yazi-yukle">Yeni Yazı Yükle</a>
    <label class="inline">Sayı <select id="f-sayi"><option value="hepsi"${fs === 'hepsi' ? ' selected' : ''}>Tüm sayılar</option>${sayilar.map(s => `<option${s === fs ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
    <input id="q" class="search" placeholder="Başlık, yazar veya kategori ara…" value="${esc(State.q_yazi || '')}" aria-label="Yazı ara"></div>
  <div class="tablewrap"><table><thead><tr><th>Sıra</th><th>Başlık</th><th>Yazar</th><th>Kategori</th><th>Sayı</th><th>Yüklenme</th><th>Sayfa</th><th>Görsel</th><th>Durum</th><th>İşlemler</th></tr></thead>
  <tbody>${list.map((a, i) => `<tr data-id="${esc(a.id)}">
    <td class="nowrap"><button class="btn small" data-act="yukari" aria-label="Yukarı taşı"${fs === 'hepsi' ? ' disabled' : ''}>▲</button> <button class="btn small" data-act="asagi" aria-label="Aşağı taşı"${fs === 'hepsi' ? ' disabled' : ''}>▼</button></td>
    <td><b>${esc(a.baslik)}</b>${(a.uyarilar || []).length ? `<small class="note">${a.uyarilar.length} uyarı</small>` : ''}</td>
    <td>${esc((authorById(a.yazarId) || {}).ad || a.yazarAd || '—')}</td><td>${esc(a.kategori || '—')}</td><td>${esc(a.sayi)}</td>
    <td class="nowrap">${new Date(a.t).toLocaleDateString('tr-TR')}</td><td>${esc(a.sayfa ?? '—')}</td><td>${esc(a.gorselSayisi ?? '')}</td>
    <td><select data-act="durum" aria-label="Durum">${DURUMLAR.map(d => `<option${d === a.durum ? ' selected' : ''}>${d}</option>`).join('')}</select></td>
    <td class="nowrap"><button class="btn small" data-act="onizle">Ön izle</button> <button class="btn small" data-act="duzenle">Düzenle</button></td></tr>`).join('') || '<tr><td colspan="10">Bu görünümde yazı yok.</td></tr>'}</tbody></table></div>`;
  $('#f-sayi').onchange = e => { State.f_sayi = e.target.value; render(); };
  $('#q').oninput = e => { State.q_yazi = e.target.value; clearTimeout(Views._t); Views._t = setTimeout(() => { render(); const i = $('#q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 350); };
  $$('tbody tr[data-id]').forEach(tr => {
    const a = State.articles.find(x => x.id === tr.dataset.id);
    $('[data-act=onizle]', tr).onclick = async () => { const r = await guard(() => buildArticlePreview(a), 'Mizanpaj hazırlanıyor…'); if (r) Viewer.open(r.svg, r.pdf, safeName(a.baslik) + '.pdf', a.baslik); };
    $('[data-act=duzenle]', tr).onclick = () => { State.editArticle = a.id; nav('#yazi-duzenle'); };
    $('[data-act=durum]', tr).onchange = async e => {
      const yeni = e.target.value, eski = a.durum;
      if (eski === 'Yayınlandı' && !(await confirmBox('Bu yazı yayımlanmış görünüyor. Durumu yine de değiştirilsin mi?'))) { e.target.value = eski; return; }
      const ok = await guard(async () => { a.durum = yeni; a.g = Date.now(); await Store.set('yazilar', a.id, a); return true; });
      if (ok) toast('Durum güncellendi: ' + yeni); else { a.durum = eski; e.target.value = eski; }
    };
    const move = async d => {
      const sib = articlesOf(a.sayi), i = sib.findIndex(x => x.id === a.id), j = i + d;
      if (j < 0 || j >= sib.length) return;
      [sib[i], sib[j]] = [sib[j], sib[i]];
      const ok = await guard(async () => { for (let k = 0; k < sib.length; k++) if (sib[k].sira !== k + 1) { sib[k].sira = k + 1; await Store.set('yazilar', sib[k].id, sib[k]); } return true; }, 'Sıra kaydediliyor…');
      if (ok) render();
    };
    $('[data-act=yukari]', tr).onclick = () => move(-1); $('[data-act=asagi]', tr).onclick = () => move(1);
  });
};

/* --- Yazı düzenle --- */
/* Yazının içeriğinden arama konuları çıkarır: başlık ve metinde en çok geçen özel adlar. Yapay zekâ kullanılmaz. */
function gorselKonulari(a, blocks) {
  const temiz = t => String(t || '').replace(/['’‘]\p{L}+/gu, ' ').replace(/[“”"'’‘():;!?…\-–—.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const metin = blocks.filter(b => b.type === 'par' || b.type === 'heading').map(b => (b.runs || []).map(r => r.t || '').join('')).join('\n');
  const say = new Map();
  const re = /(?<![.!?…:\n“"]\s{0,3})(?<=\s)(\p{Lu}[\p{Ll}’']{2,}(?:\s+\p{Lu}[\p{Ll}’']{2,}){0,2})/gu;
  for (const m of metin.matchAll(re)) { const k = temiz(m[1]); if (k.length >= 4) say.set(k, (say.get(k) || 0) + 1); }
  const adlar = [...say.entries()].filter(e => e[1] >= 2).sort((x, y) => y[1] - x[1] || y[0].length - x[0].length).slice(0, 6).map(e => e[0]);
  const out = []; for (const k of [temiz(a.baslik), ...adlar]) if (k && !out.some(o => o.toLocaleLowerCase('tr') === k.toLocaleLowerCase('tr'))) out.push(k);
  return out;
}
async function gorselAdaylari(konular, enAz = 8) {
  const out = [];
  for (const k of konular) {
    let r = []; try { r = await Commons.search(k); } catch (e) { console.warn('görsel arama', e); }
    for (const x of r) if (x.w >= x.h * 0.9 && !out.some(o => o.id === x.id)) out.push({ ...x, konu: k });
    if (out.length >= enAz) break;
  }
  return out;
}
async function adayIndir(x) {
  let r = await fetch(x.buyuk).catch(() => null); if ((!r || !r.ok) && x.orijinal !== x.buyuk) r = await fetch(x.orijinal).catch(() => null);
  if (!r || !r.ok) throw new Error('Görsel indirilemedi.');
  return { blob: await Store.putBlob(await toJpeg(await r.blob(), 1800, 0.86), 'image/jpeg'), caption: `${x.baslik.slice(0, 70)} — Fotoğraf: ${x.yazar.slice(0, 50)} / Wikimedia Commons (${x.lisans})`, kaynak: x.sayfa, aday: x.id };
}
Views['yazi-duzenle'] = async main => {
  const a = State.articles.find(x => x.id === State.editArticle);
  if (!a) { nav('#yazilar'); return; }
  main.innerHTML = '<p>Yükleniyor…</p>';
  const blocks = await guard(() => Store.getJSON(a.icerik), 'Yazı açılıyor…');
  if (!blocks) { main.innerHTML = '<div class="card warn"><p>Yazının içeriği okunamadı.</p><a class="btn" href="#yazilar">Geri dön</a></div>'; return; }
  let dirty = false, havuz = null, konular = [];
  const arama = { q: '', sonuc: [], isaretli: [], durum: '' };
  const dolgu = () => blocks.find(b => b.type === 'imagefill');
  const havuzuHazirla = async () => { if (!havuz) { konular = gorselKonulari(a, blocks); havuz = await gorselAdaylari(konular); } return havuz; };
  const siradaki = () => { const kullanilan = new Set([...(dolgu() ? dolgu().items : []), ...blocks.filter(b => b.type === 'image')].map(i => i.aday).filter(Boolean)); return (havuz || []).find(x => !kullanilan.has(x.id) && !x.denendi); };
  const paras = () => blocks.map((b, i) => ({ b, i })).filter(x => x.b.type === 'par' || x.b.type === 'heading');
  const draw = () => {
    main.innerHTML = `<h1>Yazıyı Düzenle</h1>
    <section class="card"><div class="form">
      <label>Başlığı düzenle<input id="e-baslik" value="${esc(a.baslik)}"></label>
      <label>Yazar<select id="e-yazar">${authorOptions(a.yazarId)}</select></label>
      <label>Kategori<select id="e-kat">${catOptions(a.kategori)}</select></label>
      <label>Dergi sayısı<input id="e-sayi" type="number" min="1" value="${esc(a.sayi)}"></label>
    </div>
    <p class="meta">Yazının metni burada değiştirilemez; metin, editörün onayladığı Word dosyasından gelir. Metni değiştirmek için düzeltilmiş Word dosyasını yükleyin.</p>
    ${(a.uyarilar || []).map(u => `<p class="note">Uyarı: ${esc(u)}</p>`).join('')}
    <h2>Görseller</h2>
    <div id="imgs">${blocks.map((b, i) => b.type !== 'image' ? '' : `<div class="imgrow" data-i="${i}"><div class="thumb" data-blob="${esc(b.blob)}"></div>
      <div class="grow"><label>Görsel alt yazısı<input data-f="caption" value="${esc(b.caption || '')}"></label>
        <small>Konum: ${i === 0 ? 'yazının başında' : paras().filter(p => p.i < i).length + '. paragraftan sonra'}${b.oto ? ' (metnin içinde, sütunun üstünde ya da altında)' : ''}</small>${b.kaynak ? `<small><a href="${esc(b.kaynak)}" target="_blank" rel="noopener">Kaynak sayfası (Wikimedia Commons)</a></small>` : ''}</div>
      <div class="col"><button class="btn small" data-act="degis">Görseli değiştir</button><button class="btn small" data-act="up">Yukarı al</button><button class="btn small" data-act="down">Aşağı al</button><button class="btn small ghost" data-act="rm">Görseli kaldır</button></div></div>`).join('') || (dolgu() ? '' : '<p class="meta">Bu yazıda görsel yok.</p>')}</div>
    ${dolgu() ? `<h3>Yazı sonundaki boşluk için görseller</h3><p class="meta">Bu görseller yalnızca yazının bittiği sayfada boşluk kalırsa, o boşluğu dolduracak boyutta yerleştirilir; boşluğa göre biri ya da ikisi kullanılır. Yazı sayfayı tam dolduruyorsa boşluk olmadığı için görsel yerleştirilmez. Fotoğrafın konuyu gerçekten gösterdiğini kaynağından kontrol edin.</p>
    <div id="dolgu">${dolgu().items.map((it, k) => `<div class="imgrow" data-k="${k}"><div class="thumb" data-blob="${esc(it.blob)}"></div>
      <div class="grow"><label>Görsel alt yazısı<input data-f="dcaption" value="${esc(it.caption || '')}"></label>${it.kaynak ? `<small><a href="${esc(it.kaynak)}" target="_blank" rel="noopener">Kaynak sayfası (Wikimedia Commons)</a></small>` : ''}</div>
      <div class="col"><button class="btn small" data-act="degistir">Görseli değiştir</button><button class="btn small ghost" data-act="drm">Görseli kaldır</button></div></div>`).join('')}</div>` : ''}
    <div class="row"><button class="btn primary" id="e-oto">Görsel ekle</button><label class="btn">Kendi görselimi yükle<input type="file" id="e-img" accept="image/*" hidden></label></div>
    <div class="form"><label>Kelimeyle görsel ara<input id="e-ara-q" placeholder="Örnek: Selime Katedrali Aksaray" value="${esc(arama.q)}"></label>
      <small>"Görsel ekle" yazıya uygun fotoğraf bulamazsa ya da çıkanlar ilgisizse konuyu buraya kendiniz yazın. Türkçe yazmanız yeterli; İngilizce karşılığıyla da aranır.</small></div>
    <div class="row"><button class="btn" id="e-ara">Bu kelimeyle ara</button></div>
    <p class="meta" id="e-ara-durum" role="status"></p>
    <div id="e-ara-sonuc" class="covers"></div>
    <div class="row"><label class="btn">Word dosyasını değiştir<input type="file" id="e-word" accept=".docx" hidden></label></div>
    ${(a.surumler || []).length ? `<h2>Önceki sürümler</h2><ul class="plain">${a.surumler.map((s, i) => `<li>${new Date(s.t).toLocaleString('tr-TR')} — ${esc(s.baslik)} <button class="btn small" data-surum="${i}">Bu sürüme dön</button></li>`).join('')}</ul>` : ''}
    <div class="row"><button class="btn primary" id="e-kaydet">Kaydet</button><button class="btn" id="e-onizle">Mizanpajı yeniden oluştur ve ön izle</button>
      <a class="btn ghost" href="#yazilar">Geri dön</a><button class="btn danger" id="e-sil">Yazıyı sil</button></div></section>`;
    $$('.thumb[data-blob]').forEach(async el => { const u = await blobUrl(el.dataset.blob); if (u) el.style.backgroundImage = `url("${u}")`; });
    $$('#imgs .imgrow').forEach(row => {
      const i = +row.dataset.i;
      $('[data-f=caption]', row).onchange = e => { blocks[i].caption = e.target.value.trim(); dirty = true; };
      $('[data-act=rm]', row).onclick = () => { blocks.splice(i, 1); dirty = true; draw(); };
      $('[data-act=degis]', row).onclick = async () => {
        const yeni = await guard(async () => { await havuzuHazirla(); for (;;) { const x = siradaki(); if (!x) return null; x.denendi = true; try { return await adayIndir(x); } catch (err) { } } }, 'Başka bir görsel aranıyor…');
        if (yeni === undefined) return;
        if (!yeni) return toast('Bu yazı için başka uygun görsel bulunamadı. Kendi görselinizi yükleyebilirsiniz.', 'err');
        blocks[i] = { type: 'image', oto: true, ...yeni }; dirty = true; draw(); toast('Görsel değiştirildi. Kaydetmeyi unutmayın.');
      };
      $('[data-act=up]', row).onclick = () => { if (i > 0) { [blocks[i - 1], blocks[i]] = [blocks[i], blocks[i - 1]]; dirty = true; draw(); } };
      $('[data-act=down]', row).onclick = () => { if (i < blocks.length - 1) { [blocks[i + 1], blocks[i]] = [blocks[i], blocks[i + 1]]; dirty = true; draw(); } };
    });
    $$('#dolgu .imgrow').forEach(row => {
      const k = +row.dataset.k, d = dolgu();
      $('[data-f=dcaption]', row).onchange = e => { d.items[k].caption = e.target.value.trim(); dirty = true; };
      $('[data-act=drm]', row).onclick = () => { d.items.splice(k, 1); if (!d.items.length) blocks.splice(blocks.indexOf(d), 1); dirty = true; draw(); };
      $('[data-act=degistir]', row).onclick = async () => {
        const yeni = await guard(async () => { await havuzuHazirla(); for (;;) { const x = siradaki(); if (!x) return null; x.denendi = true; try { return await adayIndir(x); } catch (err) { } } }, 'Başka bir görsel aranıyor…');
        if (yeni === undefined) return;
        if (!yeni) return toast('Bu yazı için başka uygun görsel bulunamadı. Kendi görselinizi yükleyebilirsiniz.', 'err');
        d.items[k] = yeni; dirty = true; draw(); toast('Görsel değiştirildi. Kaydetmeyi unutmayın.');
      };
    });
    /* Görselleri yerleştirir: önce metnin içine (yeni sayfa açtırmadan), kalanları yazı sonundaki boşluk için. */
    const yerlestir = async (al, elle) => {
      const ps = paras().filter(x => x.b.type === 'par');
      const kelime = ps.reduce((n, x) => n + (x.b.runs || []).map(r => r.t || '').join('').split(/\s+/).length, 0);
      const mevcut = blocks.filter(b => b.type === 'image' && b.oto).length;
      const ust = elle ? Math.min(3, Math.max(0, ps.length - 1)) : Math.min(3, Math.floor(kelime / 350), Math.max(0, ps.length - 1));
      const hedef = Math.max(0, ust - mevcut);
      const sayfaSay = async () => { const r = await buildArticlePreview({ baslik: a.baslik, yazarId: a.yazarId, yazarAd: a.yazarAd, sayi: a.sayi, _blocks: blocks }); return (r.svg.match(/class="typst-page"/g) || []).length; };
      const taban = hedef > 0 ? await sayfaSay() : 0;
      const yeni = []; let sigmadi = false, bekleyen = null;
      for (let j = 0; j < hedef; j++) {
        const it = await al(); if (!it) break;
        const hedefPar = ps[Math.min(ps.length - 1, Math.round((j + 1) * ps.length / (hedef + 1)) - 1)].b;
        const blok = { type: 'image', oto: true, ...it };
        blocks.splice(blocks.indexOf(hedefPar) + 1, 0, blok);
        if (await sayfaSay() > taban) { blocks.splice(blocks.indexOf(blok), 1); sigmadi = true; bekleyen = it; break; }
        yeni.push(it);
      }
      const d = dolgu() || { type: 'imagefill', items: [] }; let son = 0;
      while (d.items.length < 2) { const it = bekleyen || await al(); bekleyen = null; if (!it) break; d.items.push(it); son++; }
      if (bekleyen) await Store.delBlob(bekleyen.blob).catch(() => { });
      if (son && !blocks.includes(d)) blocks.push(d);
      return { ic: yeni.length, son, sigmadi };
    };
    const sonucBildir = res => {
      dirty = true; draw(); toast(`${res.ic} görsel metnin içine, ${res.son} görsel yazı sonundaki boşluk için eklendi.${res.sigmadi ? ' Daha fazlası yazıya yeni sayfa ekleteceği için metnin içine konmadı.' : ''} "Mizanpajı yeniden oluştur ve ön izle" ile sayfayı görün, sonra kaydedin.`);
    };
    $('#e-oto').onclick = async () => {
      const res = await guard(async () => {
        await havuzuHazirla();
        return yerlestir(async () => { for (;;) { const x = siradaki(); if (!x) return null; x.denendi = true; try { return await adayIndir(x); } catch (err) { } } }, false);
      }, 'Yazıya uygun görseller aranıyor…');
      if (!res) return;
      if (!res.ic && !res.son) return toast((dolgu() && dolgu().items.length >= 2) ? 'Bu yazıya eklenebilecek görsellerin hepsi eklenmiş. Değiştirmek için "Görseli değiştir" düğmesini ya da aşağıdaki kelimeyle aramayı kullanın.' : 'Bu yazının konusuna uygun serbest lisanslı fotoğraf bulunamadı (aranan: ' + konular.slice(0, 3).join(', ') + '). Aşağıdan kendi kelimenizle arayın ya da kendi görselinizi yükleyin.', 'err');
      sonucBildir(res);
    };
    /* Kelimeyle arama: editör konuyu kendi yazar, sonuçlardan seçer. */
    const cizArama = () => {
      const host = $('#e-ara-sonuc'), durum = $('#e-ara-durum'); if (!host) return;
      durum.textContent = arama.durum || '';
      host.innerHTML = arama.sonuc.map(x => `<figure class="cover"><img src="${esc(x.kucuk)}" alt="${esc(x.baslik)}" loading="lazy" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:4px"><figcaption><label><input type="checkbox" data-foto="${esc(x.id)}"${arama.isaretli.includes(x.id) ? ' checked' : ''}> <b>${esc(x.baslik.slice(0, 60))}</b></label><small>${esc(x.aciklama)}</small><small>${esc(x.yazar.slice(0, 60))} · ${esc(x.lisans)} · <a href="${esc(x.sayfa)}" target="_blank" rel="noopener">kaynak</a></small></figcaption></figure>`).join('')
        + (arama.sonuc.length ? '<div class="row" style="grid-column:1/-1"><button class="btn primary" id="e-ara-ekle">İşaretli görselleri yazıya ekle</button></div>' : '');
      $$('[data-foto]', host).forEach(c => c.onchange = () => { if (c.checked) { if (arama.isaretli.length >= 5) { c.checked = false; return toast('En fazla 5 görsel işaretleyebilirsiniz.', 'err'); } arama.isaretli.push(c.dataset.foto); } else arama.isaretli = arama.isaretli.filter(i => i !== c.dataset.foto); });
      const ekle = $('#e-ara-ekle'); if (ekle) ekle.onclick = async () => {
        const sec = arama.sonuc.filter(x => arama.isaretli.includes(x.id)); if (!sec.length) return toast('Önce eklemek istediğiniz görselleri işaretleyin.', 'err');
        const kuyruk = [...sec];
        const res = await guard(() => yerlestir(async () => { for (;;) { const x = kuyruk.shift(); if (!x) return null; x.denendi = true; try { return await adayIndir(x); } catch (err) { } } }, true), 'Görseller yazıya yerleştiriliyor…');
        if (!res) return;
        const kalan = sec.length - res.ic - res.son;
        if (!res.ic && !res.son) return toast('Görseller yerleştirilemedi: yazı sonundaki boşluk için zaten iki görsel var ve metnin içine yeni sayfa açmadan sığmıyor. Önce bir görseli kaldırın.', 'err');
        arama.isaretli = []; sonucBildir(res); if (kalan > 0) toast(kalan + ' görsel yer olmadığı için eklenmedi.', 'err');
      };
    };
    $('#e-ara').onclick = async () => {
      const q = $('#e-ara-q').value.trim(); arama.q = q; if (!q) return toast('Aranacak kelimeyi yazın.', 'err');
      arama.durum = 'Aranıyor…'; arama.sonuc = []; cizArama();
      try { arama.sonuc = (await Commons.search(q)).filter(x => x.w >= x.h * 0.9); } catch (x) { console.error(x); arama.durum = 'Arama yapılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.'; return cizArama(); }
      arama.isaretli = [];
      arama.durum = arama.sonuc.length ? `${arama.sonuc.length} fotoğraf bulundu (aranan: ${Commons.son.join(' · ')}). Eklemek istediklerinizi işaretleyin (en fazla 5).` : `Uygun fotoğraf bulunamadı (aranan: ${Commons.son.join(' · ')}). Daha kısa bir konu (yalnızca yer ya da kişi adı) yazıp tekrar deneyin.`;
      /* "Görseli değiştir" de artık bu aramanın sonuçlarını kullanır. */
      if (arama.sonuc.length) { havuz = arama.sonuc.map(x => ({ ...x, konu: q })); konular = [q]; }
      cizArama();
    };
    $('#e-ara-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#e-ara').click(); } };
    $('#e-ara-q').oninput = e => { arama.q = e.target.value; };
    cizArama();
    $('#e-img').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      const id = await guard(async () => Store.putBlob(await toJpeg(f), 'image/jpeg'), 'Görsel yükleniyor…');
      if (id) { const yeni = { type: 'image', blob: id, caption: '' }, d = dolgu(); if (d) blocks.splice(blocks.indexOf(d), 0, yeni); else blocks.push(yeni); dirty = true; draw(); toast('Görsel yazının sonuna eklendi. "Yukarı al" ile yerini değiştirebilirsiniz.'); }
    };
    $('#e-word').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      if (!(await confirmBox('Yazının metni yeni Word dosyasındaki metinle değiştirilecek. Şimdiki sürüm "Önceki sürümler" altında saklanır. Devam edilsin mi?'))) return;
      const ok = await guard(async () => {
        const m = await DocxParser.parseDocx(f), nb = [];
        for (const b of m.blocks) {
          if (b.type === 'image') { const im = m.images.find(x => x.key === b.key); try { nb.push({ type: 'image', blob: await Store.putBlob(await toJpeg(new Blob([im.bytes])), 'image/jpeg'), caption: '' }); } catch (err) { m.warnings.push('Belgedeki bir görsel okunamadı ve alınmadı.'); } }
          else nb.push(b);
        }
        a.surumler = [{ t: Date.now(), baslik: a.baslik, icerik: a.icerik, word: a.word, wordAd: a.wordAd }, ...(a.surumler || [])].slice(0, 10);
        a.icerik = await Store.putJSON(nb); a.word = f.size <= 8 * 1024 * 1024 ? await Store.putBlob(new Uint8Array(await f.arrayBuffer()), 'application/octet-stream') : null;
        a.wordAd = f.name; a.kelime = m.words; a.uyarilar = m.warnings; a.g = Date.now();
        if (m.title) a.baslik = m.title;
        await Store.set('yazilar', a.id, a); blocks.length = 0; blocks.push(...nb); return true;
      }, 'Word dosyası işleniyor…');
      if (ok) { dirty = false; toast('Word dosyası değiştirildi.'); draw(); }
    };
    $$('[data-surum]').forEach(btn => btn.onclick = async () => {
      const s = a.surumler[+btn.dataset.surum];
      if (!(await confirmBox('Yazı bu eski sürüme döndürülecek. Şimdiki sürüm de saklanır. Devam edilsin mi?'))) return;
      const ok = await guard(async () => {
        const nb = await Store.getJSON(s.icerik); if (!nb) throw new Error('Eski sürüm okunamadı.');
        a.surumler = [{ t: Date.now(), baslik: a.baslik, icerik: a.icerik, word: a.word, wordAd: a.wordAd }, ...a.surumler.filter(x => x !== s)].slice(0, 10);
        a.icerik = s.icerik; a.word = s.word; a.wordAd = s.wordAd; a.baslik = s.baslik; a.g = Date.now();
        await Store.set('yazilar', a.id, a); blocks.length = 0; blocks.push(...nb); return true;
      });
      if (ok) { dirty = false; toast('Eski sürüme dönüldü.'); draw(); }
    });
    const collect = () => { a.baslik = $('#e-baslik').value.trim() || a.baslik; a.yazarId = $('#e-yazar').value; a.kategori = $('#e-kat').value; a.sayi = Number($('#e-sayi').value) || a.sayi; };
    const save = async () => guard(async () => {
      collect();
      if (dirty) { a.icerik = await Store.putJSON(blocks); dirty = false; }
      const r = await buildArticlePreview({ ...a, _blocks: undefined });
      a.sayfa = (r.svg.match(/class="typst-page"/g) || []).length; a.g = Date.now();
      await Store.set('yazilar', a.id, a); return r;
    }, 'Kaydediliyor ve mizanpaj yenileniyor…');
    $('#e-kaydet').onclick = async () => { if (await save()) toast('Yazı kaydedildi.'); };
    $('#e-onizle').onclick = async () => { const r = await save(); if (r) Viewer.open(r.svg, r.pdf, safeName(a.baslik) + '.pdf', a.baslik); };
    $('#e-sil').onclick = async () => {
      if (a.durum === 'Yayınlandı') return toast('Yayımlanmış yazılar silinemez.', 'err');
      if (!(await confirmBox(`"${a.baslik}" başlıklı yazı kalıcı olarak silinecek. Bu işlem geri alınamaz. Emin misiniz?`, 'Evet, sil'))) return;
      const ok = await guard(async () => { await Store.del('yazilar', a.id); return true; });
      if (ok) { State.articles = State.articles.filter(x => x !== a); toast('Yazı silindi.'); nav('#yazilar'); }
    };
  };
  draw();
};

/* --- Sayı kaydı yardımcıları --- */
async function saveIssue(is) {
  await Store.set('sayilar', is.id, is);
  const i = State.issues.findIndex(x => String(x.id) === is.id); if (i >= 0) State.issues[i] = { ...is }; else State.issues.push({ ...is });
  if (State.aktifSayi !== is.sayi) { State.aktifSayi = is.sayi; await Store.set('durum', 'genel', { aktifSayi: is.sayi }); }
}

/* --- Dergi kapağı oluştur --- */
/* Kapak fotoğrafı araması: yalnızca Wikimedia Commons (serbest lisanslı, kaynağı ve lisansı belli gerçek fotoğraflar). */
const Commons = {
  api: 'https://commons.wikimedia.org/w/api.php',
  strip(h) { const d = document.createElement('div'); d.innerHTML = String(h || ''); return (d.textContent || '').replace(/\s+/g, ' ').trim(); },
  /* Türkçe yazılan konu İngilizce karşılığıyla da aranır: önce küçük bir sözlük, sonra Türkçe Vikipedi'deki maddenin İngilizce adı. */
  sozluk: [['yeraltı şehri', 'Underground City'], ['katedrali', 'Cathedral'], ['katedral', 'Cathedral'], ['manastırı', 'Monastery'], ['manastır', 'Monastery'], ['kilisesi', 'Church'], ['kilise', 'Church'], ['camii', 'Mosque'], ['camisi', 'Mosque'], ['cami', 'Mosque'], ['mescidi', 'Mosque'], ['kalesi', 'Castle'], ['kale', 'Castle'], ['kervansarayı', 'Caravanserai'], ['kervansaray', 'Caravanserai'], ['hanı', 'Han Caravanserai'], ['medresesi', 'Madrasa'], ['medrese', 'Madrasa'], ['türbesi', 'Tomb'], ['türbe', 'Tomb'], ['kümbeti', 'Tomb'], ['köprüsü', 'Bridge'], ['köprü', 'Bridge'], ['müzesi', 'Museum'], ['müze', 'Museum'], ['höyüğü', 'Höyük Mound'], ['minaresi', 'Minaret'], ['minare', 'Minaret'], ['sarayı', 'Palace'], ['saray', 'Palace'], ['hamamı', 'Hammam'], ['hamam', 'Hammam'], ['çarşısı', 'Bazaar'], ['çarşı', 'Bazaar'], ['vadisi', 'Valley'], ['vadi', 'Valley'], ['kanyonu', 'Canyon'], ['dağı', 'Mountain'], ['dağları', 'Mountains'], ['gölü', 'Lake'], ['göl', 'Lake'], ['nehri', 'River'], ['ırmağı', 'River'], ['çayı', 'River'], ['şelalesi', 'Waterfall'], ['ovası', 'Plain'], ['köyü', 'Village'], ['kasabası', 'Town'], ['çeşmesi', 'Fountain'], ['kulesi', 'Tower'], ['surları', 'Walls'], ['kalıntıları', 'Ruins'], ['harabeleri', 'Ruins'], ['antik kenti', 'Ancient City'], ['kaya kiliseleri', 'Rock Churches'], ['peribacaları', 'Fairy Chimneys'], ['halısı', 'Carpet'], ['kilimi', 'Kilim'], ['selçuklu', 'Seljuk'], ['osmanlı', 'Ottoman'], ['kapadokya', 'Cappadocia'], ['tuz gölü', 'Lake Tuz']],
  cevir(q) {
    let out = ' ' + q + ' ', degisti = false;
    for (const [tr, en] of [...this.sozluk].sort((x, y) => y[0].length - x[0].length)) {
      if (out.toLocaleLowerCase('tr').match(new RegExp('\\s' + tr.replace(/\s+/g, '\\s+') + '\\s', 'u'))) { const low = out.toLocaleLowerCase('tr'), i = low.search(new RegExp('\\s' + tr.replace(/\s+/g, '\\s+') + '\\s', 'u')); const m = low.slice(i).match(new RegExp('^\\s' + tr.replace(/\s+/g, '\\s+'), 'u')); out = out.slice(0, i + 1) + en + out.slice(i + m[0].length); degisti = true; }
    }
    return degisti ? out.replace(/\s+/g, ' ').trim() : '';
  },
  async vikiIngilizce(q) {
    try {
      const u = 'https://tr.wikipedia.org/w/api.php?' + new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'search', gsrsearch: q, gsrlimit: '1', prop: 'langlinks', lllang: 'en', lllimit: '1' });
      const r = await fetch(u); if (!r.ok) return '';
      const j = await r.json(), p = Object.values((j.query && j.query.pages) || {})[0];
      return (p && p.langlinks && p.langlinks[0] && p.langlinks[0]['*']) || '';
    } catch (e) { return ''; }
  },
  son: [],
  async search(q) {
    const adaylar = [q, this.cevir(q), await this.vikiIngilizce(q)].map(x => String(x || '').trim()).filter(Boolean);
    const konular = adaylar.filter((x, i) => adaylar.findIndex(y => y.toLocaleLowerCase('tr') === x.toLocaleLowerCase('tr')) === i);
    const listeler = []; let hata = null;
    for (const k of konular) { try { listeler.push(await this.ara(k)); } catch (e) { hata = e; listeler.push([]); } }
    if (hata && listeler.every(l => !l.length)) throw hata;
    this.son = konular;
    /* Sonuçlar sırayla karıştırılır: her aramadan birer birer, yinelenenler atılır. */
    const out = [], gor = new Set();
    for (let i = 0; out.length < 40 && listeler.some(l => i < l.length); i++) for (const l of listeler) { const x = l[i]; if (x && !gor.has(x.id)) { gor.add(x.id); out.push(x); } }
    return out;
  },
  async ara(q) {
    const u = this.api + '?' + new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'search', gsrsearch: q + ' filetype:bitmap -incategory:"AI-generated images"', gsrnamespace: '6', gsrlimit: '40', prop: 'imageinfo', iiprop: 'url|extmetadata|size|mime', iiurlwidth: '480' });
    const r = await fetch(u); if (!r.ok) throw new Error('Arama yapılamadı (' + r.status + ').');
    const j = await r.json(), pages = Object.values((j.query && j.query.pages) || {}).sort((x, y) => (x.index || 0) - (y.index || 0));
    const yapay = /AI[- ]generated|generated by (an? )?AI|artificial intelligence|Stable Diffusion|Midjourney|DALL[·-]?E|Yapay zek[aâ]/i;
    const out = [];
    for (const p of pages) {
      const ii = (p.imageinfo || [])[0]; if (!ii || ii.mime !== 'image/jpeg') continue;
      if (ii.width < 1000 || ii.height < 700) continue;
      const m = ii.extmetadata || {}, v = k => this.strip(m[k] && m[k].value);
      const lisans = v('LicenseShortName'), kat = v('Categories'), acik = v('ImageDescription');
      if (!lisans || yapay.test(kat + ' ' + acik + ' ' + p.title)) continue;
      out.push({ id: String(p.pageid), baslik: p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), kucuk: ii.thumburl, w: ii.width, h: ii.height, sayfa: ii.descriptionurl, yazar: v('Artist') || 'Bilinmiyor', lisans, aciklama: acik.slice(0, 220), buyuk: ii.width >= 1920 ? ii.thumburl.replace(/\/\d+px-/, '/1920px-') : ii.url, orijinal: ii.url });
    }
    return out;
  },
  kredi(f) { return `Kapak fotoğrafı: ${f.yazar} / Wikimedia Commons (${f.lisans})`; }
};
Views.kapak = main => {
  const is = { ...issueOf(State.aktifSayi) };
  const onayli = onayliYazilar(is.sayi);
  let secili = (is.mansetler || []).filter(id => onayli.some(a => a.id === id));
  let sonuc = [], isaretli = [];
  const fotolar = () => Array.isArray(is.kapakFotolar) ? is.kapakFotolar : [];
  main.innerHTML = `<h1>Dergi Kapağı Oluştur</h1>
  <p class="meta">Sayı ${esc(is.sayi)} · ${esc(is.ay)} ${esc(is.yil)} · Cilt ${esc(ciltFor(is))}</p>
  <section class="card"><h2>1. Kapakta yer alacak yazılar (3 veya 4 yazı)</h2>
    <p class="meta">Yazıları kapakta görünmesini istediğiniz sırayla işaretleyin. 1 numaralı yazı ana manşet olur; kapak fotoğrafı da onun başlığına göre aranır.</p>
    <div class="checks col" id="d-manset">${onayli.map(a => `<label><input type="checkbox" value="${esc(a.id)}"> <b class="sira" data-id="${esc(a.id)}"></b> ${esc(a.baslik)} — ${esc((authorById(a.yazarId) || {}).ad || a.yazarAd || '')}</label>`).join('') || '<p class="meta">Henüz onaylı yazı yok. Önce "Yazıları Yönet" bölümünden yazıları onaylayın.</p>'}</div>
    <p class="meta" id="d-manset-durum" role="status"></p></section>
  <section class="card"><h2>2. Kapak fotoğrafı</h2>
    <p class="meta">Fotoğraflar Wikimedia Commons'tan aranır: gerçek, kaynağı ve lisansı belli, serbestçe kullanılabilen fotoğraflar. Yapay zekâ ile üretilmiş görseller listelenmez. Fotoğrafın gerçekten konuyu gösterdiğini açıklamasından kontrol edin.</p>
    <div class="form"><label>Aranacak konu<input id="d-ara-q" placeholder="Örnek: Somuncu Baba Aksaray"></label></div>
    <div class="row"><button class="btn primary" id="d-ara">Fotoğraf ara</button><label class="btn">Kendi fotoğrafımı yükle<input type="file" id="d-kapak-f" accept="image/*" hidden></label></div>
    <p class="meta" id="d-ara-durum" role="status"></p>
    <div id="d-ara-sonuc" class="covers"></div>
    <div id="d-fotolar"></div></section>
  <section class="card"><h2>3. Kapak önerileri</h2>
    <div class="row"><button class="btn primary big" id="d-kapak-olustur">Beş Kapak Önerisi Hazırla</button></div>
    <p class="meta">Önceki sayıların düzenlerinde beş öneri hazırlanır; işaretlediğiniz fotoğraflar önerilere sırayla dağıtılır. Seçili düzen: ${is.kapakMod === 'image' ? 'hazır kapak görseli' : is.kapakMod === 'none' ? 'kapaksız' : esc((KAPAKLAR.find(k => k[0] === Number(is.kapakVaryant || 2)) || KAPAKLAR[1])[1])}</p>
    <div id="d-kapaklar" class="covers"></div></section>
  <section class="card"><h2>Başka seçenekler</h2>
    <div class="checks col"><label><input type="radio" name="km" value="auto"${(is.kapakMod || 'auto') === 'auto' ? ' checked' : ''}> Yukarıdaki önerilerden seçilen kapak</label>
      <label><input type="radio" name="km" value="image"${is.kapakMod === 'image' ? ' checked' : ''}> Hazır kapak görseli (yüklediğim görsel tam sayfa kapak olsun)</label>
      <label><input type="radio" name="km" value="none"${is.kapakMod === 'none' ? ' checked' : ''}> Kapaksız</label></div>
    <div class="row"><a class="btn primary" href="#dergi">Dergi Oluştur bölümüne geç</a></div></section>`;
  const collect = () => { is.kapakMod = ($('input[name=km]:checked') || {}).value || 'auto'; is.mansetler = secili.slice(0, 4); };
  const persist = async () => { collect(); await saveIssue(is); };
  const baslik1 = () => { const a = onayli.find(x => x.id === secili[0]); return a ? a.baslik.replace(/['’‘]\p{L}+/gu, ' ').replace(/[“”"'’‘():;!?…]+/g, ' ').replace(/\s+/g, ' ').trim() : ''; };
  const ciz = () => {
    $$('#d-manset input').forEach(c => { c.checked = secili.includes(c.value); });
    $$('#d-manset .sira').forEach(b => { const i = secili.indexOf(b.dataset.id); b.textContent = i >= 0 ? (i + 1) + '.' : ''; });
    const n = secili.length;
    $('#d-manset-durum').textContent = !onayli.length ? '' : n < 3 ? `${n} yazı seçildi. Kapak için 3 veya 4 yazı seçin.` : `${n} yazı seçildi. Ana manşet: ${baslik1()}`;
    const q = $('#d-ara-q'); if (q && !q.dataset.elle) q.value = baslik1();
  };
  const cizFoto = () => {
    const f = fotolar(), host = $('#d-fotolar');
    host.innerHTML = f.length ? `<h3>Kapak için ayrılan fotoğraflar</h3><div class="covers">${f.map((x, i) => `<figure class="cover"><div class="thumb big" data-blob="${esc(x.blob)}" style="width:100%"></div><figcaption><small>${esc(x.kredi || 'Kendi yüklediğiniz fotoğraf')}</small>${x.sayfa ? `<small><a href="${esc(x.sayfa)}" target="_blank" rel="noopener">Kaynak sayfası</a></small>` : ''}<div class="row"><button class="btn small" data-sil="${i}">Listeden çıkar</button></div></figcaption></figure>`).join('')}</div>` : '';
    $$('.thumb[data-blob]', host).forEach(async el => { const u = await blobUrl(el.dataset.blob); if (u) el.style.backgroundImage = `url("${u}")`; });
    $$('[data-sil]', host).forEach(b => b.onclick = async () => { const i = Number(b.dataset.sil); if (await guard(async () => { is.kapakFotolar = fotolar().filter((_, k) => k !== i); await persist(); return true; })) cizFoto(); });
  };
  ciz(); cizFoto();
  $('#d-ara-q').oninput = e => { e.target.dataset.elle = '1'; };
  $$('input[name=km]').forEach(r => r.onchange = async () => { if (await guard(async () => { await persist(); return true; })) toast('Kapak seçeneği kaydedildi.'); });
  $$('#d-manset input').forEach(c => c.onchange = async () => {
    if (c.checked) { if (secili.length >= 4) { c.checked = false; return toast('Kapakta en fazla 4 yazı yer alabilir.', 'err'); } secili.push(c.value); }
    else secili = secili.filter(id => id !== c.value);
    ciz(); await guard(async () => { await persist(); return true; });
  });
  $('#d-kapak-f').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const ok = await guard(async () => { const blob = await Store.putBlob(await toJpeg(f, 2400, 0.88), 'image/jpeg'); is.kapakFotolar = [{ blob, kredi: '', sayfa: '' }, ...fotolar()].slice(0, 5); is.kapakGorsel = blob; is.kapakKredi = ''; await persist(); return true; }, 'Kapak görseli yükleniyor…');
    if (ok) { toast('Fotoğraf eklendi.'); cizFoto(); }
  };
  const ekleBtn = () => `<div class="row" style="grid-column:1/-1"><button class="btn primary" id="d-ara-ekle">İşaretli fotoğrafları kapak için ayır</button></div>`;
  $('#d-ara').onclick = async () => {
    const q = $('#d-ara-q').value.trim(); if (!q) return toast('Aranacak konuyu yazın.', 'err');
    const durum = $('#d-ara-durum'), host = $('#d-ara-sonuc'); durum.textContent = 'Aranıyor…'; host.innerHTML = '';
    try { sonuc = await Commons.search(q); } catch (x) { console.error(x); durum.textContent = 'Arama yapılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.'; return; }
    if (!sonuc.length) { durum.textContent = 'Bu konu için uygun fotoğraf bulunamadı (aranan: ' + Commons.son.join(' · ') + '). Daha kısa bir konu (yalnızca kişi ya da yer adı) yazıp tekrar deneyin.'; return; }
    isaretli = sonuc.slice(0, 5).map(x => x.id);
    durum.textContent = `${sonuc.length} fotoğraf bulundu (aranan: ${Commons.son.join(' · ')}). İlk beşi işaretlendi; istediğinizi değiştirin (en fazla 5).`;
    host.innerHTML = sonuc.map(x => `<figure class="cover"><img src="${esc(x.kucuk)}" alt="${esc(x.baslik)}" loading="lazy" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:4px"><figcaption><label><input type="checkbox" data-foto="${esc(x.id)}"${isaretli.includes(x.id) ? ' checked' : ''}> <b>${esc(x.baslik.slice(0, 60))}</b></label><small>${esc(x.aciklama)}</small><small>${esc(x.yazar.slice(0, 60))} · ${esc(x.lisans)} · <a href="${esc(x.sayfa)}" target="_blank" rel="noopener">kaynak</a></small></figcaption></figure>`).join('') + ekleBtn();
    $$('[data-foto]', host).forEach(c => c.onchange = () => { if (c.checked) { if (isaretli.length >= 5) { c.checked = false; return toast('En fazla 5 fotoğraf işaretleyebilirsiniz.', 'err'); } isaretli.push(c.dataset.foto); } else isaretli = isaretli.filter(i => i !== c.dataset.foto); });
    $('#d-ara-ekle').onclick = async () => {
      const sec = sonuc.filter(x => isaretli.includes(x.id)); if (!sec.length) return toast('Önce en az bir fotoğraf işaretleyin.', 'err');
      const ok = await guard(async () => {
        const yeni = [];
        for (const x of sec) { let r = await fetch(x.buyuk).catch(() => null); if ((!r || !r.ok) && x.orijinal !== x.buyuk) r = await fetch(x.orijinal).catch(() => null); if (!r || !r.ok) continue; const blob = await Store.putBlob(await toJpeg(await r.blob(), 2400, 0.88), 'image/jpeg'); yeni.push({ blob, kredi: Commons.kredi(x), sayfa: x.sayfa }); }
        if (!yeni.length) throw new Error('Fotoğraflar indirilemedi.');
        is.kapakFotolar = yeni.slice(0, 5); await persist(); return true;
      }, 'Fotoğraflar indiriliyor…');
      if (ok) { toast('Fotoğraflar kapak için ayrıldı.'); cizFoto(); $('#d-fotolar').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    };
  };
  $('#d-kapak-olustur').onclick = async () => {
    if (secili.length < 3) return toast('Kapak için önce 3 veya 4 yazı seçin.', 'err');
    const res = await guard(async () => {
      collect(); is.kapakMod = 'auto'; await persist();
      const out = []; for (const [v] of KAPAKLAR) out.push((await buildCover(is, v, { svg: true })).svg);
      return out;
    }, 'Beş kapak önerisi hazırlanıyor…');
    if (!res) return;
    const host = $('#d-kapaklar');
    host.innerHTML = KAPAKLAR.map(([v, ad, kaynak]) => `<figure class="cover${Number(is.kapakVaryant || 2) === v ? ' sel' : ''}" data-v="${v}"><div class="cv" role="img" aria-label="Kapak önerisi ${v}: ${esc(ad)}"></div><figcaption><b>${v}. ${esc(ad)}</b><small>${esc(kaynak)}</small>
      <div class="row"><button class="btn small primary" data-act="sec">Bu kapağı seç</button><button class="btn small" data-act="buyut">Büyüt</button></div></figcaption></figure>`).join('')
      + (fotolar().length ? '' : '<p class="note">Kapak fotoğrafı seçilmedi; öneriler düz zeminle gösteriliyor. Yukarıdan fotoğraf arayın ya da kendi fotoğrafınızı yükleyin.</p>');
    $$('#d-kapaklar .cover').forEach((fig, i) => {
      const v = Number(fig.dataset.v);
      const sh = $('.cv', fig).attachShadow({ mode: 'open' }); sh.innerHTML = res[i];
      const sv = sh.querySelector('svg');
      if (sv) { const g = sv.querySelector('.typst-page'); if (g && !sv.getAttribute('viewBox')) sv.setAttribute('viewBox', `0 0 ${g.getAttribute('data-page-width')} ${g.getAttribute('data-page-height')}`); sv.removeAttribute('height'); sv.setAttribute('width', '100%'); sv.style.cssText = 'display:block;width:100%;height:auto'; }
      $('[data-act=sec]', fig).onclick = async () => {
        if (await guard(async () => { const r0 = $('input[name=km][value=auto]'); if (r0) r0.checked = true; is.kapakVaryant = v; const f = fotoFor(is, v); if (f) { is.kapakGorsel = f.blob; is.kapakKredi = f.kredi || ''; } await persist(); return true; })) {
          $$('#d-kapaklar .cover').forEach(f => f.classList.toggle('sel', f === fig));
          toast('Kapak seçildi: ' + KAPAKLAR[i][1]);
        }
      };
      $('[data-act=buyut]', fig).onclick = async () => {
        const r = await guard(() => buildCover(is, v, { svg: true, pdf: true }), 'Kapak hazırlanıyor…');
        if (r) Viewer.open(r.svg, r.pdf, `${is.sayi}. Sayı Kapak ${v}.pdf`, `Kapak önerisi ${v}: ${KAPAKLAR[i][1]}`);
      };
    });
    host.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
};

/* --- Dergi oluştur --- */
Views.dergi = main => {
  const is = { ...issueOf(State.aktifSayi) };
  const arts = articlesOf(is.sayi), onayli = onayliYazilar(is.sayi);
  const kapakAd = is.kapakMod === 'image' ? 'hazır kapak görseli' : is.kapakMod === 'none' ? 'kapaksız' : (KAPAKLAR.find(k => k[0] === Number(is.kapakVaryant || 2)) || KAPAKLAR[1])[1];
  main.innerHTML = `<h1>Dergi Oluştur</h1>
  <section class="card"><h2>Sayı bilgileri</h2><div class="form four">
    <label>Sayı numarası<input id="d-sayi" type="number" min="1" value="${esc(is.sayi)}"></label>
    <label>Cilt numarası<input id="d-cilt" type="number" min="1" value="${esc(ciltFor(is))}"><small>Kural: her 12 sayı bir cilt. Bu sayı için ${ciltOf(is.sayi)}.</small></label>
    <label>Yayın ayı<select id="d-ay">${AYLAR.map(m => `<option${m === is.ay ? ' selected' : ''}>${m}</option>`).join('')}</select></label>
    <label>Yayın yılı<input id="d-yil" type="number" min="2022" value="${esc(is.yil)}"></label></div></section>
  <section class="card"><h2>Dergide yer alacak yazılar</h2>
    <p class="meta">${onayli.length} onaylı yazı dergiye girer. ${arts.length - onayli.length} yazı henüz onaylanmadı ve dergiye girmez. Sıralamayı "Yazıları Yönet" bölümünden değiştirebilirsiniz. Kapak: ${esc(kapakAd)}.</p>
    <ol class="plain">${arts.map(a => `<li class="${onayli.includes(a) ? '' : 'off'}">${esc(a.baslik)} — ${esc((authorById(a.yazarId) || {}).ad || '')} <small>(${esc(a.durum)})</small></li>`).join('') || '<li>Bu sayıda henüz yazı yok.</li>'}</ol>
    <div class="row"><button class="btn primary big" id="d-olustur">Dergiyi Oluştur</button><button class="btn big" id="d-indir" disabled>PDF olarak indir</button><button class="btn" id="d-onizle" disabled>Tüm dergiyi ön izle</button></div>
    <div id="d-sonuc"></div></section>`;
  const collect = () => {
    const sayi = Number($('#d-sayi').value) || is.sayi, cilt = Number($('#d-cilt').value) || ciltOf(sayi);
    Object.assign(is, { id: String(sayi), sayi, ay: $('#d-ay').value, yil: Number($('#d-yil').value) || is.yil, ciltElle: cilt === ciltOf(sayi) ? null : cilt });
  };
  const ad = () => `${is.sayi}. Sayı Aksarayın Hafızası.pdf`;
  const ready = () => { const ok = !!(State.lastPdf && State.lastPdf.sayi === is.sayi); $('#d-indir').disabled = !ok; $('#d-onizle').disabled = !ok; return ok; };
  ready();
  $$('#d-sayi,#d-cilt,#d-ay,#d-yil').forEach(el => el.onchange = async () => {
    if (await guard(async () => { collect(); await saveIssue(is); return true; })) { State.lastPdf = null; toast('Sayı bilgileri kaydedildi.'); if (el.id === 'd-sayi') render(); else ready(); }
  });
  $('#d-indir').onclick = () => ready() && savePdf(State.lastPdf.pdf, ad());
  $('#d-onizle').onclick = async () => { if (!ready()) return; const p = await guard(() => buildIssue(is.sayi, { svg: true }), 'Ön izleme hazırlanıyor…'); if (p) Viewer.open(p.svg, State.lastPdf.pdf, ad(), `Sayı ${is.sayi} – tüm dergi`); };
  $('#d-olustur').onclick = async () => {
    const r = await guard(async () => {
      collect(); await saveIssue(is); const out = await buildIssue(is.sayi, { pdf: true });
      const rec = { ...is, olusturma: Date.now(), yaziSayisi: out.count, durum: is.durum === 'Yayınlandı' ? 'Yayınlandı' : 'Oluşturuldu' };
      await saveIssue(rec); Object.assign(is, rec); return out;
    }, 'Dergi oluşturuluyor… Bu işlem birkaç saniye sürebilir.');
    if (!r) return;
    State.lastPdf = { sayi: is.sayi, pdf: r.pdf, count: r.count, authors: r.authors }; ready();
    $('#d-sonuc').innerHTML = `<div class="okbox"><b>Dergi oluşturuldu.</b>
      <p>${r.count} yazı · ${r.authors} yazar · ${(r.pdf.length / 1048576).toFixed(1)} MB · Cilt ${ciltFor(is)}, Sayı ${is.sayi}, ${esc(is.ay)} ${is.yil}</p>
      <p>Şimdi <b>"PDF olarak indir"</b> düğmesine basabilirsiniz. Sonraki adım: <a href="#yayin">Web Sitesini Yayına Al</a></p>
      <p class="meta">Baskıya uygunluk (taşma payı, renk profili, çözünürlük) henüz denetlenmiyor; bu PDF ekranda okumak ve web sitesi içindir.</p></div>`;
    $('#d-indir').focus();
  };
};

/* --- Yayına al --- */
/* Kapak sayfasının SVG çıktısını site için JPEG görsele çevirir. */
async function svgToJpeg(svgText, genislik = 1240) {
  /* Dizgi motorunun SVG'si betik içerdiği için XML olarak değil HTML olarak ayrıştırılır; betikler atılır. */
  const doc = new DOMParser().parseFromString(svgText, 'text/html'), sv = doc.querySelector('svg');
  if (!sv) throw new Error('Kapak görseli üretilemedi.');
  let vb = (sv.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || !vb[2]) { const g = sv.querySelector('.typst-page'); vb = [0, 0, Number(g && g.getAttribute('data-page-width')) || 595, Number(g && g.getAttribute('data-page-height')) || 842]; sv.setAttribute('viewBox', vb.join(' ')); }
  const h = Math.round(genislik * vb[3] / vb[2]);
  sv.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); sv.setAttribute('width', genislik); sv.setAttribute('height', h);
  sv.querySelectorAll('script, foreignObject, style').forEach(x => { if (x.tagName.toLowerCase() !== 'style' || /@import|url\(/.test(x.textContent)) x.remove(); });
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(sv)], { type: 'image/svg+xml' }));
  try {
    const img = new Image(); img.src = url; await img.decode();
    const cv = document.createElement('canvas'); cv.width = genislik; cv.height = h;
    const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, genislik, h); cx.drawImage(img, 0, 0, genislik, h);
    const bl = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
    if (!bl || bl.size < 5000) throw new Error('Kapak görseli üretilemedi.');
    return { bytes: new Uint8Array(await bl.arrayBuffer()), w: genislik, h };
  } finally { URL.revokeObjectURL(url); }
}
/* Site arka ucu (Wix http-functions): yalnızca yetkili editörün üye belirteciyle çalışır. */
const SiteApi = {
  /* Üye kimliğiyle çağrı yalnızca Wix'in bu adresi üzerinden yapılabilir; sitenin yayımlanmış sürümündeki işlevleri çalıştırır. */
  taban() { return window.WIX_PANEL.fn; },
  async cagir(ad, body) {
    let r;
    try { r = await WixAuth.client.fetchWithAuth(this.taban() + '/' + ad, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method: 'GET' }); }
    catch (e) { throw new Error('Siteye ulaşılamadı. İnternet bağlantınızı kontrol edin; sorun sürerse sitenin yayın ayarı eksik olabilir.'); }
    WixAuth.persist();
    const j = await r.json().catch(() => ({}));
    if (r.status === 403) throw new Error('Bu hesabın web sitesinde yayın yapma yetkisi yok.');
    if (r.status === 404) throw new Error('Sitenin yayın servisi bulunamadı. Site yöneticisinin Wix\'te siteyi yayımlaması gerekiyor.');
    if (!r.ok) throw new Error(j.hata || ('Site hatası (' + r.status + ').'));
    return j;
  },
  async yukle(bytes, dosyaAdi, mime, sayi) {
    const { uploadUrl } = await this.cagir('yukleme', { dosyaAdi, mime, boyut: bytes.length, sayi });
    const r = await fetch(uploadUrl + (uploadUrl.includes('?') ? '&' : '?') + 'filename=' + encodeURIComponent(dosyaAdi), { method: 'PUT', headers: { 'Content-Type': mime }, body: bytes });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.file || !j.file.id) throw new Error('"' + dosyaAdi + '" siteye yüklenemedi (' + r.status + ').');
    return j.file;
  }
};
Views.yayin = main => {
  if (Store.wix && window.WIX_PANEL.fn) return yayinOtomatik(main);
  return yayinElle(main);
};
function yayinOtomatik(main) {
  const is = issueOf(State.aktifSayi), onayli = onayliYazilar(is.sayi);
  const bey = onayli.find(a => { const au = authorById(a.yazarId); return normName(au ? au.ad : a.yazarAd) === normName(State.ayar.kunye.gyy); }) || null;
  const ayAd = is.ay.charAt(0) + is.ay.slice(1).toLocaleLowerCase('tr');
  const etiket = `${ayAd} ${is.yil}- ${is.sayi}.SAYI`;
  const adimlar = ['Yayın yetkisi denetleniyor', 'Dergi PDF\'i hazırlanıyor', 'Kapak görseli hazırlanıyor', 'PDF siteye yükleniyor', 'Kapak görseli siteye yükleniyor', 'Ana sayfa ve Tüm Sayılar güncelleniyor', 'Panelde sayı kapatılıyor'];
  main.innerHTML = `<h1>Web Sitesini Yayına Al</h1>
  <section class="card"><h2>Sayı ${esc(is.sayi)} – ${esc(is.ay)} ${esc(is.yil)} · Cilt ${esc(ciltFor(is))}</h2>
    <p>Düğmeye bastığınızda panel şunları kendiliğinden yapar:</p>
    <ul><li>Derginin PDF'ini ve kapak görselini web sitesine yükler.</li>
      <li>Ana sayfadaki kapağı ve "Tüm Sayılar" kaydını yeni sayıyla günceller.</li>
      <li>"Baş Editör Yazısı" bölümünü günceller: ${bey ? `<b>${esc(bey.baslik)}</b> (${esc(etiket)})` : `bu sayıda ${esc(State.ayar.kunye.gyy)} imzalı onaylı yazı bulunamadığı için bölüm <b>değiştirilmez</b>`}.</li>
      <li>Sayıyı panelde "Yayınlandı" olarak işaretler ve bir sonraki sayıya (${is.sayi + 1}) geçer.</li></ul>
    <p class="meta">${onayli.length} onaylı yazı yayımlanacak. Değişiklik sitede hemen görünür; Wix'e girmeniz gerekmez.</p>
    <div class="row"><button class="btn primary big" id="y-oto"${onayli.length ? '' : ' disabled'}>Web Sitesinde Yayınla</button></div>
    ${onayli.length ? '' : '<p class="note">Bu sayıda onaylı yazı yok. Önce yazıları onaylayın.</p>'}
    <ol class="steps" id="y-adimlar" hidden>${adimlar.map((t, i) => `<li data-i="${i}">${esc(t)} <b class="durum"></b></li>`).join('')}</ol>
    <p id="y-sonuc" role="status"></p></section>
  <details class="card"><summary>Otomatik yayın çalışmazsa: elle yapılacaklar</summary><div id="y-elle"></div></details>`;
  yayinElle($('#y-elle'), true);
  $('#y-oto').onclick = async () => {
    if (!(await confirmBox(`Sayı ${is.sayi} web sitesinde yayımlanacak: ana sayfa ve Tüm Sayılar hemen güncellenir. Devam edilsin mi?`, 'Evet, yayınla'))) return;
    const liste = $('#y-adimlar'), sonuc = $('#y-sonuc'), dugme = $('#y-oto'); liste.hidden = false; dugme.disabled = true; sonuc.textContent = '';
    const isaret = (i, t, hata) => { const b = $(`li[data-i="${i}"] .durum`, liste); b.textContent = t; b.style.color = hata ? '#8a1c1c' : ''; };
    let adim = 0;
    try {
      isaret(0, '…'); await SiteApi.cagir('kimim'); isaret(0, '✓');
      adim = 1; isaret(1, '…');
      const out = (State.lastPdf && State.lastPdf.sayi === is.sayi) ? State.lastPdf : await buildIssue(is.sayi, { pdf: true });
      isaret(1, `✓ (${(out.pdf.length / 1048576).toFixed(1)} MB)`);
      adim = 2; isaret(2, '…');
      let kapak;
      if (is.kapakMod === 'image' && is.kapakGorsel) { const bl = await Store.getBlob(is.kapakGorsel); const bm = await createImageBitmap(new Blob([bl.bytes], { type: 'image/jpeg' })); kapak = { bytes: bl.bytes, w: bm.width, h: bm.height }; }
      else kapak = await svgToJpeg((await buildCover(is, is.kapakVaryant || 2, { svg: true })).svg);
      isaret(2, '✓');
      adim = 3; isaret(3, '…'); const pdfDosya = await SiteApi.yukle(out.pdf, `${is.sayi}. Sayı Aksarayın Hafızası.pdf`, 'application/pdf', is.sayi); isaret(3, '✓');
      adim = 4; isaret(4, '…'); const kapakDosya = await SiteApi.yukle(kapak.bytes, `${is.sayi}. Sayı Kapak.jpg`, 'image/jpeg', is.sayi); isaret(4, '✓');
      adim = 5; isaret(5, '…');
      let bas = null;
      if (bey) {
        const blocks = await Store.getJSON(bey.icerik) || [];
        const ps = blocks.filter(b => b.type === 'par' || b.type === 'heading').map(b => (b.runs || []).map(r => r.t || '').join('').trim()).filter(Boolean);
        const sec = []; let n = 0; for (const t of ps) { if (n > 0 && n + t.length > 9000) break; sec.push(t); n += t.length; }
        const au = authorById(bey.yazarId);
        bas = { baslik: bey.baslik, etiket, yazar: trUpper(au ? au.ad : (bey.yazarAd || State.ayar.kunye.gyy)), metin: sec.join('\n\n').slice(0, 19000) };
      }
      const yanit = await SiteApi.cagir('yayinla', { sayi: is.sayi, cilt: Number(ciltFor(is)), ay: ayAd, yil: Number(is.yil), pdfDosya: pdfDosya.id, kapak: { id: kapakDosya.id, w: kapak.w, h: kapak.h }, bas });
      isaret(5, '✓');
      adim = 6; isaret(6, '…');
      const rec = { ...is, durum: 'Yayınlandı', yayin: Date.now(), pdfUrl: yanit.pdfUrl }; await Store.set('sayilar', rec.id, rec);
      const i = State.issues.findIndex(x => String(x.id) === rec.id); if (i >= 0) State.issues[i] = rec; else State.issues.push(rec);
      for (const a of articlesOf(is.sayi)) if (['Onaylandı', 'Yayına Hazır'].includes(a.durum)) { a.durum = 'Yayınlandı'; await Store.set('yazilar', a.id, a); }
      State.aktifSayi = is.sayi + 1; await Store.set('durum', 'genel', { aktifSayi: State.aktifSayi });
      isaret(6, '✓');
      sonuc.innerHTML = `<b>Sayı ${esc(is.sayi)} yayımlandı.</b> <a href="https://www.aksarayinhafizasi.com" target="_blank" rel="noopener">Web sitesini aç</a> · <a href="${esc(yanit.pdfUrl)}" target="_blank" rel="noopener">Sayının PDF'i</a><br><span class="meta">Site birkaç dakika eski hâlini gösterebilir; sayfayı yenileyin.</span>`;
      toast('Sayı web sitesinde yayımlandı.');
    } catch (e) {
      console.error(e); isaret(adim, '✗ ' + (e.message || 'Hata'), true); dugme.disabled = false;
      sonuc.innerHTML = `<span style="color:#8a1c1c">Yayın tamamlanmadı: ${esc(e.message || 'bilinmeyen hata')}</span> ${adim >= 5 ? '' : 'Web sitesinde hiçbir şey değişmedi; yeniden deneyebilirsiniz.'}`;
    }
  };
}
function yayinElle(main, gomulu) {

  const is = issueOf(State.aktifSayi), lp = State.lastPdf && State.lastPdf.sayi === is.sayi ? State.lastPdf : null;
  // Baş editör yazısı: sayıdaki sıraya göre, genel yayın yönetmeninin ilk onaylı yazısı
  const bey = onayliYazilar(is.sayi).find(a => { const au = authorById(a.yazarId); return normName(au ? au.ad : a.yazarAd) === normName(State.ayar.kunye.gyy); }) || null;
  const ayAd = is.ay.charAt(0) + is.ay.slice(1).toLocaleLowerCase('tr');
  const etiket = `${ayAd} ${is.yil}- ${is.sayi}.SAYI`;
  main.innerHTML = `${gomulu ? '' : `<h1>Web Sitesini Yayına Al</h1>
  <section class="card warn"><h2>Bu adım henüz otomatik değil</h2>
    <p>Panel dergiyi hazırlar; web sitesine yükleme şimdilik Wix üzerinden elle yapılır. Aşağıdaki sıra her ay aynıdır.</p></section>`}
  <section class="card"><h2>Sayı ${esc(is.sayi)} – ${esc(is.ay)} ${esc(is.yil)} · Cilt ${esc(ciltFor(is))}</h2>
    <p>${lp ? `Hazır PDF: ${lp.count} yazı, ${lp.authors} yazar, ${(lp.pdf.length / 1048576).toFixed(1)} MB.` : 'Bu oturumda henüz PDF oluşturulmadı. Önce "Dergi Oluştur" bölümünden dergiyi oluşturun.'}</p>
    <ol class="steps">
      <li><b>PDF'i indirin.</b> ${lp ? '<button class="btn small" id="y-indir">PDF\'i indir</button>' : '<a class="btn small" href="#dergi">Dergi Oluştur bölümüne git</a>'}</li>
      <li><b>Wix Medya'ya yükleyin.</b> Wix Editörü → Medya → Site Dosyaları → "${esc(is.sayi)}.sayi" adlı yeni klasör → PDF'i ve kapak görselini yükleyin.</li>
      <li><b>Tüm Sayılar sayfasına ekleyin.</b> En üstteki sayı kutusunu çoğaltın; kapak görselini ve "${esc(is.sayi)}.Sayı" yazısını değiştirin. <b>Hem görselin hem yazının bağlantısını</b> yeni PDF'e çevirin.</li>
      <li><b>Ana sayfadaki kapağı güncelleyin.</b> Kapak görselini değiştirin ve bağlantısını yeni PDF'e çevirin.</li>
      <li><b>Ana sayfadaki "Baş Editör Yazısı" bölümünü güncelleyin.</b> ${bey ? `Bu sayıda ${esc(State.ayar.kunye.gyy)} imzalı ilk yazı: <b>${esc(bey.baslik)}</b>.
        <ul class="plain"><li>Sayı satırı: <b>${esc(etiket)}</b></li><li>Başlık: <b>${esc(bey.baslik)}</b> (bağlantısı: yeni sayının PDF'i)</li>
        <li>Metin: yazının ilk bölümü <button class="btn small" id="y-metin">Metni kopyala</button> <button class="btn small" id="y-yazi-pdf">Bu yazının PDF'ini indir</button></li></ul>
        <textarea id="y-metin-kutu" rows="6" readonly aria-label="Baş editör yazısının ilk bölümü" hidden></textarea>` : `Bu sayıda ${esc(State.ayar.kunye.gyy)} imzalı onaylı yazı bulunamadı; bölümü elle güncelleyin.`}</li>
      <li><b>Wix'te "Yayınla" düğmesine basın</b> ve siteyi açıp bağlantıları deneyin.</li>
    </ol>
    <p><a href="https://manage.wix.com/dashboard/3039a4aa-6603-473b-815d-a8d197a00be1/home">Wix yönetim panelini aç</a> · <a href="https://www.aksarayinhafizasi.com/aksaray-hafizasi-agustos-2025-sayi3">Tüm Sayılar sayfasını aç</a></p>
    <div class="row"><button class="btn primary" id="y-tamam">Bu sayıyı sitede yayımladım</button></div></section>`;
  if (lp) $('#y-indir').onclick = () => savePdf(lp.pdf, `${is.sayi}. Sayı Aksarayın Hafızası.pdf`);
  if (bey) {
    $('#y-metin').onclick = async () => {
      const blocks = await guard(() => Store.getJSON(bey.icerik), 'Yazı açılıyor…'); if (!blocks) return;
      const ps = blocks.filter(b => b.type === 'par' || b.type === 'heading').map(b => b.runs.map(r => r.t || '').join('').trim()).filter(Boolean);
      let out = []; let n = 0;
      for (const t of ps) { if (n > 0 && n + t.length > 9000) break; out.push(t); n += t.length; }
      const text = out.join('\n'), box = $('#y-metin-kutu'); box.value = text; box.hidden = false;
      try { await navigator.clipboard.writeText(text); toast('Metin kopyalandı (' + out.length + ' paragraf). Wix\'te metin kutusuna yapıştırın.'); }
      catch (e) { box.focus(); box.select(); toast('Metin aşağıdaki kutuda; seçip kopyalayın (Ctrl+C).'); }
    };
    $('#y-yazi-pdf').onclick = async () => { const r = await guard(() => buildArticlePreview(bey), 'Yazı hazırlanıyor…'); if (r) savePdf(r.pdf, safeName(bey.baslik) + '.pdf'); };
  }
  $('#y-tamam').onclick = async () => {
    if (!(await confirmBox(`Sayı ${is.sayi} ve onaylı yazıları "Yayınlandı" olarak işaretlenecek, panel bir sonraki sayıya (${is.sayi + 1}) geçecek. Web sitesinde yayımladığınızdan emin misiniz?`, 'Evet, yayımladım'))) return;
    const ok = await guard(async () => {
      const rec = { ...is, durum: 'Yayınlandı', yayin: Date.now() }; await Store.set('sayilar', rec.id, rec);
      const i = State.issues.findIndex(x => String(x.id) === rec.id); if (i >= 0) State.issues[i] = rec; else State.issues.push(rec);
      for (const a of articlesOf(is.sayi)) if (['Onaylandı', 'Yayına Hazır'].includes(a.durum)) { a.durum = 'Yayınlandı'; await Store.set('yazilar', a.id, a); }
      State.aktifSayi = is.sayi + 1; await Store.set('durum', 'genel', { aktifSayi: State.aktifSayi }); return true;
    }, 'Kaydediliyor…');
    if (ok) { toast('Sayı yayımlandı olarak işaretlendi.'); nav('#ana'); }
  };
};

/* --- Arşiv --- */
Views.arsiv = main => {
  const own = State.issues.filter(i => i.olusturma).sort((a, b) => b.sayi - a.sayi);
  const rows = (window.ARSIV || []).slice().sort((a, b) => b.n - a.n);
  main.innerHTML = `<h1>Dergi Arşivi</h1>
  ${own.length ? `<section class="card"><h2>Bu panelde oluşturulan sayılar</h2><ul class="plain">${own.map(i => `<li>Sayı ${esc(i.sayi)} — ${esc(i.ay)} ${esc(i.yil)}, Cilt ${esc(ciltFor(i))} · ${esc(i.yaziSayisi ?? '?')} yazı · ${esc(i.durum)} · ${new Date(i.olusturma).toLocaleDateString('tr-TR')}</li>`).join('')}</ul></section>` : ''}
  <section class="card"><h2>Web sitesindeki sayılar</h2>
  <p class="meta">Özgün PDF'ler değiştirilmez. "Doğru cilt" sütunu 12 sayıda bir cilt kuralına göre hesaplanmıştır; "Basılı cilt" PDF'in içinde yazan numaradır.</p>
  <div class="tablewrap"><table><thead><tr><th>Sayı</th><th>Sayfa</th><th>Basılı cilt</th><th>Doğru cilt</th><th>PDF</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${r.n}${r.not ? ` <small>${esc(r.not)}</small>` : ''}</td><td>${r.p ?? '—'}</td><td>${r.bc ?? '—'}</td><td>${ciltOf(r.n)}</td><td>${r.u ? `<a href="https://www.aksarayinhafizasi.com/_files/ugd/548649_${esc(r.u)}.pdf">PDF'i aç</a>` : '—'}</td></tr>`).join('')}
  </tbody></table></div></section>`;
};

/* --- Gelişmiş düzenleme --- */
Views.gelismis = main => {
  const cikis = Store.wix ? `<p class="meta">Giriş yapan: ${esc(WixAuth.email() || 'üye')} · <a href="#" id="g-cikis">Çıkış yap</a></p>` : '';
  setTimeout(() => { const c = $('#g-cikis'); if (c) c.onclick = e => { e.preventDefault(); WixAuth.logout(); }; }, 0);
  const links = `<h1>Gelişmiş Düzenleme</h1>${cikis}
  <div class="tiles" style="margin-bottom:22px">
    <a class="tile" href="#yazarlar"><b>Yazarları Yönet</b><span>${State.authors.filter(a => !a.arsiv).length} kayıtlı yazar</span></a>
    <a class="tile" href="#arsiv"><b>Dergi Arşivi</b><span>1–53. sayılar</span></a>
  </div>`;
  if (!State.isOwner) { main.innerHTML = links + '<div class="card warn"><p>Künye, kategori, mizanpaj ve yedekleme ayarları yalnızca teknik yönetici (Elif Hasret Kumcu) içindir.</p></div>'; return; }
  const k = State.ayar.kunye;
  main.innerHTML = links + `<section class="card"><h2>Yayın Kurulu ve Künye</h2><div class="form">
    <label>Genel Yayın Yönetmeni<input id="g-gyy" value="${esc(k.gyy)}"></label>
    <label>Yayın kurulu (her satıra bir kişi)<textarea id="g-kurul" rows="6">${esc(k.kurul.join('\n'))}</textarea></label>
    <label>Adres ve e-posta (her satıra bir bilgi)<textarea id="g-adres" rows="3">${esc(k.adres.join('\n'))}</textarea></label></div>
    <p class="meta">Değişiklik yalnızca bundan sonra oluşturulan dergileri etkiler; yayımlanmış PDF'ler değişmez.</p></section>
  <section class="card"><h2>Kategori ve Bölüm Yönetimi</h2><div class="form">
    <label>Kategoriler (her satıra bir kategori)<textarea id="g-kat" rows="5">${esc(State.ayar.kategoriler.join('\n'))}</textarea></label></div>
    <p class="meta">Kullanılan bir kategori listeden çıkarılsa bile yazılardaki kaydı silinmez.</p></section>
  <section class="card"><h2>Mizanpaj</h2><div class="form">
    <label>Sayfa boyutu<select id="g-olcek"><option value="0.5"${State.ayar.olcek == 0.5 ? ' selected' : ''}>A4 (önerilen)</option><option value="1"${State.ayar.olcek == 1 ? ' selected' : ''}>Canva özgün boyutu (A2)</option></select></label></div>
    <p class="meta">Şablon: "Sayı 51". Yazı tipi: TeX Gyre Pagella (Palatino benzeri, serbest lisanslı).</p>
    <div class="row"><button class="btn primary" id="g-kaydet">Ayarları kaydet</button></div></section>
  <section class="card"><h2>Arşiv ve Yedekleme</h2>
    <p>${State.authors.length} yazar · ${State.articles.length} yazı · ${State.issues.length} sayı kaydı. Depolama: ${Store.mode === 'wix' ? 'Wix (site koleksiyonu)' : Store.mode === 'bulut' ? 'Claude veritabanı (paylaşımlı)' : 'yalnızca bu tarayıcı'}.</p>
    <div class="row"><button class="btn" id="g-yedek">Yedek dosyası indir (.json)</button></div>
    <p class="meta">Yedek; yazarları, yazı kayıtlarını, sayı bilgilerini ve ayarları içerir. Fotoğraflar ve Word dosyaları yedeğe dâhil değildir.</p></section>
  <section class="card"><h2>Site Yönetimi</h2><p><a href="https://manage.wix.com/dashboard/3039a4aa-6603-473b-815d-a8d197a00be1/home">Wix yönetim paneli</a> · <a href="https://www.aksarayinhafizasi.com">Web sitesi</a></p></section>`;
  $('#g-kaydet').onclick = async () => {
    const lines = id => $(id).value.split('\n').map(s => s.trim()).filter(Boolean);
    const ayar = { kunye: { gyy: $('#g-gyy').value.trim() || k.gyy, kurul: lines('#g-kurul'), adres: lines('#g-adres') }, kategoriler: lines('#g-kat'), olcek: Number($('#g-olcek').value) };
    if (!ayar.kategoriler.length) return toast('En az bir kategori olmalı.', 'err');
    if (await guard(async () => { await Store.set('ayarlar', 'genel', ayar); return true; })) { State.ayar = ayar; toast('Ayarlar kaydedildi.'); }
  };
  $('#g-yedek').onclick = async () => {
    const data = JSON.stringify({ tarih: new Date().toISOString(), yazarlar: State.authors, yazilar: State.articles, sayilar: State.issues, ayarlar: State.ayar }, null, 1);
    let dl = null; try { if (window.claude && window.claude.use) dl = await withTimeout(window.claude.use('downloads'), 8000); } catch (e) { }
    const name = 'aksarayin-hafizasi-yedek-' + new Date().toISOString().slice(0, 10) + '.json';
    if (dl) { try { await dl.save({ filename: name, data }); toast('Yedek kaydedildi.'); } catch (e) { toast('Yedek indirilemedi.', 'err'); } }
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name; a.click(); }
  };
};

/* ---------------- Başlat ---------------- */
async function start() {
  $('#viewer-prev').onclick = () => Viewer.step(-1); $('#viewer-next').onclick = () => Viewer.step(1);
  $('#viewer-in').onclick = () => Viewer.zoomBy(1.25); $('#viewer-out').onclick = () => Viewer.zoomBy(0.8);
  $('#viewer-close').onclick = () => Viewer.close();
  $('#viewer-pdf').onclick = () => Viewer.pdf && savePdf(Viewer.pdf, Viewer.name);
  document.addEventListener('keydown', e => {
    if ($('#viewer').hidden) return;
    if (e.key === 'Escape') Viewer.close(); else if (e.key === 'ArrowRight') Viewer.step(1); else if (e.key === 'ArrowLeft') Viewer.step(-1);
  });
  window.addEventListener('hashchange', render);
  busy(true, 'Kayıtlar yükleniyor…');
  await Store.init();
  if (Store.wix) {
    try { await WixAuth.handleReturn(); } catch (e) { console.error(e); }
    if (!WixAuth.loggedIn()) { Store.ready = true; busy(false); render(); return; }
  }
  try {
    const t = withTimeout(loadAll().then(() => true), 20000);
    if (!(await t)) throw new Error('zaman aşımı');
  } catch (e) { console.error(e); Store.failed = true; }
  try { if (window.claude && window.claude.use) { const u = await withTimeout(window.claude.use('user'), 6000); if (u) State.isOwner = (await u.isOwner()) ?? false; } } catch (e) { }
  Store.ready = true; busy(false); render();
  Engine.init().catch(e => console.warn('motor', e));
}
start();
