// Word (.docx) -> içerik modeli. Metni asla değiştirmez; aktaramadığı her şeyi uyarı olarak bildirir.
(function () {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const MAX_BYTES = 60 * 1024 * 1024;

  const kids = (el, name) => [...el.children].filter(c => c.namespaceURI === W && c.localName === name);
  const kid = (el, name) => kids(el, name)[0] || null;
  const all = (el, name, ns) => [...el.getElementsByTagNameNS(ns || W, name)];
  const wattr = (el, name) => el.getAttributeNS(W, name) ?? el.getAttribute('w:' + name);
  const on = (rpr, tag) => {
    const e = rpr ? kid(rpr, tag) : null;
    return !!e && !['0', 'false', 'none'].includes(wattr(e, 'val'));
  };
  const textOf = runs => runs.map(r => r.t || '').join('');

  async function parseDocx(file) {
    if (file.size > MAX_BYTES) throw new Error('Dosya çok büyük (en fazla 60 MB).');
    if (/\.doc$/i.test(file.name)) throw new Error('Eski .doc biçimi burada açılamıyor. Lütfen dosyayı Word\'de "Farklı Kaydet → Word Belgesi (.docx)" ile kaydedip yeniden yükleyin.');
    let zip;
    try { zip = await JSZip.loadAsync(await file.arrayBuffer()); }
    catch (e) { throw new Error('Bu dosya geçerli bir .docx dosyası değil.'); }
    if (!zip.file('word/document.xml')) throw new Error('Bu dosya geçerli bir .docx dosyası değil.');
    if (Object.keys(zip.files).some(n => /vbaProject/i.test(n))) throw new Error('Makro içeren dosyalar kabul edilmez.');
    const xml = async name => {
      const d = new DOMParser().parseFromString(await zip.file(name).async('string'), 'application/xml');
      if (d.getElementsByTagName('parsererror').length) throw new Error('Belge okunamadı: ' + name);
      return d.documentElement;
    };
    const doc = await xml('word/document.xml');
    const warn = new Set();
    const rels = {};
    if (zip.file('word/_rels/document.xml.rels')) {
      for (const r of [...(await xml('word/_rels/document.xml.rels')).children]) rels[r.getAttribute('Id')] = r.getAttribute('Target');
    }
    const styles = {};
    if (zip.file('word/styles.xml')) {
      for (const s of all(await xml('word/styles.xml'), 'style')) {
        const n = kid(s, 'name');
        styles[wattr(s, 'styleId')] = (n ? wattr(n, 'val') || '' : '').toLowerCase();
      }
    }
    const images = [];   // {key, bytes, ext}
    const ctx = { rels, zip, warn, images };
    const notes = {};
    if (zip.file('word/footnotes.xml')) {
      for (const f of all(await xml('word/footnotes.xml'), 'footnote')) {
        if (['separator', 'continuationSeparator'].includes(wattr(f, 'type'))) continue;
        const rs = [];
        for (const p of all(f, 'p')) rs.push(...await runsOf(p, ctx, null));
        notes[wattr(f, 'id')] = rs.filter(r => 't' in r);
      }
    }
    const flags = [['ins', 'İzlenen değişiklikler (eklemeler) var; kabul edilmiş sayıldı.'],
      ['del', 'İzlenen değişiklikler (silmeler) var; silinen metin alınmadı.'],
      ['object', 'Gömülü nesne (OLE) aktarılamadı.'], ['pict', 'Eski tip çizim/şekil aktarılamadı.'],
      ['txbxContent', 'Metin kutusu içeriği aktarılamadı; lütfen metni normal paragrafa taşıyın.']];
    for (const [tag, msg] of flags) if (all(doc, tag).length) warn.add(msg);
    if (all(doc, 'oMath', M).length) warn.add('Matematik denklemi aktarılamadı.');

    const body = kid(doc, 'body');
    let blocks = [];
    for (const el of [...body.children]) {
      if (el.namespaceURI !== W) { warn.add('Desteklenmeyen öğe atlandı: ' + el.localName); continue; }
      if (el.localName === 'p') blocks.push(await par(el, ctx, styles, notes));
      else if (el.localName === 'tbl') {
        const rows = [];
        for (const tr of all(el, 'tr')) {
          const row = [];
          for (const tc of kids(tr, 'tc')) {
            const cell = [];
            const ps = all(tc, 'p');
            for (let i = 0; i < ps.length; i++) {
              cell.push(...(await runsOf(ps[i], ctx, notes)).filter(r => !('img' in r)));
              if (i < ps.length - 1) cell.push({ s: '', t: '\n' });
            }
            row.push(cell);
          }
          if (row.length) rows.push(row);
        }
        const width = Math.max(...rows.map(r => r.length));
        rows.forEach(r => { while (r.length < width) r.push([]); });
        if (rows.length) blocks.push({ type: 'table', rows });
      } else if (el.localName !== 'sectPr') warn.add('Desteklenmeyen öğe atlandı: ' + el.localName);
    }
    // görsel paragraflarını ayır, boş paragrafları tek boşluğa indir
    const out = [];
    for (const b of blocks) {
      if (b.type === 'par' || b.type === 'heading') {
        const imgs = b.runs.filter(r => 'img' in r), txt = b.runs.filter(r => !('img' in r));
        for (const r of imgs) out.push({ type: 'image', key: r.img, caption: '' });
        b.runs = txt;
        if (!textOf(txt).trim() && !txt.some(r => 'fn' in r)) {
          if (out.length && out[out.length - 1].type !== 'space' && !imgs.length) out.push({ type: 'space' });
          continue;
        }
      }
      out.push(b);
    }
    // başlık
    let title = null, conf = 'düşük', ti = null;
    for (let i = 0; i < Math.min(6, out.length); i++) {
      const b = out[i];
      if (b.type !== 'par' && b.type !== 'heading') continue;
      const t = textOf(b.runs).trim();
      if (b.style === 'title' || b.style === 'heading 1') { title = t; conf = 'yüksek'; ti = i; break; }
      const bold = b.runs.filter(r => (r.t || '').trim()).every(r => r.s.includes('b'));
      if (title === null && t.length < 160 && (b.align === 'center' || bold)) { title = t; conf = 'orta'; ti = i; }
    }
    if (title === null) {
      const i = out.findIndex(b => b.type === 'par');
      if (i >= 0) {
        const t = textOf(out[i].runs).trim();
        title = t.slice(0, 160); ti = t.length < 160 ? i : null;
        if (ti !== null && t === t.toLocaleUpperCase('tr') && t.length < 120) conf = 'orta';
      }
    }
    if (title !== null && ti !== null) out.splice(ti, 1);
    while (out.length && out[0].type === 'space') out.shift();
    while (out.length && out[out.length - 1].type === 'space') out.pop();
    // imza: sondaki kısa, noktalama ile bitmeyen paragraf yazar adı sayılır
    let author = null;
    const last = out[out.length - 1];
    if (last && last.type === 'par') {
      const t = textOf(last.runs).trim();
      const n = t.split(/\s+/).filter(Boolean).length;
      if (n > 0 && n <= 6 && !/[.!?…:;]$/.test(t) && !last.runs.some(r => 'fn' in r)) { author = t; out.pop(); }
    }
    while (out.length && out[out.length - 1].type === 'space') out.pop();
    const words = countWords(out) ;
    return { title: title || '', titleConfidence: conf, author, blocks: out, images, warnings: [...warn], words };
  }

  function countWords(blocks) {
    let n = 0;
    const add = rs => rs.forEach(r => { if (r.t) n += r.t.split(/\s+/).filter(Boolean).length; if (r.fn) add(r.fn); });
    for (const b of blocks) { if (b.runs) add(b.runs); if (b.rows) b.rows.forEach(row => row.forEach(add)); }
    return n;
  }

  async function runsOf(p, ctx, notes) {
    const rs = [];
    const add = (s, t, url) => {
      const l = rs[rs.length - 1];
      if (l && 't' in l && l.s === s && (l.url || null) === (url || null)) l.t += t;
      else { const d = { s, t }; if (url) d.url = url; rs.push(d); }
    };
    const walk = async (node, url) => {
      for (const ch of [...node.children]) {
        if (ch.namespaceURI !== W) continue;
        const n = ch.localName;
        if (n === 'hyperlink') {
          const t = ctx.rels[ch.getAttributeNS(R, 'id') || ch.getAttribute('r:id')];
          await walk(ch, t && /^https:\/\//.test(t) ? t : null);
        } else if (['ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple'].includes(n)) await walk(ch, url);
        else if (n === 'r') {
          const rp = kid(ch, 'rPr');
          let s = (on(rp, 'b') ? 'b' : '') + (on(rp, 'i') ? 'i' : '') + (on(rp, 'u') ? 'u' : '');
          const va = rp ? kid(rp, 'vertAlign') : null;
          if (va && wattr(va, 'val') === 'superscript') s += '^';
          for (const c of [...ch.children]) {
            const cn = c.localName;
            if (cn === 't') add(s, c.textContent || '', url);
            else if (cn === 'br' || cn === 'cr') { if (wattr(c, 'type') !== 'page') add(s, '\n', url); }
            else if (cn === 'tab') add(s, ' ', url);
            else if (cn === 'noBreakHyphen') add(s, '‑', url);
            else if (cn === 'footnoteReference' && notes) rs.push({ s: '', fn: notes[wattr(c, 'id')] || [] });
            else if (cn === 'endnoteReference') ctx.warn.add('Son notlar (endnote) aktarılamadı; lütfen dipnota çevirin.');
            else if (cn === 'drawing') {
              for (const blip of all(c, 'blip', A)) {
                const tgt = ctx.rels[blip.getAttributeNS(R, 'embed') || blip.getAttribute('r:embed')];
                if (!tgt) continue;
                const path = 'word/' + tgt.replace(/^\/?(word\/)?/, '');
                const ext = (path.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
                if (!['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext) || !ctx.zip.file(path)) {
                  ctx.warn.add('Desteklenmeyen görsel biçimi (.' + ext + ') aktarılamadı.'); continue;
                }
                const key = 'i' + ctx.images.length;
                ctx.images.push({ key, bytes: await ctx.zip.file(path).async('uint8array'), ext });
                rs.push({ s: '', img: key });
              }
            }
          }
        }
      }
    };
    await walk(p, null);
    return rs;
  }

  async function par(p, ctx, styles, notes) {
    const pp = kid(p, 'pPr');
    let st = '', al = 'justify';
    if (pp) {
      const ps = kid(pp, 'pStyle'); if (ps) st = styles[wattr(ps, 'val')] || '';
      const jc = kid(pp, 'jc');
      if (jc) al = { center: 'center', right: 'right', end: 'right', left: 'left', start: 'left' }[wattr(jc, 'val')] || 'justify';
    }
    const rs = await runsOf(p, ctx, notes);
    const isH = /^(heading [1-6]|title|subtitle)$/.test(st);
    const b = { type: isH ? 'heading' : 'par', align: al, style: st, runs: rs };
    if (rs.some(r => (r.t || '').includes('\n'))) b.verse = true;
    if (st.includes('quote')) b.quote = true;
    return b;
  }

  window.DocxParser = { parseDocx, countWords };
})();
