/* widget-bridge.js — Money Manifest web app ↔ iPhone, iPad and Mac widgets.
   Load it after config.js and before app.js:  <script src="widget-bridge.js"></script>
   It does nothing in a web browser; in the iOS app it talks to WidgetBridgePlugin.swift.

   The app calls:
     MMWidgets.sync(MMWidgets.buildSnapshot({...}))  after every save and on start-up
     MMWidgets.enable(supabase, householdId)         when "Favourites from widgets" is turned on
     MMWidgets.disable(supabase)                     when it's turned off, and on sign-out
     MMWidgets.takePending()                         on start-up: favourites logged with no signal
     MMWidgets.parseUrl(url)                         for app.moneymanifest://quickadd and ://scan links
*/
(function () {
  'use strict';
  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const P = isNative && cap.registerPlugin ? cap.registerPlugin('WidgetBridge') : null;
  const HASH_KEY = 'mm-widget-key-hash';
  const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : 0);
  const str = (v, n) => String(v == null ? '' : v).slice(0, n || 80);

  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  window.MMWidgets = {
    available: () => !!P,

    /** Everything the widgets show, from the app's current figures. */
    buildSnapshot({ spent, budget, leftOver, currency, categories, favourites, recent, byCategory }) {
      return {
        spent: num(spent), budget: num(budget), leftOver: num(leftOver), currency: str(currency || 'AUD', 3),
        categories: (categories || []).slice(0, 8).map(c => ({ name: str(c.name, 40), color: str(c.color, 9) })),
        favourites: (favourites || []).slice(0, 6).map(f => ({ id: str(f.id, 40), item: str(f.item), amount: num(f.amount), category: str(f.category, 40), color: str(f.color, 9) })),
        recent: (recent || []).slice(0, 5).map(t => ({ item: str(t.item), amount: num(t.amount), category: str(t.category, 40), color: str(t.color, 9) })),
        byCategory: (byCategory || []).slice(0, 6).map(c => ({ name: str(c.name, 40), color: str(c.color, 9), spent: num(c.spent), budget: num(c.budget) })),
        updatedAt: Date.now()
      };
    },

    async sync(snapshot) {
      if (!P) return;
      try { await P.updateSnapshot({ snapshot }); } catch (e) { console.warn('Widgets not updated:', e && e.message); }
    },

    async clear() { if (P) { try { await P.clearSnapshot(); } catch (e) {} } },

    async enabled() {
      if (!P) return false;
      try { return !!(await P.hasWidgetKey()).enabled; } catch (e) { return false; }
    },

    /** Creates this device's widget key and stores it in the keychain the widgets can read. */
    async enable(supabase, householdId, label) {
      if (!P) throw new Error('Widgets are only available in the iPhone, iPad and Mac app.');
      const cfg = window.MM_CONFIG || {};
      const { data: key, error } = await supabase.rpc('create_widget_key', { p_household: householdId, p_label: label || 'iPhone' });
      if (error) throw error;
      await P.setWidgetKey({ key, supabaseUrl: cfg.SUPABASE_URL, publishableKey: cfg.SUPABASE_PUBLISHABLE_KEY });
      try { localStorage.setItem(HASH_KEY, await sha256Hex(key)); } catch (e) {}
    },

    /** Removes the key from this device and from the database, so it stops working everywhere. */
    async disable(supabase) {
      let hash = null;
      try { hash = localStorage.getItem(HASH_KEY); localStorage.removeItem(HASH_KEY); } catch (e) {}
      if (P) { try { await P.clearWidgetKey(); } catch (e) {} }
      if (supabase && hash) { await supabase.from('widget_devices').delete().eq('key_hash', hash); }
    },

    /** Favourites tapped while offline: [{item, amount, category, at}] — add them as normal entries. */
    async takePending() {
      if (!P) return [];
      try { return (await P.takePending()).items || []; } catch (e) { return []; }
    },

    /** app.moneymanifest://quickadd?cat=Car → {action:'quickadd', category:'Car'}; ://scan → {action:'scan'} */
    parseUrl(url) {
      const m = /^app\.moneymanifest:\/\/(quickadd|scan)(?:\?(.*))?$/i.exec(String(url || ''));
      if (!m) return null;
      if (m[1].toLowerCase() === 'scan') return { action: 'scan' };
      const cat = new URLSearchParams(m[2] || '').get('cat') || '';
      return { action: 'quickadd', category: cat.slice(0, 40) };
    }
  };
})();
