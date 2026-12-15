// Money Manifest — app code.
// Loaded by index.html after vendor/supabase.js, vendor/xlsx.full.min.js and config.js.
// Kept out of index.html so the page's Content Security Policy can forbid any script
// that isn't one of the site's own files.
(function(){

// ---- Refuse to run inside another site's frame ----
// Another website could otherwise show this app invisibly and trick you into clicking
// buttons such as Approve or Turn off. GitHub Pages can't send the header that normally
// prevents this, so the app checks for itself and stops.
if(window.top !== window.self){
  document.documentElement.innerHTML = '';
  try{ window.top.location = window.self.location.href; }catch(e){}
  throw new Error('Money Manifest won\'t run inside a frame.');
}

// ---- Keep the page at exactly the screen's width on iPhone ----
// iOS zooms in whenever a text box with text smaller than 16px is tapped, and doesn't
// zoom back out, which leaves the page wider than the screen. maximum-scale=1 stops that.
// In the iPhone app, zoom is switched off entirely (normal for an app). On the website in
// iOS Safari, pinch-to-zoom still works, because Safari keeps it for accessibility.
(function fitViewportToScreen(){
  const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if(!native && !iOS) return;
  const meta = document.querySelector('meta[name="viewport"]');
  if(meta) meta.setAttribute('content',
    'width=device-width, initial-scale=1, maximum-scale=1' + (native ? ', user-scalable=no' : '') + ', viewport-fit=cover');
})();

/* ============================= SUPABASE CONFIG =============================
   Fill these in after creating your Supabase project.
   Settings → API Keys → "Publishable and secret API keys" tab.
   Use the Publishable key here — never the Secret key, which must stay server-side.
   ============================================================================ */
// Your project's details live in config.js (loaded before this file), so app updates
// never need your keys pasted back in.
const CFG = window.MM_CONFIG || {};
const SUPABASE_URL = String(CFG.SUPABASE_URL || '');
const SUPABASE_PUBLISHABLE_KEY = String(CFG.SUPABASE_PUBLISHABLE_KEY || '');
const APP_VERSION = '2026.12.16';

// The public website. Inside the iPhone app, pages such as the privacy policy are opened
// from here, because the app's own internal addresses can't be opened by iOS.
const PUBLIC_SITE_URL = String(CFG.PUBLIC_SITE_URL || 'https://ozcruz-glitch.github.io/money-manifest/');

const sb = (SUPABASE_URL.startsWith('http') && window.supabase)
  // PKCE flow — required for the native iOS build's deep-link handler below
  // (exchangeCodeForSession only works with PKCE's code-based handoff; using implicit
  // flow here while that handler expects PKCE was an inconsistency in its own right).
  // The earlier "OAuth state parameter missing" failures turned out to be caused by
  // SUPABASE_URL being set to the auth callback URL instead of the bare project URL —
  // unrelated to PKCE vs implicit — so PKCE is safe to use now that that's fixed.
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: Object.assign({ flowType: 'pkce' }, secureAuthStorage() ? { storage: secureAuthStorage() } : {}) })
  : null;

let session = null;

// In the iPhone, iPad and Mac app, the sign-in session is kept in the Keychain
// (SecureStorePlugin.swift: this device only, never in backups) rather than the web view's
// storage. A session saved by an older version is moved across the first time it's read.
// If the plugin isn't in the app yet, it falls back to the web view's storage as before.
function secureAuthStorage(){
  if(secureAuthStorage.done !== undefined) return secureAuthStorage.done;
  const C = window.Capacitor;
  const native = !!(C && C.isNativePlatform && C.isNativePlatform());
  let P = null;
  try{ P = native && C.registerPlugin ? C.registerPlugin('SecureStore') : null; }catch(e){ P = null; }
  if(!P){ secureAuthStorage.done = null; return null; }
  let works = null;   // unknown until the first call
  const ls = { get:k=>{ try{ return localStorage.getItem(k); }catch(e){ return null; } }, set:(k,v)=>{ try{ localStorage.setItem(k,v); }catch(e){} }, del:k=>{ try{ localStorage.removeItem(k); }catch(e){} } };
  secureAuthStorage.done = {
    async getItem(k){
      if(works !== false){
        try{
          const r = await P.get({ key:k }); works = true;
          if(r && typeof r.value === 'string') return r.value;
          const old = ls.get(k);
          if(old !== null){ await P.set({ key:k, value:old }); ls.del(k); }
          return old;
        }catch(e){ works = false; }
      }
      return ls.get(k);
    },
    async setItem(k, v){
      if(works !== false){ try{ await P.set({ key:k, value:v }); works = true; ls.del(k); return; }catch(e){ works = false; } }
      ls.set(k, v);
    },
    async removeItem(k){
      ls.del(k);
      if(works !== false){ try{ await P.remove({ key:k }); }catch(e){ works = false; } }
    }
  };
  return secureAuthStorage.done;
}
let household = null; // { id, name, invite_code }

function uuid(){
  if(window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c=>{
    const r = Math.random()*16|0, v = c==='x' ? r : (r&0x3|0x8);
    return v.toString(16);
  });
}

/* ============================= AUTH & ONBOARDING UI ============================= */

// Every full-screen panel (sign-in, loading, household setup, Face ID lock) goes through
// here. It hides the app and clears what's on screen, so nothing can be left sitting
// underneath a panel (where scrolling down would reveal it). The app is shown again only
// by boot() or a successful Face ID unlock.
// ---- Branding ----
// Your logo lives in the website's brand/ folder:
//   brand/logo.png          for light backgrounds (sign-in, lock and loading screens)
//   brand/logo-on-dark.png  optional, for the dark sidebar and phone menu bar
// If only logo.png exists, it's shown on a small white tile in the dark areas. With no
// logo, nothing changes. Images must come from this site (the security policy blocks
// images from anywhere else).
const BRAND = { light:null, dark:null, square:false };
function probeImage(src){
  return new Promise(res=>{ const i = new Image(); i.onload = ()=> res(i); i.onerror = ()=> res(null); i.src = src; });
}
(async function loadBrand(){
  const [light, dark] = await Promise.all([probeImage('brand/logo.png'), probeImage('brand/logo-on-dark.png')]);
  BRAND.light = light ? 'brand/logo.png' : null;
  BRAND.dark  = dark  ? 'brand/logo-on-dark.png' : null;
  BRAND.square = !!light && Math.abs(light.naturalWidth - light.naturalHeight) <= 2;
  applyBrandLogo();
})();
function applyBrandLogo(){
  if(!BRAND.light && !BRAND.dark) return;
  document.querySelectorAll('.brand-logo-slot').forEach(slot=>{
    if(slot.querySelector('img')) return;
    const onDark = slot.dataset.bg === 'dark';
    const src = onDark ? (BRAND.dark || BRAND.light) : (BRAND.light || BRAND.dark);
    const img = document.createElement('img');
    img.src = src; img.alt = 'Money Manifest'; img.className = 'brand-logo';
    if(onDark && !BRAND.dark) slot.classList.add('chip');
    if(BRAND.square && src === BRAND.light) img.classList.add('square');
    slot.appendChild(img);
    slot.classList.add('has-logo');
  });
}

function gate(html){
  const app = document.getElementById('appRoot');
  if(app) app.style.display = 'none';
  const views = document.getElementById('app');
  if(views) views.innerHTML = '';
  document.body.classList.remove('sheeton','menu','drawer','ppon');
  if(typeof hideIdleWarning === 'function') hideIdleWarning();
  // Same look as the app: the blush gradient behind, soft glass orbs, a frosted card.
  const dark = document.documentElement.classList.contains('mm-dark');
  document.getElementById('gateRoot').innerHTML = `<div class="gate"><i class="orb o1"></i><i class="orb o2"></i><i class="orb o3"></i>
    <div class="gate-card"><div class="gate-head"><div class="brand-logo-slot gate-logo" data-bg="${dark?'dark':'light'}"></div>
    <svg class="gate-mark" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" class="gm-ring"/><path d="M24 3a21 21 0 0 1 20.2 15.3L24 24z" class="gm-a"/><path d="M44.2 18.3A21 21 0 0 1 33 42.8L24 24z" class="gm-b"/><path d="M33 42.8A21 21 0 0 1 5.4 33.6L24 24z" class="gm-c"/><circle cx="24" cy="24" r="9" class="gm-hole"/></svg></div>${html}</div></div>`;
  applyBrandLogo();
  window.scrollTo(0, 0);
}

function renderConfigMissing(){
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Set up needed</div>
    <div class="gate-error">This copy of the app hasn't been connected to a Supabase project yet.
    Add your SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to config.js, then reload.</div>
  `);
}

function renderLogin(errorMsg){
  if(!errorMsg){
    try{ errorMsg = sessionStorage.getItem(SIGNOUT_REASON_KEY) || ''; sessionStorage.removeItem(SIGNOUT_REASON_KEY); }catch(e){}
  }
  let lastProvider = '';
  try{ lastProvider = sessionStorage.getItem('mm-last-provider') || ''; sessionStorage.removeItem('mm-last-provider'); }catch(e){}
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Sign in to open your household's ledger</div>
    ${errorMsg ? `<div class="gate-error">${escapeHtml(errorMsg)}</div>` : ''}
    <button class="oauth-btn apple" id="btnApple">Continue with Apple</button>
    <button class="oauth-btn" id="btnGoogle">Continue with Google</button>
    ${lastProvider === 'google' ? `
    <div class="gate-google-note" id="googleSignOutNote">
      <p>You're signed out of Money Manifest, but this ${isNativeApp() ? 'phone' : 'browser'} is still signed in to Google, so next time Google may let you straight back in. To make it ask for your password, sign out of Google too.</p>
      <button class="btn small ghost" id="btnGoogleLogout">Also sign out of Google</button>
      <p class="fine">This signs out of all Google services on this ${isNativeApp() ? 'phone' : 'browser'}, including Gmail.</p>
    </div>` : ''}
    <div class="gate-note">Your data is private to your household — only people you invite can see it.</div>
  `);
  const gl = document.getElementById('btnGoogleLogout');
  if(gl) gl.addEventListener('click', ()=>{
    const url = 'https://accounts.google.com/Logout';
    const Browser = isNativeApp() ? nativePlugin('Browser') : null;
    // In the app, use the same in-app browser that Google sign-in uses, so it's that
    // browser's Google session that gets cleared.
    if(Browser) Browser.open({ url, presentationStyle:'popover' }); else window.open(url, '_blank', 'noopener');
    document.getElementById('googleSignOutNote').innerHTML = `<p>Google's sign-out page has opened. Once it's done, "Continue with Google" will ask you to choose an account and enter your password.</p>`;
  });
  document.getElementById('btnApple').addEventListener('click', ()=> signIn('apple'));
  document.getElementById('btnGoogle').addEventListener('click', ()=> signIn('google'));
}

function isNativeApp(){
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

// Google keeps the browser signed in to Google itself, so after signing out of Money
// Manifest, "Continue with Google" would otherwise go straight back in. Google doesn't
// support forcing a password re-entry (it only accepts none / consent / select_account
// for "prompt"), so the strongest option is to always show its account chooser. For a
// real password check, the sign-in screen offers "Also sign out of Google" after a
// Google user signs out.
function providerQueryParams(provider){
  return provider === 'google' ? { prompt: 'select_account' } : undefined;
}

async function signIn(provider){
  markActive(true);
  freshSignIn = true;
  if(isNativeApp()){
    // Inside the iOS app: Google refuses OAuth inside an embedded web view
    // (error "disallowed_useragent"), so don't let Supabase navigate the app's own
    // web view. Ask for the URL instead and open it in the system browser sheet
    // (SFSafariViewController) via the Capacitor Browser plugin. The sign-in then
    // returns through the app.moneymanifest:// deep link handled below.
    const { data, error } = await sb.auth.signInWithOAuth({
      provider,
      options: { redirectTo: getRedirectUrl(), skipBrowserRedirect: true, queryParams: providerQueryParams(provider) }
    });
    if(error || !data || !data.url){
      console.error('signInWithOAuth failed', error);
      renderLogin('Could not start sign-in: ' + (error ? error.message : 'no sign-in URL returned'));
      return;
    }
    const Browser = nativePlugin('Browser');
    if(!Browser){
      renderLogin('Sign-in needs the Capacitor Browser plugin — see the setup guide.');
      return;
    }
    await Browser.open({ url: data.url, presentationStyle: 'popover' });
    return;
  }
  const { error } = await sb.auth.signInWithOAuth({
    provider,
    options: { redirectTo: getRedirectUrl(), queryParams: providerQueryParams(provider) }
  });
  if(error){
    console.error('signInWithOAuth failed', error);
    renderLogin('Could not start sign-in: ' + error.message);
  }
}

function getRedirectUrl(){
  // Inside the native app this becomes a custom scheme registered in Xcode + Supabase's
  // Auth → URL Configuration → Redirect URLs. In a plain browser it's just this page.
  if(isNativeApp()){
    return 'app.moneymanifest://auth-callback';
  }
  return window.location.origin + window.location.pathname;
}

function renderLoading(msg){
  gate(`<div class="mark">Money Manifest</div><div class="gate-spinner">${escapeHtml(msg||'Loading…')}</div>`);
}

function renderOnboarding(){
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Set up your household</div>
    <button class="onboard-choice" id="choiceCreate">
      <div class="t">Start a new household</div>
      <div class="d">You'll get an invite code to share with your partner.</div>
    </button>
    <button class="onboard-choice" id="choiceJoin">
      <div class="t">Join with an invite code</div>
      <div class="d">Someone already started your household's ledger.</div>
    </button>
    <div class="join-form" id="joinForm">
      <input type="text" id="joinCode" maxlength="8" placeholder="CODE" autocapitalize="characters" autocomplete="off">
      <button class="btn" style="width:100%;" id="joinSubmit">Join household</button>
    </div>
    <div id="onboardError"></div>
  `);
  document.getElementById('choiceCreate').addEventListener('click', createHousehold);
  document.getElementById('choiceJoin').addEventListener('click', ()=>{
    document.getElementById('joinForm').classList.add('show');
  });
  document.getElementById('joinSubmit').addEventListener('click', ()=>{
    const code = document.getElementById('joinCode').value.trim().toUpperCase();
    if(code) joinHousehold(code);
  });
}


// Creating and joining a household go through database functions (see schema.sql).
// The database checks the invite code itself; the app can no longer list households
// or add anyone to a household directly. Each function runs as a single transaction,
// so a half-created household can't be left behind.
function householdRpcError(error, fallback){
  const msg = (error && error.message) || '';
  if(/could not find the function|function .* does not exist|schema cache/i.test(msg))
    return 'The database needs updating — run the security fix SQL in Supabase, then try again.';
  return fallback || msg || 'Something went wrong. Please try again.';
}

async function createHousehold(){
  const { data, error } = await sb.rpc('create_household', { p_categories: JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)) });
  if(error || !data){ showOnboardError(householdRpcError(error, 'Could not set up your household. Please try again.')); return; }
  household = Array.isArray(data) ? data[0] : data;
  await boot();
}

async function joinHousehold(code){
  const { data, error } = await sb.rpc('join_household', { p_code: code });
  if(error || !data){
    const msg = (error && error.message) || '';
    showOnboardError(/No household found/i.test(msg) || !error
      ? 'That code isn\'t valid. Codes expire after 48 hours and work once, so ask for a new one if needed.'
      : /already in a household|household is full/i.test(msg) ? msg
      : householdRpcError(error));
    return;
  }
  household = Array.isArray(data) ? data[0] : data;
  await boot();
}

function showOnboardError(msg){
  const el = document.getElementById('onboardError');
  if(el) el.innerHTML = `<div class="gate-error">${escapeHtml(msg)}</div>`;
}


/* ============================= SCREENS (from the approved prototype) ============================= */
/* ---------- icons: thin 16px line drawings ---------- */
const ICON={insights:'M6 13.5h4M6.4 11.6h3.2M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.8 1 .8 1.6h3.2c0-.6.3-1.2.8-1.6A4 4 0 0 0 8 2.5z',key:'M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7M4 7h8v6.5H4zM8 9.6v1.6',widgets:'M3 3h4.2v4.2H3zM8.8 3H13v4.2H8.8zM3 8.8h4.2V13H3zM8.8 8.8H13V13H8.8z',camera:'M2.5 5.5h2.6l1.1-1.6h3.6l1.1 1.6h2.6v7h-11zM8 7.2a2.1 2.1 0 1 0 0 4.2a2.1 2.1 0 1 0 0-4.2z',habits:'M2.5 13.5h11M3.5 11l3-3.2 2.4 1.8L13 4.5M10.5 4.5H13V7',edit:'M10.8 3.2l2 2L6 12H4v-2zM9.6 4.4l2 2',acct:'M2.5 6.5L8 3l5.5 3.5zM3.5 6.5v5M6 6.5v5M10 6.5v5M12.5 6.5v5M2.5 13h11',home:'M2.5 7.5L8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5V10h-3v3.5H3a.5.5 0 0 1-.5-.5z',map:'M8 2.5a5.5 5.5 0 1 0 5.5 5.5H8zM10 1.5v4.5h4.5A4.5 4.5 0 0 0 10 1.5z',bills:'M4 2.5h8v11l-1.6-1-1.2 1-1.2-1-1.2 1-1.2-1L4 13.5zM6 5.5h4M6 8h4M6 10.5h2.5',spend:'M2 4.5h12v7H2zM2 7h12M4.5 9.5h2.5',pay:'M2.5 5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-10zM2.5 5l7.5-2v2M11 9h.5',save:'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11zM8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z',plan:'M2.5 13.5h11M3.5 8h2v4h-2zM7 5.5h2V12H7zM10.5 3h2v9h-2z',whatif:'M5 2.5v8M5 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M11 6a1.5 1.5 0 1 0 0-3a1.5 1.5 0 1 0 0 3M11 6c0 3-4 3-6 4.5',flow:'M2.5 8h3.5M6 8l2.5-3.5h5M6 8l2.5 3.5h5M12 3l1.5 1.5L12 6M12 10l1.5 1.5L12 13',setup:'M2.5 4.5h6M11 4.5h2.5M2.5 8h2M7 8h6.5M2.5 11.5h7.5M12.5 11.5h1M9.5 3v3M5.5 6.5v3M11 10v3',plus:'M8 3.5v9M3.5 8h9',minus:'M3.5 8h9',close:'M4 4l8 8M12 4l-8 8',check:'M3.5 8.5l3 3 6-6.5',back:'M10 3.5L5.5 8l4.5 4.5',down:'M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10',up:'M8 11V3M4.5 6L8 2.5 11.5 6M3 13.5h10',panel:'M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM6 2.5v11',bank:'M2.5 6.5L8 3l5.5 3.5zM3.5 6.5v5M6 6.5v5M10 6.5v5M12.5 6.5v5M2.5 13h11',copy:'M5.5 5.5h7v8h-7zM3.5 10.5v-8h7',clip:'M4 3.5h8v10H4zM6 2.5h4v2H6z',right:'M6 3.5L10.5 8 6 12.5',warn:'M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.3'};
const ic=(k,s)=>`<svg class="i" viewBox="0 0 16 16"${s?` style="width:${s}px;height:${s}px"`:''}><path d="${ICON[k]}"/></svg>`;
const VIEWS=[['home','Home'],['map','Breakdown'],['bills','Bills'],['acct','Accounts'],['spend','Spending'],['habits','Spending habits'],['pay','Pay'],['save','Savings'],['plan','Forecast'],['insights','Insights'],['whatif','What if'],['flow','Flow'],['widgets','Widgets'],['setup','Settings']];
const VL=Object.fromEntries(VIEWS);
const CATS={};const PCOL=['#EE8FA8','#F6B79C','#C9B3E3','#A9D6EE'];
function applyTheme(){const r=document.documentElement;r.classList.toggle('mm-dark',darkMode());r.style.setProperty('color-scheme',darkMode()?'dark':'light','important');}
const darkMode=()=>S.theme==='dark'||(S.theme==='auto'&&matchMedia('(prefers-color-scheme: dark)').matches);
const TOPC=()=>({bills:'#EE8FA8',save:'#F6B79C',left:'#F7D7A3'});
const uid=()=>uuid();

/* ---------- screen state: the household's data plus this device's preferences ---------- */
const LS=(k,d)=>{try{const v=localStorage.getItem(k);return v===null?d:v;}catch(e){return d;}};
const LSset=(k,v)=>{try{localStorage.setItem(k,v);}catch(e){}};
const S={view:'home',hand:LS('mm-hand','right'),theme:LS('mm-theme','light'),collapsed:LS('mm-collapsed','0')==='1',confirm:null,sheet:null,billMode:LS('mm-billmode','cards'),
 people:[],budgetName:'',expName:'',exp:['expenses','actuals','income','savings','scenarios','categories','people'],
 accounts:[],earners:[],bills:[],actuals:[],widgetOn:false,favs:[],
 qa:{a:'',item:'',c:'EXPENSES',date:'',loc:'',files:[],reading:false,note:''},tagFilter:'',month:'',
 buckets:[],xfer:{freq:{},done:{}},fc:{months:18,inc:0,inf:2},scenarios:[],scenSel:null,
 flow:{data:'budgeted',mode:'category',sel:'income'},
 mfa:{state:'idle'},members:null,widgetDevices:null,trash:null,versions:null,resets:[],myReset:null,mfaJustReset:false,bio:{available:false,label:'Face ID or Touch ID'},canScan:false,canRead:false};

/* ---------- helpers and the live app's money rules ---------- */
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=(v,d)=>(v<0?'−':'')+'$'+Math.abs(v).toLocaleString('en-AU',{minimumFractionDigits:d||0,maximumFractionDigits:d||0});
const sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
const plural=(n,w,many)=>`${n} ${n===1?w:(many||w+'s')}`;
const PPM={fortnightly:2,monthly:1},PPY={fortnightly:26,monthly:12};
const moB=b=>b.f==='yearly'?b.a/12:b.a;                 // bills: monthly or yearly, as in the live app
const incM=e=>e.pay*PPM[e.f];                            // pay: fortnightly counts as two pays a month
const incY=e=>e.pay*PPY[e.f];
const catTotals=(bills=S.bills)=>{const o={};bills.forEach(b=>o[b.c]=(o[b.c]||0)+moB(b));return o;};
const actTotals=()=>{const o={};monthActs().forEach(a=>o[a.c]=(o[a.c]||0)+a.a);return o;};
const peopleNames=()=>S.people.map(p=>p.n);
const shares=b=>{const ps=peopleNames();if(!ps.length)return{};if(ps.includes(b.p))return{[b.p]:1};const o={};ps.forEach(p=>o[p]=1/ps.length);return o;};  // shared bills split evenly
const bucketSplit=b=>{const ps=peopleNames(),st=b.split||{},custom=ps.some(p=>st[p]!==undefined),o={};ps.forEach(p=>o[p]=custom?(+st[p]||0):100/ps.length);return o;};
const isCustomSplit=b=>peopleNames().some(p=>b.split&&b.split[p]!==undefined);
function savingsByPerson(){const t={};peopleNames().forEach(p=>t[p]=0);let un=0;S.buckets.forEach(b=>{const sp=bucketSplit(b);let ps=0;peopleNames().forEach(p=>{t[p]+=b.m*sp[p]/100;ps+=sp[p];});un+=b.m*Math.max(0,100-ps)/100;});return{t,un};}
function expensesByPerson(){const t={};peopleNames().forEach(p=>t[p]=0);S.bills.forEach(b=>{const sh=shares(b);Object.keys(sh).forEach(p=>t[p]+=moB(b)*sh[p]);});return t;}
const curMonth=()=>S.month||TODAY.slice(0,7);
const monthActs=()=>S.actuals.filter(a=>(a.date||'').startsWith(curMonth()));
const monthLabel=()=>parseYmd(curMonth()+'-01').toLocaleDateString('en-AU',{month:'long',year:'numeric'});
const T=()=>{const inc=sum(S.earners,incM),bills=sum(S.bills,moB),save=sum(S.buckets,b=>b.m);return{inc,bills,save,left:inc-bills-save,spent:sum(monthActs(),a=>a.a),have:sum(S.buckets,b=>b.start),goal:sum(S.buckets,b=>b.target)}};
const pColor=(p,i)=>p.c||PCOL[i%PCOL.length];
const personColor=n=>{const i=S.people.findIndex(p=>p.n===n);return i<0?'#D9C4CC':pColor(S.people[i],i);};
const accName=id=>(S.accounts.find(a=>a.id===id)||{}).n||'Not assigned';
const catColor=c=>CATS[c]||defaultCatColor(c);
const allCats=()=>Array.from(new Set([...Object.keys(CATS),...S.bills.map(b=>b.c),...S.actuals.map(a=>a.c)]));
const personFreq=p=>{const f=S.xfer.freq[p];if(f)return f;const e=S.earners.find(x=>x.n.toLowerCase()===p.toLowerCase());return e?e.f:'monthly';};
function transfersByPerson(){const o={};peopleNames().forEach(p=>o[p]={});S.bills.forEach(b=>{if(!b.acc||!S.accounts.some(a=>a.id===b.acc))return;const sh=shares(b);Object.keys(sh).forEach(p=>o[p][b.acc]=(o[p][b.acc]||0)+moB(b)*sh[p]);});return o;}
let today=new Date();let monthName=today.toLocaleDateString('en-AU',{month:'long'});
function refreshToday(){today=new Date();monthName=today.toLocaleDateString('en-AU',{month:'long'});TODAY=ymd(today);}
const light=c=>`color-mix(in srgb,${c} 55%,#fff)`;
const isDark=c=>{if(!/^#/.test(c))return false;const n=parseInt(c.slice(1),16),r=n>>16,g=n>>8&255,b=n&255;return (0.299*r+0.587*g+0.114*b)<150;};
const TAU=Math.PI*2;
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');clearTimeout(toast.h);toast.h=setTimeout(()=>t.classList.remove('show'),2800);}
function setCats(entries){Object.keys(CATS).forEach(k=>delete CATS[k]);entries.forEach(([k,v])=>CATS[k]=v);}

/* Sunburst control: rings sized to scale, tap a segment to zoom in, tap the centre to zoom out */
function Burst(svg,ctr,cfg){
 let stack=[cfg.root],segs=[],anim=0,hot=null;
 const cur=()=>stack[stack.length-1];
 const val=n=>n.value||0;
 function layout(node){const out=[];const kids=(node.children||[]).filter(k=>val(k)>0);const tot=sum(kids,val)||1;let a=0;
  kids.forEach(ch=>{const sp=val(ch)/tot*TAU;out.push({n:ch,d:1,a0:a,a1:a+sp,p:null});
   const gk=(ch.children||[]).filter(k=>val(k)>0);const t2=sum(gk,val)||1;let b=a;gk.forEach(g=>{const s2=val(g)/t2*sp;out.push({n:g,d:2,a0:b,a1:b+s2,p:ch});b+=s2;});a+=sp;});return out;}
 function geo(){const W=svg.clientWidth,H=svg.clientHeight,R=Math.min(W,H)/2-2;const f=cfg.radii||[.34,.66,1];const full=!segs.some(x=>x.d===2);return{W,H,cx:W/2,cy:H/2,R,r:[R*f[0],full?R:R*f[1],R*f[2]]};}
 function arc(g,a0,a1,ri,ro){if(a1-a0>=TAU-1e-3)a1=a0+TAU-1e-3;const p=(a,r)=>`${(g.cx+r*Math.sin(a)).toFixed(2)} ${(g.cy-r*Math.cos(a)).toFixed(2)}`;const L=(a1-a0)>Math.PI?1:0;return `M${p(a0,ro)}A${ro} ${ro} 0 ${L} 1 ${p(a1,ro)}L${p(a1,ri)}A${ri} ${ri} 0 ${L} 0 ${p(a0,ri)}Z`;}
 function label(g,s,a0,a1,ri,ro,op){const n=s.n;const m=(a0+a1)/2,rm=(ri+ro)/2,len=(a1-a0)*rm,th=ro-ri;
  const aw=Math.abs(Math.cos(m))*len+Math.abs(Math.sin(m))*th,ah=Math.abs(Math.sin(m))*len+Math.abs(Math.cos(m))*th;
  const x=g.cx+rm*Math.sin(m),y=g.cy-rm*Math.cos(m);const tc=n.tc||'#3A1F28';
  let out='';
  if(n.icon){const lab=th>=44&&len>50;if(len>36&&th>30)out+=`<g transform="translate(${x-11} ${y-(lab?19:11)}) scale(1.375)" stroke="${tc}" fill="none" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"><path d="${ICON[n.icon]}"/></g>`;if(lab)out+=`<text x="${x}" y="${y+15}" text-anchor="middle" fill="${tc}" opacity="${op}">${esc(n.label)}</text>`;return out;}
  let t=n.label;let w=t.length*6.6+10;if(w>aw-4){t=t.split(' ')[0];w=t.length*6.6+10;}if(w>aw-4||ah<20)return '';
  return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" fill="${tc}" opacity="${op}">${esc(t)}</text>`;}
 function draw(map){const g=geo();if(!g.W)return;let h='',t='';
  segs.forEach((s,k)=>{const m=map?map(s,g):{a0:s.a0,a1:s.a1,ri:g.r[s.d-1]+(s.d===1?2:1),ro:g.r[s.d],op:1};if(m.op<=0.01||m.a1-m.a0<0.002)return;
   const fill=s.n.fill||(s.d===2&&!s.n.keep?light(s.n.color):s.n.color);
   h+=`<path class="seg${hot===k?' hot':''}" data-k="${k}" d="${arc(g,m.a0,m.a1,m.ri,m.ro)}" fill="${fill}" opacity="${m.op}"><title>${esc(s.n.label)} ${s.n.sub?esc(s.n.sub):''}</title></path>`;t+=label(g,s,m.a0,m.a1,m.ri,m.ro,m.op);});
  svg.innerHTML=h+t;const d=2*g.r[0]-6;ctr.style.width=ctr.style.height=d+'px';}
 function center(n){const node=n||cur();if(cfg.valueOnly){ctr.innerHTML=`<b class="num">${esc(node.big||'')}</b>`;ctr.setAttribute('aria-label',(!n&&stack.length>1?'Back to '+stack[stack.length-2].label+'. ':'')+node.label+' '+(node.big||''));return;}ctr.innerHTML=`<small>${esc(node.label)}</small>${node.big?`<b class="num">${esc(node.big)}</b>`:''}${!n&&stack.length>1?`<em>${cfg.backText||'Tap to go back'}</em>`:(node.hint?`<em>${esc(node.hint)}</em>`:'')}`;ctr.setAttribute('aria-label',!n&&stack.length>1?'Back to '+stack[stack.length-2].label:node.label);}
 const ease=t=>1-Math.pow(1-t,3);
 function run(map,done){cancelAnimationFrame(anim);if(reduce){draw();done&&done();return;}const t0=performance.now(),D=380;const step=now=>{const e=ease(Math.min(1,(now-t0)/D));draw((s,g)=>map(s,g,e));if(e<1)anim=requestAnimationFrame(step);else{draw();done&&done();}};anim=requestAnimationFrame(step);}
 const lerp=(a,b,e)=>a+(b-a)*e;
 function zoomIn(s){const old={a0:s.a0,a1:s.a1,d:s.d};if(s.d===2)stack.push(s.p);stack.push(s.n);segs=layout(s.n);center();cfg.onChange&&cfg.onChange(stack);
  const k=(old.a1-old.a0)/TAU;
  run((x,g,e)=>{const a0=lerp(old.a0+x.a0*k,x.a0,e),a1=lerp(old.a0+x.a1*k,x.a1,e);
   const fromRi=x.d===1?g.r[old.d]:g.r[2]*1.0,fromRo=x.d===1?g.r[Math.min(2,old.d+1)]:g.r[2]*1.25;
   return{a0,a1,ri:lerp(fromRi,g.r[x.d-1]+(x.d===1?2:1),e),ro:lerp(fromRo,g.r[x.d],e),op:x.d===2?e:1};});}
 function zoomOut(){if(stack.length<2)return;const child=stack.pop();segs=layout(cur());const s=segs.find(x=>x.n===child&&x.d===1)||{a0:0,a1:TAU};center();cfg.onChange&&cfg.onChange(stack);
  const Z=a=>Math.max(0,Math.min(TAU,(a-s.a0)/(s.a1-s.a0)*TAU));
  run((x,g,e)=>{const inside=x.n===child||x.p===child;const a0=lerp(inside?Z(x.a0):(x.a0<s.a0?0:TAU),x.a0,e),a1=lerp(inside?Z(x.a1):(x.a1<=s.a0?0:TAU),x.a1,e);
   const ri=g.r[x.d-1]+(x.d===1?2:1),ro=g.r[x.d];
   if(x.d===2&&inside)return{a0,a1,ri:lerp(g.r[0]+2,ri,e),ro:lerp(g.r[1],ro,e),op:1};
   if(x.d===1)return{a0,a1,ri:lerp(g.r[0]*.6,ri,e),ro:lerp(g.r[0],ro,e),op:inside?1:e};
   return{a0,a1,ri,ro,op:e};});}
 function tap(s){if(s.n.children&&s.n.children.some(c=>val(c)>0))zoomIn(s);else cfg.onLeaf&&cfg.onLeaf(s.n);}
 svg.addEventListener('click',e=>{const p=e.target.closest('path.seg');if(p)tap(segs[+p.dataset.k]);});
 svg.addEventListener('pointerover',e=>{const p=e.target.closest('path.seg');if(p&&e.pointerType==='mouse'){hot=+p.dataset.k;const n=segs[hot].n;center(n);}});
 svg.addEventListener('pointerleave',()=>{hot=null;center();});
 ctr.addEventListener('click',()=>{if(stack.length>1)zoomOut();else cfg.onCentre&&cfg.onCentre();});
 const ro=new ResizeObserver(()=>draw());ro.observe(svg);
 for(const key of (cfg.path||[]).slice(1)){const nx=(cur().children||[]).find(c=>c.key===key);if(nx&&nx.children&&nx.children.some(c=>val(c)>0))stack.push(nx);else break;}
 segs=layout(cur());center();
 return{stack:()=>stack,go:i=>{while(stack.length>i+1)stack.pop();segs=layout(cur());center();draw();cfg.onChange&&cfg.onChange(stack);},tapChild:i=>{const s=segs.filter(x=>x.d===1)[i];s&&tap(s);},redraw:()=>draw(),setRoot:r=>{const path=stack.map(n=>n.key);stack=[r];for(const key of path.slice(1)){const nx=(cur().children||[]).find(c=>c.key===key);if(nx&&nx.children)stack.push(nx);else break;}segs=layout(cur());center();draw();cfg.onChange&&cfg.onChange(stack);}};
}


/* ---------- shared bits ---------- */
function top(title,meta,sub){return `<header class="top glass hasback"><button class="ptog" data-drawer aria-label="Open menu">${ic('panel',17)}</button><h1>${title}<small>${sub||esc(S.budgetName)}</small></h1>${meta?`<div class="meta">${meta}</div>`:''}</header><h2 class="ph">${title}</h2>`;}
const minis=items=>`<div class="minis">${items.map(([l,v,col])=>`<div class="mini"><small>${l}</small><b class="num"${col?` style="color:${col}"`:''}>${v}</b></div>`).join('')}</div>`;
const head=(t,hint)=>`<div class="sec"><span class="h">${t}</span>${hint?`<span>${hint}</span>`:''}</div>`;
const callout=(kind,text)=>`<div class="callout ${kind}">${kind==='warn'?ic('warn',16):''}<span>${text}</span></div>`;
function statusCallout(){const l=T().left;if(l<-0.004)return callout('warn',`Over budget by ${money(-l)} a month. Bills and savings add up to more than your income.`);if(l>0.004)return callout('good',`${money(l)} a month left over after bills and savings.`);return callout('neutral','Every dollar of income is allocated.');}

/* ---------- Home: greeting, status, where income goes, to transfer, every section ---------- */
function vHome(){const t=T(),TOP=TOPC(),h=today.getHours();const hello=h<12?'Good morning':h<18?'Good afternoon':'Good evening';
 const due=S.bills.filter(b=>!b.done).slice(0,4);const parts=[['Bills',t.bills,TOP.bills],['Savings',t.save,TOP.save],['Left over',Math.max(0,t.left),TOP.left]];
 const done=S.bills.filter(b=>b.done).length;
 const tiles=[['map','Breakdown',`${money(t.bills)}/mo across ${plural(Object.keys(catTotals()).length,'category','categories')}`],['bills','Bills',`${money(t.bills)}/mo · ${plural(S.bills.length,'bill')} · ${done} done`],['acct','Accounts',`${plural(S.accounts.length,'account')} · transfers by person`],['spend','Spending',S.actuals.length?`${money(t.spent)} in ${monthName}`:'No spending entered yet'],['habits','Spending habits','By category, week and tag'],['pay','Pay',`${money(t.inc)}/mo`],['save','Savings',`${money(t.save)}/mo · ${plural(S.buckets.length,'goal')}`],['plan','Forecast',`${S.fc.months}-month outlook`],['whatif','What if',S.scenarios.length?`${plural(S.scenarios.length,'scenario')} saved`:'Test a what-if budget'],['flow','Flow','Every dollar, start to finish'],['setup','Settings',`${plural(S.people.length,'person','people')} · ${plural(S.accounts.length,'account')}`]];
 const fresh=!S.earners.length&&!S.bills.length;const I=t.inc||1;
 return top(hello,`<b class="num">${money(t.left)}</b>left over`,`${esc(S.budgetName)} · ${monthName}`)+insightsButton()+myResetNotice()+resetRequestsBlock()+pendingMembersNotice()+(S.mfaJustReset?callout('warn','Two-step sign-in was reset for your account. <button class="lnk" data-go="setup">Set it up again in Settings</button> to keep it protected.'):'')+(fresh?callout('neutral','A fresh start. Add everyone\'s pay under <b>Pay</b>, then your bills under <b>Bills</b>. Or load sample data in <b>Settings</b> to look around.'):statusCallout())+`<div class="homegrid"><div><div class="canvas">${head(`Where ${money(t.inc)} income goes`,'a month')}<div class="sbar">${parts.map(([n,v,c])=>`<i style="width:${v/I*100}%;background:${c}"></i>`).join('')}</div><div class="rows" style="margin-top:6px">${parts.map(([n,v,c])=>`<div class="rowb" style="cursor:default"><i style="background:${c}"></i><span>${n}</span><b class="num">${money(v)}</b><span class="pct num">${Math.round(v/I*100)}%</span></div>`).join('')}</div></div>
 <div class="stats" style="margin-top:12px"><button class="stat" data-go="spend"><small>Spent in ${esc(monthName)}</small><b class="num">${money(t.spent)}</b></button><button class="stat" data-go="save"><small>Saved</small><b class="num">${money(t.have)}</b></button><button class="stat" data-go="bills"><small>Bills done</small><b class="num">${done} of ${S.bills.length}</b></button></div></div>
 <div>${head('To transfer',`${S.bills.filter(b=>!b.done).length} not actioned`)}<div class="list one">${due.map(b=>billRow(b)).join('')||'<p class="empty">Everything is ticked off.</p>'}</div></div></div>
 ${head('Go to')}<div class="tiles">${tiles.map(([k,l,f])=>`<button class="tile" data-go="${k}"><span class="ti">${ic(k,20)}</span><b>${l}</b><small>${f}</small></button>`).join('')}</div>`;}

/* ---------- Breakdown (the live Overview): ring, largest commitments, monthly balance ---------- */
function homeTree(){const t=T(),TOP=TOPC();const byCat={};S.bills.forEach(b=>(byCat[b.c]=byCat[b.c]||[]).push(b));
 const cats=Object.keys(byCat).sort((a,b)=>sum(byCat[b],moB)-sum(byCat[a],moB)).map(c=>{const v=sum(byCat[c],moB);return{key:'c-'+c,label:cn(c),value:v,big:money(v),color:catColor(c),fill:catColor(c),keep:true,hint:'a month',children:byCat[c].map(b=>({key:b.id,label:b.n,value:moB(b),big:money(moB(b)),color:catColor(c),leaf:{kind:'bill',id:b.id}}))}});
 return{key:'root',label:`${monthName} income`,big:money(t.inc),hint:'Tap a ring to zoom in',value:t.inc,children:[
  {key:'bills',label:'Bills',value:t.bills,big:money(t.bills),color:TOP.bills,hint:'a month',children:cats},
  {key:'save',label:'Savings',value:t.save,big:money(t.save),color:TOP.save,hint:'a month',children:S.buckets.map(b=>({key:b.id,label:b.n,value:b.m,big:money(b.m),color:TOP.save,leaf:{kind:'goal',id:b.id}}))},
  {key:'left',label:'Left over',value:Math.max(0,t.left),big:money(t.left),color:TOP.left,leaf:{go:'flow'}}]};}
let home=null;
function leaf(n){if(!n.leaf)return;if(n.leaf.go)return go(n.leaf.go);openSheet(n.leaf.kind,n.leaf.id);}
function homeSide(stack){const node=stack[stack.length-1];const kids=(node.children||[]).filter(k=>k.value>0);const tot=sum(kids,k=>k.value)||1;
 $('crumbs').innerHTML=stack.map((n,i)=>i<stack.length-1?`<button data-crumb="${i}">${esc(n.label)}</button>›`:`<span>${esc(n.label)}</span>`).join(' ');
 $('rows').innerHTML=kids.map((k,i)=>`<button class="rowb" data-child="${i}"><i style="background:${k.fill||k.color}"></i><span>${esc(k.label)}</span><b class="num">${money(k.value)}</b><span class="pct num">${Math.round(k.value/tot*100)}%</span></button>`).join('');}
function vMap(){const t=T(),TOP=TOPC();const topItems=[...S.bills].sort((a,b)=>moB(b)-moB(a)).slice(0,8);const bal=[['Income',t.inc,TOP.bills],['Bills',t.bills,'#C8C2CC'],['Savings',t.save,TOP.save]];const mx=Math.max(t.inc,t.bills+t.save,1);
 return top('Breakdown',`<b class="num">${money(t.inc)}</b>income`,'Where the month\'s money goes')+`<div class="homegrid"><div class="canvas"><div class="burst" id="hburst"><svg id="hsvg" role="img" aria-label="Where this month's income goes"></svg><button class="ctr" id="hctr"></button></div><div class="crumbs" id="crumbs"></div></div>
 <div><div class="hud" style="padding:4px 8px"><div class="rows" id="rows"></div></div><p class="note" style="margin:10px 4px 0">Tap a segment or a row to zoom in, tap the centre to zoom out. Tapping a single bill or goal opens its editor.</p>
 ${head('Largest commitments','monthly equivalent')}<div class="hud" style="padding:4px 8px"><div class="rows">${topItems.map(b=>`<button class="rowb" data-edit="bill" data-id="${esc(b.id)}"><i style="background:${catColor(b.c)}"></i><span>${esc(b.n)} <small class="soft">· ${esc(cn(b.c))}</small></span><b class="num">${money(moB(b))}</b><span></span></button>`).join('')}</div></div>
 ${head('Monthly balance')}<div class="canvas">${bal.map(([n,v,c])=>`<div class="hbar"><span>${n}</span><div><i style="width:${v/mx*100}%;background:${c}"></i></div><b class="num">${money(v)}</b></div>`).join('')}</div></div></div>
 <p class="note">Ring sizes and bars are to scale.</p>`;}

/* ---------- Bills (the live Expenses): accounts and transfers, bills by category ---------- */
function billCard(b){const m=moB(b);return `<div class="hud card"><button class="open" data-edit="bill" data-id="${esc(b.id)}" aria-label="Edit ${esc(b.n)}"><span class="dot"><i style="background:${catColor(b.c)}"></i></span><span><b>${esc(b.n)}</b><small>${b.f==='yearly'?'Yearly':'Monthly'} · ${esc(b.p)} · ${esc(accName(b.acc))}</small></span><span class="amt num">${money(b.a,b.a%1?2:0)}${b.f==='yearly'?`<small>${money(m)}/mo</small>`:''}</span></button><button class="tick" data-tick="${esc(b.id)}" aria-pressed="${b.done}" aria-label="Mark ${esc(b.n)} as done">${ic('check',18)}</button></div>`;}
function accountsPanel(){const by=transfersByPerson();const anyDone=S.bills.some(b=>b.done)||Object.values(S.xfer.done).some(Boolean);
 const summ=id=>{const it=S.bills.filter(b=>(b.acc||'')===id);return{m:sum(it,moB),n:it.length,d:it.filter(b=>b.done).length};};
 const row=(a,s)=>`<div class="acct">${a?`<input type="text" value="${esc(a.n)}" data-accname="${esc(a.id)}" aria-label="Account name"><input type="text" value="${esc(a.d)}" data-accdet="${esc(a.id)}" placeholder="Details (optional)" aria-label="Account details">`:`<b class="soft">Not assigned</b><span></span>`}<span class="num">${money(s.m,2)}<small> /mo</small></span><span class="prog${s.n&&s.d===s.n?' ok':''}">${s.n?`${s.d} of ${s.n} done`:'No bills'}</span>${a?`<button class="iconb" data-accdel="${esc(a.id)}" aria-label="Remove ${esc(a.n)}">${ic('close',14)}</button>`:'<span></span>'}</div>`;
 const un=summ('');
 const cards=S.people.map((p,i)=>{const f=personFreq(p.n),div=PPM[f],lines=S.accounts.filter(a=>(by[p.n][a.id]||0)>0.004);const tot=sum(lines,a=>by[p.n][a.id]/div);
  return `<div class="xfer"><div class="xh"><i style="background:${pColor(p,i)}"></i><b>${esc(p.n)}</b><div class="seg2 sm"><button data-xfreq="${esc(p.n)}" data-v="fortnightly" aria-pressed="${f==='fortnightly'}">Fortnightly</button><button data-xfreq="${esc(p.n)}" data-v="monthly" aria-pressed="${f==='monthly'}">Monthly</button></div></div>
  ${lines.map(a=>{const k=p.n+'|'+a.id,d=!!S.xfer.done[k];return `<button class="xl${d?' done':''}" data-xdone="${esc(k)}" aria-pressed="${d}"><span class="box">${ic('check',12)}</span><span>${esc(a.n)}</span><b class="num">${money(by[p.n][a.id]/div,2)}</b></button>`;}).join('')||'<p class="empty">Nothing to transfer.</p>'}
  ${lines.length?`<div class="xt"><span>Total per ${f==='fortnightly'?'fortnight':'month'}</span><b class="num">${money(tot,2)}</b></div>`:''}</div>`;}).join('');
 return `<section class="canvas">${head('Bank accounts','Nominate an account for each bill in Bills, then tick them off as they\'re paid')}
  ${S.accounts.length?`<div class="accts">${S.accounts.map(a=>row(a,summ(a.id))).join('')}${un.n?row(null,un):''}</div>`:'<p class="empty">No accounts yet. Add one below, e.g. "Bills account" or "Mortgage offset".</p>'}
  <div class="addrow"><input type="text" id="new-acc" placeholder="New account name" aria-label="New account name"><button class="chip" data-a="add-acc">${ic('plus',14)} Add account</button>${anyDone?(S.confirm==='untick'?`<button class="chip warn" data-a="untick-yes">Clear all ticks</button><button class="chip" data-a="cancel">Keep</button>`:`<button class="chip" data-a="untick" style="margin-left:auto">Untick all</button>`):''}</div>
  ${S.confirm==='untick'?'<p class="hintp" style="margin-top:6px">Clears every Done and Transferred tick, e.g. at the start of a new pay cycle.</p>':''}
  ${S.confirm&&S.confirm.acc?`<div class="confirm">Remove "${esc(accName(S.confirm.acc))}"? ${plural(S.bills.filter(b=>b.acc===S.confirm.acc).length,'bill')} nominated to it will become "not assigned".<div><button class="chip warn" data-a="accdel-yes">Remove</button><button class="chip" data-a="cancel">Cancel</button></div></div>`:''}
  </section>${S.accounts.length&&S.people.length?`<section class="canvas" style="margin-top:12px">${head('Transfers by person','Shared bills are split evenly; personal bills go to that person')}<div class="xgrid">${cards}</div></section>`:(S.accounts.length?'<p class="note">Add people in Settings to see how much each person should transfer.</p>':'')}`;}
function vAcct(){const by=transfersByPerson();const tot=sum(S.bills.filter(b=>b.acc&&S.accounts.some(a=>a.id===b.acc)),moB);
 const groups=[...S.accounts.map(a=>[a.id,a.n]),['','Not assigned']].map(([id,n])=>{const it=S.bills.filter(b=>(b.acc||'')===id);if(!it.length)return '';return `<section class="group"><div class="gh"><span class="ti2">${ic('acct',14)}</span><b>${esc(n)}</b><span class="num">${money(sum(it,moB))} /mo · ${it.filter(b=>b.done).length} of ${it.length} done</span></div><div class="list">${it.map(b=>billRow(b)).join('')}</div></section>`;}).join('');
 return top('Accounts',`<b class="num">${money(tot)}</b>a month`,'Bank accounts and transfers')+accountsPanel()+`${head('Bills by account','Tap a bill to change its account')}${groups}`;}
/* Bills: every field edits in place; the pencil opens the full editor */
const opt=(v,l,cur)=>`<option value="${esc(v)}"${String(v)===String(cur)?' selected':''}>${esc(l)}</option>`;
const selFreq=(b,x='')=>`<select class="isel" data-bf="f" data-id="${esc(b.id)}"${x} aria-label="How often">${opt('monthly','Monthly',b.f)}${opt('yearly','Yearly',b.f)}</select>`;
const selWho=(b,x='')=>`<select class="isel" data-bf="p" data-id="${esc(b.id)}"${x} aria-label="Who">${[['All','All'],...S.people.map(p=>[p.n,p.n])].map(([v,l])=>opt(v,l,b.p)).join('')}</select>`;
const selAcc=b=>`<select class="isel" data-bf="acc" data-id="${esc(b.id)}" aria-label="Account">${[['','Not assigned'],...S.accounts.map(a=>[a.id,a.n])].map(([v,l])=>opt(v,l,b.acc)).join('')}</select>`;
function billRow(b,sc){const x=sc?' data-sc="1"':'';return `<div class="hud card brow${sc?' srow2':''}"><span class="dot"><i style="background:${catColor(b.c)}"></i></span><span class="bmain"><input type="text" class="ifield iname" value="${esc(b.n)}" data-bf="n" data-id="${esc(b.id)}"${x} aria-label="Item name"><span class="bmeta">${selFreq(b,x)}<i>·</i>${selWho(b,x)}${sc?'':`<i>·</i>${selAcc(b)}`}</span></span><span class="bamt"><span class="cur">$</span><input type="text" class="ifield iamt num" inputmode="decimal" value="${b.a}" data-bf="a" data-id="${esc(b.id)}"${x} aria-label="Amount for ${esc(b.n)}" style="width:calc(${String(b.a).length}ch + 10px)">${b.f==='yearly'?`<small>${money(moB(b))}/mo</small>`:''}</span>${sc?'':`<button class="tick" data-tick="${esc(b.id)}" aria-pressed="${b.done}" aria-label="Mark ${esc(b.n)} as done">${ic('check',16)}</button>`}<button class="iconb" data-edit="${sc?'sbill':'bill'}" data-id="${esc(b.id)}" aria-label="Edit all details for ${esc(b.n)}" title="Edit all details">${ic('edit',15)}</button></div>`;}

const fitCtx=document.createElement('canvas').getContext('2d');
function fitSelects(){if(CSS.supports&&CSS.supports('field-sizing','content'))return;document.querySelectorAll('select.isel').forEach(s=>{fitCtx.font=getComputedStyle(s).font;const o=s.options[s.selectedIndex];s.style.width=Math.ceil(fitCtx.measureText(o?o.text:'').width+12)+'px';});}
document.addEventListener('input',e=>{const t=e.target;if(t.classList&&t.classList.contains('iamt'))t.style.width=`calc(${t.value.length}ch + 10px)`;},true);
function billField(t){const list=t.dataset.sc?(scen()||{bills:[]}).bills:S.bills;const b=list.find(x=>x.id===t.dataset.id);if(!b)return;const k=t.dataset.bf;
 if(k==='n'){const v=t.value.trim();if(!v){t.value=b.n;return;}b.n=v;}
 else if(k==='a'){const v=parseFloat(t.value.replace(/[^0-9.]/g,''));if(isNaN(v)||v<0){t.value=b.a;return;}b.a=Math.round(v*100)/100;}
 else b[k]=t.value;
 setTimeout(render,0);}
function catGroups(bills,scope){const tot=catTotals(bills);const cats=Array.from(new Set([...Object.keys(CATS),...bills.map(b=>b.c)])).sort((a,b)=>(tot[b]||0)-(tot[a]||0));const wide=matchMedia('(min-width:900px)').matches&&S.billMode==='table'&&scope==='live';
 return cats.map(c=>{const items=bills.filter(b=>b.c===c);return `<section class="group"><div class="gh"><i style="background:${catColor(c)}"></i>${scope==='live'?`<input type="text" value="${esc(cn(c))}" data-catren="${esc(c)}" aria-label="Category name">`:`<b>${esc(cn(c))}</b>`}<span class="num">${money(tot[c]||0)} /mo</span>${scope==='live'?`<button class="iconb" data-catdel="${esc(c)}" aria-label="Remove ${esc(cn(c))}">${ic('close',14)}</button>`:''}</div>
  ${wide?`<div class="canvas tblwrap"><table class="itbl"><thead><tr><th>Item</th><th>Who</th><th>How often</th><th class="r">Amount</th><th class="r">Monthly</th><th>Account</th><th>Done</th><th></th></tr></thead><tbody>${items.map(b=>`<tr><td><input type="text" class="ifield" value="${esc(b.n)}" data-bf="n" data-id="${esc(b.id)}" aria-label="Item name"></td><td>${selWho(b)}</td><td>${selFreq(b)}</td><td class="r"><input type="text" class="ifield iamt num" inputmode="decimal" value="${b.a}" data-bf="a" data-id="${esc(b.id)}" aria-label="Amount"></td><td class="r num">${money(moB(b),2)}</td><td>${selAcc(b)}</td><td><button class="tick" data-tick="${esc(b.id)}" aria-pressed="${b.done}" aria-label="Mark ${esc(b.n)} as done">${ic('check',14)}</button></td><td><button class="iconb" data-edit="bill" data-id="${esc(b.id)}" aria-label="Edit all details for ${esc(b.n)}" title="Edit all details">${ic('edit',14)}</button></td></tr>`).join('')||'<tr><td colspan="8" class="empty">No items in this category yet.</td></tr>'}</tbody></table></div>`
  :`<div class="list">${items.map(b=>billRow(b,scope!=='live')).join('')||'<p class="empty">No items in this category yet.</p>'}</div>`}
  <button class="add sm" data-edit="${scope==='live'?'bill':'sbill'}" data-id="" data-cat="${esc(c)}">${ic('plus',16)} Add item to ${esc(cn(c))}</button></section>`;}).join('');}
function vBills(){const t=T();const done=S.bills.filter(b=>b.done).length;
 return top('Bills',`<b class="num">${money(t.bills)}</b>a month`,`${plural(S.bills.length,'bill')} · ${done} done`)+`<button class="hud linkcard" data-go="acct"><span class="dot">${ic('acct',16)}</span><span><b>Accounts and transfers</b><small>${plural(S.accounts.length,'account')} · ${plural(S.bills.filter(b=>!b.acc).length,'bill')} not assigned · what each person transfers</small></span>${ic('right',16)}</button>`+
 `<div class="row2">${head('By category','Amounts at the frequency each bill arrives; monthly worked out for you')}<div class="seg2 wideonly" style="max-width:200px"><button data-mode="cards" aria-pressed="${S.billMode==='cards'}">Cards</button><button data-mode="table" aria-pressed="${S.billMode==='table'}">Table</button></div></div>
 ${catGroups(S.bills,'live')}${S.confirm&&S.confirm.cat?catConfirm():''}<div class="addrow"><input type="text" id="new-cat-b" placeholder="New category name" aria-label="New category"><button class="chip" data-a="add-cat-b">${ic('plus',14)} Add category</button></div>`;}
function catConfirm(){const c=S.confirm.cat,n=S.actuals.filter(a=>a.c===c).length;return `<div class="confirm">"${esc(cn(c))}" has ${plural(n,'spending entry','spending entries')}. Move ${n===1?'it':'them'} to Unsorted and delete the category?<div><button class="chip warn" data-a="cat-del-yes">Move and delete</button><button class="chip" data-a="cancel">Cancel</button></div></div>`;}

/* ---------- Spending (the live Actual): budget vs actual, entries, import, paste ---------- */
/* ---------- Spending: quick add, receipt reading, transactions with tags and attachments ---------- */
const pad2=n=>String(n).padStart(2,'0');
const ymd=d=>`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
const parseYmd=s=>{const [y,m,d]=String(s||'').split('-').map(Number);return y?new Date(y,m-1,d):new Date();};
let TODAY=ymd(today);
const fmtDate=s=>parseYmd(s).toLocaleDateString('en-AU',{weekday:'short',day:'numeric',month:'short',year:'numeric'});
const fmtShort=s=>{if(s===TODAY)return 'Today';const y=new Date(today);y.setDate(y.getDate()-1);if(s===ymd(y))return 'Yesterday';return parseYmd(s).toLocaleDateString('en-AU',{day:'numeric',month:'short'});};
const allTags=()=>Array.from(new Set(S.actuals.flatMap(a=>a.tags||[]))).sort();
function txCard(a){const meta=[fmtShort(a.date),cn(a.c),a.loc].filter(Boolean).map(esc).join(' · ');return `<div class="hud card txc"><span class="dot"><i style="background:${catColor(a.c)}"></i></span><span class="txm"><b>${esc(a.item||'No description')}</b><small>${meta}${(a.files||[]).length?` · ${ic('clip',11)} ${a.files.length}`:''}</small>${(a.tags||[]).length?`<span class="tags">${a.tags.map(t=>`<span class="tg">${esc(t)}</span>`).join('')}</span>`:''}</span><span class="amt num">${money(a.a,2)}</span><button class="iconb" data-edit="actual" data-id="${esc(a.id)}" aria-label="Edit ${esc(a.item||'transaction')}" title="Edit">${ic('edit',15)}</button></div>`;}
function monthNav(){return `<div class="mnav"><button class="iconb" data-mon="-1" aria-label="Previous month">${ic('back',14)}</button><b>${esc(monthLabel())}</b><button class="iconb" data-mon="1" aria-label="Next month"${curMonth()>=TODAY.slice(0,7)?' disabled':''}>${ic('right',14)}</button>${curMonth()!==TODAY.slice(0,7)?`<button class="chip" data-mon="0">This month</button>`:''}</div>`;}
function vSpend(){const t=T();const q=S.qa;const tf=S.tagFilter;if(!CATS[q.c])q.c=CATS.EXPENSES?'EXPENSES':(allCats()[0]||'EXPENSES');
 const list=monthActs().filter(a=>!tf||(a.tags||[]).includes(tf)).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||b.a-a.a);
 const groups={};list.forEach(a=>(groups[a.date||'']=groups[a.date||'']||[]).push(a));
 return top('Spending',`<b class="num">${money(t.spent)}</b>spent`,'Add and review transactions')+monthNav()+
 `<section class="canvas qa">${head('Quick add','Cost, description and category. Edit later for the rest.')}
  <div class="qarow"><label class="qamt"><span class="pre">$</span><input type="text" inputmode="decimal" id="qa-a" value="${esc(q.a)}" placeholder="0.00" aria-label="Cost"></label><input type="text" id="qa-item" value="${esc(q.item)}" placeholder="Description, e.g. Woolworths" aria-label="Description"><select id="qa-c" class="qasel" aria-label="Category">${allCats().map(c=>opt(c,cn(c),q.c)).join('')}</select><button class="pbtn" data-a="qa-add">${ic('plus',14)} Add</button></div>
  <div class="qascan">${S.canScan?`<button class="chip${q.reading?' busy':''}" data-a="scan"${q.reading?' disabled':''}>${ic('camera',14)} ${q.reading?'Reading receipt…':'Scan a receipt'}</button><label class="chip filechip">${ic('up',14)} Read a photo or PDF<input type="file" id="qa-scan" accept="image/*,application/pdf"></label>`:`<label class="chip filechip${q.reading?' busy':''}">${ic('camera',14)} ${q.reading?'Reading receipt…':(S.canRead?'Scan a receipt':'Photo of a receipt')}<input type="file" id="qa-scan" accept="image/*,application/pdf" capture="environment"${q.reading?' disabled':''}></label>`}<label class="chip filechip">${ic('clip',14)} Attach a PDF or photo<input type="file" id="qa-file" accept="image/*,application/pdf"></label>${q.files.length?`<span class="hintp" style="margin:0">${ic('clip',11)} ${esc(q.files.map(f=>f.name).join(', '))} will be attached</span>`:''}</div>
  ${q.note?`<p class="hintp" style="margin:8px 0 0">${esc(q.note)}</p>`:''}</section>
 ${head('Transactions',`${plural(list.length,'transaction')} · ${money(sum(list,a=>a.a),2)}`)}
 ${allTags().length?`<div class="chips">${['',...allTags()].map(g=>`<button class="chip" data-tagf="${esc(g)}" aria-pressed="${(tf||'')===g}">${g?'#'+esc(g):'All'}</button>`).join('')}</div>`:''}
 ${!list.length&&S.actuals.length?`<p class="empty">No transactions in ${esc(monthLabel())}${tf?' with #'+esc(tf):''}.</p>`:''}${Object.keys(groups).map(dt=>`<div class="dgh"><span>${dt?esc(fmtDate(dt)):'No date'}</span><span class="num">${money(sum(groups[dt],a=>a.a),2)}</span></div><div class="list one">${groups[dt].map(txCard).join('')}</div>`).join('')||(S.actuals.length?'':'<p class="empty">No transactions yet. Use Quick add above.</p>')}
 <button class="add" data-edit="actual" data-id="" style="margin-top:10px">${ic('plus',16)} Add a transaction with all details</button>
 <div class="homegrid" style="margin-top:6px"><div>${head('Import')}<div class="canvas io"><b>Import a bank statement</b><p>Upload a .csv or .xlsx export from your bank. Debits come in as Unsorted with their dates; assign a category to each.</p><label class="chip filechip">${ic('up',14)} Choose file<input type="file" id="f-bank" accept=".csv,.xlsx,.xls"></label></div></div>
 <div>${head('Paste from a spreadsheet','Category, description, amount on each line')}<div class="canvas"><textarea id="paste" rows="3" placeholder="Groceries&#9;Woolworths&#9;85.40&#10;Bills&#9;Electricity&#9;150"></textarea><button class="chip" data-a="paste" style="margin-top:8px">${ic('clip',14)} Add pasted rows</button></div></div></div>`;}

/* ---------- Widgets: preview of the iPhone, iPad and Mac widgets ---------- */
function wTop(){const t=T(),pct=Math.min(1,t.spent/(t.bills||1));return{t,pct};}
function wCats(){const n={};S.actuals.forEach(a=>n[a.c]=(n[a.c]||0)+1);return allCats().sort((a,b)=>(n[b]||0)-(n[a]||0)).slice(0,4);}
const wRing=(p,sz)=>{const r=sz/2-4,C=2*Math.PI*r;return `<svg width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" aria-hidden="true"><circle cx="${sz/2}" cy="${sz/2}" r="${r}" fill="none" stroke="rgba(110,40,62,.12)" stroke-width="5"/><circle cx="${sz/2}" cy="${sz/2}" r="${r}" fill="none" stroke="#EE8FA8" stroke-width="5" stroke-linecap="round" stroke-dasharray="${p*C} ${C}" transform="rotate(-90 ${sz/2} ${sz/2})"/></svg>`;};
function wHead(){const {t,pct}=wTop();return `<div class="wh"><span class="wapp">${ic('spend',11)}</span><span>Money Manifest</span></div><div class="wfig"><small>Spent this month</small><b class="num">${money(t.spent)}</b><div class="wbar"><i style="width:${pct*100}%"></i></div><small>${Math.round(pct*100)}% of ${money(t.bills)} budget</small></div>`;}
const wCatBtns=n=>wCats().slice(0,n).map(c=>`<button class="wcat" data-wq="${esc(c)}"><i style="background:${catColor(c)}"></i>${esc(cn(c))}</button>`).join('');
const wAct=()=>`<div class="wacts"><button class="wbtn" data-wq="">${ic('plus',13)} Add</button><button class="wbtn ghost" data-wscan aria-label="Scan a receipt">${ic('camera',13)}</button></div>`;
const wFavs=()=>`<div class="wlab">Favourites · logs in one tap${S.widgetOn?'':' (turned off)'}</div><div class="wfavs">${S.favs.slice(0,3).map((f,i)=>`<button class="wfav" data-wfav="${i}"><i style="background:${catColor(f.c)}"></i><span>${esc(f.item)}</span><b class="num">${money(f.a,2)}</b></button>`).join('')}</div>`;
const wRecent=n=>`<div class="wlab">Recent</div>${[...S.actuals].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,n).map(a=>`<div class="wrec"><i style="background:${catColor(a.c)}"></i><span>${esc(a.item)}</span><b class="num">${money(a.a,2)}</b></div>`).join('')}`;
function vWidgets(){const {t,pct}=wTop();const bud=catTotals(),act=actTotals();const cs=wCats();const mx=Math.max(1,...cs.map(c=>Math.max(bud[c]||0,act[c]||0)));
 const frame=(label,size,body)=>`<figure class="wf"><div class="w ${size}">${body}</div><figcaption>${label}</figcaption></figure>`;
 return top('Widgets',null,'Quick add from the Home Screen, Lock Screen and desktop')+(isNativeApp()?'':callout('neutral','Widgets come with the iPhone, iPad and Mac app. This page shows what they look like.'))+
 `<p class="note" style="margin:0 4px 12px">A preview of the widgets for iPhone, iPad and the Mac desktop, with your figures. Tap the buttons: in the app, <b>Add</b> and the category buttons open quick add with the cost box ready; <b>Scan</b> opens the camera; Favourites log instantly without opening the app. <button class="lnk" data-editfavs>Edit favourites</button></p>
 <section class="wall">${head('iPhone and iPad Home Screen')}<div class="wgrid">
  ${frame('Small','ws',`${wHead()}<button class="wbtn full" data-wq="">${ic('plus',13)} Add spending</button>`)}
  ${frame('Medium','wm',`<div class="wcol">${wHead()}</div><div class="wcol"><div class="wlab">Quick add</div><div class="wcats">${wCatBtns(4)}</div>${wAct()}</div>`)}
  ${frame('Large','wl',`${wHead()}<div class="wlab">Quick add</div><div class="wcats">${wCatBtns(4)}</div>${wFavs()}${wAct()}`)}
 </div></section>
 <section class="wall">${head('iPad and Mac desktop')}<div class="wgrid">
  ${frame('Extra large','wxl',`<div class="wcol">${wHead()}<div class="wlab">Quick add</div><div class="wcats">${wCatBtns(4)}</div>${wRecent(3)}${wAct()}</div><div class="wcol">${wFavs()}<div class="wlab">This month by category</div>${cs.map(c=>`<div class="wcb"><span>${esc(cn(c))}</span><div><i style="width:${(act[c]||0)/mx*100}%;background:${catColor(c)}"></i><em style="left:${(bud[c]||0)/mx*100}%"></em></div><b class="num">${money(act[c]||0)}</b></div>`).join('')}</div>`)}
 </div></section>
 <section class="wall lock">${head('Lock Screen and Control Centre')}<div class="wgrid lockg">
  ${frame('Circular','wcirc',`<button class="wcircb" data-wq="" aria-label="Add spending">${wRing(pct,64)}<span>${ic('plus',18)}</span></button>`)}
  ${frame('Rectangular','wrect',`<button class="wrectb" data-wq=""><b class="num">${money(t.left)} left</b><span>${money(t.spent)} spent · tap to add</span></button>`)}
  ${frame('Inline (above the clock)','winl',`<button class="winlb" data-wq="">${ic('plus',11)} ${money(t.spent)} spent this month</button>`)}
  ${frame('Control Centre button','wctl',`<button class="wctlb" data-wq="" aria-label="Add spending">${ic('plus',20)}</button><span class="wctll">Add spending</span>`)}
 </div></section>
 <p class="note">Widgets refresh when the app saves a change, and a few times an hour otherwise. On a Mac, your iPhone's widgets also appear in the desktop widget gallery.</p>`;}
function widgetQuick(cat){S.qa.c=cat||S.qa.c;go('spend');setTimeout(()=>{const el=$('qa-a');el&&el.focus();},60);}

/* ---------- Spending habits: the metrics ---------- */
function vHabits(){const t=T();const MA=monthActs();const bud=catTotals(),act=actTotals();const cats=allCats();const mx=Math.max(1,...cats.map(c=>Math.max(bud[c]||0,act[c]||0)));const v=t.spent-t.bills;
 const tags={};MA.forEach(a=>(a.tags||[]).forEach(g=>tags[g]=(tags[g]||0)+a.a));const tk=Object.keys(tags).sort((a,b)=>tags[b]-tags[a]);const tmx=Math.max(1,...Object.values(tags));
 const wk=[0,0,0,0,0];MA.forEach(a=>{if(!a.date)return;const d=parseYmd(a.date);wk[Math.min(4,Math.floor((d.getDate()-1)/7))]+=a.a;});const wmx=Math.max(1,...wk);
 const big=[...MA].sort((a,b)=>b.a-a.a).slice(0,5);
 return top('Spending habits',`<b class="num">${money(t.spent)}</b>spent`,'Where the money actually went')+monthNav()+minis([['Budgeted',money(t.bills)],['Actual',money(t.spent)],['Variance',(v>0?'+':'')+money(v),v>0?'var(--red)':'var(--ink)']])+
 `<div class="homegrid"><div>${head('By category','The dark tick marks the budgeted amount')}<div class="canvas bva">${cats.map(c=>{const b=bud[c]||0,a=act[c]||0,d=a-b;return `<div class="bvar"><button class="open" data-qacat="${esc(c)}" aria-label="Quick add to ${esc(cn(c))}"><span class="bn"><i style="background:${catColor(c)}"></i>${esc(cn(c))}</span><span class="track"><i style="width:${a/mx*100}%;background:${catColor(c)}"></i><em style="left:${b/mx*100}%"></em></span><span class="num bvn"><small>${money(b)} budget</small>${money(a)}<small class="${d>0?'over':''}">${d>0?'+':''}${money(d)}</small></span></button></div>`;}).join('')}</div>
 ${head('By week',esc(monthLabel()))}<div class="canvas">${wk.map((x,i)=>`<div class="hbar"><span>Week ${i+1}</span><div><i style="width:${x/wmx*100}%;background:#F7A3B6"></i></div><b class="num">${money(x)}</b></div>`).join('')}</div></div>
 <div>${head('By tag','Tag transactions to track things like work or treats')}<div class="canvas">${tk.map(g=>`<div class="hbar"><span>#${esc(g)}</span><div><i style="width:${tags[g]/tmx*100}%;background:#F7CAA3"></i></div><b class="num">${money(tags[g])}</b></div>`).join('')||'<p class="empty">No tags yet. Add tags when editing a transaction.</p>'}</div>
 ${head('Largest transactions')}<div class="list one">${big.map(txCard).join('')||'<p class="empty">No spending this month yet.</p>'}</div></div></div><p class="note">Bars are to scale within each chart. Tap a category to quick-add spending to it.</p>`;}

/* calendar for the transaction editor */
function calInner(){const d=S.sheet.d,c=S.sheet.cal;const first=new Date(c.y,c.m,1),start=(first.getDay()+6)%7,days=new Date(c.y,c.m+1,0).getDate();let cells='';
 for(let i=0;i<start;i++)cells+='<span></span>';for(let n=1;n<=days;n++){const v=`${c.y}-${pad2(c.m+1)}-${pad2(n)}`;cells+=`<button class="cd${v===d.date?' on':''}${v===TODAY?' td':''}" data-day="${v}" aria-label="${esc(fmtDate(v))}" aria-pressed="${v===d.date}">${n}</button>`;}
 return `<div class="calh"><button class="iconb" data-cal="-1" aria-label="Previous month">${ic('back',14)}</button><b>${first.toLocaleDateString('en-AU',{month:'long',year:'numeric'})}</b><button class="iconb" data-cal="1" aria-label="Next month">${ic('right',14)}</button></div><div class="calg">${['M','T','W','T','F','S','S'].map(x=>`<span class="cw">${x}</span>`).join('')}${cells}</div>`;}
function filesHTML(){const fs=S.sheet.d.files||[];return fs.map((f,i)=>`<span class="att">${/^image\//.test(f.type)?(f.url?`<img src="${f.url}" alt="">`:f.path?`<img data-thumb="${esc(f.path)}" alt="">`:`<span class="pdf">${ic('camera',14)}</span>`):`<span class="pdf">${ic('clip',14)}</span>`}<button class="lnk attn" data-openfile="${i}" title="Open">${esc(f.name)}</button><button class="iconb" data-rmfile="${i}" aria-label="Remove ${esc(f.name)}">${ic('close',12)}</button></span>`).join('')||'<span class="hintp" style="margin:0">No attachments</span>';}

/* receipt reading: on the device (see receipt.js) */
function qaAdd(){const q=S.qa;const a=parseFloat(String($('qa-a').value).replace(/[^0-9.]/g,''));const item=$('qa-item').value.trim();if(!(a>0)){toast('Enter the cost first.');$('qa-a').focus();return;}
 const c=$('qa-c').value;const entry={id:uid(),c,item:item||'No description',a:Math.round(a*100)/100,date:q.date||TODAY,loc:q.loc||'',tags:[],files:q.files};S.actuals.push(entry);
 if(!entry.date.startsWith(curMonth()))S.month=entry.date.slice(0,7);
 S.qa={a:'',item:'',c,date:'',loc:'',files:[],reading:false,note:''};render();uploadPendingFiles(entry);toast(`Added ${money(a,2)}${item?' · '+item:''}`);setTimeout(()=>{const el=$('qa-a');el&&el.focus();},0);}

/* ---------- Pay (the live Income) ---------- */
function vPay(){const t=T();const y=sum(S.earners,incY),extra=y-t.inc*12;
 return top('Pay',`<b class="num">${money(t.inc)}</b>a month`,'Everyone\'s pay and how often it arrives')+`<div class="list">${S.earners.map(e=>`<div class="hud card noact"><button class="open" data-edit="earner" data-id="${esc(e.id)}" aria-label="Edit ${esc(e.n)}"><span class="dot">${ic('pay',16)}</span><span><b>${esc(e.n)}</b><small>${e.f==='fortnightly'?'Fortnightly · 2 pays a month':'Monthly · 1 pay a month'}</small></span><span class="amt num">${money(e.pay,2)}<small>${money(incM(e))}/mo</small></span></button></div>`).join('')||'<p class="empty">No earners added yet.</p>'}</div>
 <button class="add" data-edit="earner" data-id="" style="margin-top:8px">${ic('plus',16)} Add earner</button>`+minis([['Monthly total',money(t.inc)],['Yearly total',money(y)]])+
 `<p class="note">The monthly figure is a straight sum: fortnightly pay counts as two pays a month, monthly pay as one.${extra>0.005?` The yearly total is ${money(extra)} more than 12 × the monthly total. That's the two extra fortnightly pays each year, which aren't counted in the monthly budget.`:''}</p>`;}

/* ---------- Savings ---------- */
function splitChips(b){if(!S.people.length)return '<p class="hintp">Add people in Settings to split this goal between them.</p>';const sp=bucketSplit(b),tot=sum(peopleNames(),p=>sp[p]);
 return `<div class="splits">${S.people.map((p,i)=>`<span><i style="background:${pColor(p,i)}"></i>${esc(p.n)} ${Math.round(sp[p.n]*10)/10}% · <b class="num">${money(b.m*sp[p.n]/100)}</b>/mo</span>`).join('')}${Math.abs(tot-100)>0.05?`<span class="over">Adds up to ${Math.round(tot*10)/10}%, not 100%</span>`:''}</div>`;}
function vSave(){const t=T();const {t:bp,un}=savingsByPerson();
 return top('Savings',`<b class="num">${money(t.save)}</b>a month`,'Goals, targets and who\'s contributing')+`<div class="list">${S.buckets.map(b=>{const pc=b.target>0?Math.min(100,b.start/b.target*100):0;const eta=b.m>0&&b.target>b.start?`${Math.ceil((b.target-b.start)/b.m)} months to go`:(b.target<=b.start?'Goal reached':'No contribution set');
  return `<div class="hud goal"><button class="open" data-edit="goal" data-id="${esc(b.id)}" aria-label="Edit ${esc(b.n)}"><span class="gt"><b>${esc(b.n)}</b><span class="num">${money(b.m)}<small> /mo</small></span></span><span class="pbar"><i style="width:${pc}%"></i></span><span class="gf"><span>${money(b.start)} saved of ${money(b.target)}</span><span>${eta}</span></span>${splitChips(b)}</button></div>`;}).join('')||'<p class="empty">No savings goals yet.</p>'}</div>
 <button class="add" data-edit="goal" data-id="" style="margin-top:8px">${ic('plus',16)} Add savings goal</button>
 ${S.people.length&&S.buckets.length?head('Monthly savings by person')+minis([...S.people.map(p=>[esc(p.n),money(bp[p.n])]),...(un>0.004?[['Not allocated',money(un),'var(--red)']]:[])]):''}
 ${head('Totals')}${minis([['Total monthly savings',money(t.save)],['Income after bills',money(t.inc-t.bills)],['Left over after savings',money(t.left),t.left<0?'var(--red)':'var(--ink)']])}`;}

/* ---------- Forecast: horizon, growth and inflation; balance, cash flow, goal ETAs ---------- */
function runForecast(){const F=S.fc,gi=Math.pow(1+F.inc/100,1/12),ge=Math.pow(1+F.inf/100,1/12);let inc=T().inc,exp=T().bills,buf=0;const bs=S.buckets.map(b=>({...b,bal:b.start}));const pts=[];
 for(let m=0;m<=F.months;m++){let contrib=0;if(m>0){inc*=gi;exp*=ge;let rem=inc-exp;bs.forEach(b=>{if(b.bal<b.target){const c=Math.min(b.m,Math.max(b.target-b.bal,0));b.bal+=c;rem-=c;contrib+=c;}});buf+=rem;}pts.push({m,inc,exp,contrib,sav:sum(bs,b=>b.bal),buf});}
 return{pts,bs};}
function vPlan(){const {pts,bs}=runForecast(),last=pts[pts.length-1];
 return top('Forecast',`<b class="num">${money(last.sav)}</b>in ${S.fc.months} months`,'Project your balance forward')+`<div class="canvas fcc">
  <div class="fld"><label for="fc-months">Time horizon <b class="num" id="fc-mv">${S.fc.months} months</b></label><input type="range" id="fc-months" min="3" max="60" value="${S.fc.months}"></div>
  <div class="fcrow"><div class="fld"><span class="lbl">Annual income growth</span><div class="stepper sm"><button data-fcstep="inc" data-d="-1" aria-label="Less">${ic('minus')}</button><input type="text" readonly value="${S.fc.inc}%" aria-label="Income growth"><button data-fcstep="inc" data-d="1" aria-label="More">${ic('plus')}</button></div></div>
  <div class="fld"><span class="lbl">Annual expense inflation</span><div class="stepper sm"><button data-fcstep="inf" data-d="-1" aria-label="Less">${ic('minus')}</button><input type="text" readonly value="${S.fc.inf}%" aria-label="Expense inflation"><button data-fcstep="inf" data-d="1" aria-label="More">${ic('plus')}</button></div></div></div></div>
 <div class="homegrid"><div>${head('Combined savings balance',`${money(last.sav)} in savings + ${money(last.buf)} spare cash after ${S.fc.months} months`)}<div class="canvas"><div class="fig" data-fig="fcline" style="height:230px"><svg role="img" aria-label="Savings balance over time"></svg></div></div>
 ${head('Monthly cash flow','Income vs bills plus savings contributions')}<div class="canvas"><div class="fig" data-fig="fcflow" style="height:190px"><svg role="img" aria-label="Monthly income against outgoings"></svg></div><div class="leg"><span><i style="background:var(--pri)"></i>Income</span><span><i style="background:var(--mid)"></i>Bills + savings</span></div></div></div>
 <div>${head('Goal ETAs at this pace')}<div class="hud" style="padding:4px 8px"><div class="rows">${bs.map(b=>{const done=b.bal>=b.target,ml=(!done&&b.m>0)?Math.ceil((b.target-b.bal)/b.m):null;return `<div class="rowb" style="cursor:default"><i style="background:var(--mid)"></i><span>${esc(b.n)} <small class="soft">· ${money(b.target)} target</small></span><b class="num">${done?'Reached':ml!==null?`+${ml} months`:'No contribution'}</b><span></span></div>`;}).join('')||'<p class="empty">No savings goals yet.</p>'}</div></div><p class="note">ETAs count from the end of the forecast when a goal isn't reached within it.</p></div></div>`;}
const nice=v=>{const p=Math.pow(10,Math.floor(Math.log10(v||1))),f=v/p;return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p;};
const FIG={
 fcline(el){const svg=el.querySelector('svg'),W=el.clientWidth,H=el.clientHeight;if(!W)return;const {pts}=runForecast();const pl=W<520?46:60,pr=10,pt=10,pb=24,pw=W-pl-pr,ph=H-pt-pb;const mx=nice(Math.max(...pts.map(p=>p.sav),1)/4)*4;
  const x=i=>pl+i/(pts.length-1)*pw,y=v=>pt+ph-v/mx*ph;let g='';for(let i=0;i<=4;i++){const yy=pt+ph-i/4*ph;g+=`<line x1="${pl}" x2="${W-pr}" y1="${yy}" y2="${yy}" stroke="var(--line)"/><text x="${pl-6}" y="${yy+4}" text-anchor="end" class="ax">${money(mx*i/4)}</text>`;}
  const d=pts.map((p,i)=>(i?'L':'M')+x(i).toFixed(1)+' '+y(p.sav).toFixed(1)).join('');const step=Math.max(1,Math.round(pts.length/(W<520?4:7)));
  g+=`<path d="${d}L${x(pts.length-1)} ${pt+ph}L${pl} ${pt+ph}Z" fill="var(--sky)" opacity=".45"/><path d="${d}" fill="none" stroke="var(--mid)" stroke-width="2"/>`+pts.map((p,i)=>i%step===0||i===pts.length-1?`<text x="${x(i)}" y="${H-6}" text-anchor="middle" class="ax">M${p.m}</text>`:'').join('');svg.innerHTML=g;},
 fcflow(el){const svg=el.querySelector('svg'),W=el.clientWidth,H=el.clientHeight;if(!W)return;const {pts}=runForecast();const n=W<520?8:14;const sm=pts.filter((p,i)=>i>0&&(i%Math.max(1,Math.round(pts.length/n))===0||i===pts.length-1));const pl=W<520?46:60,pr=10,pt=10,pb=24,pw=W-pl-pr,ph=H-pt-pb;
  const out=p=>p.exp+sum(S.buckets,b=>b.m);const mx=nice(Math.max(...sm.map(p=>Math.max(p.inc,out(p))),1)/3)*3;const bw=pw/sm.length;let g='';for(let i=0;i<=3;i++){const yy=pt+ph-i/3*ph;g+=`<line x1="${pl}" x2="${W-pr}" y1="${yy}" y2="${yy}" stroke="var(--line)"/><text x="${pl-6}" y="${yy+4}" text-anchor="end" class="ax">${money(mx*i/3)}</text>`;}
  sm.forEach((p,i)=>{const x0=pl+i*bw+bw*.14,w=bw*.34,hi=p.inc/mx*ph,ho=out(p)/mx*ph;g+=`<rect x="${x0}" y="${pt+ph-hi}" width="${w}" height="${hi}" rx="2" fill="var(--pri)"/><rect x="${x0+w+2}" y="${pt+ph-ho}" width="${w}" height="${ho}" rx="2" fill="var(--mid)"/><text x="${x0+w}" y="${H-6}" text-anchor="middle" class="ax">M${p.m}</text>`;});svg.innerHTML=g;},
 flow(el){drawFlow(el);}};

/* ---------- What if (the live Scenarios) ---------- */
function scenCard(b){return `<div class="hud card noact"><button class="open" data-edit="sbill" data-id="${esc(b.id)}" aria-label="Edit ${esc(b.n)}"><span class="dot"><i style="background:${catColor(b.c)}"></i></span><span><b>${esc(b.n)}</b><small>${b.f==='yearly'?'Yearly':'Monthly'} · ${esc(b.p)}</small></span><span class="amt num">${money(b.a,b.a%1?2:0)}${b.f==='yearly'?`<small>${money(moB(b))}/mo</small>`:''}</span></button></div>`;}
const scen=()=>S.scenarios.find(s=>s.id===S.scenSel);
function vWhatif(){const sc=scen();const chips=`<div class="chips">${S.scenarios.map(s=>`<button class="chip" data-scen="${esc(s.id)}" aria-pressed="${s.id===S.scenSel}">${esc(s.name)}</button>`).join('')}<button class="chip" data-a="scen-new">${ic('plus',14)} New scenario</button></div>`;
 if(!sc)return top('What if',null,'Try changes without touching the real budget')+chips+'<p class="empty canvas">No scenarios yet. Tap "New scenario" to start from a copy of your live budget and try changes risk-free.</p>';
 const t=T(),le=t.bills,se=sum(sc.bills,moB),ls=t.save,ss=sum(sc.buckets,b=>b.m),ll=t.inc-le-ls,sl=t.inc-se-ss;
 const dc=(d,up)=>Math.abs(d)<0.005?'<td class="r">—</td>':`<td class="r num" style="font-weight:600;color:${up===null?'var(--ink)':((d>0)===up?'var(--ink)':'var(--red)')}">${d>0?'+':''}${money(d)}</td>`;
 const lt=catTotals(),st=catTotals(sc.bills);const cats=Array.from(new Set([...Object.keys(lt),...Object.keys(st)])).sort((a,b)=>(st[b]||0)-(st[a]||0));const mx=Math.max(1,...cats.map(c=>Math.max(lt[c]||0,st[c]||0)));
 const live=Object.fromEntries(S.buckets.map(b=>[b.n.trim().toLowerCase(),b]));
 return top('What if',`<b class="num" style="color:${sl<0?'var(--red)':'inherit'}">${money(sl)}</b>left over`,'Test a budget side by side with the live one')+chips+
 `<div class="canvas"><div class="scenh"><input type="text" value="${esc(sc.name)}" data-scenname aria-label="Scenario name"><div class="btnrow" style="margin:0">${S.confirm==='apply'?`<button class="chip warn" data-a="scen-apply-yes">Replace live budget</button><button class="chip" data-a="cancel">Cancel</button>`:S.confirm==='sdel'?`<button class="chip warn" data-a="scen-del-yes">Delete scenario</button><button class="chip" data-a="cancel">Cancel</button>`:`<button class="chip" data-a="scen-dup">${ic('copy',14)} Duplicate</button><button class="pbtn sm" data-a="scen-apply">Apply as live budget</button><button class="iconb" data-a="scen-del" aria-label="Delete scenario">${ic('close',14)}</button>`}</div></div>
 ${S.confirm==='apply'?`<p class="hintp">Your current bills and savings goals are replaced by "${esc(sc.name)}". The scenario stays here so you can compare again later.</p>`:''}
 <div class="tblwrap"><table><thead><tr><th></th><th class="r">Live budget</th><th class="r">This scenario</th><th class="r">Difference</th></tr></thead><tbody>
 <tr><td>Bills</td><td class="r num">${money(le)}</td><td class="r num">${money(se)}</td>${dc(se-le,false)}</tr><tr><td>Savings</td><td class="r num">${money(ls)}</td><td class="r num">${money(ss)}</td>${dc(ss-ls,null)}</tr>
 <tr class="tot"><td>Left over <small class="soft">of ${money(t.inc)}</small></td><td class="r num"${ll<0?' style="color:var(--red)"':''}>${money(ll)}</td><td class="r num"${sl<0?' style="color:var(--red)"':''}>${money(sl)}</td>${dc(sl-ll,true)}</tr></tbody></table></div></div>
 <div class="homegrid"><div>${head('By category','The dark tick marks your live budget')}<div class="canvas bva">${cats.map(c=>{const l=lt[c]||0,s=st[c]||0,d=s-l;return `<div class="bvar"><span class="bn"><i style="background:${catColor(c)}"></i>${esc(cn(c))}</span><span class="track"><i style="width:${s/mx*100}%;background:${catColor(c)}"></i><em style="left:${l/mx*100}%"></em></span><span class="num bvn">${money(s)}<small>${Math.abs(d)<.005?'—':(d>0?'+':'')+money(d)}</small></span></div>`;}).join('')}</div>
 ${head('Scenario savings goals','Each goal keeps its split from Savings')}<div class="canvas sgoals">${sc.buckets.map(b=>{const lb=live[b.n.trim().toLowerCase()],d=lb?b.m-lb.m:null;return `<div class="sg"><input type="text" value="${esc(b.n)}" data-sg="${esc(b.id)}" data-f="n" aria-label="Goal name"><label><small>Target</small><input type="text" inputmode="decimal" value="${b.target}" data-sg="${esc(b.id)}" data-f="target"></label><label><small>Monthly</small><input type="text" inputmode="decimal" value="${b.m}" data-sg="${esc(b.id)}" data-f="m"></label><span class="num sgd">${d===null?'new':Math.abs(d)<.005?'—':(d>0?'+':'')+money(d)}</span><button class="iconb" data-sgdel="${esc(b.id)}" aria-label="Remove goal">${ic('close',14)}</button></div>`;}).join('')||'<p class="empty">No savings goals in this scenario.</p>'}<button class="add sm" data-a="sg-add">${ic('plus',16)} Add savings goal</button></div></div>
 <div>${head('Scenario bills')}${catGroups(sc.bills,'scen')}</div></div>`;}

/* ---------- Flow: budgeted or actual, by category or by person; tap a bar for its detail ---------- */
function flowTree(){const t=T(),TOP=TOPC(),F=S.flow,act=F.data==='actual';const nodes=[],links=[];const add=(id,label,v,col,c)=>{if(v>0.004)nodes.push({id,label,v,color:col,col:c});};
 add('income','Income',t.inc,TOP.bills,0);
 const exp=act?t.spent:t.bills;add('expenses',act?'Actual spending':'Bills',exp,'#C8C2CC',1);if(!act)add('savings','Savings',t.save,TOP.save,1);const left=t.inc-exp-(act?0:t.save);add('left','Left over',Math.max(0,left),TOP.left,1);
 const kids=[];if(act){const at=actTotals();Object.keys(at).sort((a,b)=>at[b]-at[a]).forEach(c=>kids.push(['cat:'+c,cn(c),at[c],catColor(c),'expenses']));}
 else if(F.mode==='category'){const ct=catTotals();Object.keys(ct).sort((a,b)=>ct[b]-ct[a]).forEach(c=>kids.push(['cat:'+c,cn(c),ct[c],catColor(c),'expenses']));S.buckets.filter(b=>b.m>0).forEach(b=>kids.push(['goal:'+b.id,b.n,b.m,light(TOP.save),'savings']));}
 else{const ep=expensesByPerson();peopleNames().filter(p=>ep[p]>0.004).sort((a,b)=>ep[b]-ep[a]).forEach(p=>kids.push(['person:'+p,p,ep[p],personColor(p),'expenses']));const {t:sv,un}=savingsByPerson();peopleNames().filter(p=>sv[p]>0.004).forEach(p=>kids.push(['saver:'+p,p+' · savings',sv[p],light(personColor(p)),'savings']));if(un>0.004)kids.push(['saver:none','Not allocated',un,'#D6CFCF','savings']);}
 kids.forEach(([id,l,v,c,parent])=>{add(id,l,v,c,2);links.push([parent,id,v]);});
 nodes.filter(n=>n.col===1).forEach(n=>links.unshift(['income',n.id,n.v]));
 return{nodes,links,left,inc:t.inc};}
function flowInfo(id){const t=T(),tr=flowTree(),n=tr.nodes.find(x=>x.id===id)||tr.nodes[0];const rows=[];let rl='',note='';
 if(n.id==='income'){rl='Earners';S.earners.forEach(e=>rows.push([e.n,incM(e)]));}
 else if(n.id==='expenses'){rl=S.flow.data==='actual'?'Categories':S.flow.mode==='person'?'People':'Categories';tr.links.filter(l=>l[0]==='expenses').forEach(l=>rows.push([tr.nodes.find(x=>x.id===l[1]).label,l[2]]));}
 else if(n.id==='savings'){rl='Goals';S.buckets.forEach(b=>rows.push([b.n,b.m]));}
 else if(n.id==='left'){note=tr.left<0?`Over budget by ${money(-tr.left)} a month.`:'Not yet assigned to bills or savings.';}
 else if(n.id.startsWith('cat:')){const c=n.id.slice(4);if(S.flow.data==='actual'){rl='Entries';monthActs().filter(a=>a.c===c).forEach(a=>rows.push([a.item||'No description',a.a]));}else{rl='Bills';S.bills.filter(b=>b.c===c).forEach(b=>rows.push([b.n,moB(b)]));}}
 else if(n.id.startsWith('person:')){const p=n.id.slice(7);rl='Their share of bills';S.bills.forEach(b=>{const s=shares(b)[p];if(s)rows.push([b.n+(s<1?' (shared)':''),moB(b)*s]);});}
 else if(n.id.startsWith('saver:')){const p=n.id.slice(6);rl='Goals';S.buckets.forEach(b=>{const s=bucketSplit(b)[p];if(s)rows.push([b.n,b.m*s/100]);});}
 else if(n.id.startsWith('goal:')){const b=S.buckets.find(x=>x.id===n.id.slice(5));if(b){rl='Goal';rows.push(['Saved so far',b.start],['Target',b.target]);}}
 rows.sort((a,b)=>b[1]-a[1]);return{n,rows,rl,note,pct:n.v/(t.inc||1)};}
function drawFlow(el){const svg=el.querySelector('svg'),W=el.clientWidth,H=el.clientHeight;if(!W)return;const tr=flowTree();const narrow=W<520;
 const nw=10,lw=narrow?6:20,rw=narrow?150:200,x0=lw,x2=W-rw,x1=x0+(x2-x0)*.42,pad=narrow?16:18;const X=[x0,x1,x2];
 const c2=tr.nodes.filter(n=>n.col===2),c1=tr.nodes.filter(n=>n.col===1),c0=tr.nodes.filter(n=>n.col===0);
 const tot2=sum(c2,n=>n.v)+(tr.nodes.find(n=>n.id==='left')?tr.nodes.find(n=>n.id==='left').v:0);const k=(H-40-pad*Math.max(0,c2.length))/Math.max(tot2,tr.inc,1);
 let y=18;c2.forEach(n=>{n.y=y;n.h=Math.max(1.5,n.v*k);y+=n.h+pad;});
 const leftN=c1.find(n=>n.id==='left');
 c1.forEach(n=>{const ch=c2.filter(c=>tr.links.some(l=>l[0]===n.id&&l[1]===c.id));n.h=n.v*k;if(ch.length){const top=ch[0].y,bot=ch[ch.length-1].y+ch[ch.length-1].h;n.y=Math.max(18,(top+bot)/2-n.h/2);}});
 if(leftN){leftN.y=y+6;leftN.h=leftN.v*k;}
 c1.sort((a,b)=>a.y-b.y);for(let i=1;i<c1.length;i++){const p=c1[i-1];if(c1[i].y<p.y+p.h+24)c1[i].y=p.y+p.h+24;}
 c0.forEach(n=>{n.h=n.v*k;const tp=c1[0].y,bt=c1[c1.length-1].y+c1[c1.length-1].h;n.y=(tp+bt)/2-n.h/2;});
 const off={};tr.nodes.forEach(n=>{off[n.id+'o']=n.y;off[n.id+'i']=n.y;});const byId=Object.fromEntries(tr.nodes.map(n=>[n.id,n]));let h='';
 tr.links.forEach(([a,b,v])=>{const A=byId[a],B=byId[b];if(!A||!B)return;const th=v*k,ya=off[a+'o'],yb=off[b+'i'];off[a+'o']+=th;off[b+'i']+=th;const xa=X[A.col]+nw,xb=X[B.col],xm=(xa+xb)/2;
  h+=`<path d="M${xa} ${ya}C${xm} ${ya} ${xm} ${yb} ${xb} ${yb}L${xb} ${yb+th}C${xm} ${yb+th} ${xm} ${ya+th} ${xa} ${ya+th}Z" fill="${B.color}" opacity="${S.flow.sel===b||S.flow.sel===a?.6:.32}"/>`;});
 tr.nodes.forEach(n=>{const x=X[n.col],sel=S.flow.sel===n.id;h+=`<g class="fnode" data-node="${esc(n.id)}" style="cursor:pointer"><rect x="${x-3}" y="${n.y-3}" width="${nw+6}" height="${Math.max(n.h,8)+6}" fill="transparent"/><rect x="${x}" y="${n.y}" width="${nw}" height="${Math.max(1.5,n.h)}" rx="2" fill="${n.color}"${sel?' stroke="var(--ink)" stroke-width="1.5"':''}/>`;
  if(n.col===2)h+=`<text x="${x+nw+8}" y="${n.y+n.h/2}" dominant-baseline="central" class="fl">${esc(n.label.length>16&&narrow?n.label.slice(0,15)+'…':n.label)} <tspan class="fv">${money(n.v)}</tspan></text>`;
  else h+=`<text x="${x+(n.col===0?0:nw+6)}" y="${n.y-6}" class="fl">${esc(n.label)}${narrow?'':` <tspan class="fv">${money(n.v)}</tspan>`}</text>`;h+='</g>';});
 svg.innerHTML=h;}
function vFlow(){const tr=flowTree(),F=S.flow,act=F.data==='actual';const l=tr.left;const info=flowInfo(F.sel);
 const call=l<-0.004?callout('warn',act?`You've actually spent ${money(-l)} more than your income.`:`Over budget by ${money(-l)} a month. Bills and savings add up to more than you bring in.`):l>0.004?callout('good',act?`${money(l)} of income hasn't shown up as actual spending yet.`:`${money(l)} a month left over after bills and savings, not yet assigned anywhere.`):callout('neutral','Every dollar of income is allocated.');
 return top('Flow',`<b class="num">${money(tr.inc)}</b>a month`,'Every dollar, start to finish')+call+`<div class="btnrow"><div class="seg2" style="flex:1;max-width:260px"><button data-fdata="budgeted" aria-pressed="${!act}">Budgeted</button><button data-fdata="actual" aria-pressed="${act}">Actual</button></div>${act?'':`<div class="seg2" style="flex:1;max-width:260px"><button data-fmode="category" aria-pressed="${F.mode==='category'}">By category</button><button data-fmode="person" aria-pressed="${F.mode==='person'}">By person</button></div>`}</div>
 <div class="flowlay"><div class="canvas"><div class="fig flowfig" data-fig="flow" style="height:${Math.max(360,tr.nodes.filter(n=>n.col===2).length*30+60)}px"><svg role="img" aria-label="Flow of income into bills, savings and left over"></svg></div><p class="note" style="margin:8px 2px 0">Bar heights and ribbon widths are to scale. Tap any bar for its detail.</p></div>
 <aside class="canvas fpanel"><small class="soft">Selected</small><h3>${esc(info.n.label)}</h3><b class="num big">${money(info.n.v)}<small> /mo</small></b><p class="soft" style="margin:2px 0 10px">${(info.pct*100).toFixed(1)}% of monthly income</p>${info.note?`<p class="hintp">${esc(info.note)}</p>`:''}
 ${info.rows.length?`<small class="soft">${esc(info.rl)}</small><div class="rows">${info.rows.map(([a,v])=>`<div class="rowb" style="cursor:default;grid-template-columns:minmax(0,1fr) auto"><span>${esc(a)}</span><b class="num">${money(v)}</b></div>`).join('')}</div>`:''}</aside></div>`;}

/* ---------- Settings: everything the live app has ---------- */
const EXPORT_SETS=[['expenses','Expenses (budgeted)'],['actuals','Actual entries'],['income','Income'],['savings','Savings goals'],['scenarios','Scenarios'],['categories','Categories'],['people','People']];
function vSetup(){const sec=(id,title,hint,body)=>`<section class="canvas setsec" id="set-${id}"><div class="sethead"><h2>${title}</h2>${hint?`<span>${hint}</span>`:''}</div>${body}</section>`;
 const email=esc((session&&session.user&&session.user.email)||'');
 const row=(kind,i,name,col,count,custom)=>`<div class="srow"><input type="color" value="${col}" data-${kind}col="${i}" aria-label="Colour for ${esc(name)}"><input type="text" value="${esc(name)}" data-${kind}name="${i}" aria-label="Name"><span class="cnt num">${count}</span>${custom?`<button class="lnk" data-${kind}reset="${i}">Reset</button>`:'<span></span>'}<button class="iconb" data-${kind}del="${i}" aria-label="Remove ${esc(name)}">${ic('close',14)}</button></div>`;
 const people=S.people.map((p,i)=>row('p',i,p.n,pColor(p,i),plural(S.bills.filter(b=>b.p===p.n).length,'bill'),!!p.c)).join('')||'<p class="hintp">No people yet. "Who" will only offer All.</p>';
 const cats=Object.keys(CATS).map((c,i)=>row('c',i,cn(c),CATS[c],plural(S.bills.filter(b=>b.c===c).length,'bill'),CATS[c].toLowerCase()!==defaultCatColor(c).toLowerCase())).join('');
 const B=S.bio,bioOn=biometricEnabled(),idle=idleMinutes();
 const bioBlock=!isNativeApp()?`<p class="hintp">Face ID and Touch ID unlock are available in the iPhone, iPad and Mac app.</p>`
  :!B.available?`<p class="hintp">To unlock with Face ID or Touch ID, set it up (or a passcode) in this device's Settings, then come back here.</p>`
  :`<div class="toggle"><span>Unlock with ${esc(B.label)}<small>Asks for ${esc(B.label)} when you open the app, and locks it after inactivity instead of signing you out. This device only.</small></span><button class="sw" data-bio aria-pressed="${bioOn}" aria-label="Unlock with ${esc(B.label)}"></button></div>`;
 return top('Settings',null,'People, categories, security and export')+`<div class="chips setjump">${[['household','Household'],['people','People'],['categories','Categories'],['widgets','Widgets'],['data','Import & export'],['look','Appearance'],['account','Account and security']].map(([k,l])=>`<button class="chip" data-jump="${k}">${l}</button>`).join('')}</div><div class="setgrid">
 ${sec('household','Household',`Signed in as ${email}`,`${inviteBlock()}
  <h3 class="subh">Members</h3>${membersBlock()}
  ${requireMfaBlock()}
  <div class="fld" style="margin-top:14px"><label for="budget-name">Budget name</label><input type="text" id="budget-name" value="${esc(S.budgetName)}" placeholder="e.g. Smith Family Budget"></div>
  ${S.confirm==='sample'?`<div class="confirm">Add the sample household's bills, pay and savings goals to your ledger? Nothing you've entered is removed.<div><button class="chip warn" data-a="sample-yes">Add sample data</button><button class="chip" data-a="cancel">Cancel</button></div></div>`:`<button class="chip" data-a="sample">${ic('plus',14)} Load sample data</button>`}`)}
 ${sec('people','People','Choices under "Who" on each bill, alongside All',`<div class="srows">${people}</div><div class="addrow"><input type="text" id="new-person" placeholder="Add a person, e.g. Sam" aria-label="New person"><button class="chip" data-a="add-person">${ic('plus',14)} Add</button></div>`)}
 ${sec('categories','Categories','Also editable from Bills',`<div class="srows">${cats}</div>${S.confirm&&S.confirm.cat?catConfirm():''}<div class="addrow"><input type="text" id="new-cat" placeholder="Add a category, e.g. Childcare" aria-label="New category"><button class="chip" data-a="add-cat">${ic('plus',14)} Add</button></div>`)}
 ${sec('data','Import & export','.xlsx files with Expenses, Income, Savings and Actuals tabs',`<div class="iogrid">
  <div class="io"><b>Blank template</b><p>A spreadsheet with the right headers, empty and ready to fill in.</p><button class="chip" data-a="tpl">${ic('down',14)} Download</button></div>
  <div class="io"><b>Current data</b><p>Every bill, earner, savings goal and spending entry in the ledger.</p><button class="chip" data-a="export-data">${ic('down',14)} Download</button></div>
  <div class="io"><b>Import from Excel</b><p>Matching rows (by ID, or category + item, earner or goal name) update; new rows are added.</p><label class="chip filechip">${ic('up',14)} Choose file<input type="file" id="f-import" accept=".xlsx,.xls"></label></div></div>
  <h3 class="subh">Custom export</h3><p class="hintp">Pick exactly what goes in one formatted file. Every row keeps its ID so items can be traced across sheets.</p>
  <div class="fld"><label for="exp-name">File name</label><input type="text" id="exp-name" value="${esc(S.expName||defaultExportName())}"></div>
  <div class="checks">${EXPORT_SETS.map(([k,l])=>`<button class="check" data-expset="${k}" aria-pressed="${S.exp.includes(k)}"><span class="box">${ic('check',12)}</span>${l}</button>`).join('')}</div>
  <button class="pbtn" data-a="export-custom" ${S.exp.length?'':'disabled'}>Export selected</button>
  ${undoBlock()}`)}
 ${sec('widgets','Widgets and favourites','Favourites appear on the large widgets and log in one tap',`${isNativeApp()&&window.MMWidgets&&MMWidgets.available()?`<div class="toggle"><span>Favourites from widgets on this device<small>Lets the widgets add a favourite without opening the app. Turning it off stops it straight away.</small></span><button class="sw" data-widgeton aria-pressed="${S.widgetOn}" aria-label="Favourites from widgets"></button></div>`:`<p class="hintp">Widgets come with the iPhone, iPad and Mac app. Favourites you set here are shared with everyone in the household.</p>`}
  <div class="srows">${S.favs.map((f,i)=>`<div class="frow"><span class="dot"><i style="background:${catColor(f.c)}"></i></span><input type="text" value="${esc(f.item)}" data-favf="item" data-i="${i}" aria-label="Favourite name"><label class="famt"><span class="pre">$</span><input type="text" inputmode="decimal" value="${f.a}" data-favf="a" data-i="${i}" aria-label="Amount"></label><select class="qasel" data-favf="c" data-i="${i}" aria-label="Category">${allCats().map(c=>opt(c,cn(c),f.c)).join('')}</select><button class="iconb" data-favdel="${i}" aria-label="Remove ${esc(f.item)}">${ic('close',14)}</button></div>`).join('')||'<p class="hintp">No favourites yet.</p>'}</div>
  ${S.favs.length<6?`<button class="add sm" data-a="add-fav" style="margin-top:8px">${ic('plus',14)} Add a favourite</button>`:'<p class="hintp" style="margin-top:6px">Up to six favourites; the large widget shows the first three.</p>'}
  ${widgetDevicesBlock()}`)}
 ${sec('look','Appearance','This device only',`<div class="fld"><span class="lbl">Theme</span><div class="seg2"><button data-theme-set="light" aria-pressed="${S.theme==='light'}">Light</button><button data-theme-set="dark" aria-pressed="${S.theme==='dark'}">Dark</button><button data-theme-set="auto" aria-pressed="${S.theme==='auto'}">Match device</button></div></div>
  <div class="toggle"><span>Insight of the day<small>Shows one idea from Insights when the app opens.</small></span><button class="sw" data-iotdset aria-pressed="${!iotdOff()}" aria-label="Insight of the day"></button></div>
  <div class="fld"><span class="lbl">Round menu button on the</span><div class="seg2"><button data-hand="left" aria-pressed="${S.hand==='left'}">Left</button><button data-hand="right" aria-pressed="${S.hand==='right'}">Right</button></div></div>
  <div class="fld" style="margin:0"><span class="lbl">Branding</span><p class="hintp" style="margin:0">${BRAND.light||BRAND.dark?`Logo found: ${[BRAND.light&&'brand/logo.png',BRAND.dark&&'brand/logo-on-dark.png'].filter(Boolean).join(' and ')}.`:'No logo yet. Add brand/logo.png to your GitHub repo (and optionally brand/logo-on-dark.png) and it appears on the sign-in screen and in the menu.'}</p></div>`)}
 ${sec('account','Account and security',`Signed in as ${email}`,`<div class="fld"><span class="lbl">Sign out automatically after inactivity</span><div class="stepper"><button data-idle="-5" aria-label="Less">${ic('minus')}</button><input type="text" readonly value="${idle} minutes${idle===15?' (default)':''}" aria-label="Minutes"><button data-idle="5" aria-label="More">${ic('plus')}</button></div><p class="hintp" style="margin-top:6px">Applies to this device only.${bioOn?` With ${esc(B.label)} unlock on, the app locks instead of signing you out.`:''}</p></div>
  ${bioBlock}
  ${mfaBlock()}
  ${S.resets.length?'<h3 class="subh">Household requests</h3>'+resetRequestsBlock():''}
  <div class="btnrow"><button class="chip" data-a="signout">Sign out</button><button class="chip" data-a="privacy">Privacy policy</button></div>
  <div class="danger"><b>Delete account</b><p>Permanently deletes your sign-in and removes you from this household. If you're the only member, the household and all its budget data are deleted too. If someone else is still a member, the household stays for them. This can't be undone.</p>
  ${S.confirm==='delete'?`<label for="del-type" class="hintp">Type <b>DELETE</b> to confirm.</label><div class="addrow"><input type="text" id="del-type" autocomplete="off" autocapitalize="characters" aria-label="Type DELETE"><button class="chip warn" data-a="delete-yes">Delete permanently</button><button class="chip" data-a="cancel">Cancel</button></div>`:`<button class="chip warn" data-a="delete">Delete my account…</button>`}</div>`)}
 </div><p class="note">Money Manifest version ${APP_VERSION}</p>`;}

/* Two-step sign-in in Settings, drawn from S.mfa:
   state idle | loading | error | off | on | enrol. When on: factors (every authenticator),
   left (recovery codes unused, or null if mfa-recovery.sql hasn't been run), codes (a set just
   made, shown once). Household reset requests are in S.resets (others) and S.myReset (yours). */
const fmtWhen=s=>{const d=new Date(s);return isNaN(d)?'':d.toLocaleString('en-AU',{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});};
function mfaCodesPanel(codes){return `<div class="codes-panel"><p class="hintp"><b>Your recovery codes.</b> Each one works once, if you ever lose your authenticator. Save them somewhere safe, away from this device, such as your password manager or a printed copy. They won't be shown again.</p>
 <div class="codes-grid">${codes.map(c=>`<code class="num">${esc(c)}</code>`).join('')}</div>
 <div class="btnrow"><button class="chip" data-a="mfa-codes-copy">Copy all</button><button class="chip" data-a="mfa-codes-save">${ic('down',14)} Save as a file</button><button class="pbtn sm" data-a="mfa-codes-done">I've saved them</button></div></div>`;}
function mfaEnrolBlock(M){const onIOS=isNativeApp()||/iPhone|iPad|Macintosh.*Mobile/.test(navigator.userAgent);
 return `${M.adding?`<p class="hintp">Adding <b>${esc(M.name)}</b>.</p>`:''}
 <ol class="mfa-steps"><li>${onIOS?'Tap <b>Add to Passwords</b>, or scan':'Scan'} this code with ${M.adding?'the other':'your'} authenticator app${onIOS?' on another device':''}.</li><li>Type the 6-digit code it shows, then <b>${M.adding?'Add':'Turn on'}</b>.</li></ol>
 <div class="mfa-qr"><img id="mfa-qr" alt="QR code for your authenticator app"></div>
 ${onIOS?`<button class="chip" data-a="mfa-add">Add to Passwords on this device</button>`:''}
 <p class="hintp">Can't scan? Enter this key instead: <code class="mfa-secret">${esc(M.secret||'')}</code> <button class="lnk" data-a="mfa-copy">Copy</button></p>
 <div class="addrow"><input type="text" id="mfa-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6-digit code" aria-label="6-digit code"><button class="pbtn sm" data-a="mfa-verify">${M.adding?'Add':'Turn on'}</button><button class="chip" data-a="mfa-cancel">Cancel</button></div>${M.msg?`<p class="hintp err">${esc(M.msg)}</p>`:''}`;}
function resetRequestsBlock(){if(!S.resets.length)return '';
 return `<div class="reqs">${S.resets.map(r=>`<div class="confirm"><b>${esc(r.email||'A household member')}</b> asked on ${esc(fmtWhen(r.created_at))} to reset their two-step sign-in because they've lost their authenticator.
  ${r.approved_at?`<br><span class="soft">You approved it. They can finish the reset from ${esc(fmtWhen(r.ready_at))}.</span><div><button class="chip" data-a="mfa-req-decline" data-id="${esc(r.id)}">Withdraw approval</button></div>`
  :`<br><span class="soft">Only approve once you've checked with them in person or by phone. Approving lets them sign in with just Apple or Google, from 24 hours after they asked.</span><div><button class="chip warn" data-a="mfa-req-approve" data-id="${esc(r.id)}">Approve</button><button class="chip" data-a="mfa-req-decline" data-id="${esc(r.id)}">Decline</button></div>`}</div>`).join('')}</div>`;}
function myResetNotice(){const r=S.myReset;if(!r||r.declined_at)return '';
 return callout('warn',`A reset of your two-step sign-in was requested on ${esc(fmtWhen(r.created_at))}. If that wasn't you, cancel it now and tell your household. <button class="lnk" data-a="mfa-myreq-cancel">Cancel the request</button>`);}
function mfaBlock(){const M=S.mfa;const h='<h3 class="subh">Two-step sign-in</h3>';
 if(M.state==='idle'||M.state==='loading')return h+'<p class="hintp">Checking…</p>';
 if(M.state==='error')return h+`<p class="hintp">Couldn't check two-step sign-in: ${esc(M.msg||'')}</p><button class="chip" data-a="mfa-reload">Try again</button>`;
 if(M.state==='enrol')return h+mfaEnrolBlock(M);
 if(M.state==='on'){const F=M.factors||[];
  const rows=F.map(f=>`<div class="arow"><span class="dot">${ic('key',14)}</span><span><b>${esc(f.name||'Authenticator app')}</b><small>Added ${esc(new Date(f.created).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'}))}</small></span>${M.confirm&&M.confirm.rm===f.id?`<span class="btnrow" style="margin:0"><button class="chip warn" data-a="mfa-rm-yes" data-id="${esc(f.id)}">Remove</button><button class="chip" data-a="mfa-keep">Keep</button></span>`:`<button class="lnk" data-a="mfa-rm" data-id="${esc(f.id)}">Remove</button>`}</div>`).join('');
  const rc=M.left===null?`<p class="hintp">Recovery codes need a database update (mfa-recovery.sql).</p>`
   :M.codes?mfaCodesPanel(M.codes)
   :`<div class="arow"><span class="dot">${ic('copy',14)}</span><span><b>Recovery codes</b><small>${M.left?`${M.left} of 10 left. Each works once if you lose your authenticator.`:'None yet. Make a set in case you lose your authenticator.'}</small></span>${M.confirm==='regen'?`<span class="btnrow" style="margin:0"><button class="chip warn" data-a="mfa-codes-make">Make new codes</button><button class="chip" data-a="mfa-keep">Cancel</button></span>`:`<button class="lnk" data-a="${M.left?'mfa-codes-regen':'mfa-codes-make'}">${M.left?'Make new codes':'Make codes'}</button>`}</div>${M.confirm==='regen'?'<p class="hintp">Your current codes stop working straight away.</p>':''}`;
  return h+`<p class="hintp"><span class="pill ok">On</span> Each time you sign in, you also enter a 6-digit code from one of your authenticator apps.</p>
  <div class="alist">${rows}</div>${M.naming?`<div class="fld" style="margin-top:8px"><label for="mfa-name">Name for the new authenticator</label><div class="addrow" style="margin-top:0"><input type="text" id="mfa-name" maxlength="40" placeholder="e.g. Sam's iPad or 1Password"><button class="pbtn sm" data-a="mfa-add-go">Continue</button><button class="chip" data-a="mfa-keep">Cancel</button></div></div>`:F.length<10?`<button class="add sm" data-a="mfa-add-another" style="margin:6px 0 4px">${ic('plus',14)} Add another authenticator</button><p class="hintp">A second one, on another device or in a password manager, means losing one phone doesn't lock you out.</p>`:''}
  <div class="alist">${rc}</div>
  ${M.confirm==='off'?`<div class="confirm">Turn off two-step sign-in for your account? Every authenticator and recovery code is removed, and signing in will only need Apple or Google.<div><button class="chip warn" data-a="mfa-off-yes">Turn off</button><button class="chip" data-a="mfa-keep">Keep it on</button></div></div>`:`<button class="chip" data-a="mfa-off" style="margin-top:8px">Turn off…</button>`}${M.msg?`<p class="hintp" style="margin-top:8px">${esc(M.msg)}</p>`:''}`;}
 return h+`<p class="hintp">Adds a 6-digit code from an authenticator app each time you sign in: the Passwords app on iPhone, iPad and Mac, Google Authenticator or 1Password all work. Optional, and just for your account.</p><button class="chip" data-a="mfa-setup">${ic('plus',14)} Set up two-step sign-in</button>${M.msg?`<p class="hintp" style="margin-top:8px">${esc(M.msg)}</p>`:''}`;}

async function loadMfaState(){
 if(S.mfa.state==='enrol'||S.mfa.codes)return;
 S.mfa={state:'loading'};
 try{const {data,error}=await sb.auth.mfa.listFactors();if(error)throw error;
  const F=((data&&data.totp)||[]).filter(f=>f.status==='verified').map(f=>({id:f.id,name:f.friendly_name,created:f.created_at}));
  if(!F.length)S.mfa={state:'off'};
  else{let left=null;try{const r=await sb.rpc('recovery_codes_remaining');if(!r.error)left=r.data||0;}catch(e){}
   S.mfa={state:'on',factors:F,left};}}
 catch(e){S.mfa={state:'error',msg:e.message||String(e)};}
 if(S.view==='setup')render();
 loadResets();}
let resetsLoadedAt=0;
async function loadResets(force){
 if(!force&&Date.now()-resetsLoadedAt<20000)return;resetsLoadedAt=Date.now();
 try{const [a,b]=await Promise.all([sb.rpc('pending_mfa_resets'),sb.rpc('mfa_reset_info')]);
  const before=JSON.stringify([S.resets,S.myReset]);
  S.resets=a.error?[]:(a.data||[]);S.myReset=b.error?null:((b.data&&b.data.request)||null);
  if(JSON.stringify([S.resets,S.myReset])!==before&&(S.view==='home'||S.view==='setup'))render();}
 catch(e){/* recovery not set up yet: nothing to show */}}
async function saveTextFile(name,text){
 if(isNativeApp()){const FS=nativePlugin('Filesystem'),Share=nativePlugin('Share');if(!FS||!Share)return toast('Use Copy all instead.');
  const written=await FS.writeFile({path:name,data:btoa(unescape(encodeURIComponent(text))),directory:'CACHE'});try{await Share.share({title:name,files:[written.uri]});}catch(e){}return;}
 const url=URL.createObjectURL(new Blob([text],{type:'text/plain'}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);}
async function makeRecoveryCodes(){const M=S.mfa;M.confirm=null;
 const {data,error}=await sb.rpc('generate_recovery_codes');
 if(error){M.msg='Couldn\'t make recovery codes: '+error.message;return render();}
 M.codes=data;M.left=10;M.msg='';render();}
async function mfaAction(a,t){const M=S.mfa,id=t&&t.dataset?t.dataset.id:null;
 if(a==='mfa-reload')return loadMfaState();
 if(a==='mfa-keep'){M.confirm=null;M.naming=false;return render();}
 if(a==='mfa-add-another'){M.naming=true;render();const el=$('mfa-name');el&&el.focus();return;}
 if(a==='mfa-setup'||a==='mfa-add-go'){const adding=a==='mfa-add-go',prev=M;const want=adding&&$('mfa-name')?$('mfa-name').value.trim().slice(0,40):'';prev.naming=false;S.mfa={state:'loading'};render();
  try{const {data:list}=await sb.auth.mfa.listFactors();
   for(const f of ((list&&list.all)||[]).filter(f=>f.factor_type==='totp'&&f.status!=='verified'))await sb.auth.mfa.unenroll({factorId:f.id});
   const used=new Set(((list&&list.all)||[]).filter(f=>f.status==='verified').map(f=>f.friendly_name));
   const base=want||'Authenticator app';let name=base,n=2;while(used.has(name))name=(want?base+' ':'Authenticator ')+(n++);
   const {data,error}=await sb.auth.mfa.enroll({factorType:'totp',friendlyName:name,issuer:'Money Manifest'});if(error)throw error;
   S.mfa={state:'enrol',adding,id:data.id,name,qr:data.totp.qr_code,secret:data.totp.secret,uri:data.totp.uri};}
  catch(e){S.mfa=adding?Object.assign(prev,{msg:'Couldn\'t start: '+(e.message||e)}):{state:'off',msg:'Couldn\'t start set-up: '+(e.message||e)};}
  return render();}
 if(a==='mfa-cancel'){if(M.id)await sb.auth.mfa.unenroll({factorId:M.id});S.mfa={state:'idle'};return loadMfaState();}
 if(a==='mfa-copy'){(navigator.clipboard?navigator.clipboard.writeText(M.secret):Promise.reject()).then(()=>toast('Key copied')).catch(()=>toast('Copy failed; the key is shown on screen'));return;}
 if(a==='mfa-add'){if(M.uri){const l=document.createElement('a');l.href=M.uri;document.body.appendChild(l);l.click();l.remove();}return;}
 if(a==='mfa-verify'){const code=String($('mfa-code').value||'').replace(/\D/g,'');
  if(code.length!==6){M.msg='Enter all 6 digits.';return render();}
  const r=await sb.auth.mfa.challengeAndVerify({factorId:M.id,code});
  if(r.error){M.msg='That code didn\'t work. Check the time on your device is set automatically, and try the current code.';return render();}
  const {data:s}=await sb.auth.getSession();if(s&&s.session)session=s.session;
  const first=!M.adding;S.mfa={state:'idle'};await loadMfaState();
  if(first&&S.mfa.state==='on'&&S.mfa.left!==null){await makeRecoveryCodes();S.mfa.msg='Two-step sign-in is on. You\'ll be asked for a code next time you sign in.';return render();}
  S.mfa.msg=first?'Two-step sign-in is on.':'Authenticator added. Either one now works when you sign in.';return render();}
 if(a==='mfa-codes-regen'){M.confirm='regen';return render();}
 if(a==='mfa-codes-make')return makeRecoveryCodes();
 if(a==='mfa-codes-copy'){(navigator.clipboard?navigator.clipboard.writeText(M.codes.join('\n')):Promise.reject()).then(()=>toast('Recovery codes copied')).catch(()=>toast('Copy failed; write them down from the screen'));return;}
 if(a==='mfa-codes-save')return saveTextFile('Money Manifest recovery codes.txt',`Money Manifest recovery codes for ${(session&&session.user&&session.user.email)||'your account'}\nMade ${new Date().toLocaleString('en-AU')}\nEach code works once. Keep them somewhere safe.\n\n${M.codes.join('\n')}\n`);
 if(a==='mfa-codes-done'){M.codes=null;return render();}
 if(a==='mfa-rm'){M.confirm={rm:id};return render();}
 if(a==='mfa-rm-yes'){M.confirm=null;
  if((M.factors||[]).length<=1)return mfaAction('mfa-off-yes');
  const {error}=await sb.auth.mfa.unenroll({factorId:id});M.msg=error?'Couldn\'t remove it: '+error.message:'Authenticator removed.';
  const msg=M.msg;S.mfa={state:'idle'};await loadMfaState();S.mfa.msg=msg;return render();}
 if(a==='mfa-off'){M.confirm='off';return render();}
 if(a==='mfa-off-yes'){M.confirm=null;
  try{await sb.rpc('delete_recovery_codes');}catch(e){}
  for(const f of (M.factors||[])){const {error}=await sb.auth.mfa.unenroll({factorId:f.id});if(error){M.msg='Couldn\'t turn it off: '+error.message;return render();}}
  try{await sb.auth.refreshSession();}catch(e){}
  S.mfa={state:'off',msg:'Two-step sign-in is off.'};return render();}
 if(a==='mfa-req-approve'||a==='mfa-req-decline'){const {error}=await sb.rpc('answer_mfa_reset',{p_id:id,p_approve:a==='mfa-req-approve'});
  if(error)toast('Couldn\'t answer that request: '+error.message);else toast(a==='mfa-req-approve'?'Approved. They can finish the reset 24 hours after they asked.':'Request declined.');
  await loadResets(true);return render();}
 if(a==='mfa-myreq-cancel'){await sb.rpc('cancel_mfa_reset');toast('Reset request cancelled.');await loadResets(true);return render();}}

/* ---------- Household members, invites, the two-step rule, widget devices, undo ---------- */
function inviteBlock(){const exp=household.invite_expires_at?new Date(household.invite_expires_at):null;const live=exp&&exp>new Date();
 const left=live?Math.max(1,Math.round((exp-new Date())/36e5)):0;
 return `<p class="hintp">Share this code so someone can ask to join. It works once and expires after 48 hours; you'll approve them before they see anything.</p>
 ${live?`<div class="code"><b class="num">${esc(household.invite_code||'')}</b><button class="chip" data-a="copy-code">Copy</button>${S.confirm==='code'?`<button class="chip warn" data-a="new-code-yes">Replace code</button><button class="chip" data-a="cancel">Keep</button>`:`<button class="chip" data-a="new-code">New code</button>`}</div><p class="hintp" style="margin-top:6px">${S.confirm==='code'?'The current code will stop working.':`Expires in about ${plural(left,'hour')}.`}</p>`
 :`<div class="code"><span class="soft">No active invite code.</span><button class="chip" data-a="new-code-yes">${ic('plus',14)} Make an invite code</button></div>`}`;}
function membersBlock(){const L=S.members;if(!L)return '<p class="hintp">Loading members…</p>';
 return `<div class="alist">${L.map(m=>`<div class="arow"><span class="dot">${ic('setup',14)}</span><span><b>${esc(m.email||'Member')}${m.is_me?' (you)':''}</b><small>${m.approved?`Joined ${esc(new Date(m.joined_at).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'}))} · two-step ${m.uses_mfa?'on':'off'}`:'Waiting for approval'}</small></span>${m.is_me?'<span></span>':!m.approved?`<span class="btnrow" style="margin:0"><button class="chip warn" data-a="mem-approve" data-id="${esc(m.user_id)}">Approve</button><button class="chip" data-a="mem-remove-yes" data-id="${esc(m.user_id)}">Decline</button></span>`:S.confirm&&S.confirm.mem===m.user_id?`<span class="btnrow" style="margin:0"><button class="chip warn" data-a="mem-remove-yes" data-id="${esc(m.user_id)}">Remove</button><button class="chip" data-a="cancel">Keep</button></span>`:`<button class="lnk" data-a="mem-remove" data-id="${esc(m.user_id)}">Remove</button>`}</div>`).join('')}</div>
 ${S.confirm&&S.confirm.mem?'<p class="hintp">They lose access straight away, and their widgets stop working. The household\'s data stays.</p>':''}`;}
function pendingMembersNotice(){const P=(S.members||[]).filter(m=>!m.approved);if(!P.length)return '';
 return P.map(m=>`<div class="confirm"><b>${esc(m.email||'Someone')}</b> used your invite code and is asking to join ${esc(S.budgetName)}. Only approve people you know: they'll be able to see and change everything.<div><button class="chip warn" data-a="mem-approve" data-id="${esc(m.user_id)}">Approve</button><button class="chip" data-a="mem-remove-yes" data-id="${esc(m.user_id)}">Decline</button></div></div>`).join('');}
function requireMfaBlock(){const on=!!household.require_mfa,me=S.mfa.state==='on';
 return `<div class="toggle"><span>Everyone must use two-step sign-in<small>${on?'On. Anyone without it is asked to set it up before they see anything.':'Members without two-step sign-in will be asked to set it up before they can open the budget.'}${me?'':' Turn it on for yourself first (Account and security).'}</small></span><button class="sw" data-a="req-mfa" aria-pressed="${on}" aria-label="Everyone must use two-step sign-in"${me||on?'':' disabled'}></button></div>
 ${S.confirm==='req-mfa'?`<div class="confirm">${on?'Stop requiring two-step sign-in for everyone?':`Require two-step sign-in for everyone? ${plural((S.members||[]).filter(m=>m.approved&&!m.uses_mfa).length,'member')} without it will need to set it up next time they open the app.`}<div><button class="chip warn" data-a="req-mfa-yes">${on?'Stop requiring':'Require it'}</button><button class="chip" data-a="cancel">Cancel</button></div></div>`:''}`;}
function widgetDevicesBlock(){const D=S.widgetDevices;if(!D||!D.length)return '';const me=session&&session.user&&session.user.id;
 return `<h3 class="subh">Devices with widget favourites</h3><div class="alist">${D.map(d=>`<div class="arow"><span class="dot">${ic('widgets',14)}</span><span><b>${esc(d.label||'Device')}${d.user_id===me?'':' · another member'}</b><small>Added ${esc(new Date(d.created_at).toLocaleDateString('en-AU',{day:'numeric',month:'short'}))}${d.last_used_at?` · last used ${esc(fmtWhen(d.last_used_at))}`:''}</small></span>${d.user_id===me?`<button class="lnk" data-a="wdev-remove" data-id="${esc(d.id)}">Remove</button>`:'<span></span>'}</div>`).join('')}</div><p class="hintp">Lost a phone? Remove it here and its widgets stop adding spending straight away.</p>`;}
function undoBlock(){const T=S.trash,V=S.versions,label={expenses:'Bill',earners:'Pay',savings_buckets:'Savings goal',actuals:'Spending'};
 if(!T)return `<h3 class="subh">Recently deleted</h3><p class="hintp">Bills, pay, savings goals and spending removed in the last 30 days, and earlier versions of the shared settings (people, categories, accounts, scenarios).</p><button class="chip" data-a="undo-load">Show recently deleted</button>`;
 return `<h3 class="subh">Recently deleted</h3>${T.length?`<div class="alist">${T.slice(0,50).map(d=>`<div class="arow"><span class="dot">${ic('close',12)}</span><span><b>${esc(d.label)}${d.amount!=null?` · ${money(+d.amount,2)}`:''}</b><small>${esc(label[d.table_name]||d.table_name)} · deleted ${esc(fmtWhen(d.deleted_at))}${d.deleted_by_email?' by '+esc(d.deleted_by_email):''}</small></span><button class="lnk" data-a="undo-restore" data-id="${esc(d.id)}">Restore</button></div>`).join('')}</div>`:'<p class="hintp">Nothing deleted in the last 30 days.</p>'}
 <h3 class="subh">Earlier versions of the settings</h3>${V&&V.length?`<div class="alist">${V.slice(0,20).map(v=>`<div class="arow"><span class="dot">${ic('setup',12)}</span><span><b>${esc(fmtWhen(v.saved_at))}</b><small>${plural(v.people,'person','people')} · ${plural(v.categories,'category','categories')} · ${plural(v.accounts,'account')} · ${plural(v.scenarios,'scenario')}${v.saved_by_email?' · changed by '+esc(v.saved_by_email):''}</small></span>${S.confirm&&S.confirm.ver===v.id?`<span class="btnrow" style="margin:0"><button class="chip warn" data-a="ver-restore-yes" data-id="${esc(v.id)}">Restore</button><button class="chip" data-a="cancel">Cancel</button></span>`:`<button class="lnk" data-a="ver-restore" data-id="${esc(v.id)}">Restore</button>`}</div>`).join('')}</div>${S.confirm&&S.confirm.ver?'<p class="hintp">Replaces people, categories, colours, accounts, scenarios, forecast settings and favourites with that version. The current version is kept, so this can be undone.</p>':''}`:'<p class="hintp">No earlier versions yet.</p>'}`;}
let extrasLoadedAt=0;
async function loadHouseholdExtras(force){
 if(!household||(!force&&Date.now()-extrasLoadedAt<20000))return;extrasLoadedAt=Date.now();
 const [m,w,h]=await Promise.all([sb.rpc('household_members_list'),sb.from('widget_devices').select('id,label,user_id,created_at,last_used_at').eq('household_id',household.id),sb.from('households').select('*').eq('id',household.id).maybeSingle()]);
 if(!m.error)S.members=m.data||[];if(!w.error)S.widgetDevices=w.data||[];if(!h.error&&h.data)Object.assign(household,h.data);
 if(S.view==='home'||S.view==='setup')render();}
async function houseAction(a,t){const id=t&&t.dataset?t.dataset.id:null;
 if(a==='mem-approve'||a==='mem-remove-yes'){S.confirm=null;const {error}=await sb.rpc('answer_member',{p_user:id,p_approve:a==='mem-approve'});
  toast(error?'Couldn\'t do that: '+error.message:a==='mem-approve'?'Approved. They can now open the budget.':'Removed from the household.');return loadHouseholdExtras(true);}
 if(a==='mem-remove'){S.confirm={mem:id};return render();}
 if(a==='req-mfa'){S.confirm='req-mfa';return render();}
 if(a==='req-mfa-yes'){S.confirm=null;const {error}=await sb.rpc('set_household_require_mfa',{p_on:!household.require_mfa});
  if(error)return toast('Couldn\'t change it: '+error.message);household.require_mfa=!household.require_mfa;render();return toast(household.require_mfa?'Two-step sign-in is now required for everyone.':'Two-step sign-in is optional again.');}
 if(a==='wdev-remove'){const {error}=await sb.from('widget_devices').delete().eq('id',id);
  if(!error&&window.MMWidgets&&MMWidgets.available()){try{if(await MMWidgets.enabled())S.widgetOn=await MMWidgets.enabled();}catch(e){}}
  toast(error?'Couldn\'t remove it: '+error.message:'Removed. That device\'s widgets can no longer add spending.');return loadHouseholdExtras(true);}
 if(a==='undo-load'){const [d,v]=await Promise.all([sb.rpc('list_deleted'),sb.rpc('list_settings_versions')]);
  if(d.error)return toast('Recently deleted needs a database update (security-hardening.sql).');S.trash=d.data||[];S.versions=v.error?[]:(v.data||[]);return render();}
 if(a==='undo-restore'||a==='ver-restore-yes'){S.confirm=null;
  for(let i=0;i<30&&hasPendingLocalChanges();i++)await new Promise(r=>setTimeout(r,100));
  const r=a==='undo-restore'?await sb.rpc('restore_deleted',{p_id:+id}):await sb.rpc('restore_settings_version',{p_id:+id});
  if(r.error)return toast('Couldn\'t restore: '+r.error.message);
  await loadLedgerFromServer();S.trash=null;S.versions=null;await houseAction('undo-load');return toast('Restored.');}
 if(a==='ver-restore'){S.confirm={ver:+id};return render();}}

/* ---------- Insights: your numbers, and ideas backed by peer-reviewed research ----------
   Every idea links to a peer-reviewed study, with the kind of evidence stated plainly
   (randomised experiment, natural experiment, lab experiments, or an association only).
   Popular rules of thumb that aren't research findings (e.g. "50/30/20") are left out. */
const RESEARCH={
 madrian:{who:'Madrian & Shea (2001)',title:'The power of suggestion: Inertia in 401(k) participation and savings behavior',where:'Quarterly Journal of Economics 116(4), 1149–1187',url:'https://doi.org/10.1162/003355301753265543',kind:'Natural experiment',
  found:'When a US employer switched its retirement plan from opt-in to automatic enrolment, participation rose sharply, and most people kept the default contribution. Later studies have found similar effects.'},
 thaler:{who:'Thaler & Benartzi (2004)',title:'Save More Tomorrow: Using behavioral economics to increase employee saving',where:'Journal of Political Economy 112(S1), S164–S187',url:'https://econpapers.repec.org/RePEc:ucp:jpolec:v:112:y:2004:i:s1:p:s164-s187',kind:'Field programme (not randomised)',
  found:'Most employees offered a plan that committed future pay rises to saving joined it, and stayed in through later raises. People chose who joined, so part of the difference may come from who they were.'},
 sussman:{who:'Sussman & Alter (2012)',title:'The exception is the rule: Underestimating and overspending on exceptional expenses',where:'Journal of Consumer Research 39(4), 800–814',url:'https://doi.org/10.1086/665833',kind:'Seven studies, mostly experiments',
  found:'People budget ordinary expenses fairly well but underestimate one-off and irregular ones, because each feels like a rare exception. Thinking of them as one group reduced overspending.'},
 peetz:{who:'Peetz & Buehler (2009)',title:'Is there a budget fallacy? The role of savings goals in the prediction of personal spending',where:'Personality and Social Psychology Bulletin 35(12), 1579–1591',url:'https://pubmed.ncbi.nlm.nih.gov/19713568/',kind:'Four studies with students',
  found:'People predicted they would spend substantially less in the coming week than they actually did, or than they had spent the week before.'},
 gjertson:{who:'Gjertson (2016)',title:'Emergency saving and household hardship',where:'Journal of Family and Economic Issues 37(1), 1–17',url:'https://doi.org/10.1007/s10834-014-9434-z',kind:'Longitudinal survey (association)',
  found:'Lower-income households that reported saving for emergencies were less likely to face hardships, such as food insecurity or having a phone cut off, three years later. This shows an association, not proof of cause.'},
 ruberton:{who:'Ruberton, Gladstone & Lyubomirsky (2016)',title:'How your bank balance buys happiness: The importance of “cash on hand” to life satisfaction',where:'Emotion 16(5), 575–580',url:'https://doi.org/10.1037/emo0000184',kind:'Bank data and survey, 585 people (association)',
  found:'Among UK bank customers, the money readily available in accounts predicted life satisfaction, through people feeling better about their finances, beyond income, investments and debt.'},
 dellavigna:{who:'DellaVigna & Malmendier (2006)',title:'Paying not to go to the gym',where:'American Economic Review 96(3), 694–719',url:'https://doi.org/10.1257/aer.96.3.694',kind:'Field data from three health clubs',
  found:'Members on monthly plans paid more per visit than a pay-as-you-go option would have cost, and often kept paying for months after they had stopped going.'},
 amar:{who:'Amar, Ariely, Ayal, Cryder & Rick (2011)',title:'Winning the battle but losing the war: The psychology of debt management',where:'Journal of Marketing Research 48(SPL), S38–S50',url:'https://doi.org/10.1509/jmkr.48.SPL.S38',kind:'Lab experiments with real payoffs',
  found:'People tended to pay off their smallest debts first, even when larger ones carried higher interest, and so ended up owing more overall.'},
 dai:{who:'Dai, Milkman & Riis (2014)',title:'The fresh start effect: Temporal landmarks motivate aspirational behavior',where:'Management Science 60(10), 2563–2582',url:'https://doi.org/10.1287/mnsc.2014.1901',kind:'Three archival field studies',
  found:'People were more likely to start working on goals, such as going to the gym, just after a "new beginning": the start of a week, month or year, or a birthday.'},
 olson:{who:'Olson, Rick, Small & Finkel (2023)',title:'Common cents: Bank account structure and couples’ relationship dynamics',where:'Journal of Consumer Research 50(4), 704–721',url:'https://doi.org/10.1093/jcr/ucad020',kind:'Randomised experiment, 230 couples over 2 years',
  found:'Engaged and newly married couples randomly asked to open a joint account kept higher relationship quality over two years than couples asked to keep separate accounts, partly through feeling more aligned on money.'},
 soman:{who:'Soman & Cheema (2011)',title:'Earmarking and partitioning: Increasing saving by low-income households',where:'Journal of Marketing Research 48(SPL), S14–S22',url:'https://www.russellsage.org/sites/default/files/u137/jmr-C-s014-s021-online.pdf',kind:'Field experiment, low-income households in India',
  found:'Setting money aside for a named purpose, and splitting it into separate parts, increased how much households saved. Other studies find labelling helps some goals more than others.'}
};
// Spending entries per calendar month, newest last.
function monthlySpending(n){const out=[];const d=new Date(today.getFullYear(),today.getMonth(),1);
 for(let i=n-1;i>=0;i--){const m=new Date(d.getFullYear(),d.getMonth()-i,1);const key=ymd(m).slice(0,7);
  out.push({key,label:m.toLocaleDateString('en-AU',{month:'short'}),total:sum(S.actuals.filter(a=>(a.date||'').startsWith(key)),a=>a.a),count:S.actuals.filter(a=>(a.date||'').startsWith(key)).length});}
 return out;}
const pctS=(x,d)=>(x!=null&&isFinite(x))?`${(x*100).toFixed(d!=null?d:(Math.abs(x)<0.1&&x!==0?1:0))}%`:'–';
function insightFigures(){const t=T();const inc=t.inc;
 const balance=sum(S.buckets,b=>b.start);
 const subs=S.bills.filter(b=>b.c==='SUBSCRIPTIONS');const yearly=S.bills.filter(b=>b.f==='yearly');const loans=S.bills.filter(b=>b.c==='LOANS');
 const months=monthlySpending(6);const cur=months[months.length-1];const past=months.slice(0,-1).filter(m=>m.count>0);
 const dim=new Date(today.getFullYear(),today.getMonth()+1,0).getDate(),day=today.getDate();
 const spendCats=new Set(S.actuals.filter(a=>past.concat([cur]).some(m=>(a.date||'').startsWith(m.key))).map(a=>a.c));
 const bud=catTotals();const spendBudget=sum([...spendCats],c=>bud[c]||0);
 const avgPast=past.length?sum(past.slice(-3),m=>m.total)/Math.min(3,past.length):null;
 const goals=S.buckets.filter(b=>b.target>b.start).map(b=>{const left=b.target-b.start;const mths=b.m>0?Math.ceil(left/b.m):null;const when=mths?new Date(today.getFullYear(),today.getMonth()+mths,1):null;return{b,left,mths,when};});
 return{t,inc,balance,bufferMonths:t.bills>0?balance/t.bills:null,savingsRate:inc>0?t.save/inc:null,billsShare:inc>0?t.bills/inc:null,leftShare:inc>0?t.left/inc:null,
  subs,subsMonthly:sum(subs,moB),yearly,yearlyTotal:sum(yearly,b=>b.a),loans,loansMonthly:sum(loans,moB),
  months,cur,past,avgPast,pace:cur.count&&day>=3?cur.total/day*dim:null,day,dim,spendBudget,goals,
  unsorted:S.actuals.filter(a=>a.c==='UNSORTED'&&(a.date||'').startsWith(cur.key)).length};}
const IDEA_CATS={save:{label:'Saving',color:'#BFE6D3'},spend:{label:'Bills & spending',color:'#FAD7BE'},debt:{label:'Debt',color:'#DCCDF1'},shared:{label:'Shared money',color:'#C9DDF4'},habit:{label:'Habits',color:'#F3E5AE'}};
const IDEA_CAT_OF={auto:'save',buffer:'save',label:'save',yearly:'spend',actual:'spend',subs:'spend',loans:'debt',couple:'shared',fresh:'habit'};
function insightIdeas(F){const I=[],m=v=>money(v);
 if(F.inc>0)I.push({id:'auto',title:'Make saving automatic on payday',
  yours:F.t.save>0?`You plan to put ${m(F.t.save)} a month into savings: ${pctS(F.savingsRate)} of take-home pay.`:'No monthly savings amount is set yet.',
  todo:'Set up scheduled transfers into each savings account for the day after pay lands, so saving happens before spending. When pay goes up, decide now to send part of the rise to savings.',
  refs:['madrian','thaler'],rank:F.t.save>0?3:1});
 if(F.t.bills>0)I.push({id:'buffer',title:'Keep a cash buffer for surprises',
  yours:F.balance>0?`Your savings balances add up to ${m(F.balance)}, about ${F.bufferMonths.toFixed(1)} months of your bills.`:'Your savings goals don\'t have any balance yet.',
  todo:'Keep one easy-to-reach savings goal just for emergencies, separate from goals like holidays. Even a small buffer helps, so start with an amount that feels achievable.',
  refs:['gjertson','ruberton'],rank:F.bufferMonths!=null&&F.bufferMonths<1?0:4});
 if(F.yearly.length)I.push({id:'yearly',title:'Spread yearly and one-off costs across the year',
  yours:`${F.yearly.length===1?'One yearly bill comes':plural(F.yearly.length,'yearly bill')+' add up'} to ${m(F.yearlyTotal)} a year, which is ${m(F.yearlyTotal/12)} a month to set aside.`,
  todo:'Move the monthly amount into a bills or "irregular costs" account each pay, so rego, insurance and rates are already covered when they arrive. Add a line for things that "never" happen (gifts, repairs, vet), because together they usually do.',
  refs:['sussman'],rank:2});
 if(F.past.length||F.cur.count){const lines=[];
  if(F.avgPast!=null)lines.push(`over ${Math.min(3,F.past.length)===1?'the last month with entries':'the last '+Math.min(3,F.past.length)+' months'} you spent ${m(F.avgPast)} a month on average${F.spendBudget>0?`, against ${m(F.spendBudget)} budgeted in those categories`:''}`);
  if(F.pace!=null)lines.push(`${monthName} is on track for about ${m(F.pace)}`);
  I.push({id:'actual',title:'Budget from what you actually spend',yours:lines.length?lines.join('; ').replace(/^./,c=>c.toUpperCase())+'.':'Not enough spending recorded yet to compare.',
   todo:'When you set or review a spending budget, start from your real average in Spending habits rather than what you hope to spend, then trim from there.',
   refs:['peetz'],rank:F.avgPast!=null&&F.spendBudget>0&&F.avgPast>F.spendBudget*1.05?1:5});}
 if(F.subs.length)I.push({id:'subs',title:'Review subscriptions you might not be using',
  yours:`${F.subs.length===1?'One subscription costs':plural(F.subs.length,'subscription')+' cost'} ${m(F.subsMonthly)} a month, or ${m(F.subsMonthly*12)} a year.`,
  todo:'Once or twice a year, go through each one and ask when you last used it. Cancel or pause the ones you wouldn\'t sign up for again today.',
  refs:['dellavigna'],rank:6});
 if(F.loans.length)I.push({id:'loans',title:'Put extra repayments on the highest-interest debt',
  yours:`${F.loans.length===1?'One loan repayment comes':plural(F.loans.length,'loan repayment')+' come'} to ${m(F.loansMonthly)} a month${F.inc>0?` (${pctS(F.loansMonthly/F.inc)} of take-home pay)`:''}.`,
  todo:'Keep paying the minimum on everything, and send any extra to the debt with the highest interest rate, even if a smaller balance is tempting to clear first. Free help: National Debt Helpline, 1800 007 007.',
  refs:['amar'],rank:3});
 if(S.people.length>=2)I.push({id:'couple',title:'Manage shared money together',
  yours:`${plural(S.people.length,'person','people')} share this budget.`,
  todo:'Pooling shared costs (a joint account, or the transfers on the Accounts page) and agreeing on goals together can help couples feel more aligned about money. What suits each household differs.',
  refs:['olson'],rank:8});
 if(S.buckets.length===0||S.buckets.some(b=>!(b.target>0)))I.push({id:'label',title:'Give every saving goal a name and a target',
  yours:S.buckets.length?`${plural(S.buckets.filter(b=>!(b.target>0)).length,'goal')} ${S.buckets.filter(b=>!(b.target>0)).length===1?'has':'have'} no target amount.`:'You don\'t have any savings goals yet.',
  todo:'Add each goal on the Savings page with a clear name and target, such as "Emergency fund" or "Japan trip", and keep its money separate from everyday spending.',
  refs:['soman'],rank:2});
 if(F.day<=7||today.getMonth()===0)I.push({id:'fresh',title:today.getMonth()===0?'A new year is a good moment to reset':'A new month is a good moment to reset',
  yours:`It's ${F.day<=7?'the first week of '+monthName:monthName}.`,
  todo:'Use it to change one thing: raise a savings transfer, cancel a subscription, or set a new goal. Small, specific changes are easier to keep.',
  refs:['dai'],rank:7});
 return I.map(it=>Object.assign(it,{cat:IDEA_CAT_OF[it.id]||'habit'})).sort((a,b)=>a.rank-b.rank);}
function refCard(k){const r=RESEARCH[k];return `<div class="refc"><p>${esc(r.found)}</p><p class="cite"><b>${esc(r.who)}.</b> ${esc(r.title)}. <i>${esc(r.where)}</i>.</p><div class="refm"><span class="pill ev">${esc(r.kind)}</span><a class="lnk" href="${esc(r.url)}" target="_blank" rel="noopener" data-ext="${esc(r.url)}">Read the study ${ic('right',12)}</a></div></div>`;}
// Bubbles that fill to their value (savings buffer: against one year of bills).
const fillMinis=items=>`<div class="minis">${items.map(([l,v,frac,fill,col,hint])=>{const p=Math.max(0,Math.min(1,+frac||0))*100;return `<div class="mini pfill" style="--p:${p.toFixed(1)}%;--fill:${fill}" title="${esc(hint||l+': '+v)}"><small>${l}</small><b class="num"${col?` style="color:${col}"`:''}>${v}</b></div>`;}).join('')}</div>`;
function vInsights(){const F=insightFigures(),ideas=insightIdeas(F);const mx=Math.max(1,...F.months.map(x=>x.total));
 const goalRows=F.goals.map(g=>`<div class="hbar"><span>${esc(g.b.n)}</span><div><i style="width:${Math.min(100,g.b.target>0?g.b.start/g.b.target*100:0)}%;background:#F7CAA3"></i></div><b class="num">${g.mths?`${g.when.toLocaleDateString('en-AU',{month:'short',year:'numeric'})}`:'No monthly amount'}</b></div>`).join('');
 return top('Insights',F.savingsRate!=null?`<b class="num">${pctS(F.savingsRate)}</b>of pay saved`:null,'Your numbers, and ideas backed by research')+
 (F.inc>0?fillMinis([['Saving',pctS(F.savingsRate),F.savingsRate,'#BFE6D3'],['Bills',pctS(F.billsShare),F.billsShare,'#FAD7BE'],['Left over',pctS(F.leftShare),F.leftShare,'#F7C6D2',F.t.left<0?'var(--red)':null],['Savings buffer',F.bufferMonths!=null?`${F.bufferMonths.toFixed(1)} mo`:'–',F.bufferMonths!=null?F.bufferMonths/12:0,'#C9DDF4',null,'Filled against a year of bills']])
  :callout('neutral','Add everyone\'s pay under <b>Pay</b> to see your saving rate and other figures.'))+
 `<div class="figrid">
  <section class="figcol">${head('Spending by month','last 6 months')}<div class="canvas">${F.months.map(x=>`<div class="hbar"><span>${esc(x.label)}${x.key===F.cur.key?' (so far)':''}</span><div><i style="width:${x.total/mx*100}%;background:#F7A3B6"></i></div><b class="num">${money(x.total)}</b></div>`).join('')}
   ${F.pace!=null?`<p class="hintp" style="margin:8px 0 0">At this pace, ${esc(monthName)} will end around <b>${money(F.pace)}</b>${F.avgPast!=null?` (recent average ${money(F.avgPast)})`:''}.</p>`:''}${F.unsorted?`<p class="hintp" style="margin:6px 0 0">${plural(F.unsorted,'entry','entries')} this month ${F.unsorted===1?'is':'are'} still Unsorted. <button class="lnk" data-go="spend">Sort them</button></p>`:''}</div></section>
  <section class="figcol">${head('Committed each month','')}<div class="canvas">
   <div class="frow2"><span>Subscriptions</span><b class="num">${money(F.subsMonthly)}</b><small>${money(F.subsMonthly*12)} a year</small></div>
   <div class="frow2"><span>Yearly bills, set aside</span><b class="num">${money(F.yearlyTotal/12)}</b><small>${money(F.yearlyTotal)} a year</small></div>
   <div class="frow2"><span>Loan repayments</span><b class="num">${money(F.loansMonthly)}</b><small>${F.inc>0?pctS(F.loansMonthly/F.inc)+' of pay':''}</small></div>
   <div class="frow2"><span>Saved so far</span><b class="num">${money(F.balance)}</b><small>across ${plural(S.buckets.length,'goal')}</small></div></div></section>
 </div>
 ${F.goals.length?`${head('When goals will be reached','at the current monthly amount')}<div class="canvas goalcv">${goalRows}</div>`:''}
 ${head('Ideas for your budget',`${ideas.length} based on your numbers`)}
 <div class="ideacats">${Object.keys(IDEA_CATS).filter(k=>ideas.some(i=>i.cat===k)).map(k=>`<span class="ideacat" style="--tint:${IDEA_CATS[k].color}"><i></i>${IDEA_CATS[k].label} <b class="num">${ideas.filter(i=>i.cat===k).length}</b></span>`).join('')}</div>
 ${[...new Set(ideas.map(i=>i.cat))].map(k=>`<div class="ideagrp"><h3 class="ideagh" style="--tint:${IDEA_CATS[k].color}"><i></i>${IDEA_CATS[k].label}</h3><div class="ideas">${ideas.filter(i=>i.cat===k).map(it=>`<article class="idea" style="--tint:${IDEA_CATS[k].color}"><span class="ideatag">${IDEA_CATS[k].label}</span><h3>${esc(it.title)}</h3><p class="yours">${it.yours}</p><p>${esc(it.todo)}</p><details><summary>The research</summary>${it.refs.map(refCard).join('')}</details></article>`).join('')}</div></div>`).join('')}
 <p class="note">General information, not personal financial advice. Studies describe averages in the groups they studied, often outside Australia, so results can differ for your household. For advice about your situation, see a licensed financial adviser, or free government guidance at moneysmart.gov.au.</p>`;}

/* ---------- Insight of the day: shown when the app opens ---------- */
const IDEA_SNIP={auto:['Saving that happens automatically tends to stick. When one employer made saving the default, far more people saved.','madrian'],
 buffer:['Households with even a small emergency fund were less likely to face hardship in the years that followed.','gjertson'],
 yearly:['People budget everyday costs well, but underestimate one-off and irregular ones, which add up.','sussman'],
 actual:['Most of us expect to spend less next week than we actually do. Your real average is the better guide.','peetz'],
 subs:['People often keep paying for memberships long after they stop using them.','dellavigna'],
 loans:['Paying the highest-interest debt first costs less overall, yet most people start with the smallest.','amar'],
 couple:['In one study, couples asked to share a joint account kept higher relationship quality over two years.','olson'],
 label:['Setting money aside for a named purpose helped households save more.','soman'],
 fresh:['People are more likely to start on a goal at a fresh start, like a new month or year.','dai']};
const IOTD_ORDER=['auto','buffer','yearly','actual','subs','loans','label','couple','fresh'];
const iotdOff=()=>{try{return localStorage.getItem('mm-iotd-off')==='1';}catch(e){return false;}};
function insightOfTheDay(){const ideas=insightIdeas(insightFigures()).filter(i=>IDEA_SNIP[i.id]);if(!ideas.length)return null;
 ideas.sort((a,b)=>IOTD_ORDER.indexOf(a.id)-IOTD_ORDER.indexOf(b.id));
 const day=Math.floor((Date.UTC(today.getFullYear(),today.getMonth(),today.getDate()))/864e5);return ideas[day%ideas.length];}
let iotdShownThisLoad=false;
function showInsightOfTheDay(force){
 if((!force&&(iotdShownThisLoad||iotdOff()))||document.getElementById('iotd'))return;
 const it=insightOfTheDay();if(!it)return;iotdShownThisLoad=true;
 const [snip,ref]=IDEA_SNIP[it.id],r=RESEARCH[ref],cat=IDEA_CATS[it.cat]||IDEA_CATS.habit;
 const el=document.createElement('div');el.id='iotd';el.className='iotd';el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');el.setAttribute('aria-labelledby','iotd-t');
 el.innerHTML=`<i class="orb o1"></i><i class="orb o2"></i><i class="orb o3"></i><div class="iotd-in" style="--tint:${cat.color}">
  <span class="iotd-k">Insight of the day · ${esc(cat.label)}</span>
  <h2 id="iotd-t">${esc(it.title)}</h2>
  <p class="iotd-s">${esc(snip)}</p>
  <p class="iotd-r">${esc(r.who)}, ${esc(r.where.split(' ')[0]==='Journal'?r.where.replace(/ \d.*$/,''):r.where.replace(/ \d.*$/,''))}</p>
  <div class="iotd-b"><button class="pbtn" data-iotd="go">See insights</button><button class="iotd-skip" data-iotd="close">Continue</button></div></div>`;
 document.body.appendChild(el);requestAnimationFrame(()=>el.classList.add('on'));
 const close=go2=>{el.classList.remove('on');setTimeout(()=>el.remove(),250);document.removeEventListener('keydown',esc2);if(go2)go('insights');};
 const esc2=e=>{if(e.key==='Escape')close(false);};document.addEventListener('keydown',esc2);
 el.addEventListener('click',e=>{const b=e.target.closest('[data-iotd]');if(b)close(b.dataset.iotd==='go');});
 setTimeout(()=>{const b=el.querySelector('[data-iotd=go]');b&&b.focus();},60);}

function insightsButton(){let n=0;try{n=insightIdeas(insightFigures()).length;}catch(e){}if(!n)return '';const it=insightOfTheDay();
 return `<button class="insbtn" data-go="insights"><span class="ib">${ic('insights',18)}</span><span class="t"><b>Insights</b><small>${it?'Today: '+esc(it.title):plural(n,'idea')+' for your budget'}</small></span>${ic('right',14)}</button>`;}
/* ---------- rendering ---------- */
const RENDER={insights:vInsights,widgets:vWidgets,habits:vHabits,home:vHome,map:vMap,bills:vBills,acct:vAcct,spend:vSpend,pay:vPay,save:vSave,plan:vPlan,whatif:vWhatif,flow:vFlow,setup:vSetup};
const figRO=new ResizeObserver(es=>es.forEach(e=>{const f=FIG[e.target.dataset.fig];f&&f(e.target);}));
function render(){figRO.disconnect();const ae=document.activeElement,fk=ae&&ae.dataset&&ae.dataset.bf?`[data-bf="${CSS.escape(ae.dataset.bf)}"][data-id="${CSS.escape(ae.dataset.id)}"]`:null;$('app').innerHTML=RENDER[S.view]();if(fk){const n=document.querySelector(fk);if(n){n.focus();if(n.select&&n.tagName==='INPUT')n.select();}}
 const nb=k=>`<button class="nav" data-go="${k}" aria-current="${S.view===k?'page':'false'}" title="${VL[k]}">${ic(k,18)}<span>${VL[k]}</span></button>`;
 $('side').innerHTML=`<div class="side-top"><div class="brand"><span class="brand-logo-slot side-logo" data-bg="${darkMode()?'dark':'light'}"></span><b>Money Manifest</b><small>${esc(S.budgetName)}</small></div><button class="ptog" data-collapse aria-label="Close menu">${ic('panel',17)}</button></div><div class="slab">Overview</div>${nb('home')}${nb('map')}<div class="slab">Money</div>${['pay','bills','acct','spend','habits'].map(nb).join('')}<div class="slab">Saving</div>${['save','plan','insights'].map(nb).join('')}<div class="slab">Planning</div>${['whatif','flow'].map(nb).join('')}<div class="slab">App</div>${nb('widgets')}${nb('setup')}<div class="user"><span>${esc((session&&session.user&&session.user.email)||'')}<small id="saveNote" class="${SYNC_NOTE.err?'err':''}">${esc(SYNC_NOTE.text)}</small></span><button class="lnk" data-a="privacy">Privacy</button></div>`;
 applyBrandLogo();if(S.mfa.state==='enrol'&&$('mfa-qr'))$('mfa-qr').src=S.mfa.qr;
 if(S.view==='map'){const keep=home&&home.stack().map(n=>n.key);home=Burst($('hsvg'),$('hctr'),{valueOnly:true,root:homeTree(),path:keep,onLeaf:leaf,onChange:homeSide});homeSide(home.stack());}else home=null;
 document.querySelectorAll('[data-fig]').forEach(el=>figRO.observe(el));fitSelects();
 menu&&menu.setRoot(menuTree());
 saveIfChanged();}

/* ---------- round thumb menu ---------- */
function menuTree(){const sec=k=>({key:k,label:VL[k],icon:k,value:1,color:'',fill:S.view===k?'color-mix(in srgb,var(--sky) 55%,var(--panel))':'var(--panel)',tc:'var(--ink)',leaf:{go:k}});
 const grp=(key,label,ks,mix)=>({key,label,value:ks.length,fill:`color-mix(in srgb,var(--pri) ${mix}%,var(--mid))`,tc:'var(--onpri)',color:'',children:ks.map(sec)});
 return{key:'m',label:'Close',big:'',hint:'',children:[grp('g-money','Money',['pay','bills','acct','spend','habits'],100),grp('g-save','Saving',['save','plan','insights'],75),grp('g-plan','Planning',['whatif','flow'],100),grp('g-app','Overview',['home','map','widgets','setup'],75)]};}
let menu=null;
function setMenu(open){document.body.classList.toggle('menu',open);$('fab').setAttribute('aria-expanded',open);$('fab').setAttribute('aria-label',open?'Close menu':'Open menu');
 if(open){if(!menu)menu=Burst($('msvg'),$('mctr'),{root:menuTree(),radii:[.28,.52,1],onLeaf:leaf,onCentre:()=>setMenu(false),backText:'Back'});else{menu.go(0);menu.redraw();}}}
function drawer(o){document.body.classList.toggle('drawer',o);}
function go(v){S.view=v;S.confirm=null;setMenu(false);drawer(false);closeSheet();if(v==='setup')loadMfaState();if(v==='home')loadResets();if(v==='home'||v==='setup')loadHouseholdExtras();render();scrollTo(0,0);}

/* ---------- slide-up editor ---------- */
function seg(name,opts,val){return `<div class="seg2">${opts.map(([v,l])=>`<button data-set="${name}" data-v="${esc(v)}" aria-pressed="${String(val)===String(v)}">${esc(l)}</button>`).join('')}</div>`;}
function stepper(key,val,label,st){return `<div class="fld"><span class="lbl">${label}</span><div class="stepper"><button data-step="${key}" data-d="-1" data-st="${st}" aria-label="Decrease">${ic('minus',22)}</button><input type="text" inputmode="decimal" id="f-${key}" data-num="${key}" value="${val}" aria-label="${label}"><button data-step="${key}" data-d="1" data-st="${st}" aria-label="Increase">${ic('plus',22)}</button></div></div>`;}
const text=(key,val,label,ph)=>`<div class="fld"><label for="f-${key}">${label}</label><input type="text" id="f-${key}" data-sf="${key}" value="${esc(val)}" placeholder="${esc(ph||'')}"></div>`;
const chipsSel=(key,opts,val)=>`<div class="chips wrap">${opts.map(([v,l])=>`<button class="chip" data-set="${key}" data-v="${esc(v)}" aria-pressed="${String(val)===String(v)}">${esc(l)}</button>`).join('')}</div>`;
const swatches=(key,val)=>`<div class="swatches">${allCats().map(k=>`<button data-set="${key}" data-v="${esc(k)}" aria-pressed="${val===k}"><i style="background:${catColor(k)}"></i>${esc(cn(k))}</button>`).join('')}</div>`;
function openSheet(kind,id,cat,draft){const sc=scen();let d,title,h='',canDel=!!id;
 const list={bill:S.bills,sbill:sc&&sc.bills,actual:S.actuals,earner:S.earners,goal:S.buckets}[kind];const ex=id&&list?list.find(x=>x.id===id):null;
 if(kind==='bill'||kind==='sbill'){d=draft||(ex?{...ex}:{n:'',c:cat||Object.keys(CATS)[0]||'BILLS',a:0,f:'monthly',p:'All',acc:'',done:false});title=ex?'Edit bill':`New bill${cat?' in '+esc(cn(cat)):''}`;
  h=text('n',d.n,'Item','e.g. Water')+stepper('a',d.a,'Amount each time ($)',5)+`<div class="fld"><span class="lbl">How often</span>${seg('f',[['monthly','Monthly'],['yearly','Yearly']],d.f)}</div><div class="fld"><span class="lbl">Category</span>${swatches('c',d.c)}</div><div class="fld"><span class="lbl">Who</span>${seg('p',[['All','All'],...S.people.map(p=>[p.n,p.n])],d.p)}</div>`+
  (kind==='bill'?`<div class="fld"><span class="lbl">Account</span>${chipsSel('acc',[['','Not assigned'],...S.accounts.map(a=>[a.id,a.n])],d.acc)}</div><div class="toggle"><span>Done<small>Tick once it's been paid or transferred</small></span><button class="sw" data-tog="done" aria-pressed="${d.done}" aria-label="Done"></button></div><div style="height:8px"></div>`:'');}
 if(kind==='actual'){d=draft||(ex?{...ex,tags:[...(ex.tags||[])],files:[...(ex.files||[])]}:{c:cat||(CATS.EXPENSES?'EXPENSES':allCats()[0]||'EXPENSES'),item:'',a:0,date:TODAY,loc:'',tags:[],files:[]});title=ex?'Edit transaction':`New transaction${cat?' in '+esc(cn(cat)):''}`;
  const dd=parseYmd(d.date);S.sheet={kind,id,d,cal:{y:dd.getFullYear(),m:dd.getMonth()}};
  h=`<div class="fld"><span class="lbl">Date · <b id="f-datelbl">${esc(fmtDate(d.date))}</b></span><div class="btnrow" style="margin:0 0 6px"><button class="chip" data-dq="0">Today</button><button class="chip" data-dq="1">Yesterday</button></div><div class="cal" id="cal">${calInner()}</div></div>`+stepper('a',d.a,'Cost ($)',1)+text('item',d.item,'Description','e.g. Woolworths')+text('loc',d.loc,'Location','e.g. Brunswick')+
  `<div class="fld"><span class="lbl">Category</span>${swatches('c',d.c)}<div class="addrow"><input type="text" id="f-newcat" placeholder="Or a new category name" aria-label="New category"></div></div>
  <div class="fld"><span class="lbl">Tags, for filtering</span><div class="chips wrap" id="f-tags">${tagChips(d)}</div><div class="addrow"><input type="text" id="f-newtag" placeholder="Add a tag, e.g. work" aria-label="New tag"><button class="chip" data-a="add-tag">${ic('plus',13)} Tag</button></div></div>
  <div class="fld"><span class="lbl">Attachments</span><div class="atts" id="f-atts">${filesHTML()}</div><div class="btnrow" style="margin:6px 0 0"><label class="chip filechip">${ic('camera',13)} Photo<input type="file" id="f-photo" accept="image/*" capture="environment"></label><label class="chip filechip">${ic('clip',13)} File<input type="file" id="f-files" accept="image/*,application/pdf" multiple></label></div></div>`;}
 if(kind==='earner'){d=draft||(ex?{...ex}:{n:'',f:'fortnightly',pay:0});title=ex?`${esc(d.n)}'s pay`:'New earner';
  h=text('n',d.n,'Name','e.g. Sam')+`<div class="fld"><span class="lbl">Paid</span>${seg('f',[['fortnightly','Fortnightly'],['monthly','Monthly']],d.f)}</div>`+stepper('pay',d.pay,'Amount per pay ($)',50)+`<p class="hintp" id="f-pm">${money(d.pay*PPM[d.f],2)} a month</p>`;}
 if(kind==='goal'){d=draft||(ex?{...ex,split:{...ex.split}}:{n:'',m:100,start:0,target:5000,split:{}});title=ex?'Edit goal':'New savings goal';
  const sp=bucketSplit(d);const two=S.people.length===2;
  h=text('n',d.n,'Goal name','e.g. New car')+stepper('target',d.target,'Target ($)',500)+stepper('m',d.m,'Monthly contribution ($)',25)+stepper('start',d.start,'Saved so far ($)',100)+
  (S.people.length?`<div class="fld"><span class="lbl">Split</span>${two?`<div class="split"><span>${esc(S.people[0].n)} <b class="num" id="sp-0">${Math.round(sp[S.people[0].n])}%</b></span><input type="range" min="0" max="100" step="5" value="${sp[S.people[0].n]}" data-range="split" aria-label="${esc(S.people[0].n)}'s share"><span>${esc(S.people[1].n)} <b class="num" id="sp-1">${Math.round(sp[S.people[1].n])}%</b></span></div>`:`<div class="pct-grid">${S.people.map(p=>`<label>${esc(p.n)}<input type="text" inputmode="decimal" value="${Math.round(sp[p.n]*10)/10}" data-splitp="${esc(p.n)}">%</label>`).join('')}</div>`}<button class="lnk" data-a="split-even" style="padding-left:0">Split evenly</button></div>`:'<p class="hintp">Add people in Settings to split this goal between them.</p>');}
 if(kind!=='actual')S.sheet={kind,id,d};
 $('sheet').innerHTML=`<div class="grab"></div><h2>${title}<button class="back" data-close aria-label="Close">${ic('close',18)}</button></h2><div class="sbody" id="sbody">${h}</div><div class="acts">${canDel?`<button class="del" data-del>Delete</button>`:`<button data-close>Cancel</button>`}<button class="go" data-save>Save</button></div>`;
 $('sbody').scrollTop=0;document.body.classList.add('sheeton');setMenu(false);loadThumbs();}
function tagChips(d){const ts=Array.from(new Set([...allTags(),...(d.tags||[])])).sort();return ts.map(t=>`<button class="chip" data-tag="${esc(t)}" aria-pressed="${(d.tags||[]).includes(t)}">#${esc(t)}</button>`).join('')||'<span class="hintp" style="margin:0">No tags yet</span>';}
function closeSheet(){document.body.classList.remove('sheeton');S.sheet=null;}
function bump(key,dir,st){const el=$('f-'+key);let v=parseFloat(el.value)||0;v=Math.max(0,Math.round((v+dir*st)/st)*st);el.value=v;S.sheet.d[key]=v;if(key==='pay'&&$('f-pm'))$('f-pm').textContent=money(v*PPM[S.sheet.d.f],2)+' a month';}
function saveSheet(){const {kind,id,d}=S.sheet;const sc=scen();
 if((kind==='bill'||kind==='sbill'||kind==='earner'||kind==='goal')&&!String(d.n||'').trim())d.n=kind==='earner'?'New earner':kind==='goal'?'New goal':'New item';
 if(kind==='actual'){const nt=$('f-newtag').value.trim().replace(/^#/,'').toLowerCase().slice(0,30);if(nt&&!d.tags.includes(nt))d.tags.push(nt);const nc=normCat($('f-newcat').value);if(nc){d.c=nc;if(!CATS[nc])CATS[nc]=defaultCatColor(nc);}d.loc=String(d.loc||'').slice(0,120);}
 const list={bill:S.bills,sbill:sc&&sc.bills,actual:S.actuals,earner:S.earners,goal:S.buckets}[kind];
 let removed=[];if(id){const i=list.findIndex(x=>x.id===id);if(kind==='actual'&&i>=0){const keep=new Set((d.files||[]).map(f=>f.path).filter(Boolean));removed=(list[i].files||[]).map(f=>f.path).filter(p=>p&&!keep.has(p));}if(i>=0)list[i]=d;else list.push(d);}else{d.id=uid();list.push(d);}
 if(kind==='actual'&&d.date&&!d.date.startsWith(curMonth()))S.month=d.date.slice(0,7);
 closeSheet();render();toast('Saved');if(kind==='actual'){removeStoredFiles(removed);uploadPendingFiles(d);}}

/* ---------- privacy policy, shown inside the app ---------- */
async function openPrivacy(){$('pphost').innerHTML=`<section class="ppage" id="ppage" role="dialog" aria-modal="true" aria-labelledby="pp-title"><header class="top glass hasback"><button class="ptog" data-a="privacy-close" aria-label="Close privacy policy">${ic('back',18)}</button><h1 id="pp-title">Privacy policy<small id="pp-sub"></small></h1></header><div class="canvas pp" id="pp-body"><p class="soft">Loading…</p></div></section>`;document.body.classList.add('ppon');setMenu(false);drawer(false);closeSheet();$('ppage').scrollTop=0;$('ppage').querySelector('.ptog').focus();
 try{const r=await fetch('privacy.html',{cache:'no-cache'});if(!r.ok)throw new Error(r.status);const doc=new DOMParser().parseFromString(await r.text(),'text/html');
  doc.querySelectorAll('script,style,link,iframe,object,embed,form').forEach(n=>n.remove());doc.querySelectorAll('*').forEach(n=>[...n.attributes].forEach(at=>{if(/^on/i.test(at.name)||/^javascript:/i.test(at.value))n.removeAttribute(at.name);}));
  const h1=doc.querySelector('h1');if(h1)h1.remove();const upd=[...doc.querySelectorAll('p')].find(p=>/last updated/i.test(p.textContent));if(upd){$('pp-sub').textContent=upd.textContent.trim();upd.remove();}
  const root=doc.querySelector('main')||doc.querySelector('.wrap')||doc.body;const body=$('pp-body');if(body)body.innerHTML=root.innerHTML;
  body&&body.querySelectorAll('a[href]').forEach(a=>{a.target='_blank';a.rel='noopener';});}
 catch(e){const body=$('pp-body');if(body)body.innerHTML=`<p>The privacy policy couldn't be loaded. It's also at <a href="${esc(new URL('privacy.html',PUBLIC_SITE_URL).href)}" target="_blank" rel="noopener">${esc(new URL('privacy.html',PUBLIC_SITE_URL).href)}</a>.</p>`;}}
function closePrivacy(){document.body.classList.remove('ppon');setTimeout(()=>{if(!document.body.classList.contains('ppon'))$('pphost').innerHTML='';},300);}
/* ---------- actions ---------- */
function parsePaste(txt){let n=0;txt.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).forEach(l=>{const p=l.includes('\t')?l.split('\t'):l.split(',');let c,item,a;if(p.length>=3)[c,item,a]=p;else if(p.length===2){c='UNSORTED';[item,a]=p;}else return;c=String(c).trim()||'UNSORTED';item=String(item).trim();const v=parseFloat(String(a).replace(/[^0-9.\-]/g,''))||0;if(!item)return;
  c=normCat(c);if(!CATS[c])CATS[c]=defaultCatColor(c);S.actuals.push({id:uid(),c,item:item.slice(0,200),a:Math.round(Math.abs(v)*100)/100,date:TODAY,loc:'',tags:[],files:[]});n++;});return n;}
function act(a,t){const sc=scen();
 if(/^mfa-/.test(a))return mfaAction(a,t);
 if(/^(mem-|req-mfa|wdev-|undo-|ver-)/.test(a))return houseAction(a,t);
 switch(a){
 case 'scan':return scanReceipt();
 case 'sample-yes':S.confirm=null;loadSampleData();render();return toast('Sample household added.');
 case 'cancel':S.confirm=null;return render();
 case 'privacy':return openPrivacy();
 case 'privacy-close':return closePrivacy();
 case 'add-acc':{const v=$('new-acc').value.trim();if(!v)return;S.accounts.push({id:uid(),n:v,d:''});return render();}
 case 'accdel-yes':{const id=S.confirm.acc;S.accounts=S.accounts.filter(x=>x.id!==id);S.bills.forEach(b=>{if(b.acc===id)b.acc='';});Object.keys(S.xfer.done).forEach(k=>{if(k.endsWith('|'+id))delete S.xfer.done[k];});S.confirm=null;return render();}
 case 'untick':S.confirm='untick';return render();
 case 'untick-yes':S.bills.forEach(b=>b.done=false);S.xfer.done={};S.confirm=null;render();return toast('All ticks cleared');
 case 'add-cat-b':case 'add-cat':{const v=normCat($(a==='add-cat'?'new-cat':'new-cat-b').value);if(!v)return;if(CATS[v])return toast(`"${cn(v)}" already exists.`);CATS[v]=defaultCatColor(v);return render();}
 case 'cat-del-yes':{const c=S.confirm.cat;if(!CATS.UNSORTED)CATS.UNSORTED=defaultCatColor('UNSORTED');S.actuals.forEach(x=>{if(x.c===c)x.c='UNSORTED';});S.favs.forEach(f=>{if(f.c===c)f.c='UNSORTED';});delete CATS[c];S.confirm=null;return render();}
 case 'paste':{const n=parsePaste($('paste').value);if(!n)return toast('Couldn\'t find any usable rows in that paste.');render();return toast(`Added ${plural(n,'pasted row')}.`);}
 case 'split-even':S.sheet.d.split={};return openSheet(S.sheet.kind,S.sheet.id,null,S.sheet.d);
 case 'scen-new':{const s={id:uid(),name:'Scenario '+(S.scenarios.length+1),bills:S.bills.map(b=>({...b,id:uid()})),buckets:S.buckets.map(b=>({...b,id:uid(),split:{...b.split}}))};S.scenarios.push(s);S.scenSel=s.id;return render();}
 case 'scen-dup':{const s={id:uid(),name:sc.name+' copy',bills:sc.bills.map(b=>({...b,id:uid()})),buckets:sc.buckets.map(b=>({...b,id:uid(),split:{...b.split}}))};S.scenarios.push(s);S.scenSel=s.id;return render();}
 case 'scen-apply':S.confirm='apply';return render();
 case 'scen-apply-yes':S.bills=sc.bills.map(b=>({...b,id:uid(),done:false}));S.buckets=sc.buckets.map(b=>({...b,id:uid(),split:{...b.split}}));sc.bills.forEach(b=>{if(!CATS[b.c])CATS[b.c]=defaultCatColor(b.c);});S.confirm=null;render();return toast(`"${sc.name}" is now your live budget.`);
 case 'scen-del':S.confirm='sdel';return render();
 case 'scen-del-yes':S.scenarios=S.scenarios.filter(s=>s.id!==sc.id);S.scenSel=S.scenarios.length?S.scenarios[0].id:null;S.confirm=null;return render();
 case 'sg-add':sc.buckets.push({id:uid(),n:'New goal',target:1000,start:0,m:50,split:{}});return render();
 case 'copy-code':(navigator.clipboard?navigator.clipboard.writeText(household.invite_code):Promise.reject()).then(()=>toast('Invite code copied')).catch(()=>toast('Copy failed, the code is shown above'));return;
 case 'new-code':S.confirm='code';return render();
 case 'new-code-yes':{S.confirm=null;sb.rpc('regenerate_invite_code',{p_household:household.id}).then(({data,error})=>{if(error||!data){render();return toast(householdRpcError(error,'Couldn\'t create a new code. Please try again.'));}household.invite_code=data;household.invite_expires_at=new Date(Date.now()+48*36e5).toISOString();render();toast('New invite code created. The old one no longer works.');});return;}
 case 'sample':S.confirm='sample';return render();
 case 'add-person':{const v=$('new-person').value.trim().slice(0,40);if(!v)return;if(v.toLowerCase()==='all')return toast('"All" is already the shared option.');if(!S.people.some(p=>p.n.toLowerCase()===v.toLowerCase()))S.people.push({n:v,c:null});return render();}
 case 'tpl':case 'export-data':return exportWorkbook(a==='export-data');
 case 'export-custom':return exportCustomWorkbook(S.exp,($('exp-name')&&$('exp-name').value.trim())||S.expName||defaultExportName());
 case 'signout':return signOutEverywhere();
 case 'delete':S.confirm='delete';return render();
 case 'delete-yes':if($('del-type').value.trim().toUpperCase()!=='DELETE')return toast('Type DELETE to confirm.');return deleteMyAccount(t);
 }}

/* ---------- category and people rules (same as the live app) ---------- */
function renameCategory(o,v){v=normCat(v);if(!v||v===o)return render();if(allCats().some(k=>k!==o&&k===v)){toast(`"${cn(v)}" already exists.`);return render();}
 setCats(Object.keys(CATS).map(k=>[k===o?v:k,CATS[k]]));if(!CATS[v])CATS[v]=defaultCatColor(v);
 S.bills.forEach(b=>{if(b.c===o)b.c=v});S.actuals.forEach(a=>{if(a.c===o)a.c=v});S.favs.forEach(f=>{if(f.c===o)f.c=v});if(S.qa.c===o)S.qa.c=v;S.scenarios.forEach(s=>s.bills.forEach(b=>{if(b.c===o)b.c=v}));render();}
function deleteCategory(c){const n=S.bills.filter(b=>b.c===c).length;if(n)return toast(`"${cn(c)}" still has ${plural(n,'bill')}. Move or remove them first.`);
 if(S.actuals.some(a=>a.c===c)){S.confirm={cat:c};return render();}delete CATS[c];render();}
function renamePerson(o,v){v=v.trim().slice(0,40);if(!v||v===o)return render();if(v.toLowerCase()==='all'||S.people.some(x=>x.n!==o&&x.n.toLowerCase()===v.toLowerCase())){toast(`"${v}" is already taken.`);return render();}const p=S.people.find(x=>x.n===o);p.n=v;
 const fix=b=>{if(b.split&&b.split[o]!==undefined){b.split[v]=b.split[o];delete b.split[o];}};S.bills.forEach(b=>{if(b.p===o)b.p=v});S.buckets.forEach(fix);S.scenarios.forEach(s=>{s.bills.forEach(b=>{if(b.p===o)b.p=v});s.buckets.forEach(fix);});
 if(S.xfer.freq[o]){S.xfer.freq[v]=S.xfer.freq[o];delete S.xfer.freq[o];}Object.keys(S.xfer.done).forEach(k=>{if(k.startsWith(o+'|')){S.xfer.done[v+k.slice(o.length)]=S.xfer.done[k];delete S.xfer.done[k];}});render();}
function deletePerson(i){const p=S.people.splice(i,1)[0];S.bills.forEach(b=>{if(b.p===p.n)b.p='All'});S.buckets.forEach(b=>{if(b.split)delete b.split[p.n]});render();toast(`${p.n} removed. Their bills now show as All.`);}

/* ---------- events ---------- */
let hold=null;
document.addEventListener('pointerdown',e=>{const b=e.target.closest('[data-step]');if(!b)return;e.preventDefault();const k=b.dataset.step,dir=+b.dataset.d,st=+b.dataset.st;bump(k,dir,st);let n=0;hold=setTimeout(function rep(){bump(k,dir,st);n++;hold=setTimeout(rep,n>10?40:90)},420);});
['pointerup','pointercancel','pointerleave'].forEach(t=>document.addEventListener(t,()=>{clearTimeout(hold);hold=null},true));
document.addEventListener('click',e=>{
 // Links to research: in the iPhone/Mac app, open in the in-app browser sheet.
 const ext=e.target.closest('a[data-ext]');if(ext){const B=isNativeApp()&&nativePlugin('Browser');if(B){e.preventDefault();B.open({url:ext.dataset.ext}).catch(()=>{});}return;}
 const fn=e.target.closest('.fnode');if(fn){S.flow.sel=fn.dataset.node;return render();}
 const t=e.target.closest('button,tr.row,#scrim');if(!t||t.closest('svg'))return;const ds=t.dataset;
 if(t.id==='fab')return setMenu(!document.body.classList.contains('menu'));
 if(t.id==='scrim'){setMenu(false);closeSheet();drawer(false);return;}
 if(S.sheet&&t.closest('#sheet')){const d=S.sheet.d;
  if(ds.openfile!==undefined){const f=d.files[+ds.openfile];if(f)openAttachment(f);return;}
  if(ds.set){d[ds.set]=ds.v;t.parentElement.querySelectorAll('[data-set]').forEach(x=>x.setAttribute('aria-pressed',x===t));if(ds.set==='f'&&$('f-pm'))$('f-pm').textContent=money(d.pay*PPM[d.f],2)+' a month';if(ds.set==='c'&&$('f-newcat'))$('f-newcat').value='';return;}
  if(ds.day){d.date=ds.day;$('cal').innerHTML=calInner();$('f-datelbl').textContent=fmtDate(d.date);return;}
  if(ds.cal){const c=S.sheet.cal;c.m+=+ds.cal;if(c.m<0){c.m=11;c.y--;}if(c.m>11){c.m=0;c.y++;}$('cal').innerHTML=calInner();return;}
  if(ds.dq!==undefined){const x=new Date(today);x.setDate(x.getDate()-(+ds.dq));d.date=ymd(x);S.sheet.cal={y:x.getFullYear(),m:x.getMonth()};$('cal').innerHTML=calInner();$('f-datelbl').textContent=fmtDate(d.date);return;}
  if(ds.tag){d.tags=d.tags.includes(ds.tag)?d.tags.filter(x=>x!==ds.tag):[...d.tags,ds.tag];t.setAttribute('aria-pressed',d.tags.includes(ds.tag));return;}
  if(ds.rmfile!==undefined){d.files.splice(+ds.rmfile,1);$('f-atts').innerHTML=filesHTML();return;}
  if(ds.a==='add-tag'){const v=$('f-newtag').value.trim().replace(/^#/,'').toLowerCase();if(v){if(!d.tags.includes(v))d.tags.push(v);$('f-newtag').value='';$('f-tags').innerHTML=tagChips(d);}return;}
  if(ds.tog){d[ds.tog]=!d[ds.tog];t.setAttribute('aria-pressed',d[ds.tog]);return;}
  if(ds.quick){const el=$('f-a');const v=(parseFloat(el.value)||0)+ +ds.quick;el.value=v;d.a=v;return;}
  if('close' in ds)return closeSheet();
  if('save' in ds)return saveSheet();
  if('del' in ds){const {kind,id}=S.sheet,sc=scen();const list={bill:S.bills,sbill:sc&&sc.bills,actual:S.actuals,earner:S.earners,goal:S.buckets}[kind];const i=list.findIndex(x=>x.id===id);if(i>=0){const gone=list.splice(i,1)[0];if(kind==='actual')removeStoredFiles((gone.files||[]).map(f=>f.path));}closeSheet();render();return toast('Deleted');}
 }
 if(ds.a==='qa-add')return qaAdd();
 if('widgeton' in ds){return toggleWidgetFavourites();}
 if(ds.favdel!==undefined){S.favs.splice(+ds.favdel,1);return render();}
 if(ds.a==='add-fav'){S.favs.push({id:uid(),item:'New favourite',a:10,c:CATS[S.qa.c]?S.qa.c:(allCats()[0]||'EXPENSES')});render();const ins=document.querySelectorAll('[data-favf=item]');const el=ins[ins.length-1];if(el){el.focus();el.select();}return;}
 if('editfavs' in ds){go('setup');setTimeout(()=>{const el=$('set-widgets');el&&el.scrollIntoView({block:'start'});},60);return;}
 if(ds.wq!==undefined)return widgetQuick(ds.wq);
 if('wscan' in ds){go('spend');if(S.canScan)return scanReceipt();const f=$('qa-scan');f&&f.click();return;}
 if(ds.wfav!==undefined){if(!S.widgetOn&&isNativeApp()){widgetQuick(S.favs[+ds.wfav].c);return toast('Favourites from widgets are off, so this opens quick add instead.');}const f=S.favs[+ds.wfav];S.actuals.push({id:uid(),c:f.c,item:f.item,a:f.a,date:TODAY,loc:'',tags:[],files:[]});t.classList.add('done');render();return toast(`Logged ${f.item} · ${money(f.a,2)}`);}
 if(ds.tagf!==undefined){S.tagFilter=ds.tagf;return render();}
 if(ds.mon!==undefined){if(ds.mon==='0'){S.month='';return render();}const d=parseYmd(curMonth()+'-01');d.setMonth(d.getMonth()+(+ds.mon));const m=ymd(d).slice(0,7);S.month=m>=TODAY.slice(0,7)?'':m;return render();}
 if(ds.qacat){S.qa.c=ds.qacat;go('spend');setTimeout(()=>$('qa-a').focus(),50);return;}
 if(ds.a)return act(ds.a,t);
 if(ds.go)return go(ds.go);
 if('drawer' in ds||'collapse' in ds){if(innerWidth>=900){S.collapsed=!S.collapsed;LSset('mm-collapsed',S.collapsed?'1':'0');$('shell').classList.toggle('collapsed',S.collapsed);return render();}return drawer('drawer' in ds);}
 if(ds.crumb&&home)return home.go(+ds.crumb);
 if(ds.child&&home)return home.tapChild(+ds.child);
 if(ds.tick){const b=S.bills.find(x=>x.id===ds.tick);b.done=!b.done;return render();}
 if(ds.edit)return openSheet(ds.edit,ds.id||null,ds.cat);
 if(ds.mode){S.billMode=ds.mode;LSset('mm-billmode',ds.mode);return render();}
 if(ds.accdel){const n=S.bills.filter(b=>b.acc===ds.accdel).length;if(n){S.confirm={acc:ds.accdel};return render();}S.accounts=S.accounts.filter(a=>a.id!==ds.accdel);return render();}
 if(ds.catdel)return deleteCategory(ds.catdel);
 if(ds.xfreq){S.xfer.freq[ds.xfreq]=ds.v;return render();}
 if(ds.xdone){S.xfer.done[ds.xdone]=!S.xfer.done[ds.xdone];return render();}
 if(ds.scen){S.scenSel=ds.scen;S.confirm=null;return render();}
 if(ds.sgdel){const sc=scen();sc.buckets=sc.buckets.filter(b=>b.id!==ds.sgdel);return render();}
 if(ds.fdata){S.flow.data=ds.fdata;S.flow.sel='income';return render();}
 if(ds.fmode){S.flow.mode=ds.fmode;S.flow.sel='income';return render();}
 if(ds.fcstep){S.fc[ds.fcstep]=Math.max(0,Math.min(20,Math.round((S.fc[ds.fcstep]+ +ds.d*0.5)*10)/10));return render();}
 if(ds.jump){const el=$('set-'+ds.jump);el&&el.scrollIntoView({behavior:reduce?'auto':'smooth',block:'start'});return;}
 if(ds.expset){S.exp=S.exp.includes(ds.expset)?S.exp.filter(x=>x!==ds.expset):[...S.exp,ds.expset];return render();}
 if(ds.preset!==undefined){S.people[+ds.preset].c=null;return render();}
 if(ds.pdel!==undefined)return deletePerson(+ds.pdel);
 if(ds.creset!==undefined){const k=Object.keys(CATS)[+ds.creset];CATS[k]=defaultCatColor(k);return render();}
 if(ds.cdel!==undefined)return deleteCategory(Object.keys(CATS)[+ds.cdel]);
 if(ds.themeSet){S.theme=ds.themeSet;LSset('mm-theme',S.theme);applyTheme();return render();}
 if('iotdset' in ds){try{localStorage.setItem('mm-iotd-off',iotdOff()?'0':'1');}catch(e){}return render();}
 if(ds.hand){S.hand=ds.hand;LSset('mm-hand',S.hand);document.body.classList.toggle('lefty',S.hand==='left');return render();}
 if(ds.idle){const v=Math.min(60,Math.max(5,idleMinutes()+ +ds.idle));LSset(IDLE_KEY,String(v));markActive(true);return render();}
 if('bio' in ds){return toggleBiometric();}
});
document.addEventListener('input',e=>{const t=e.target,d=t.dataset;
 if(S.sheet&&t.closest('#sheet')){const D=S.sheet.d;
  if(d.sf)D[d.sf]=t.value;
  if(d.num){D[d.num]=parseFloat(t.value.replace(/[^0-9.]/g,''))||0;if(d.num==='pay'&&$('f-pm'))$('f-pm').textContent=money(D.pay*PPM[D.f],2)+' a month';}
  if(d.range==='split'){const a=S.people[0].n,b=S.people[1].n;D.split={[a]:+t.value,[b]:100-t.value};$('sp-0').textContent=t.value+'%';$('sp-1').textContent=(100-t.value)+'%';}
  if(d.splitp){const sp=bucketSplit(D);sp[d.splitp]=Math.max(0,Math.min(100,parseFloat(t.value)||0));D.split=sp;}
  return;}
 if(t.id==='qa-a')S.qa.a=t.value;if(t.id==='qa-item')S.qa.item=t.value;
 if(t.id==='fc-months'){$('fc-mv').textContent=t.value+' months';}});
document.addEventListener('change',e=>{const t=e.target,d=t.dataset;
 if((t.id==='f-files'||t.id==='f-photo')&&S.sheet){[...t.files].forEach(f=>{if(S.sheet.d.files.length>=10)return toast('Up to 10 attachments per transaction.');S.sheet.d.files.push({name:f.name,type:f.type,file:f,url:/^image\//.test(f.type)?URL.createObjectURL(f):''});});t.value='';$('f-atts').innerHTML=filesHTML();return;}
 if(t.closest('#sheet'))return;
 if(t.id==='qa-c'){S.qa.c=t.value;return;}
 if(t.id==='qa-scan'&&t.files[0]){const f=t.files[0];t.value='';readReceipt(f);return;}
 if(t.id==='qa-file'&&t.files[0]){S.qa.files=[...t.files].slice(0,10).map(f=>({name:f.name,type:f.type,file:f,url:/^image\//.test(f.type)?URL.createObjectURL(f):''}));t.value='';return render();}
 if(t.id==='fc-months'){S.fc.months=+t.value;return render();}
 if(d.bf){billField(t);return;}
 if(d.favf){const f=S.favs[+d.i];if(d.favf==='a'){const v=parseFloat(t.value.replace(/[^0-9.]/g,''));if(v>0)f.a=Math.round(v*100)/100;}else if(d.favf==='item'){if(t.value.trim())f.item=t.value.trim();}else f.c=t.value;return render();}
 if(d.accname){const a=S.accounts.find(x=>x.id===d.accname);if(t.value.trim())a.n=t.value.trim();return render();}
 if(d.accdet){S.accounts.find(x=>x.id===d.accdet).d=t.value.trim();return render();}
 if(d.catren)return renameCategory(d.catren,t.value);
 if(d.scenname!==undefined){if(t.value.trim())scen().name=t.value.trim();return render();}
 if(d.sg){const b=scen().buckets.find(x=>x.id===d.sg);if(d.f==='n'){if(t.value.trim())b.n=t.value.trim();}else b[d.f]=Math.max(0,parseFloat(t.value)||0);return render();}
 if(d.pname!==undefined)return renamePerson(S.people[+d.pname].n,t.value);
 if(d.pcol!==undefined){S.people[+d.pcol].c=t.value;return render();}
 if(d.cname!==undefined)return renameCategory(Object.keys(CATS)[+d.cname],t.value);
 if(d.ccol!==undefined){CATS[Object.keys(CATS)[+d.ccol]]=t.value;return render();}
 if(t.id==='budget-name'){const v=t.value.trim().slice(0,80)||'Our household';S.budgetName=v;household.name=v;render();sb.rpc('rename_household',{p_name:v}).then(({error})=>toast(error?'Couldn\'t save the new name: '+error.message:'Budget name saved'));return;}
 if(t.id==='exp-name'){S.expName=t.value.trim()||'Money Manifest export';return;}
 if(t.id==='f-import'&&t.files[0]){const f=t.files[0];t.value='';return importWorkbook(f);}
 if(t.id==='f-bank'&&t.files[0]){const f=t.files[0];t.value='';return importBankStatement(f);}
});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.target.id==='qa-a'||e.target.id==='qa-item')){e.preventDefault();qaAdd();return;}if(e.key==='Enter'&&e.target.id==='f-newtag'){e.preventDefault();$('sheet').querySelector('[data-a=add-tag]').click();return;}if(e.key==='Enter'&&e.target.classList&&e.target.classList.contains('ifield')){e.preventDefault();e.target.blur();return;}if(e.key==='Escape'){setMenu(false);closeSheet();drawer(false);closePrivacy();}if(e.key==='Enter'&&e.target.id){const m={'new-acc':'add-acc','new-cat':'add-cat','new-cat-b':'add-cat-b','new-person':'add-person'}[e.target.id];if(m)act(m);}});
let lastW=innerWidth;addEventListener('resize',()=>{if((innerWidth>=900)!==(lastW>=900))render();lastW=innerWidth;});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(S.theme==='auto'){applyTheme();render();}});
applyTheme();document.body.classList.toggle('lefty',S.hand==='left');$('shell').classList.toggle('collapsed',S.collapsed);
/* ============================= DATA: database rows <-> screen state =============================
   The screens work on S (bills, earners, buckets, actuals, accounts, people, CATS, scenarios,
   forecast, transfers, favourites). The database keeps the same tables and shapes as before,
   so older copies of the app keep working alongside this one:
     expenses        -> S.bills     {id, n:item, c:category, a:amount, f:'monthly'|'yearly', p:person, acc, done}
     earners         -> S.earners   {id, n:name, f:'fortnightly'|'monthly', pay: amount per pay}
     savings_buckets -> S.buckets   {id, n:name, target, start, m:monthly, split}
     actuals         -> S.actuals   {id, c, item, a, date:'YYYY-MM-DD', loc, tags:[], files:[{name,type,path,size}]}
     ledger_settings -> people, categories (+colours), accounts, scenarios, forecast, transfers, favourites
   Category names are stored in capitals, as they always have been, and shown in Title Case. */

const PAYS_PER_MONTH = { FORTNIGHTLY: 2, MONTHLY: 1 };
const DEFAULT_CATEGORIES = ['BILLS','CAR','EXPENSES','INSURANCES','LOANS','MORTGAGE / RENTAL','SUBSCRIPTIONS','YEARLY BILLS'];
const CAT_DEFAULTS = {'MORTGAGE / RENTAL':'#A9D6EE','BILLS':'#B9C6F2','CAR':'#F6B48F','INSURANCES':'#D8B8E6','LOANS':'#C8C2CC',
  'SUBSCRIPTIONS':'#F4C2D7','EXPENSES':'#A8DCC4','YEARLY BILLS':'#E2DC9E','UNSORTED':'#D6CFCF'};
const CAT_EXTRA = ['#F7A3B6','#F7CAA3','#B5E0D0','#C9B3E3','#F2D49B','#A3C9F7','#E8B4C8','#C6D8A3'];
function defaultCatColor(name){
  const k = String(name||'').toUpperCase();
  if(CAT_DEFAULTS[k]) return CAT_DEFAULTS[k];
  let h = 0; for(const ch of k) h = (h*31 + ch.charCodeAt(0)) >>> 0;
  return CAT_EXTRA[h % CAT_EXTRA.length];
}
const titleCase = s => String(s||'').toLowerCase().replace(/(^|[^a-z'])([a-z])/g, (m,a,b)=> a + b.toUpperCase());
const cn = c => titleCase(c);                 // how a category name is shown
const normCat = c => String(c||'').trim().toUpperCase();
function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, m=> ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
const newId = ()=> uuid();
// Shared settings are written by every member, so anything used in the page's markup is
// checked here: colours must be real #RRGGBB values and IDs plain letters, digits, - and _.
const okColor = c => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) ? c : null;
const okId = id => (typeof id === 'string' || typeof id === 'number') && /^[A-Za-z0-9_-]{1,64}$/.test(String(id)) ? String(id) : newId();
const okText = (v, n) => String(v == null ? '' : v).slice(0, n || 200);
const round2 = v => Math.round((Number(v)||0)*100)/100;

let FC_RAW = {};                // forecast JSON as stored, so keys this version doesn't use are kept
let INCOME_FREQ_RAW = 'FORTNIGHTLY';
const serverIds = { expenses:new Set(), earners:new Set(), savings_buckets:new Set(), actuals:new Set() };

function expToBill(r){ return { id:r.id, n:r.item||'', c:normCat(r.category)||'UNSORTED', a:Number(r.amount)||0,
  f:String(r.frequency||'MONTHLY').toUpperCase()==='YEARLY'?'yearly':'monthly', p:r.person||'All', acc:r.account_id||r.account||'', done:!!(r.actioned) }; }
function billToExp(b){ return { id:b.id, category:normCat(b.c)||'UNSORTED', item:b.n, person:b.p||'All',
  frequency:b.f==='yearly'?'YEARLY':'MONTHLY', amount:round2(b.a) }; }
function bucketFromRow(r){ return { id:r.id, n:r.name||'', target:Number(r.target)||0, start:Number(r.start_balance ?? r.start)||0,
  m:Number(r.monthly)||0, split:r.split||{} }; }
function bucketToScen(b){ return { id:b.id, name:b.n, target:round2(b.target), start:round2(b.start), monthly:round2(b.m), split:b.split||{} }; }

function applyServerData(settingsRow, exp, earn, buckets, actualRows){
  const st = settingsRow || {};
  const users = Array.isArray(st.users) ? st.users : [];
  const pcols = st.person_colors || {};
  S.people = users.filter(n=> typeof n === 'string' && n.trim()).slice(0, 20).map(n=> ({ n: okText(n, 60), c: okColor(pcols[n]) }));
  const cats = (Array.isArray(st.categories) && st.categories.length) ? st.categories : DEFAULT_CATEGORIES;
  const ccols = st.category_colors || {};
  const entries = [];
  cats.forEach(c=>{ const k = normCat(okText(c, 60)); if(k && !entries.some(e=> e[0]===k)) entries.push([k, okColor(ccols[k]) || okColor(ccols[c]) || defaultCatColor(k)]); });
  setCats(entries);
  const accIds = {};
  S.accounts = (Array.isArray(st.accounts) ? st.accounts : []).slice(0, 50).map(a=>{ const id = okId(a && a.id); if(a && a.id != null) accIds[a.id] = id; return { id, n:okText(a && a.name, 60), d:okText(a && a.details, 120) }; });
  INCOME_FREQ_RAW = st.income_frequency || 'FORTNIGHTLY';
  FC_RAW = Object.assign({ months:18, incomeGrowth:0, expenseInflation:2 }, st.forecast || {});
  S.fc = { months: Math.max(3, Math.min(60, Number(FC_RAW.months)||18)), inc: Number(FC_RAW.incomeGrowth)||0, inf: Number(FC_RAW.expenseInflation)||0 };
  const tf = FC_RAW.transferFreq || {}, freq = {};
  Object.keys(tf).forEach(p=>{ const v = String(tf[p]).toUpperCase(); if(v==='FORTNIGHTLY'||v==='MONTHLY') freq[p] = v.toLowerCase(); });
  const done = {}; const td = FC_RAW.transferDone || {};
  Object.keys(td).slice(0, 200).forEach(k=>{ if(td[k] === true) done[okText(k, 140)] = true; });
  S.xfer = { freq, done };
  S.favs = (Array.isArray(st.favourites) ? st.favourites : []).slice(0, 6).map(f=> ({ id:okId(f && f.id), item:okText(f && f.item, 80), a:round2(f && f.amount), c:normCat(okText(f && f.category, 60))||'EXPENSES' }));

  S.bills = (exp||[]).map(expToBill).map(b=> Object.assign(b, { acc: b.acc ? (accIds[b.acc] || '') : '' }));
  // Earners store a monthly figure. Older data has no pay frequency on each earner:
  // those were saved with one household frequency, some converting fortnightly as x26/12.
  const legacyFactor = (FC_RAW.payMethod === 'TWO_PAYS') ? 2 : 26/12;
  let migrated = false;
  S.earners = (earn||[]).map(r=>{
    let f = String(r.pay_frequency||'').toUpperCase(), monthly = Number(r.monthly)||0;
    if(!PAYS_PER_MONTH[f]){
      f = String(INCOME_FREQ_RAW).toUpperCase()==='MONTHLY' ? 'MONTHLY' : 'FORTNIGHTLY';
      if(f==='FORTNIGHTLY') monthly = monthly / legacyFactor * 2;
      migrated = true;
    }
    return { id:r.id, n:r.name||'', f:f.toLowerCase(), pay: round2(monthly / PAYS_PER_MONTH[f]) };
  });
  if(FC_RAW.payMethod !== 'TWO_PAYS'){ FC_RAW.payMethod = 'TWO_PAYS'; migrated = true; }
  S.buckets = (buckets||[]).map(bucketFromRow);
  S.actuals = (actualRows||[]).map(r=> ({ id:r.id, c:normCat(r.category)||'UNSORTED', item:r.item||'', a:Number(r.amount)||0,
    date: r.spent_on || (r.updated_at ? ymd(new Date(r.updated_at)) : TODAY), loc:r.location||'',
    tags: Array.isArray(r.tags) ? r.tags.map(String) : [], files: Array.isArray(r.attachments) ? r.attachments.filter(f=> f && f.path) : [] }));
  S.scenarios = (Array.isArray(st.scenarios) ? st.scenarios : []).slice(0, 30).map(s=> ({ id:okId(s && s.id), name:okText(s && s.name, 80)||'Scenario',
    bills:(Array.isArray(s && s.expenses) ? s.expenses : []).map(e=> Object.assign(expToBill(e), { id:okId(e && e.id), acc:'' })),
    buckets:(Array.isArray(s && s.savings) ? s.savings : []).map(b=> Object.assign(bucketFromRow(b), { id:okId(b && b.id) })) }));
  if(!S.scenarios.some(s=> s.id===S.scenSel)) S.scenSel = S.scenarios.length ? S.scenarios[0].id : null;
  // Categories used by entries but missing from the list are added, so they get a colour.
  [...S.bills, ...S.actuals].forEach(x=>{ if(x.c && !CATS[x.c]) CATS[x.c] = defaultCatColor(x.c); });

  serverIds.expenses = new Set(S.bills.map(b=> b.id));
  serverIds.earners = new Set(S.earners.map(e=> e.id));
  serverIds.savings_buckets = new Set(S.buckets.map(b=> b.id));
  serverIds.actuals = new Set(S.actuals.map(a=> a.id));
  return { migrated };
}

function settingsRow(){
  const pc = {}; S.people.forEach(p=>{ if(p.c) pc[p.n] = p.c; });
  const cc = {}; Object.keys(CATS).forEach(k=>{ if(CATS[k] && CATS[k].toLowerCase() !== defaultCatColor(k).toLowerCase()) cc[k] = CATS[k]; });
  const tf = {}; Object.keys(S.xfer.freq).forEach(p=> tf[p] = String(S.xfer.freq[p]).toUpperCase());
  let tz = null; try{ tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null; }catch(e){}
  return {
    household_id: household.id,
    users: S.people.map(p=> p.n),
    categories: Object.keys(CATS),
    category_colors: cc,
    person_colors: pc,
    accounts: S.accounts.map(a=> ({ id:a.id, name:a.n, details:a.d||'' })),
    scenarios: S.scenarios.map(s=> ({ id:s.id, name:s.name, expenses:s.bills.map(billToExp), savings:s.buckets.map(bucketToScen) })),
    income_frequency: INCOME_FREQ_RAW,
    forecast: Object.assign({}, FC_RAW, { months:S.fc.months, incomeGrowth:S.fc.inc, expenseInflation:S.fc.inf,
      transferFreq: tf, transferDone: S.xfer.done, payMethod:'TWO_PAYS' }),
    favourites: S.favs.map(f=> ({ id:f.id, item:f.item, amount:round2(f.a), category:f.c })),
    time_zone: tz
  };
}
const savedFiles = a => (a.files||[]).filter(f=> f && f.path).map(f=> ({ name:String(f.name||'file').slice(0,120), type:f.type||'', path:f.path, size:f.size||0 }));
function rowsFor(){
  const hid = household.id;
  return {
    expenses: S.bills.map(b=> Object.assign(billToExp(b), { household_id:hid, account_id:b.acc||null, actioned:!!b.done })),
    earners: S.earners.map(e=> ({ id:e.id, household_id:hid, name:e.n, monthly:round2(e.pay*(e.f==='fortnightly'?2:1)), pay_frequency:e.f.toUpperCase() })),
    savings_buckets: S.buckets.map(b=> ({ id:b.id, household_id:hid, name:b.n, target:round2(b.target), start_balance:round2(b.start), monthly:round2(b.m), split:b.split||{} })),
    actuals: S.actuals.map(a=> ({ id:a.id, household_id:hid, category:normCat(a.c)||'UNSORTED', item:a.item||'', amount:round2(a.a),
      spent_on:a.date||TODAY, location:String(a.loc||'').slice(0,120), tags:(a.tags||[]).slice(0,20), attachments:savedFiles(a).slice(0,10) }))
  };
}
// Everything that's saved, as one string: a change here means there's something to save.
function ledgerSnapshot(){
  return JSON.stringify([S.bills, S.earners, S.buckets, S.actuals.map(a=> [a.id,a.c,a.item,a.a,a.date,a.loc,a.tags,savedFiles(a)]),
    S.accounts, S.people, CATS, S.scenarios, S.fc, S.xfer, S.favs]);
}

async function findHousehold(){
  const { data, error } = await sb
    .from('household_members')
    .select('household_id, households(*)')
    .eq('user_id', session.user.id)
    .limit(1)
    .maybeSingle();
  if(error) throw error;
  return data ? data.households : null;
}

async function loadLedgerFromServer(){
  const results = await Promise.all([
    sb.from('ledger_settings').select('*').eq('household_id', household.id).maybeSingle(),
    sb.from('expenses').select('*').eq('household_id', household.id),
    sb.from('earners').select('*').eq('household_id', household.id),
    sb.from('savings_buckets').select('*').eq('household_id', household.id),
    sb.from('actuals').select('*').eq('household_id', household.id)
  ]);
  const tables = ['ledger_settings','expenses','earners','savings_buckets','actuals'];
  const failed = results.map((r,i)=> r.error ? tables[i] : null).filter(Boolean);
  if(failed.length){
    // Don't let a failed read wipe what's on screen with empty defaults.
    throw new Error(`Could not load ${failed.join(', ')} (${results.find(r=>r.error).error.message})`);
  }
  const [{ data: st }, { data: exp }, { data: earn }, { data: buckets }, { data: acts }] = results;
  S.budgetName = household.name || 'Our household';
  const r = applyServerData(st, exp, earn, buckets, acts);
  lastSavedSig = ledgerSnapshot();
  return r;
}

let realtimeChannel = null;
function subscribeRealtime(){
  if(realtimeChannel) sb.removeChannel(realtimeChannel);
  let debounce = null;
  const onChange = ()=>{
    clearTimeout(debounce);
    debounce = setTimeout(async ()=>{
      // A change of ours is still saving, or you're typing: check again shortly rather
      // than overwrite it or kick you out of the field.
      if(hasPendingLocalChanges() || isEditingField()){ onChange(); return; }
      const before = ledgerSnapshot();
      try{
        const { migrated } = await loadLedgerFromServer();
        if(migrated) saveState();
      }catch(e){ console.error(e); return; }
      if(ledgerSnapshot() !== before) render();
      syncWidgets();
    }, 500);
  };
  let ch = sb.channel('household-'+household.id);
  ['expenses','earners','savings_buckets','actuals','ledger_settings'].forEach(table=>{
    ch = ch.on('postgres_changes', { event:'*', schema:'public', table, filter:`household_id=eq.${household.id}` }, onChange);
  });
  realtimeChannel = ch.subscribe((status, err)=>{
    if(status === 'CHANNEL_ERROR' || status === 'TIMED_OUT'){
      console.error('Realtime subscription problem:', status, err);
      setSyncNote('Live sync interrupted. Reload to reconnect', true);
    }
  });
}

let saveTimer = null, syncInFlight = false, lastSavedSig = '', SYNC_NOTE = { text:'Synced', err:false };
function setSyncNote(text, err){
  SYNC_NOTE = { text, err:!!err };
  const n = document.getElementById('saveNote');
  if(n){ n.textContent = text; n.classList.toggle('err', !!err); }
}
function isEditingField(){
  const el = document.activeElement;
  return !!(el && el.closest && el.closest('#appRoot') && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !el.readOnly);
}
function hasPendingLocalChanges(){ return saveTimer !== null || syncInFlight || uploadsInFlight > 0; }

// Called after every redraw: saves only when something actually changed.
function saveIfChanged(){
  if(!ledgerLoaded || !household) return;
  const sig = ledgerSnapshot();
  if(sig === lastSavedSig) return;
  lastSavedSig = sig;
  saveState();
}

function saveState(){
  setSyncNote('Syncing…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async ()=>{
    saveTimer = null;
    syncInFlight = true;
    try{
      const rows = rowsFor();
      const calls = [ sb.from('ledger_settings').upsert(settingsRow()) ];
      Object.keys(rows).forEach(t=>{ if(rows[t].length) calls.push(sb.from(t).upsert(rows[t])); });
      // Rows removed here since the last save or load are deleted from the database too.
      const gone = {};
      Object.keys(rows).forEach(t=>{
        const now = new Set(rows[t].map(r=> r.id));
        gone[t] = [...serverIds[t]].filter(id=> !now.has(id));
        if(gone[t].length) calls.push(sb.from(t).delete().in('id', gone[t]));
      });
      const results = await Promise.all(calls);
      const failed = results.find(r=> r && r.error);
      if(failed){
        console.error('sync failed', failed.error);
        const msg = (failed.error && failed.error.message) || '';
        setSyncNote(/column|schema cache|relation/i.test(msg) ? 'Database needs updating: run redesign.sql' : 'Sync failed. Check your connection', true);
        lastSavedSig = '';            // try again on the next change
      } else {
        Object.keys(rows).forEach(t=>{ serverIds[t] = new Set(rows[t].map(r=> r.id)); });
        setSyncNote('Synced');
        syncWidgets();
      }
    }catch(e){
      console.error(e);
      setSyncNote('Sync failed. Check your connection', true);
      lastSavedSig = '';
    }finally{
      syncInFlight = false;
    }
  }, 350);
}

/* ---------- Attachments: a private Supabase Storage bucket, one folder per household ---------- */
let uploadsInFlight = 0;
const THUMBS = {};               // path -> object URL of the downloaded file
const MAX_UPLOAD = 10 * 1024 * 1024;
function safeFileName(n){ return String(n||'file').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(-60) || 'file'; }
async function prepareUpload(file){
  // Photos are resized to at most 2000px and saved as JPEG; PDFs go up as they are.
  if(/^image\//.test(file.type) && !/heic|heif/i.test(file.type)){
    try{
      const img = await createImageBitmap(file);
      const k = Math.min(1, 2000/Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width*k); cv.height = Math.round(img.height*k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      const blob = await new Promise(r=> cv.toBlob(r, 'image/jpeg', .85));
      if(blob) return { blob, type:'image/jpeg', name: String(file.name||'photo').replace(/\.[^.]+$/, '') + '.jpg' };
    }catch(e){ /* fall through and upload the original */ }
  }
  return { blob:file, type:file.type || 'application/octet-stream', name:file.name || 'file' };
}
// Uploads any files on this entry that haven't been uploaded yet, then saves.
async function uploadPendingFiles(entry){
  const pending = (entry.files||[]).filter(f=> f && f.file && !f.path);
  if(!pending.length) return;
  uploadsInFlight++;
  setSyncNote('Uploading…');
  let failed = 0;
  for(const f of pending){
    try{
      const p = await prepareUpload(f.file);
      if(p.blob.size > MAX_UPLOAD){ failed++; f.error = 'Over 10 MB'; continue; }
      const path = `${household.id}/${entry.id}/${uuid().slice(0,8)}-${safeFileName(p.name)}`;
      const { error } = await sb.storage.from('attachments').upload(path, p.blob, { contentType:p.type, upsert:false });
      if(error) throw error;
      f.path = path; f.type = p.type; f.name = p.name; f.size = p.blob.size;
      THUMBS[path] = f.url || URL.createObjectURL(p.blob);
      delete f.file;
    }catch(e){
      console.error('Upload failed', e);
      failed++; f.error = 'Not uploaded';
    }
  }
  // Files that couldn't be uploaded are dropped rather than left half-saved.
  entry.files = (entry.files||[]).filter(f=> f.path || !f.error);
  uploadsInFlight--;
  if(failed) toast(`${plural(failed,'attachment')} couldn't be uploaded. Check your connection (files must be under 10 MB).`);
  render();
}
function removeStoredFiles(paths){
  paths = (paths||[]).filter(Boolean);
  if(!paths.length) return;
  sb.storage.from('attachments').remove(paths).then(({ error })=>{ if(error) console.warn('Could not remove attachments', error); });
  paths.forEach(p=>{ if(THUMBS[p]){ URL.revokeObjectURL(THUMBS[p]); delete THUMBS[p]; } });
}
async function fileBlob(f){
  if(f.file) return f.file;
  const { data, error } = await sb.storage.from('attachments').download(f.path);
  if(error) throw error;
  return data;
}
// Fills in image thumbnails in the open editor once they've downloaded.
function loadThumbs(){
  document.querySelectorAll('img[data-thumb]').forEach(async img=>{
    const path = img.dataset.thumb;
    if(THUMBS[path]){ img.src = THUMBS[path]; return; }
    try{ const b = await fileBlob({ path }); THUMBS[path] = URL.createObjectURL(b); img.src = THUMBS[path]; }catch(e){ /* leave the placeholder */ }
  });
}
async function openAttachment(f){
  try{
    const blob = await fileBlob(f);
    const name = f.name || 'attachment';
    if(isNativeApp()){
      const FS = nativePlugin('Filesystem'), Share = nativePlugin('Share');
      if(!FS || !Share) return toast('Opening attachments needs the Filesystem and Share plugins in the app.');
      const data = await new Promise((res, rej)=>{ const r = new FileReader(); r.onload = ()=> res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
      const written = await FS.writeFile({ path: safeFileName(name), data, directory:'CACHE' });
      try{ await Share.share({ title:name, files:[written.uri] }); }catch(e){ /* closed the sheet */ }
      return;
    }
    const url = THUMBS[f.path] || URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener';
    if(!/^image\/|pdf/.test(blob.type || f.type || '')) a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }catch(e){
    console.error(e);
    toast('Couldn\'t open that attachment. Check your connection.');
  }
}

/* ---------- Widgets (iPhone, iPad and Mac app) ---------- */
function syncWidgets(){
  if(!window.MMWidgets || !MMWidgets.available() || !ledgerLoaded) return;
  try{
    const mon = TODAY.slice(0,7);
    const acts = S.actuals.filter(a=> (a.date||'').startsWith(mon));
    const spent = sum(acts, a=> a.a), budget = sum(S.bills, moB);
    const at = {}; acts.forEach(a=> at[a.c] = (at[a.c]||0) + a.a);
    const bud = catTotals();
    const counts = {}; S.actuals.forEach(a=> counts[a.c] = (counts[a.c]||0) + 1);
    const cats = allCats().sort((a,b)=> (counts[b]||0) - (counts[a]||0));
    MMWidgets.sync(MMWidgets.buildSnapshot({
      spent, budget, leftOver: T().left, currency:'AUD',
      categories: cats.slice(0,8).map(c=> ({ name:cn(c), color:catColor(c) })),
      favourites: S.favs.map(f=> ({ id:f.id, item:f.item, amount:f.a, category:f.c, color:catColor(f.c) })),
      recent: [...S.actuals].sort((a,b)=> (b.date||'').localeCompare(a.date||'')).slice(0,5).map(a=> ({ item:a.item, amount:a.a, category:cn(a.c), color:catColor(a.c) })),
      byCategory: cats.slice(0,6).map(c=> ({ name:cn(c), color:catColor(c), spent:at[c]||0, budget:bud[c]||0 }))
    }));
  }catch(e){ console.warn('Widget update skipped', e); }
}
// Favourites tapped on a widget with no signal are added once the app opens.
async function addPendingWidgetEntries(){
  if(!window.MMWidgets || !MMWidgets.available()) return;
  const items = await MMWidgets.takePending();
  if(!items.length) return;
  items.forEach(it=>{
    const d = it.at ? new Date(it.at) : new Date();
    const c = normCat(it.category) || 'EXPENSES';
    if(!CATS[c]) CATS[c] = defaultCatColor(c);
    S.actuals.push({ id:newId(), c, item:String(it.item||'Favourite'), a:round2(it.amount), date:ymd(isNaN(d) ? new Date() : d), loc:'', tags:[], files:[] });
  });
  render();
  toast(`Added ${plural(items.length,'favourite')} logged from a widget while offline.`);
}
/* ============================= RECEIPTS: read on the device ============================= */
// In the iPhone, iPad and Mac app, ReceiptReaderPlugin.swift reads the text with Apple's
// on-device text recognition (and, on iPhone and iPad, opens the document scanner).
// Nothing is sent anywhere to be read. On the website, a receipt is attached but not read.
function receiptPlugin(){ return isNativeApp() ? nativePlugin('ReceiptReader') : null; }
async function checkReceiptSupport(){
  const R = receiptPlugin();
  if(!R){ S.canScan = false; S.canRead = false; return; }
  try{ const r = await R.isAvailable(); S.canScan = !!r.scan; S.canRead = !!r.read; }
  catch(e){ S.canScan = false; S.canRead = false; }
}
function blobToBase64(blob){
  return new Promise((res, rej)=>{ const r = new FileReader(); r.onload = ()=> res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
}
function base64ToBlob(b64, type){
  const bin = atob(b64), u = new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type });
}

// Pulls the total, the shop's name and the date out of a receipt's text.
function parseReceipt(text){
  const lines = String(text||'').split(/\r?\n/).map(l=> l.replace(/\s+/g,' ').trim()).filter(Boolean);
  const moneyIn = l=> (l.match(/-?\$?\s?\d{1,3}(?:,\d{3})*\.\d{2}\b/g) || []).map(x=> parseFloat(x.replace(/[$,\s]/g,''))).filter(v=> v > 0 && v < 100000);
  // Lines that carry a figure but aren't what was paid.
  const SKIP = /sub\s?-?total|savings|you saved|change|rounding|discount|points|cash out|tendered|\bcash\b/;
  let amount = null, best = -1;
  lines.forEach((l, i)=>{
    const low = l.toLowerCase();
    if(SKIP.test(low)) return;
    if(/gst|tax\b/.test(low) && !/\btotal\b/.test(low)) return;
    let w = 0;
    if(/\b(grand )?total\b/.test(low)) w = 5;
    if(/amount (due|paid)|balance due|total due|to pay|eftpos|visa|mastercard|amex|card|paid/.test(low)) w = Math.max(w, 3);
    if(!w) return;
    // The figure is often on the same line, sometimes on the next one.
    const vals = moneyIn(l).length ? moneyIn(l) : (lines[i+1] ? moneyIn(lines[i+1]) : []);
    if(!vals.length) return;
    const v = Math.max(...vals);
    if(w > best || (w === best && v > amount)){ best = w; amount = v; }
  });
  if(amount === null){ const all = lines.filter(l=> !SKIP.test(l.toLowerCase())).flatMap(moneyIn); if(all.length) amount = Math.max(...all); }

  let merchant = '';
  for(const l of lines.slice(0, 8)){
    const low = l.toLowerCase();
    if(/tax invoice|receipt|invoice|abn|acn|phone|tel\b|ph:|www\.|http|@|\d{2}[\/\-.]\d{2}/.test(low)) continue;
    const letters = (l.match(/[A-Za-z]/g) || []).length;
    if(letters >= 3 && letters / l.length > 0.5){ merchant = l.replace(/[^A-Za-z0-9&'.\- ]/g,'').trim(); break; }
  }
  if(merchant && merchant === merchant.toUpperCase()) merchant = titleCase(merchant);

  let date = '';
  for(const l of lines){
    const m = l.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{2,4})\b/);
    if(m){ const d = cellDate(m[1]); if(d && d <= TODAY){ date = d; break; } }
  }
  return { amount, merchant: merchant.slice(0,80), date };
}
function fillFromReceipt(text){
  const q = S.qa, r = parseReceipt(text);
  if(r.amount) q.a = String(Math.round(r.amount*100)/100);
  if(r.merchant){
    q.item = r.merchant;
    // Same shop as before? Use the category it went in last time.
    const prev = [...S.actuals].reverse().find(a=> a.item && a.item.toLowerCase() === r.merchant.toLowerCase());
    if(prev && CATS[prev.c]) q.c = prev.c;
  }
  q.date = r.date || TODAY;
  q.note = r.amount ? `Filled in from the receipt${r.date && r.date !== TODAY ? ', dated ' + fmtDate(r.date) : ''}. Check the details, then Add.`
                    : 'Couldn\'t find a total on that receipt. Type the cost; the receipt will still be attached.';
}
async function readReceipt(file){
  const q = S.qa;
  q.files = [{ name:file.name || 'Receipt', type:file.type, file, url:/^image\//.test(file.type) ? URL.createObjectURL(file) : '' }];
  const R = receiptPlugin();
  if(!R || !S.canRead){
    q.note = 'Receipt reading works in the iPhone, iPad and Mac app. Type the cost and description; the receipt will be attached.';
    return render();
  }
  q.reading = true; q.note = ''; render();
  try{
    const r = await R.read({ data: await blobToBase64(file), mimeType: file.type || '' });
    fillFromReceipt(r && r.text);
  }catch(e){
    console.warn('Receipt reading failed', e);
    q.note = 'Couldn\'t read that receipt. Type the cost and description; it\'ll still be attached.';
  }
  q.reading = false; render();
  const el = $('qa-a'); if(el && !q.a) el.focus();
}
async function scanReceipt(){
  const R = receiptPlugin(), q = S.qa;
  if(S.view !== 'spend') go('spend');
  if(!R || !S.canScan){ const f = $('qa-scan'); if(f) f.click(); return; }
  q.reading = true; q.note = ''; render();
  try{
    const r = await R.scan();
    if(r && !r.cancelled){
      const blob = base64ToBlob(r.image || '', 'image/jpeg');
      q.files = r.image ? [{ name:'Receipt ' + TODAY + '.jpg', type:'image/jpeg', file:blob, url:URL.createObjectURL(blob) }] : [];
      fillFromReceipt(r.text);
    }
  }catch(e){
    console.warn('Scanning failed', e);
    q.note = 'The scanner couldn\'t open. Use "Read a photo or PDF" instead, or type the details.';
  }
  q.reading = false; render();
}
/* ============================= IMPORT / EXPORT (Excel) ============================= */
const EXPORT_COPY = { cols:(ws,w)=>{ ws['!cols'] = w.map(n=> ({ wch:n })); return ws; } };
// Text that starts with = + - @ (or a tab) would run as a formula when the file is opened
// in Excel or Numbers. It's written with a leading apostrophe so it stays plain text.
const safeCell = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;
const safeRows = rows => rows.map(r=> r.map(safeCell));
const fmtPct1 = n => (Math.round((Number(n)||0)*10)/10).toString();
function noXlsx(){ toast('The Excel library didn\'t load. Check your connection and reload.'); }

function buildWorkbook(includeData){
  const wb = XLSX.utils.book_new(), add = (rows, w, name)=> XLSX.utils.book_append_sheet(wb, EXPORT_COPY.cols(XLSX.utils.aoa_to_sheet(safeRows(rows)), w), name);
  const exp = [['Category','Item','Who','Frequency (Monthly/Yearly)','Amount']];
  if(includeData) S.bills.forEach(b=> exp.push([cn(b.c), b.n, b.p||'All', b.f==='yearly'?'Yearly':'Monthly', b.a]));
  else { exp.push(['Bills','Example: Electricity — delete this row','All','Monthly',150]); for(let i=0;i<16;i++) exp.push(['','','','','']); }
  add(exp, [18,28,12,24,12], 'Expenses');
  const inc = [['Name','Pay Frequency (Fortnightly/Monthly)','Amount']];
  if(includeData) S.earners.forEach(e=> inc.push([e.n, e.f==='fortnightly'?'Fortnightly':'Monthly', round2(e.pay)]));
  else { inc.push(['Example: Alex — delete this row','Fortnightly',2400]); for(let i=0;i<6;i++) inc.push(['','','']); }
  add(inc, [24,28,12], 'Income');
  const sav = [['Goal Name','Target','Starting Balance','Monthly Contribution']];
  if(includeData) S.buckets.forEach(b=> sav.push([b.n, b.target, b.start, b.m]));
  else { sav.push(['Example: Emergency fund — delete this row',10000,0,300]); for(let i=0;i<6;i++) sav.push(['','','','']); }
  add(sav, [28,12,16,20], 'Savings');
  const act = [['Category','Description','Amount','Date','Location','Tags']];
  if(includeData) [...S.actuals].sort((a,b)=> (a.date||'').localeCompare(b.date||'')).forEach(a=> act.push([cn(a.c), a.item, a.a, a.date||'', a.loc||'', (a.tags||[]).join(', ')]));
  else { act.push(['Bills','Example: Electricity — delete this row',148,TODAY,'','']); for(let i=0;i<16;i++) act.push(['','','','','','']); }
  add(act, [18,34,12,12,18,20], 'Actuals');
  return wb;
}

// Website: a normal download. App: web views can't download, so the file goes to the
// app's temporary folder and the share sheet opens (Save to Files, AirDrop, Mail…).
async function saveWorkbookFile(wb, filename){
  if(!isNativeApp()){ XLSX.writeFile(wb, filename); return { ok:true, shared:false }; }
  const FS = nativePlugin('Filesystem'), Share = nativePlugin('Share');
  if(!FS || !Share) return { ok:false, message:'Exporting from the app needs the Filesystem and Share plugins. Use the website in the meantime.' };
  try{
    const data = XLSX.write(wb, { bookType:'xlsx', type:'base64' });
    const written = await FS.writeFile({ path: filename, data, directory:'CACHE' });
    try{ await Share.share({ title: filename, files: [written.uri], dialogTitle: 'Save or send ' + filename }); }
    catch(e){ if(/cancel/i.test(String((e && (e.message || e.errorMessage)) || e))) return { ok:true, shared:true, cancelled:true }; throw e; }
    return { ok:true, shared:true };
  }catch(e){
    console.error('Export failed', e);
    return { ok:false, message:'Couldn\'t create the file: ' + ((e && e.message) || e) };
  }
}
async function exportWorkbook(includeData){
  if(typeof XLSX === 'undefined') return noXlsx();
  const r = await saveWorkbookFile(buildWorkbook(includeData), includeData ? 'household-ledger-data.xlsx' : 'household-ledger-template.xlsx');
  if(!r.ok) return toast(r.message);
  if(r.cancelled) return;
  toast(r.shared ? 'Ready. Choose "Save to Files" to keep a copy.' : (includeData ? 'Downloaded your current data.' : 'Downloaded a blank template. Fill it in and import it back.'));
}

function defaultExportName(){
  const name = (S.budgetName||'').trim() || 'Household Budget';
  return `${name} - ${new Date().toLocaleString('en-AU', { month:'long', year:'numeric' })}`;
}
function sanitizeFilename(name){ return (name||'export').replace(/[\\/:*?"<>|]/g, '-').trim().slice(0,100) || 'export'; }
function splitText(b){ const sp = bucketSplit(b); return peopleNames().map(u=> `${u} ${fmtPct1(sp[u])}%`).join(' / '); }

function buildCustomWorkbook(selected){
  const wb = XLSX.utils.book_new(), has = k=> selected.includes(k), add = (rows, w, name)=> XLSX.utils.book_append_sheet(wb, EXPORT_COPY.cols(XLSX.utils.aoa_to_sheet(safeRows(rows)), w), name);
  if(has('expenses')){
    // Account and Done sit at the end so the columns the importer reads don't move.
    const rows = [['ID','Category','Item','Who','Frequency','Amount','Monthly Equivalent','Account','Done']];
    S.bills.forEach(b=> rows.push([b.id, cn(b.c), b.n, b.p, b.f==='yearly'?'Yearly':'Monthly', b.a, round2(moB(b)), b.acc ? accName(b.acc) : '', b.done ? 'Yes' : 'No']));
    add(rows, [14,16,26,10,11,11,16,20,6], 'Expenses');
  }
  if(has('actuals')){
    const rows = [['ID','Category','Description','Amount','Date','Location','Tags','Attachments']];
    [...S.actuals].sort((a,b)=> (a.date||'').localeCompare(b.date||'')).forEach(a=> rows.push([a.id, cn(a.c), a.item, a.a, a.date||'', a.loc||'', (a.tags||[]).join(', '), (a.files||[]).length]));
    add(rows, [14,16,32,11,12,18,20,12], 'Actuals');
  }
  if(has('income')){
    const rows = [['ID','Name','Pay Frequency','Amount']];
    S.earners.forEach(e=> rows.push([e.id, e.n, e.f==='fortnightly'?'Fortnightly':'Monthly', round2(e.pay)]));
    add(rows, [14,20,16,11], 'Income');
  }
  if(has('savings')){
    const rows = [['ID','Goal Name','Target','Starting Balance','Monthly Contribution','Split']];
    S.buckets.forEach(b=> rows.push([b.id, b.n, b.target, b.start, b.m, splitText(b)]));
    add(rows, [14,24,11,14,16,26], 'Savings');
  }
  if(has('scenarios')){
    const rows = [['Scenario ID','Scenario Name','Item ID','Category','Item','Who','Frequency','Amount','Monthly Equivalent']];
    S.scenarios.forEach(s=> s.bills.forEach(b=> rows.push([s.id, s.name, b.id, cn(b.c), b.n, b.p, b.f==='yearly'?'Yearly':'Monthly', b.a, round2(moB(b))])));
    add(rows, [14,18,14,16,24,10,11,11,16], 'Scenarios');
    const sav = [['Scenario ID','Scenario Name','Goal ID','Goal','Target','Monthly Contribution','Split']];
    S.scenarios.forEach(s=> s.buckets.forEach(b=> sav.push([s.id, s.name, b.id, b.n, b.target, b.m, splitText(b)])));
    add(sav, [14,18,14,22,11,18,26], 'Scenario Savings');
  }
  if(has('categories')){
    const rows = [['Category','Color']];
    Object.keys(CATS).forEach(c=> rows.push([cn(c), CATS[c]]));
    add(rows, [20,10], 'Categories');
  }
  if(has('people')){
    const rows = [['Person','Color']];
    S.people.forEach((p,i)=> rows.push([p.n, pColor(p,i)]));
    add(rows, [20,10], 'People');
  }
  return wb;
}
async function exportCustomWorkbook(selected, name){
  if(typeof XLSX === 'undefined') return noXlsx();
  if(!selected.length) return toast('Pick at least one thing to include.');
  S.expName = name;
  const wb = buildCustomWorkbook(selected), filename = sanitizeFilename(name) + '.xlsx';
  const r = await saveWorkbookFile(wb, filename);
  if(!r.ok) return toast(r.message);
  if(r.cancelled) return;
  const n = wb.SheetNames.length;
  toast(r.shared ? `"${filename}" is ready (${plural(n,'sheet')}). Choose "Save to Files" to keep a copy.` : `Downloaded "${filename}" with ${plural(n,'sheet')}.`);
}

const isExampleRow = v => typeof v === 'string' && v.trim().toLowerCase().startsWith('example');
function sheetRows(wb, name){ const sh = wb.Sheets[name]; return sh ? XLSX.utils.sheet_to_json(sh, { header:1, defval:'' }).slice(1).map(r=> r.map(v=> (typeof v === 'string' && /^'[=+\-@\t\r]/.test(v)) ? v.slice(1) : v)) : []; }
function sheetHeader(wb, name){ const sh = wb.Sheets[name]; return sh ? (XLSX.utils.sheet_to_json(sh, { header:1, defval:'' })[0] || []).map(h=> String(h||'').trim().toLowerCase()) : []; }
const numOf = v => typeof v === 'number' ? v : parseFloat(String(v||'').replace(/[$,]/g,''));
// A date cell from a spreadsheet or bank export, read as day/month/year (Australian order).
function cellDate(v){
  if(v === '' || v === null || v === undefined) return '';
  if(v instanceof Date && !isNaN(v)) return ymd(v);
  if(typeof v === 'number' && v > 20000 && v < 80000){ const d = new Date(Math.round((v - 25569) * 864e5)); return ymd(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
  const s = String(v).trim();
  let m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/.exec(s);
  if(m) return okDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/.exec(s);
  if(m){ const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return okDate(y, +m[2], +m[1]); }
  m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{2,4})/.exec(s);
  if(m){ const mi = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase()); const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; if(mi >= 0) return okDate(y, mi+1, +m[1]); }
  return '';
}
function okDate(y, mo, d){
  if(!(y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
  const dt = new Date(y, mo-1, d);
  return dt.getMonth() === mo-1 ? ymd(dt) : '';
}

function importWorkbook(file){
  if(typeof XLSX === 'undefined') return noXlsx();
  const reader = new FileReader();
  reader.onerror = ()=> toast('Couldn\'t read that file.');
  reader.onload = ev=>{
    let wb;
    try{ wb = XLSX.read(new Uint8Array(ev.target.result), { type:'array' }); }
    catch(e){ return toast('That doesn\'t look like an Excel workbook.'); }
    let added = 0, updated = 0;
    const addCat = c=>{ if(!CATS[c]) CATS[c] = defaultCatColor(c); };
    const addPerson = p=>{ if(p && p.toLowerCase() !== 'all' && !S.people.some(x=> x.n.toLowerCase() === p.toLowerCase())) S.people.push({ n:p, c:null }); };

    const eId = sheetHeader(wb,'Expenses')[0] === 'id';
    sheetRows(wb,'Expenses').forEach(row=>{
      const [idRaw, catRaw, itemRaw, whoRaw, freqRaw, amountRaw] = eId ? row : ['', ...row];
      if(!itemRaw || isExampleRow(itemRaw)) return;
      const c = normCat(catRaw) || 'UNSORTED', n = String(itemRaw).trim().slice(0,200), p = String(whoRaw||'All').trim() || 'All';
      const f = String(freqRaw||'Monthly').trim().toUpperCase().startsWith('YEAR') ? 'yearly' : 'monthly', a = round2(numOf(amountRaw));
      addCat(c); addPerson(p);
      const id = String(idRaw||'').trim(), byId = id ? S.bills.find(b=> b.id === id) : null;
      const ex = byId || S.bills.find(b=> b.c === c && b.n.trim().toLowerCase() === n.toLowerCase());
      if(ex){ if(byId){ ex.c = c; ex.n = n; } ex.p = p; ex.f = f; ex.a = a; updated++; }
      else { S.bills.push({ id: /^[0-9a-f-]{36}$/i.test(id) ? id : uid(), n, c, a, f, p, acc:'', done:false }); added++; }
    });
    const iId = sheetHeader(wb,'Income')[0] === 'id';
    sheetRows(wb,'Income').forEach(row=>{
      const [idRaw, nameRaw, freqRaw, amountRaw] = iId ? row : ['', ...row];
      if(!nameRaw || isExampleRow(nameRaw)) return;
      const n = String(nameRaw).trim().slice(0,60), f = String(freqRaw||'Monthly').trim().toUpperCase().startsWith('FORT') ? 'fortnightly' : 'monthly', pay = round2(numOf(amountRaw));
      const id = String(idRaw||'').trim(), byId = id ? S.earners.find(e=> e.id === id) : null;
      const ex = byId || S.earners.find(e=> e.n.trim().toLowerCase() === n.toLowerCase());
      if(ex){ if(byId) ex.n = n; ex.f = f; ex.pay = pay; updated++; }
      else { S.earners.push({ id: /^[0-9a-f-]{36}$/i.test(id) ? id : uid(), n, f, pay }); added++; }
    });
    const sId = sheetHeader(wb,'Savings')[0] === 'id';
    sheetRows(wb,'Savings').forEach(row=>{
      const [idRaw, nameRaw, targetRaw, startRaw, monthlyRaw] = sId ? row : ['', ...row];
      if(!nameRaw || isExampleRow(nameRaw)) return;
      const n = String(nameRaw).trim().slice(0,80), target = round2(numOf(targetRaw)), start = round2(numOf(startRaw)), m = round2(numOf(monthlyRaw));
      const id = String(idRaw||'').trim(), byId = id ? S.buckets.find(b=> b.id === id) : null;
      const ex = byId || S.buckets.find(b=> b.n.trim().toLowerCase() === n.toLowerCase());
      if(ex){ if(byId) ex.n = n; ex.target = target; ex.start = start; ex.m = m; updated++; }
      else { S.buckets.push({ id: /^[0-9a-f-]{36}$/i.test(id) ? id : uid(), n, target, start, m, split:{} }); added++; }
    });
    const aId = sheetHeader(wb,'Actuals')[0] === 'id';
    sheetRows(wb,'Actuals').forEach(row=>{
      const [idRaw, catRaw, itemRaw, amountRaw, dateRaw, locRaw, tagsRaw] = aId ? row : ['', ...row];
      if(!itemRaw || isExampleRow(itemRaw)) return;
      const c = normCat(catRaw) || 'UNSORTED', item = String(itemRaw).trim().slice(0,200), a = round2(numOf(amountRaw));
      const date = cellDate(dateRaw), loc = String(locRaw||'').trim().slice(0,120);
      const tags = String(tagsRaw||'').split(/[,;]/).map(x=> x.trim().replace(/^#/,'').toLowerCase()).filter(Boolean).slice(0,20);
      addCat(c);
      const id = String(idRaw||'').trim(), byId = id ? S.actuals.find(x=> x.id === id) : null;
      // Without an ID, the same category, description, amount and date is the same entry.
      const ex = byId || S.actuals.find(x=> x.c === c && x.item.trim().toLowerCase() === item.toLowerCase() && Math.abs(x.a - a) < 0.005 && (!date || x.date === date));
      if(ex){ if(byId){ ex.c = c; ex.item = item; } ex.a = a; if(date) ex.date = date; if(loc) ex.loc = loc; if(tags.length) ex.tags = tags; updated++; }
      else { S.actuals.push({ id: /^[0-9a-f-]{36}$/i.test(id) ? id : uid(), c, item, a, date: date || TODAY, loc, tags, files:[] }); added++; }
    });
    render();
    toast(`Import complete: ${plural(added,'new item')} added, ${plural(updated,'existing item')} updated.`);
  };
  reader.readAsArrayBuffer(file);
}

/* ---------- Bank statements (.csv or .xlsx): debits come in as Unsorted, with their dates ---------- */
const bankLooksLikeDate = v => !!cellDate(v);
function bankLooksLikeAmount(v){
  if(v === '' || v === null || v === undefined) return false;
  if(typeof v === 'number') return true;
  return /^-?\d+(\.\d+)?$/.test(String(v).trim().replace(/[$,]/g,''));
}
const bankIsBlankRow = row => !row || row.every(c=> String(c === null || c === undefined ? '' : c).trim() === '');

function parseBankWorkbook(wb){
  let rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header:1, defval:'', raw:true }).filter(r=> !bankIsBlankRow(r));
  if(!rows.length) return [];
  // Some banks export a header row (Date, Description, Debit…); others (ANZ, Bendigo) don't.
  const headerKeywords = /^(date|description|narrative|details|merchant|payee|memo|transaction|amount|debit|credit|balance|reference|account)/i;
  const first = rows[0];
  const looksLikeHeader = first.filter(c=> typeof c === 'string' && headerKeywords.test(c.trim())).length >= 2 && !bankLooksLikeDate(first[0]);
  const header = looksLikeHeader ? first.map(h=> String(h||'').toLowerCase().trim()) : null;
  const data = (looksLikeHeader ? rows.slice(1) : rows).filter(r=> !bankIsBlankRow(r));
  if(!data.length) return [];
  let dateIdx = -1, descIdx = null, amountIdx = -1, debitIdx = -1;
  if(header){
    dateIdx = header.findIndex(h=> /date/.test(h));
    descIdx = header.findIndex(h=> /(description|narrative|details|merchant|payee|memo|transaction)/.test(h));
    debitIdx = header.findIndex(h=> /debit/.test(h));
    amountIdx = header.findIndex(h=> h === 'amount' || (/amount/.test(h) && !/debit|credit/.test(h)));
  } else {
    const n = Math.min(data.length, 8), cols = Math.max(...data.map(r=> r.length));
    const dateScore = new Array(cols).fill(0);
    for(let c=0;c<cols;c++) for(let i=0;i<n;i++) if(bankLooksLikeDate(data[i][c])) dateScore[c]++;
    dateIdx = dateScore.indexOf(Math.max(...dateScore)); if(dateScore[dateIdx] === 0) dateIdx = -1;
    // The amount column is the numeric one with negatives and/or decimals (not account numbers).
    let best = -1, bestW = -1;
    for(let c=0;c<cols;c++){
      if(c === dateIdx) continue;
      let score = 0, neg = false, dec = false;
      for(let i=0;i<n;i++){ const v = data[i][c]; if(bankLooksLikeAmount(v)){ score++; const x = numOf(v); if(x < 0) neg = true; if(!Number.isInteger(x)) dec = true; } }
      if(score < n*0.5) continue;
      const w = score + (neg?100:0) + (dec?10:0);
      if(w > bestW){ bestW = w; best = c; }
    }
    amountIdx = best;
  }
  const isConstantCol = c=> new Set(data.map(r=> String(r[c] === null || r[c] === undefined ? '' : r[c]).trim())).size <= 1;
  // A named Amount column with no negatives at all lists spending as positive numbers.
  const positiveOnly = !!header && debitIdx < 0 && amountIdx >= 0 && data.every(r=>{ const v = numOf(r[amountIdx]); return isNaN(v) || v >= 0; });
  const out = [];
  data.forEach((row, i)=>{
    let amt = 0;
    if(debitIdx >= 0 && row[debitIdx] !== '') amt = Math.abs(numOf(row[debitIdx]) || 0);
    else if(amountIdx !== null && amountIdx >= 0){ const v = numOf(row[amountIdx]); if(!isNaN(v)){ if(v < 0) amt = -v; else if(positiveOnly) amt = v; } }
    if(!(amt > 0)) return;          // credits and deposits aren't spending
    let desc;
    if(descIdx !== null && descIdx >= 0) desc = String(row[descIdx]||'').trim();
    else desc = row.map((v,ci)=> (ci === dateIdx || ci === amountIdx || isConstantCol(ci)) ? null : (String(v === null || v === undefined ? '' : v).trim() || null)).filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
    out.push({ desc: (desc || ('Transaction '+(i+1))).slice(0,200), amount: round2(amt), date: dateIdx >= 0 ? cellDate(row[dateIdx]) : '' });
  });
  return out;
}
function importBankStatement(file){
  if(typeof XLSX === 'undefined') return noXlsx();
  const reader = new FileReader();
  reader.onerror = ()=> toast('Couldn\'t read that file.');
  reader.onload = ev=>{
    let wb;
    try{ wb = XLSX.read(new Uint8Array(ev.target.result), { type:'array', raw:/\.csv$/i.test(file.name) }); }
    catch(e){ return toast('That doesn\'t look like a bank export.'); }
    const entries = parseBankWorkbook(wb);
    if(!entries.length) return toast('No spending found. This works best with Date, Description and Amount (or Debit) columns.');
    if(!CATS.UNSORTED) CATS.UNSORTED = defaultCatColor('UNSORTED');
    entries.forEach(en=> S.actuals.push({ id:uid(), c:'UNSORTED', item:en.desc, a:en.amount, date:en.date || TODAY, loc:'', tags:[], files:[] }));
    const latest = entries.map(e=> e.date).filter(Boolean).sort().pop();
    if(latest) S.month = latest.slice(0,7) >= TODAY.slice(0,7) ? '' : latest.slice(0,7);
    render();
    toast(`Imported ${plural(entries.length,'transaction')} as Unsorted. Assign a category to each one.`);
  };
  reader.readAsArrayBuffer(file);
}

/* ---------- Sample household (Settings → Load sample data): adds, never replaces ---------- */
function loadSampleData(){
  const B = (c,n,p,f,a)=> ({ id:uid(), c, n, p, f, a, acc:'', done:false });
  const people = ['Alex','Sam'];
  people.forEach(p=>{ if(!S.people.some(x=> x.n === p)) S.people.push({ n:p, c:null }); });
  DEFAULT_CATEGORIES.forEach(c=>{ if(!CATS[c]) CATS[c] = defaultCatColor(c); });
  S.bills.push(
    B('MORTGAGE / RENTAL','Mortgage','All','monthly',2600), B('BILLS','Electricity','All','monthly',180), B('BILLS','Internet','All','monthly',85),
    B('BILLS','Water','All','monthly',90), B('CAR','Fuel','All','monthly',300), B('CAR','Registration','Alex','yearly',840),
    B('INSURANCES','Home and contents','All','monthly',160), B('INSURANCES','Health cover','All','monthly',290), B('LOANS','Car loan','Sam','monthly',480),
    B('SUBSCRIPTIONS','Streaming','All','monthly',36), B('SUBSCRIPTIONS','Phone - Alex','Alex','monthly',55), B('EXPENSES','Groceries','All','monthly',950),
    B('YEARLY BILLS','Council rates','All','yearly',2000));
  S.earners.push({ id:uid(), n:'Alex', f:'fortnightly', pay:2450 }, { id:uid(), n:'Sam', f:'monthly', pay:4300 });
  S.buckets.push({ id:uid(), n:'Emergency fund', target:15000, start:8200, m:600, split:{} },
                 { id:uid(), n:'Holiday', target:6000, start:2100, m:400, split:{ Alex:60, Sam:40 } });
}

// ---------- Two-step sign-in (authenticator app codes, Supabase MFA) ----------
// Optional per person, switched on in Settings. Once on, every sign-in asks for the
// 6-digit code, and the database only hands over budget data to sessions that entered it
// (see two-step-signin.sql).
async function needsMfaCode(){
  try{
    const { data, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if(error) throw error;
    return data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
  }catch(e){
    console.warn('Couldn\'t check two-step sign-in', e);
    return false;
  }
}

async function verifiedTotpFactor(){
  const { data, error } = await sb.auth.mfa.listFactors();
  if(error) throw error;
  return ((data && data.totp) || []).find(f => f.status === 'verified') || null;
}

let mfaVerifying = false;
function renderMfaChallenge(message){
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Two-step sign-in</div>
    ${message ? `<div class="gate-error">${escapeHtml(message)}</div>` : ''}
    <label class="gate-label" for="mfaCode">Enter the 6-digit code from your authenticator app</label>
    <input class="gate-code" id="mfaCode" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" autofocus>
    <button class="oauth-btn apple" id="btnMfaVerify">Verify</button>
    <button class="oauth-btn" id="btnMfaSignOut">Sign out instead</button>
    <button class="gate-link" id="btnMfaLost">Lost your authenticator?</button>
  `);
  const input = document.getElementById('mfaCode');
  const go = ()=> submitMfaCode(input.value);
  input.addEventListener('input', ()=>{ input.value = input.value.replace(/\D/g, '').slice(0, 6); if(input.value.length === 6) go(); });
  input.addEventListener('keydown', e=>{ if(e.key === 'Enter') go(); });
  document.getElementById('btnMfaVerify').addEventListener('click', go);
  document.getElementById('btnMfaSignOut').addEventListener('click', signOutEverywhere);
  document.getElementById('btnMfaLost').addEventListener('click', ()=> renderMfaLost(''));
  setTimeout(()=> input.focus(), 50);
}

// ---- Lost authenticator: a recovery code, or a reset approved by another household member ----
async function mfaResetInfo(){
  try{ const { data, error } = await sb.rpc('mfa_reset_info'); if(error) throw error; return data || {}; }
  catch(e){ return { unavailable:true }; }
}
async function renderMfaLost(message, isError){
  renderLoading('Checking your options…');
  const info = await mfaResetInfo();
  const r = info.request;
  const when = s=> new Date(s).toLocaleString('en-AU', { weekday:'short', day:'numeric', month:'short', hour:'numeric', minute:'2-digit' });
  let reqHtml = '';
  if(r){
    const ready = new Date(r.ready_at) <= new Date();
    reqHtml = `<div class="gate-status">${r.declined_at ? `Your reset request from ${escapeHtml(when(r.created_at))} was declined.`
      : !r.approved_at ? `You asked for a reset on ${escapeHtml(when(r.created_at))}. Waiting for another household member to approve it in their app.`
      : ready ? 'Your reset has been approved. You can finish it now.'
      : `Approved. For safety, you can finish the reset from ${escapeHtml(when(r.ready_at))}.`}</div>
      ${r.approved_at && !r.declined_at ? `<button class="oauth-btn apple" id="btnResetFinish"${ready?'':' disabled'}>Finish the reset</button>` : ''}
      <button class="oauth-btn" id="btnResetCancel">${r.declined_at ? 'Clear this request' : 'Cancel the request'}</button>`;
  } else if(info.available){
    reqHtml = `<button class="oauth-btn" id="btnResetAsk">Ask a household member to approve</button>
      <div class="gate-note" style="margin-top:4px">They approve it in their app after checking it's really you. You can finish 24 hours after asking.</div>`;
  }
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Lost your authenticator?</div>
    ${message ? `<div class="${isError ? 'gate-error' : 'gate-status'}">${escapeHtml(message)}</div>` : ''}
    ${info.unavailable ? `<div class="gate-status">Recovery isn't set up for this app yet. Whoever manages the app's Supabase project can reset two-step sign-in for your account.</div>` : `
    <label class="gate-label" for="recCode">Enter one of your recovery codes</label>
    <input class="gate-code wide" id="recCode" type="text" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX">
    <button class="oauth-btn apple" id="btnRecUse">Use recovery code</button>
    ${reqHtml ? `<div class="gate-recover">${reqHtml}</div>` : ''}`}
    <button class="gate-link" id="btnRecBack">Back to the code screen</button>
  `);
  const $g = id=> document.getElementById(id);
  $g('btnRecBack').addEventListener('click', ()=> renderMfaChallenge(''));
  if(info.unavailable) return;
  const use = async ()=>{
    const code = $g('recCode').value.trim();
    if(code.replace(/[^A-Za-z0-9]/g,'').length < 8) return renderMfaLost('Recovery codes are 8 letters and numbers, like ABCD-2345.', true);
    $g('btnRecUse').disabled = true;
    const { data, error } = await sb.rpc('redeem_recovery_code', { p_code: code });
    if(error) return renderMfaLost('Couldn\'t check the code: ' + error.message, true);
    if(data === 'ok' || data === 'not_needed') return finishMfaReset();
    renderMfaLost(data === 'locked' ? 'Too many wrong codes. Try again in 15 minutes.'
      : data === 'no_codes' ? 'There are no recovery codes for this account. Ask a household member instead, if you can.'
      : 'That code didn\'t work, or it\'s already been used.', true);
  };
  $g('btnRecUse').addEventListener('click', use);
  $g('recCode').addEventListener('keydown', e=>{ if(e.key === 'Enter') use(); });
  if($g('btnResetAsk')) $g('btnResetAsk').addEventListener('click', async ()=>{
    const { error } = await sb.rpc('request_mfa_reset');
    renderMfaLost(error ? error.message : 'Request sent. Ask a household member to open Money Manifest and approve it.', !!error);
  });
  if($g('btnResetCancel')) $g('btnResetCancel').addEventListener('click', async ()=>{
    await sb.rpc('cancel_mfa_reset'); renderMfaLost('');
  });
  if($g('btnResetFinish')) $g('btnResetFinish').addEventListener('click', async ()=>{
    const { data, error } = await sb.rpc('complete_mfa_reset');
    if(error) return renderMfaLost('Couldn\'t finish the reset: ' + error.message, true);
    if(data === 'ok') return finishMfaReset();
    renderMfaLost(data === 'too_soon' ? 'Not yet: the 24-hour wait isn\'t over.' : data === 'declined' ? 'The request was declined.' : 'The request isn\'t approved yet.', true);
  });
}
// Your authenticators have been removed: refresh the session and open the app.
async function finishMfaReset(){
  try{ await sb.auth.refreshSession(); }catch(e){}
  try{ const { data } = await sb.auth.getSession(); if(data && data.session) session = data.session; }catch(e){}
  S.mfaJustReset = true;
  boot();
}

async function submitMfaCode(raw){
  const code = String(raw || '').replace(/\D/g, '');
  if(code.length !== 6){ renderMfaChallenge('Enter all 6 digits.'); return; }
  if(mfaVerifying) return;
  mfaVerifying = true;
  const btn = document.getElementById('btnMfaVerify');
  if(btn){ btn.disabled = true; btn.textContent = 'Checking…'; }
  try{
    const factor = await verifiedTotpFactor();
    if(!factor){ mfaVerifying = false; boot(); return; }
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    mfaVerifying = false;
    if(error){ renderMfaChallenge('That code didn\'t work. Codes change every 30 seconds; try the current one.'); return; }
    const { data } = await sb.auth.getSession();
    if(data && data.session) session = data.session;
    boot();
  }catch(e){
    mfaVerifying = false;
    renderMfaChallenge('Couldn\'t check the code: ' + (e.message || e));
  }
}

// Face ID or Touch ID, whichever this device has (iPhone Duo, iPads with a Touch ID
// button and Macs with Touch ID keyboards use Touch ID). Looked up once at start-up.
async function loadBioInfo(){
  const info = await biometricInfo();
  S.bio = { available: !!info.available, type: info.type, label: biometryLabel(info.type) };
}
let bioBusy = false;
async function toggleBiometric(){
  if(bioBusy) return;
  const label = S.bio.label;
  if(biometricEnabled()){
    try{ localStorage.removeItem(BIO_KEY); }catch(e){}
    render(); return toast(label + ' unlock is off on this device.');
  }
  bioBusy = true;
  // Make sure it actually works on this device before relying on it.
  const r = await verifyBiometric('Turn on ' + label + ' for Money Manifest');
  bioBusy = false;
  if(!r.ok){ if(!r.cancelled) toast(label + ' didn\'t work, so it hasn\'t been turned on.'); return render(); }
  try{ localStorage.setItem(BIO_KEY, '1'); }catch(e){}
  appUnlocked = true;
  render(); toast(label + ' unlock is on for this device.');
}
let widgetBusy = false;
async function toggleWidgetFavourites(){
  if(widgetBusy || !window.MMWidgets || !MMWidgets.available()) return;
  widgetBusy = true;
  try{
    if(S.widgetOn){ await MMWidgets.disable(sb); S.widgetOn = false; toast('Widget favourites turned off on this device.'); }
    else {
      const label = /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'iPhone';
      await MMWidgets.enable(sb, household.id, label); S.widgetOn = true; syncWidgets();
      toast('Widgets can now log favourites on this device.');
    }
  }catch(e){
    console.error(e);
    toast('Couldn\'t change that: ' + ((e && e.message) || e) + (/create_widget_key/.test(String(e && e.message)) ? ' Run widget-favourites.sql.' : ''));
  }
  widgetBusy = false; render();
}
function currentProvider(){
  try{ return (session && session.user && session.user.app_metadata && session.user.app_metadata.provider) || ''; }catch(e){ return ''; }
}
function rememberProviderForSignInScreen(provider){
  try{ if(provider) sessionStorage.setItem('mm-last-provider', provider); }catch(e){}
}

async function signOutEverywhere(){
  const provider = currentProvider();
  // Signing out on purpose also stops this device's widgets from logging to the household.
  if(window.MMWidgets && MMWidgets.available()){ try{ await MMWidgets.disable(sb); await MMWidgets.clear(); }catch(e){} }
  if(realtimeChannel) sb.removeChannel(realtimeChannel);
  await sb.auth.signOut();
  rememberProviderForSignInScreen(provider);
  window.location.reload();
}

async function deleteMyAccount(btn){
  if(btn) btn.disabled = true;
  toast('Deleting…');
  // If you're the household's last member, its data goes with your account, so its
  // attachments are removed first, while you can still reach them. If someone else is
  // still a member, the attachments stay for them.
  try{
    const { count } = await sb.from('household_members').select('user_id', { count:'exact', head:true }).eq('household_id', household.id);
    if(count === 1){
      const paths = S.actuals.flatMap(a=> (a.files||[]).map(f=> f.path)).filter(Boolean);
      for(let i=0; i<paths.length; i+=100) await sb.storage.from('attachments').remove(paths.slice(i, i+100));
    }
  }catch(e){ console.warn('Attachments not removed', e); }
  // Deleting a sign-in needs rights the browser key doesn't have, so this calls a database
  // function (delete_my_account) that can only ever act on the signed-in user's own account.
  const { error } = await sb.rpc('delete_my_account');
  if(error){
    console.error('Account deletion failed', error);
    if(btn) btn.disabled = false;
    toast('Couldn\'t delete your account: ' + error.message);
    return;
  }
  if(window.MMWidgets && MMWidgets.available()){ try{ await MMWidgets.disable(null); await MMWidgets.clear(); }catch(e){} }
  if(realtimeChannel) sb.removeChannel(realtimeChannel);
  try{ localStorage.removeItem(BIO_KEY); }catch(e){}
  try{ await sb.auth.signOut(); }catch(e){ /* the session's user no longer exists */ }
  household = null;
  window.location.reload();
}

// ============================ Face ID / fingerprint unlock (iPhone app only) ============================
// Uses @capgo/capacitor-native-biometric. You sign in once with Apple/Google; after that,
// opening the app (and returning after the inactivity timeout) asks for Face ID instead
// of a full sign-in. Off by default, per device. Not offered on the website, where a
// browser-side check would be easy to bypass.
const BIO_KEY = 'mm-biometric';
let appUnlocked = false;   // has Face ID been passed since the app was opened / last locked?
let freshSignIn = false;   // just signed in with Apple/Google, so don't ask for Face ID too
let ledgerLoaded = false;  // is the household's data already loaded in this session?

function nativePlugin(name){
  const C = window.Capacitor;
  if(!C) return null;
  if(C.Plugins && C.Plugins[name]) return C.Plugins[name];
  try{ return C.registerPlugin ? C.registerPlugin(name) : null; }catch(e){ return null; }
}
function biometricPlugin(){ return isNativeApp() ? nativePlugin('NativeBiometric') : null; }
function biometricEnabled(){
  try{ return !!biometricPlugin() && localStorage.getItem(BIO_KEY) === '1'; }catch(e){ return false; }
}
function isLocked(){ return biometricEnabled() && !appUnlocked; }
async function biometricInfo(){
  const p = biometricPlugin();
  if(!p) return { available:false };
  try{
    const r = await p.isAvailable({ useFallback:true });
    return { available: !!r.isAvailable, type: r.biometryType };
  }catch(e){ return { available:false }; }
}
function biometryLabel(type){
  // Plugin's BiometryType: 1 Touch ID, 2 Face ID, 3 fingerprint, 7 device passcode
  return type===2 ? 'Face ID' : type===1 ? 'Touch ID' : type===3 ? 'fingerprint' : type===4 ? 'face unlock' : type===7 ? 'your passcode' : 'Face ID or Touch ID';
}
async function verifyBiometric(reason){
  const p = biometricPlugin();
  if(!p) return { ok:false, cancelled:false };
  try{
    // useFallback: if Face ID fails, iOS offers the phone's passcode instead.
    await p.verifyIdentity({ reason, title:'Money Manifest', useFallback:true });
    return { ok:true };
  }catch(e){
    const code = String((e && (e.code ?? e.errorCode)) ?? '');
    // 16 user cancel, 11 app cancel, 15 system cancel: just leave the lock screen up
    return { ok:false, cancelled: ['11','15','16'].includes(code), code };
  }
}

function renderLockScreen(message){
  document.getElementById('appRoot').style.display = 'none';
  document.getElementById('app').innerHTML = '';   // nothing left visible behind the lock
  document.body.classList.remove('sheeton','menu','drawer','ppon');
  hideIdleWarning();
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Locked</div>
    ${message ? `<div class="gate-error">${escapeHtml(message)}</div>` : ''}
    <button class="oauth-btn apple" id="btnUnlock">Unlock</button>
    <button class="oauth-btn" id="btnLockSignOut">Sign out instead</button>
  `);
  biometricInfo().then(info=>{ const b = document.getElementById('btnUnlock'); if(b) b.textContent = 'Unlock with ' + biometryLabel(info.type); });
  document.getElementById('btnUnlock').addEventListener('click', ()=> attemptUnlock());
  document.getElementById('btnLockSignOut').addEventListener('click', signOutEverywhere);
}

let unlockInProgress = false;
async function attemptUnlock(){
  if(unlockInProgress) return;
  unlockInProgress = true;
  const info = await biometricInfo();
  if(!info.available){
    // Face ID or Touch ID was turned off or removed on the device since this was enabled.
    unlockInProgress = false;
    renderLockScreen(biometryLabel(info.type) + ' isn\'t available on this device any more. Sign out and sign in again to continue.');
    return;
  }
  const r = await verifyBiometric('Unlock Money Manifest');
  unlockInProgress = false;
  if(!r.ok){
    renderLockScreen(r.cancelled ? '' : 'That didn\'t work. Try again, or sign out and sign in with Apple or Google.');
    return;
  }
  appUnlocked = true;
  markActive(true);
  if(ledgerLoaded){
    // Locked mid-session: the data is still loaded, so just show it again.
    document.getElementById('gateRoot').innerHTML = '';
    document.getElementById('appRoot').style.display = '';
    render();
    runPendingLink();
  } else {
    boot();
  }
}

function lockApp(){
  appUnlocked = false;
  renderLockScreen('');
  attemptUnlock();
}

// ============================ Auto sign-out after inactivity ============================
// Per device (localStorage): each person chooses their own timeout, 5-60 minutes in
// 5-minute steps, default 15. "Last active" is stored too, so closing the app and
// reopening it hours later also signs you out, and phones (which pause timers in the
// background) are checked the moment the app comes back to the foreground.
const IDLE_KEY = 'mm-idle-minutes', ACTIVE_KEY = 'mm-last-active', SIGNOUT_REASON_KEY = 'mm-signout-reason';
function idleMinutes(){
  const v = parseInt(localStorage.getItem(IDLE_KEY), 10);
  return (v >= 5 && v <= 60 && v % 5 === 0) ? v : 15;
}
function lastActive(){ return parseInt(localStorage.getItem(ACTIVE_KEY), 10) || 0; }
function markActive(force){
  const now = Date.now();
  // Throttled: writing on every keystroke or scroll event isn't needed.
  if(force || now - lastActive() > 10000){ try{ localStorage.setItem(ACTIVE_KEY, String(now)); }catch(e){} }
  hideIdleWarning();
}
function idleExpired(){ const t = lastActive(); return t > 0 && (Date.now() - t) > idleMinutes()*60000; }

let idleSigningOut = false;
async function idleSignOut(){
  if(idleSigningOut || !session) return;
  // With Face ID unlock on, inactivity locks the app rather than signing out.
  if(biometricEnabled()){ if(appUnlocked) lockApp(); return; }
  idleSigningOut = true;
  // Let an edit that's still saving finish first (up to ~3 seconds).
  for(let i=0; i<30 && hasPendingLocalChanges(); i++) await new Promise(r=> setTimeout(r, 100));
  const minutes = idleMinutes();
  const provider = currentProvider();
  try{ localStorage.removeItem(ACTIVE_KEY); }catch(e){}
  if(realtimeChannel) sb.removeChannel(realtimeChannel);
  try{ await sb.auth.signOut(); }catch(e){}
  // Saved only after sign-out has finished: signing out draws the login screen once,
  // and that would otherwise use up this message just before the reload below.
  try{ sessionStorage.setItem(SIGNOUT_REASON_KEY, `You were signed out after ${minutes} minutes of inactivity.`); }catch(e){}
  rememberProviderForSignInScreen(provider);
  // Reload so no budget data is left sitting in memory behind the sign-in screen.
  window.location.reload();
}

function showIdleWarning(){
  if(document.getElementById('idleWarning')) return;
  const bar = document.createElement('div');
  bar.id = 'idleWarning';
  bar.className = 'idle-warning';
  bar.innerHTML = biometricEnabled()
    ? `<span>Money Manifest will lock in about a minute because of inactivity.</span><button class="btn small" id="idleStayBtn">Keep it open</button>`
    : `<span>You'll be signed out in about a minute because of inactivity.</span><button class="btn small" id="idleStayBtn">Stay signed in</button>`;
  document.body.appendChild(bar);
  document.getElementById('idleStayBtn').addEventListener('click', ()=> markActive(true));
}
function hideIdleWarning(){ const w = document.getElementById('idleWarning'); if(w) w.remove(); }

function checkIdle(){
  if(!session || idleSigningOut || isLocked()) return;
  if(idleExpired()){ idleSignOut(); return; }
  const remaining = idleMinutes()*60000 - (Date.now() - lastActive());
  if(lastActive() && remaining < 60000) showIdleWarning();
}
['pointerdown','keydown','wheel','touchstart'].forEach(ev=>
  window.addEventListener(ev, ()=>{ if(session && !document.getElementById('idleWarning')) markActive(); }, { capture:true, passive:true }));
document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState === 'visible'){ const was = TODAY; refreshToday(); checkIdle(); if(was !== TODAY && ledgerLoaded) render(); } });
setInterval(checkIdle, 15000);

let bootedUserId = null;
async function boot(){
  bootedUserId = session && session.user ? session.user.id : null;
  if(freshSignIn){ appUnlocked = true; freshSignIn = false; }
  // Face ID on: ask for it before loading any data (opening the app, or a long absence).
  if(isLocked()){ renderLockScreen(''); attemptUnlock(); return; }
  // Reopened after being away longer than the timeout: sign out instead of loading data.
  if(idleExpired()){ idleSignOut(); return; }
  markActive(true);
  // Two-step sign-in: if this account has an authenticator app set up and this session
  // hasn't entered a code yet, ask for it before loading anything. (The database refuses
  // the budget data to such a session anyway; this just shows the right screen.)
  if(await needsMfaCode()){ renderMfaChallenge(''); return; }
  renderLoading('Setting up your ledger…');
  try{
    // Where you stand in your household (works before you can read any of its data).
    const st = await householdStatus();
    if(st){
      if(!st.household_id){ household = null; renderOnboarding(); return; }
      if(!st.approved){ renderPendingApproval(st); return; }
      if(st.require_mfa && !st.has_factor){ renderRequiredMfaSetup(st, ''); return; }
    }
    if(!household || (st && household.id !== st.household_id)) household = await findHousehold();
    if(!household){ renderOnboarding(); return; }
    const { migrated } = await loadLedgerFromServer();
    subscribeRealtime();
    if(migrated) saveState();
    ledgerLoaded = true;
    document.getElementById('gateRoot').innerHTML = '';
    document.getElementById('appRoot').style.display = '';
    await Promise.all([loadBioInfo(), checkReceiptSupport(),
      (window.MMWidgets && MMWidgets.available() ? MMWidgets.enabled().then(v=> S.widgetOn = v) : Promise.resolve())]);
    if(S.view === 'setup') loadMfaState();
    render();
    syncWidgets();
    addPendingWidgetEntries();
    const linkWaiting = !!pendingLink;
    runPendingLink();
    loadResets(true);
    // Insight of the day, once per app start (Settings → Appearance turns it off).
    if(!linkWaiting && !S.mfaShowCodesOnStart) setTimeout(()=> showInsightOfTheDay(), 350);
    loadHouseholdExtras(true);
    if(S.mfaShowCodesOnStart){
      // Just set up two-step sign-in because the household requires it: show recovery codes.
      S.mfaShowCodesOnStart = false; go('setup');
      await loadMfaState();
      if(S.mfa.state === 'on' && S.mfa.left !== null){ await makeRecoveryCodes(); const el = document.getElementById('set-account'); if(el) el.scrollIntoView({ block:'start' }); }
    }
  }catch(err){
    console.error(err);
    bootedUserId = null; // let a later sign-in event retry the setup
    renderLogin('Something went wrong loading your household: ' + err.message);
  }
}

// ---- Household status: waiting for approval, or required two-step sign-in ----
async function householdStatus(){
  try{ const { data, error } = await sb.rpc('my_household_status'); if(error) return null; return data || {}; }
  catch(e){ return null; }   // database not updated yet: carry on as before
}
function renderPendingApproval(st){
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Waiting for approval</div>
    <div class="gate-status">You've asked to join <b>${escapeHtml(st.name || 'the household')}</b>. Ask someone already in it to open Money Manifest and approve you (it shows on their Home screen and in Settings). Then tap Check again.</div>
    <button class="oauth-btn apple" id="btnPendCheck">Check again</button>
    <button class="oauth-btn" id="btnPendLeave">Cancel my request</button>
    <button class="gate-link" id="btnPendOut">Sign out</button>
  `);
  document.getElementById('btnPendCheck').addEventListener('click', ()=>{ household = null; boot(); });
  document.getElementById('btnPendLeave').addEventListener('click', async ()=>{ await sb.rpc('leave_pending_household'); household = null; boot(); });
  document.getElementById('btnPendOut').addEventListener('click', signOutEverywhere);
}
// The household requires two-step sign-in and this person hasn't set it up yet.
let reqEnrol = null;
async function renderRequiredMfaSetup(st, message){
  if(!reqEnrol){
    renderLoading('Preparing two-step sign-in…');
    try{
      const { data: list } = await sb.auth.mfa.listFactors();
      for(const f of ((list && list.all) || []).filter(f=> f.factor_type === 'totp' && f.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: f.id });
      const { data, error } = await sb.auth.mfa.enroll({ factorType:'totp', friendlyName:'Authenticator app', issuer:'Money Manifest' });
      if(error) throw error;
      reqEnrol = data;
    }catch(e){ renderLogin('Couldn\'t start two-step sign-in set-up: ' + (e.message || e)); return; }
  }
  gate(`
    <div class="mark">Money Manifest</div>
    <div class="sub">Two-step sign-in is required</div>
    ${message ? `<div class="gate-error">${escapeHtml(message)}</div>` : ''}
    <div class="gate-status">${escapeHtml(st.name || 'Your household')} asks everyone to use two-step sign-in. Scan this code with an authenticator app (the Passwords app, Google Authenticator or 1Password), then enter the 6-digit code it shows.</div>
    <div class="mfa-qr" style="margin:0 auto 10px"><img id="reqQr" alt="QR code for your authenticator app"></div>
    <p class="gate-note" style="margin:0 0 10px">Can't scan? Key: <code class="mfa-secret" id="reqSecret"></code></p>
    <input class="gate-code" id="reqCode" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
    <button class="oauth-btn apple" id="btnReqVerify">Turn on and continue</button>
    <button class="gate-link" id="btnReqOut">Sign out</button>
  `);
  document.getElementById('reqQr').src = reqEnrol.totp.qr_code;
  document.getElementById('reqSecret').textContent = reqEnrol.totp.secret;
  document.getElementById('btnReqOut').addEventListener('click', signOutEverywhere);
  const go = async ()=>{
    const code = document.getElementById('reqCode').value.replace(/\D/g,'');
    if(code.length !== 6) return renderRequiredMfaSetup(st, 'Enter all 6 digits.');
    const r = await sb.auth.mfa.challengeAndVerify({ factorId: reqEnrol.id, code });
    if(r.error) return renderRequiredMfaSetup(st, 'That code didn\'t work. Check the time on your device is set automatically, and try the current code.');
    reqEnrol = null;
    try{ const { data } = await sb.auth.getSession(); if(data && data.session) session = data.session; }catch(e){}
    S.mfaShowCodesOnStart = true;
    household = null; boot();
  };
  document.getElementById('btnReqVerify').addEventListener('click', go);
  document.getElementById('reqCode').addEventListener('keydown', e=>{ if(e.key === 'Enter') go(); });
}

// A widget link that arrives before the ledger is open waits until it is.
let pendingLink = null;
function runPendingLink(){
  if(!pendingLink || !ledgerLoaded || isLocked() || document.getElementById('appRoot').style.display === 'none') return;
  const l = pendingLink; pendingLink = null;
  if(l.action === 'scan'){ go('spend'); scanReceipt(); return; }
  const c = normCat(l.category);
  widgetQuick(CATS[c] ? c : '');
}

async function handleNativeAuthRedirect(){
  // Only relevant inside the iOS app (Capacitor with the App plugin installed).
  const AppPlugin = isNativeApp() ? nativePlugin('App') : null;
  if(!AppPlugin) return;
  AppPlugin.addListener('appUrlOpen', async ({ url })=>{
    // Widget buttons open app.moneymanifest://quickadd?cat=… or ://scan
    const link = window.MMWidgets ? MMWidgets.parseUrl(url) : null;
    if(link){ pendingLink = link; runPendingLink(); return; }
    if(!url || !url.includes('auth-callback')) return;
    const Browser = nativePlugin('Browser');
    try{ if(Browser) await Browser.close(); }catch(e){ /* sheet may already be closed */ }
    let params;
    try{ params = new URL(url).searchParams; }catch(e){ console.error('Bad callback URL', url); return; }
    if(params.get('error')){
      renderLogin('Sign-in failed: ' + (params.get('error_description') || params.get('error')));
      return;
    }
    const code = params.get('code');
    if(!code){ renderLogin('Sign-in failed: no authorisation code was returned.'); return; }
    // supabase-js v2 expects just the code here, not the full callback URL.
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if(error){
      console.error('OAuth code exchange failed', error);
      renderLogin('Sign-in failed: ' + error.message);
    }
    // On success, onAuthStateChange fires SIGNED_IN and boot() takes over.
  });
}

(async function init(){
  if(!sb){ renderConfigMissing(); return; }

  handleNativeAuthRedirect();

  // onAuthStateChange fires once immediately with the current session (INITIAL_SESSION) —
  // including one just detected from the URL after a sign-in redirect — and again on any
  // future change. That's the single source of truth; a separate getSession() call used to
  // run right after this and could resolve later with a stale/null result, undoing a
  // correct boot() and bouncing back to the login screen even after a valid sign-in.
  sb.auth.onAuthStateChange((event, sess)=>{
    session = sess;
    if(event === 'SIGNED_IN' || event === 'INITIAL_SESSION'){
      if(!session){ renderLogin(); return; }
      // Supabase re-announces SIGNED_IN whenever you come back to the tab or app (it
      // re-checks the session). That's the same person, already loaded, so just keep
      // the refreshed session. Only a different user needs the full setup.
      if(bootedUserId === session.user.id) return;
      boot();
    } else if(event === 'SIGNED_OUT'){
      // Signed out from any source, including Supabase ending an expired session by
      // itself (no page reload). Forget everything tied to the previous user, so a
      // different person signing in next doesn't inherit their household.
      bootedUserId = null;
      household = null;
      ledgerLoaded = false;
      appUnlocked = false;
      if(realtimeChannel){ sb.removeChannel(realtimeChannel); realtimeChannel = null; }
      renderLogin();
    }
    // TOKEN_REFRESHED etc.: the session object above is all that needs updating.
  });
})();

})();
