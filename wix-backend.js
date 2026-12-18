/* Aksaray'ın Hafızası – Editör Paneli: Wix üye girişi ve Wix veri deposu.
   Bu dosyada şifre ya da gizli anahtar yoktur; istemci kimliği herkese açık bir değerdir. */
'use strict';
window.WIX_PANEL = {
  clientId: 'd04b9bf4-51f7-4e75-95c2-3e15af0942f1',
  collection: 'PanelVeri',
  api: 'https://www.wixapis.com/wix-data/v2',
  redirectUri: 'https://elifhasretkumcu-cmd.github.io/editor-paneli/',
  fn: 'https://www.aksarayinhafizasi.com/_functions'
};
const WixAuth = {
  client: null,
  KEY: 'ah:wixTokens', MAIL: 'ah:wixEposta',
  init() {
    let tokens;
    try { tokens = JSON.parse(localStorage.getItem(this.KEY) || 'null') || undefined; } catch (e) { tokens = undefined; }
    this.client = window.WixKit.createClient({ auth: window.WixKit.OAuthStrategy({ clientId: window.WIX_PANEL.clientId, tokens }) });
  },
  persist() { try { localStorage.setItem(this.KEY, JSON.stringify(this.client.auth.getTokens())); } catch (e) { } },
  loggedIn() { try { return !!this.client && this.client.auth.loggedIn(); } catch (e) { return false; } },
  email() { try { return localStorage.getItem(this.MAIL) || ''; } catch (e) { return ''; } },
  rnd(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); },
  async challenge(v) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
    return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  /* Giriş ya da kayıt sonucunu işler; başarılıysa Wix'in yetkilendirme sayfasına tam sayfa yönlendirir. */
  async finish(res, email) {
    const st = res && res.loginState;
    if (st === 'SUCCESS') {
      try { localStorage.setItem(this.MAIL, email); } catch (e) { }
      const verifier = this.rnd(32), state = this.rnd(16), codeChallenge = await this.challenge(verifier);
      sessionStorage.setItem('ah:pkce', JSON.stringify({ verifier, state }));
      let visitor = this.client.auth.getTokens();
      if (!visitor || !visitor.accessToken || !visitor.accessToken.value) { visitor = await this.client.auth.generateVisitorTokens(); this.client.auth.setTokens(visitor); }
      const r = await fetch('https://www.wixapis.com/_api/redirects-api/v1/redirect-session', {
        method: 'POST', headers: { 'Content-Type': 'application/json', authorization: visitor.accessToken.value },
        body: JSON.stringify({
          auth: { authRequest: { clientId: window.WIX_PANEL.clientId, codeChallenge, codeChallengeMethod: 'S256', responseMode: 'query', responseType: 'code', scope: 'offline_access', redirectUri: window.WIX_PANEL.redirectUri, sessionToken: res.data.sessionToken, state } },
          callbacks: { postFlowUrl: window.WIX_PANEL.redirectUri }
        })
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.redirectSession || !j.redirectSession.fullUrl) return { ok: false, msg: 'Giriş tamamlanamadı. Lütfen tekrar deneyin.' };
      location.href = j.redirectSession.fullUrl;
      return { ok: true, redirect: true };
    }
    if (st === 'OWNER_APPROVAL_REQUIRED') return { ok: false, pending: true, msg: 'Hesabınız oluşturuldu ve onay bekliyor. Site yöneticisi onayladıktan sonra aynı e-posta ve şifreyle giriş yapabilirsiniz.' };
    if (st === 'EMAIL_VERIFICATION_REQUIRED') return { ok: false, msg: 'E-posta adresinize bir doğrulama iletisi gönderildi. Doğruladıktan sonra tekrar giriş yapın.' };
    const code = res && res.errorCode;
    const msg = code === 'invalidEmail' ? 'Bu e-posta adresiyle kayıtlı bir hesap bulunamadı.'
      : code === 'invalidPassword' ? 'Şifre hatalı.'
      : code === 'emailAlreadyExists' ? 'Bu e-posta adresiyle zaten bir hesap var. "Giriş yap" ile deneyin.'
      : code === 'resetPassword' ? 'Şifrenizi yenilemeniz gerekiyor. "Şifremi unuttum" bağlantısını kullanın.'
      : 'Giriş yapılamadı. Bilgileri kontrol edip tekrar deneyin.';
    return { ok: false, msg };
  },
  async login(email, password) { return this.finish(await this.client.auth.login({ email, password }), email); },
  async register(email, password) { return this.finish(await this.client.auth.register({ email, password }), email); },
  async reset(email) { await this.client.auth.sendPasswordResetEmail(email, window.WIX_PANEL.redirectUri); },
  /* Wix'ten dönüşte adres çubuğundaki kodu üye belirtecine çevirir. */
  async handleReturn() {
    const p = new URLSearchParams(location.search), code = p.get('code'), state = p.get('state');
    if (!code) return false;
    let saved = null; try { saved = JSON.parse(sessionStorage.getItem('ah:pkce') || 'null'); } catch (e) { }
    history.replaceState(null, '', location.pathname + location.hash);
    if (!saved || saved.state !== state) return false;
    sessionStorage.removeItem('ah:pkce');
    const r = await fetch('https://www.wixapis.com/oauth2/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: window.WIX_PANEL.clientId, grantType: 'authorization_code', code, codeVerifier: saved.verifier, redirectUri: window.WIX_PANEL.redirectUri })
    });
    const t = await r.json().catch(() => null);
    if (!r.ok || !t || !t.access_token) return false;
    this.client.auth.setTokens({
      accessToken: { value: t.access_token, expiresAt: Math.floor(Date.now() / 1000) + t.expires_in },
      refreshToken: { value: t.refresh_token, role: 'member' }
    });
    this.persist();
    return true;
  },
  logout() { try { localStorage.removeItem(this.KEY); } catch (e) { } location.href = location.pathname; }
};
/* Tek koleksiyon: her kayıt { _id, yol, kimlik, veri(JSON metni) }. */
const WixData = {
  key(col, id) { return (col + '/' + id).replace(/[^A-Za-z0-9_-]/g, '~'); },
  async call(method, path, body) {
    const r = await WixAuth.client.fetchWithAuth(window.WIX_PANEL.api + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    WixAuth.persist();
    if (r.status === 404) return null;
    if (!r.ok) { const t = await r.text().catch(() => ''); const e = new Error('Wix ' + r.status + ' ' + t.slice(0, 200)); e.status = r.status; throw e; }
    return r.json().catch(() => ({}));
  },
  unpack(it) { const d = it.data || it; return { id: d.kimlik, ...JSON.parse(d.veri || '{}') }; },
  async list(col) {
    const out = []; let offset = 0;
    for (;;) {
      const j = await this.call('POST', '/items/query', { dataCollectionId: window.WIX_PANEL.collection, query: { filter: { yol: col }, sort: [{ fieldName: 'kimlik', order: 'ASC' }], paging: { limit: 100, offset } } });
      const items = (j && j.dataItems) || [];
      for (const it of items) out.push(this.unpack(it));
      if (items.length < 100) break; offset += 100;
    }
    return out;
  },
  async get(col, id) {
    const j = await this.call('GET', '/items/' + encodeURIComponent(this.key(col, id)) + '?dataCollectionId=' + encodeURIComponent(window.WIX_PANEL.collection));
    return j && j.dataItem ? this.unpack(j.dataItem) : null;
  },
  async set(col, id, body) {
    const _id = this.key(col, id);
    const j = await this.call('POST', '/bulk/items/save', { dataCollectionId: window.WIX_PANEL.collection, dataItems: [{ id: _id, data: { _id, yol: col, kimlik: String(id), veri: JSON.stringify(body) } }], returnEntity: false });
    const m = j && j.bulkActionMetadata;
    if (!m || m.totalFailures || !m.totalSuccesses) throw new Error('Kayıt Wix\'e yazılamadı.');
  },
  async del(col, id) {
    await this.call('DELETE', '/items/' + encodeURIComponent(this.key(col, id)) + '?dataCollectionId=' + encodeURIComponent(window.WIX_PANEL.collection));
  }
};
