// interneting: a table for interneting, where pages are sheets you open,
// cut up, connect and lay out.
//
// Pages are live iframes at their real addresses, which the add-on
// (extension/) lets the canvas show; inject.js runs in each, connecting it to
// the canvas. A link followed opens its page beside the one it came from,
// joined by a thin line. Anything on a page can be clipped out (the element
// itself, still a piece of web page), and links, images and text can be
// pasted or dragged onto the canvas. The canvas is saved in localStorage.

// ---------------------------------------------------------------- the add-on
// The add-on lets sites be framed and runs inject.js in them (see
// extension/background.js for what else it can do). Without it the canvas
// can't show pages: it says what it needs (#addon), and starts once the
// add-on is there.
let bridged = false // the add-on has readied this tab, and the canvas started with it
const NEEDS = ['frame', 'script', 'rules'] // what the canvas asks of the add-on
const bridgeHere = () => document.documentElement.hasAttribute('data-canvas-bridge') // (set by the add-on, see announce.js)
// The add-on readies this tab: the script it runs in pages, and the rules
// for what loads in it. False if it can't do all the canvas needs (an older
// one), or doesn't answer. (Just installed, it may not be listening yet for
// a moment: it is asked again.)
async function readyBridge() {
  for (let tries = 3; tries--; ) {
    try {
      const { abilities } = await bridge('hello', { script: 'inject.js' }, 10_000)
      if (!NEEDS.every(a => abilities.includes(a))) return false
      await bridge('rules', { set: RULES })
      return true
    } catch (err) {
      console.warn('the add-on:', err.message)
      await new Promise(r => setTimeout(r, 500))
    }
  }
  return false
}
const readable = { type: 'modifyHeaders', responseHeaders: [{ header: 'access-control-allow-origin', operation: 'set', value: '*' }] }
const RULES = {
  // pages' fonts, for cut pieces and the copies of sleeping pages, which are
  // frames of no site or of the canvas's (a font is never asked for with
  // cookies, so anyone may read it)
  fonts: { action: readable, condition: { resourceTypes: ['font'] } },
  // a stylesheet a page reads (inject.js, for a cut's fonts) where its server says nothing of who may
  sheets: { action: readable, condition: { resourceTypes: ['xmlhttprequest'], responseHeaders: [{ header: 'content-type', values: ['text/css*'] }], excludedResponseHeaders: [{ header: 'access-control-allow-origin' }] } },
}
// Asking the add-on (through announce.js, in this page).
const asked = new Map() // ask id -> what waits for its answer
function bridge(type, ask = {}, ms = 30_000) {
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2)
    asked.set(id, { resolve, reject })
    postMessage({ canvasBridge: 'ask', id, ask: { ...ask, type } }, location.origin)
    setTimeout(() => asked.delete(id) && reject(new Error(`${type}: no answer`)), ms)
  })
}
addEventListener('message', e => {
  const d = e.data
  if (e.source !== window || d?.canvasBridge !== 'answer' || !asked.has(d.id)) return
  const { resolve, reject } = asked.get(d.id)
  asked.delete(d.id)
  'error' in d ? reject(new Error(d.error)) : resolve(d.value)
})
// The add-on arriving (or updated) while the canvas is open: the canvas
// readies its tab again; if it was waiting for it, it starts.
document.addEventListener('canvas-bridge', () => bridged && readyBridge())
// Without the add-on: what it is, and how to add it. Waits until it's there.
function needAddon() {
  const name = document.title
  const box = document.querySelector('#addon')
  box.querySelector('.download').download = `${name}.zip`
  box.querySelector('.copy').addEventListener('click', () => navigator.clipboard.writeText('chrome://extensions').then(() => toast('copied')))
  box.classList.toggle('other', !navigator.userAgentData?.brands?.some(b => b.brand === 'Chromium')) // (the add-on is for chromium browsers only, for now)
  box.hidden = false
  document.body.classList.add('addon')
  return new Promise(done => {
    const arrived = async () => {
      if (!bridgeHere()) return
      if (!(await readyBridge())) return box.classList.add('older') // here, but it can't do all the canvas needs
      document.removeEventListener('canvas-bridge', arrived)
      box.remove()
      document.body.classList.remove('addon')
      done()
    }
    document.addEventListener('canvas-bridge', arrived)
    arrived() // (it may have come meanwhile)
  })
}

const addonReady = (async () => {
  if (!(bridgeHere() && (await readyBridge()))) await needAddon()
  bridged = true
})()

// A page is read at exactly 100%. It is as big as the window less a margin
// all round (MARGIN), where the pages beside it show while it is read: its
// shape is the window's less that, on any screen. Never narrower than 1024 px
// (where most sites still lay themselves out as for a desktop: the margins
// give way first) unless the window is.
const pageSize = () => ({
  w: Math.round(Math.max(Math.min(1024, innerWidth), innerWidth - 2 * MARGIN.side)),
  h: Math.round(Math.max(400, innerHeight - MARGIN.top - MARGIN.bottom)),
})
const MIN_Z = 0.08 // a tab-size page is then about 100 px: a thumbnail (further out only to see everything)
const MAX_Z = 2.5
const OVERVIEW_Z = 0.25 // below this pages are too small to read: they become pictures you move
const STORE = 'canvas-browser:walk'
const SEARCH = q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}` // (a whole-web search; its bangs are the ones the box knows: !g for Google)
const TRAILHEADS = [
  'https://syllabusproject.org/syllabus-for-taking-an-internet-walk/',
  'https://liiibrary.space/',
  'https://blogroll.org/',
  'https://en.wikipedia.org/wiki/Special:Random',
].map(url => [url.replace(/^https:\/\//, '').replace(/\/$/, ''), url]) // (named by their addresses)
// A page can't open alert/confirm dialogs: one would stop the whole canvas
// until answered (a page calling alert() as it loads froze it).
const PAGE_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation'
const ALLOW = 'autoplay *; fullscreen *; clipboard-write *; encrypted-media *; picture-in-picture *' // (* : for wherever the page goes, not only the address it was opened at: a page that moves to https, or to another site, keeps them)
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

// ------------------------------------------------------------------ helpers

const $ = s => document.querySelector(s)
const canvas = $('#canvas')
const world = $('#world')
const edgesSvg = $('#edges')
const bar = $('#bar')
const input = $('#go')

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}
const uid = () => Math.random().toString(36).slice(2, 9)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
// Where a page is loaded from: its own address. A canvas at an https address
// can't show a page over plain http (the browser blocks it): it is asked for
// over https, as a browser first tries for a tab.
function frameAddress(url) {
  return location.protocol === 'https:' && url.startsWith('http:') ? `https:${url.slice(5)}` : url
}
// Addresses that come from pages are only used if they are web
// addresses: a javascript: one would run as the canvas, and a page at
// something that isn't an address at all could never be shown (nor could the
// canvas start with it).
const webOnly = url => (/^https?:$/.test(URL.parse(url)?.protocol) ? url : undefined)
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
// A web address as a person would write it. On the small web the address is
// the place (whose home, how it's arranged, where you are in it), so nothing is
// dropped but the default https:// and a last slash (neither names another
// place) — http:// stays (it says something about the site), and so do www.,
// the path, the query and the fragment.
// A link's text directive (#:~:text=…, "scroll to these words") is an
// instruction to the browser, not part of the address: it isn't shown.
const hashShown = u => u.hash.replace(/:~:.*$/, '').replace(/^#$/, '')
function addressOf(url) {
  try {
    const u = new URL(url)
    let rest = u.pathname + u.search + hashShown(u)
    try {
      rest = decodeURI(rest)
    } catch {}
    return (u.protocol === 'https:' ? '' : `${u.protocol}//`) + u.host + rest.replace(/\/$/, '') // (a last slash names no other place)
  } catch {
    return url || ''
  }
}
// The address in its parts, as a file's path is: the site, then each folder,
// then the page (on the site's front page, the domain it is within). Each part
// above the page is a place to go to: it carries the address it stands for.
// Each slash is the folder before it opened: pressed, it shows what else is
// in there (showPlaces). A chance to break after each, so it wraps rather
// than being cut.
function addressParts(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return [addressOf(url)]
  }
  const decode = s => {
    try {
      return decodeURI(s)
    } catch {
      return s
    }
  }
  const tail = decode(u.search + hashShown(u))
  const scheme = u.protocol === 'https:' ? '' : `${u.protocol}//`
  const slash = dir => {
    const sep = el('span', 'sep', '/')
    sep.dataset.dir = dir
    return sep
  }
  if (u.pathname === '/' && !tail) return [scheme, ...hostParts(u), slash(`${u.origin}/`)]
  const folders = u.pathname.split('/').slice(1)
  const levels = [scheme + u.host, ...folders.map(decode)]
  // the page itself: its last level (or the folder it is, for an address ending in /)
  const here = levels.at(-1) + tail ? levels.length - 1 : levels.length - 2
  return levels.flatMap((name, i) => {
    const last = i === levels.length - 1
    const span = el('span', 'part', last ? name + tail : name)
    const up = `${u.origin}/${folders.slice(0, i).join('/')}${i ? '/' : ''}`
    if (!last && !sameDoc(up, url)) {
      span.classList.add('up')
      span.dataset.url = up
    }
    // which part is which, for the name zoomed out (style.css): the site, the folders between, the page itself
    span.classList.toggle('site', i === 0 && here > 0)
    span.classList.toggle('between', i > 0 && i < here)
    span.classList.toggle('after-skip', i === here && here > 1)
    return last ? (name ? [span] : []) : [span, ...(i < here ? [slash(up), el('wbr')] : [])] // (a slash ending the page's own address names no other place: not shown)
  })
}
const sameUrl = (a, b) => !!a && !!b && a.replace(/\/$/, '') === b.replace(/\/$/, '')
const sameDoc = (a, b) => !!a && !!b && sameUrl(a.split('#')[0], b.split('#')[0])
const isEditing = t => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
// Bangs, as DuckDuckGo keeps them (!w psychogeography, !lb parasite, !yt …):
// their list (app/bangs.json, bang → [address with {{{s}}}, name, site]) is
// fetched the first time a "!" is typed, then looked up here, so a bang goes
// straight to the site. A bang alone goes to the site's front page.
let bangs = null
const loadBangs = () => (bangs ||= fetch('bangs.json').then(r => r.json()).catch(() => ({})))
let bangList = {}
const bangOf = t => /^!(\S+)\s*(.*)$/.exec(t) || (m => m && [m[0], m[2], m[1]])(/^(.*?)\s+!(\S+)$/.exec(t))
function bangUrl(t) {
  const m = bangOf(t)
  const b = m && bangList[m[1].toLowerCase()]
  if (!b) return null
  return m[2] ? b[0].replace('{{{s}}}', encodeURIComponent(m[2])) : `https://${b[2]}`
}
// Typed text: an address, a bang, or a small-web search.
// Which names end in a real top-level domain (IANA's list, app/tlds.txt), to
// tell an address (spencer.place) from a file or a word with a dot (node.js).
let tlds = null
fetch('tlds.txt').then(r => r.text()).then(t => (tlds = new Set(t.split('\n').filter(l => l && !l.startsWith('#'))))).catch(() => {})
const realHost = h => !tlds || /^\d+(\.\d+){3}$/.test(h) || tlds.has(h.split('.').at(-1).toLowerCase())
// Where a site's own name begins (bbc.co.uk, not co.uk): the suffixes under
// which names are registered (the Public Suffix List's ICANN part,
// app/suffixes.txt: its rules of more than one label; any one label is one).
let suffixes = null
fetch('suffixes.txt')
  .then(r => r.text())
  .then(t => {
    suffixes = new Set(t.split('\n').filter(l => l && !l.startsWith('#')))
    for (const [id, v] of views) (v.named = null), updateName(id) // (addresses shown before it came gain their domains)
  })
  .catch(() => {})
function ownName(hostname) {
  const labels = hostname.split('.')
  for (let i = 0; i < labels.length - 1; i++) {
    const rest = labels.slice(i).join('.')
    if (suffixes.has(`!${rest}`)) return rest
    if (suffixes.has(rest) || suffixes.has(`*.${labels.slice(i + 1).join('.')}`)) return i ? labels.slice(i - 1).join('.') : null
  }
  return labels.length > 1 ? labels.slice(-2).join('.') : null
}
// The domain a site's host is within, if it isn't its own name already:
// notes.mmm.page → mmm.page, a.b.example.co.uk → b.example.co.uk (and from
// there, example.co.uk). A www. in front is the site itself. It is a place
// too, as tilde.club is above tilde.club/~ford.
function domainAbove(hostname) {
  if (!suffixes || /^[\d.]+$|[:[]/.test(hostname)) return null
  const own = ownName(hostname)?.split('.').length
  const labels = hostname.replace(/^www\./, '').split('.')
  return own && labels.length > own ? labels.slice(1).join('.') : null
}
// A site's front page: its host, the domain it is within a way up inside it.
// (Only there: on its other pages the host is the way up to the front page.)
function hostParts(u) {
  const above = domainAbove(u.hostname)
  if (!above) return [el('span', 'part', u.host)]
  const span = el('span', 'part up', above)
  span.dataset.url = `${u.protocol}//${above}/`
  return [el('span', 'part', u.hostname.slice(0, -above.length - 1)), '.', span, u.port ? `:${u.port}` : '']
}
const hostWritten = t => t.split(/[/:?#]/)[0]
function toUrl(text) {
  const t = text.trim()
  if (/^https?:\/\//i.test(t)) return webOnly(t) || SEARCH(t)
  if (bangUrl(t)) return bangUrl(t)
  if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(t) && realHost(hostWritten(t)) && webOnly(`https://${t}`)) return `https://${t}`
  return SEARCH(t)
}
const looksLikeUrl = t => /^https?:\/\/\S+$/i.test(t) || (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && realHost(hostWritten(t)))

// A button you click doesn't keep the keys (Chrome gives it focus, Safari
// doesn't), so Enter doesn't press it again: they stay where they were.
addEventListener('mousedown', e => e.target.closest?.('button') && e.preventDefault(), true)

let toastTimer
// A short message at the bottom; with an action (like Undo) it stays a little longer.
function toast(text, action) {
  const t = $('#toast')
  t.replaceChildren(text)
  if (action) {
    const b = el('button', null, action.label)
    b.addEventListener('click', () => {
      t.classList.remove('show')
      action.run()
    })
    t.append(b)
  }
  t.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 4500 : 2200)
}
// Things are taught once, the first time they matter, then never again.
const TAUGHT = 'canvas-browser:taught'
function teach(what, text) {
  const taught = JSON.parse(localStorage.getItem(TAUGHT) || '[]')
  if (taught.includes(what)) return
  localStorage.setItem(TAUGHT, JSON.stringify([...taught, what]))
  setTimeout(() => toast(text), 900)
}

// -------------------------------------------------------------------- state
//
// nodes: { id: { id, type, x, y, w, h, z, ... } }, by type:
//   page   url, title, favicon, sx, sy (scroll position)
//   clip   html, fonts, bg, url (its page), title, favicon, selector (of each piece in it, a list)
//   embed  src, url, title, favicon, selector, ratio? (a page that turned out to be a player: its shape), sized?
//   image  src, url?, title?, favicon?, selector?, sized? (a size given to it, not its picture's)
//   note   text, url? (set when it is a quote from a page)
// edges: [{ id, from, to, kind: 'link' | 'clip', url?, fromUrl, selector? }]

const saved = JSON.parse(localStorage.getItem(STORE) || 'null')
const state = { nodes: saved?.nodes || {}, edges: saved?.edges || [], camera: saved?.camera || { x: 0, y: 0, z: 1 } }
const cam = state.camera
const views = new Map() // node id -> its DOM and live state
let selected = null
let restoring = false // pages restored at startup (or brought back by undo) load as they come within reach
let topZ = Math.max(0, ...Object.values(state.nodes).map(n => n.z || 0))

let saveTimer = 0
function save() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, 300)
}
// localStorage holds 5 MB, which clips and pasted images would fill: the
// canvas is kept there light, and each thing's heavy content (a clip's copied
// page, a pasted image) once in IndexedDB, brought back at start.
function flush() {
  clearTimeout(saveTimer)
  saveTimer = 0
  if (writer !== STORE) return
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...state, nodes: Object.fromEntries(Object.values(state.nodes).map(n => [n.id, light(n)])) }))
  } catch (err) {
    console.warn('canvas not saved', err)
    toast("couldn't save: storage is full")
  }
}
// One tab writes a canvas: the first to open it, while
// it is open. Each saves the whole canvas, so a second tab on the same canvas
// would write over what the first did: it says so, and keeps nothing.
let writer = null // the canvas this tab writes, once it holds its lock (false: another tab holds it)
let letGoOfCanvas = () => {}
const ELSEWHERE = 'open in another tab: not saving here'
function own() {
  letGoOfCanvas()
  writer = null
  if (!navigator.locks) return (writer = STORE) // (a browser without locks: as before)
  const name = STORE
  navigator.locks.request(name, { ifAvailable: true }, lock => {
    if (name !== STORE) return // (moved on to another canvas meanwhile)
    if (!lock) {
      writer = false
      return toast(ELSEWHERE)
    }
    writer = name
    save() // what was done while asking
    return new Promise(done => (letGoOfCanvas = () => ((writer = null), done()))) // held until let go of
  })
}
own()
// A change made just before the tab is closed or hidden is not lost. A tab
// put away (closed, or kept in the back-forward cache) lets go of its canvas;
// brought back, it starts again from what is saved (another tab may have
// written it meanwhile).
addEventListener('pagehide', () => {
  if (saveTimer) flush()
  letGoOfCanvas()
})
addEventListener('pageshow', e => e.persisted && location.reload())
document.addEventListener('visibilitychange', () => document.hidden && saveTimer && flush())

// Undo steps back through what you did (not the camera). A step is what you
// decide about each thing: where it is, the size you give it, what you write,
// what it is stuck to, and which things and lines are on the canvas at all.
// What pages and measuring report isn't a step, so undo leaves it as it is
// now: where a page has gone since and its title, icon and scroll, when you
// last read it, stacking, a note's or a clip's height (they follow their
// content), an image's size from its picture and a player's height from its
// shape (until you give them one), a page that turned out to be a player,
// where a link landed. A thing brought back comes back as it was when it
// went. So a step keeps the things themselves (a thing is always the same
// object, the one its view holds) with what was decided about them then;
// its `key` tells whether anything was.
const past = []
const future = []
// What was decided about a thing that hasn't changed since the last step is
// the very same object (and text) as then, so the steps share it: a step adds
// only what changed. Its `key` (each thing's decisions as text, then the
// lines) tells it from the one before.
let decided = new Map() // id -> { json, made } at the last step taken
function snapshot() {
  const nodes = Object.values(state.nodes)
  const made = []
  const key = []
  const now = new Map()
  for (const n of nodes) {
    const m = madeOf(n)
    const json = JSON.stringify(m)
    const was = decided.get(n.id)
    const d = was?.json === json ? was : { json, made: m }
    now.set(n.id, d)
    made.push(d.made)
    key.push(d.json)
  }
  decided = now
  key.push(state.edges.map(e => e.id).join(' '))
  return { key, nodes, made, edges: [...state.edges] }
}
const sameStep = (a, b) => a.key.length === b.key.length && a.key.every((k, i) => k === b.key[i])
// What is yours about a thing. An image's size comes from its picture, and a
// page that turned out to be a player has its shape, until you give them one
// (`sized`, see resize); a note's and a clip's height follow their content.
const fromContent = n => n.type === 'image' || !!n.ratio
function madeKeys(n) {
  const measured = fromContent(n) && !n.sized
  return ['x', 'y', ...(measured && n.type === 'image' ? [] : ['w']), ...(measured || n.type === 'note' || n.type === 'clip' ? [] : ['h']), ...(n.type === 'note' ? ['text', 'on', 'dx', 'dy'] : []), 'sized']
}
function madeOf(n) {
  const made = { id: n.id }
  for (const k of madeKeys(n)) if (k in n) made[k] = n[k]
  return made
}
// a thing as it was decided at a step; the rest of it stays as it is
function restoreMade(n, made) {
  made.sized ? (n.sized = true) : delete n.sized // first: it says which sizes are yours
  for (const k of madeKeys(n)) k in made ? (n[k] = made[k]) : delete n[k]
}
let lastSnap = null // the canvas as it starts (start), then after each step
// `what` describes the change for the walk's history (see below).
function commit(what) {
  if (what) soundFor(what)
  const s = snapshot()
  if (!sameStep(s, lastSnap)) {
    past.push(lastSnap)
    if (past.length > 100) past.shift()
    future.length = 0
    lastSnap = s
  }
  if (writer === false) toast(ELSEWHERE)
  save()
  refreshChrome()
}
function restore(s) {
  const was = state.nodes
  const there = new Set(s.nodes.map(n => n.id))
  for (const id in was) if (!there.has(id)) unmark(id) // (while its lines are still there)
  state.nodes = {}
  s.nodes.forEach((n, i) => {
    if (lost(n)) return
    restoreMade(n, s.made[i])
    state.nodes[n.id] = n
  })
  state.edges = s.edges.filter(e => state.nodes[e.from] && state.nodes[e.to])
  lastSnap = s
  for (const id of [...views.keys()]) if (!state.nodes[id]) unmount(id)
  if (selected && !state.nodes[selected]) selected = null
  if (focused && !state.nodes[focused]) setFocused(null)
  // what comes back loads as at the start: live within reach, else (as its
  // kept copy, if it slept) when it comes near
  const back = Object.values(state.nodes).filter(n => !views.has(n.id))
  restoring = true
  for (const n of Object.values(state.nodes)) {
    fitContent(n)
    views.has(n.id) ? place(n) : mount(n)
  }
  restoring = false
  for (const n of back) if (n.type === 'page' && !views.get(n.id).frame) idb('stills', 'readonly', st => st.get(copyKey(n.id))).then(c => c?.url === n.url && showCopy(n.id, c), () => {})
  const came = new Set(back.map(n => n.id))
  for (const n of Object.values(state.nodes)) if (n.type === 'page') markTaken(n.id, came)
  for (const node of Object.values(state.nodes)) if (node.type === 'note') showWriting(node.id) // its words may be as they were
  for (const node of Object.values(state.nodes)) if (node.type === 'note') place(node) // (measured with them)
  knowDoors()
  drawEdges()
  save()
  refreshChrome()
}
// Undo and redo take you to what they change: what they bring back (a page
// closed, a piece cut), or, taking a thing away (a page opened), the page it
// came from. You are there as one you travel to: selected and in focus.
function undo() {
  if (past.length) step(past, future)
}
function redo() {
  if (future.length) step(future, past)
}
function step(from, to) {
  const had = new Set(Object.keys(state.nodes))
  const edges = state.edges
  to.push(lastSnap)
  restore(from.pop())
  const came = Object.keys(state.nodes).find(id => !had.has(id))
  const origin = edges.find(e => !state.nodes[e.to] && state.nodes[e.from])?.from
  if (came || origin) travel(came || origin)
}

// ------------------------------------------------------------------ storage
// The heavy content of clips and pasted images is kept in IndexedDB, once per
// thing, not in every save.

const HEAVY = ['html', 'fonts', 'bg']
// Opened at whatever version it already is, so the canvas never waits for an
// upgrade (which another tab, or a page kept in the back-forward cache, would
// hold up forever). Copies of sleeping pages live in a database of their own
// for the same reason. A connection asked to step aside for an upgrade does.
function openDb(name, make) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onupgradeneeded = () => make(open.result)
    open.onsuccess = () => {
      open.result.onversionchange = () => open.result.close()
      resolve(open.result)
    }
    open.onerror = () => reject(open.error)
  })
}
const dbs = {
  main: openDb('canvas-browser', d => {
    d.createObjectStore('content')
  }),
  stills: openDb('canvas-browser-copies', d => d.createObjectStore('stills')), // page -> its last sleeping copy
}
async function idb(store, mode, fn) {
  const tx = (await (store === 'stills' ? dbs.stills : dbs.main)).transaction(store, mode)
  const result = fn(tx.objectStore(store))
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(result.result ?? result)
    tx.onerror = () => reject(tx.error)
  })
}
// A thing's heavy content: a clip's copied page, and a picture kept in the
// canvas itself (a data: address, as a pasted image's). It never changes once
// made, so it is kept once.
function heavyOf(n) {
  const content = {}
  for (const k of HEAVY) if (k in n) content[k] = n[k]
  if (/^data:/.test(n.src || '')) content.src = n.src
  return content
}
const heavyContent = new Map() // node id -> its heavy fields, once (they never change)
function light(node) {
  const n = { ...node }
  const content = heavyOf(n)
  if (!Object.keys(content).length) return n
  if (!heavyContent.has(n.id)) {
    heavyContent.set(n.id, content)
    idb('content', 'readwrite', s => s.put(content, n.id))
  }
  for (const k of HEAVY) delete n[k]
  if (content.src) n.src = 'content'
  n.held = true // its content is in heavyContent and IndexedDB
  return n
}
// a light node made whole again
function heavy(n) {
  if (n.held && heavyContent.has(n.id)) {
    Object.assign(n, heavyContent.get(n.id))
    delete n.held
  }
  return n
}
// a clip made by an earlier version (a window onto a page), or whose content
// didn't come back from storage, can't be shown; nor can a page without a web
// address (one taken from a page before addresses were checked)
const lost = n => n.unsure || (n.type === 'clip' && !n.html) || n.src === 'content' || ((n.type === 'page' || n.type === 'ghost') && !webOnly(n.url))

// ------------------------------------------------------------------- camera
// While the camera moves, the world is one GPU layer that is moved and scaled
// as a picture; when it stops, pages render sharp again at the new zoom.

let camAnim = 0
let lastZ = null
let settleTimer = 0
// ms: while fingers move or glide, a gesture's events come every frame or
// two; this long without one, it is over. The view settles (drawn sharp,
// pages in reach woken) only then, never in the middle of a gesture.
const STILL = 250
// Things that keep their size on screen (page names, handles, captions) are
// sized by --z. Changing it restyles all of them, so it changes once a zoom
// settles, not at every step (that was the whole of the zoom stutter): while
// zooming they scale with the canvas for a moment.
function settleZoom() {
  if (world.style.getPropertyValue('--z') !== String(cam.z)) world.style.setProperty('--z', cam.z)
}
const MAT_CM = 96 / 2.54 // a centimetre in CSS pixels (96 to the inch): the mat's square at 100%
function applyCamera() {
  // A view that isn't a real position can't be drawn or moved, and saved it
  // would come back that way on every reload; it goes back to the last real one.
  if (![cam.x, cam.y, cam.z].every(Number.isFinite) || cam.z <= 0) Object.assign(cam, lastGoodCam)
  lastGoodCam = { ...cam }
  // on whole device pixels, so a page at 100% is drawn sharp
  const px = v => Math.round(v * devicePixelRatio) / devicePixelRatio
  world.style.transform = `translate(${px(cam.x)}px, ${px(cam.y)}px) scale(${cam.z})`
  // the paper's grain moves with it
  canvas.style.setProperty('--mx', `${px(cam.x)}px`)
  canvas.style.setProperty('--my', `${px(cam.y)}px`)
  document.body.classList.add('moving')
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    document.body.classList.remove('moving')
    settleZoom()
    tend()
    hoverAtPointer()
    if (selected && state.nodes[selected] && !inView(state.nodes[selected])) select(null) // (what you picked, out of sight, is let go)
  }, STILL)
  if (lastZ === null) settleZoom()
  if (cam.z !== lastZ) {
    lastZ = cam.z
    if (document.body.classList.contains('overview') !== cam.z < OVERVIEW_Z) drawEdges() // (heads lay out otherwise far out: lines arrive where their addresses are)
    document.body.classList.toggle('overview', cam.z < OVERVIEW_Z)
  }
  save()
}
let lastGoodCam = { x: 0, y: 0, z: 1 }
const toWorld = (sx, sy) => ({ x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z })
const toScreen = (wx, wy) => ({ x: wx * cam.z + cam.x, y: wy * cam.z + cam.y })
// A point inside a node's frame (page coordinates) on the canvas.
function frameToWorld(id, fx, fy) {
  const n = state.nodes[id]
  return { x: n.x + fx, y: n.y + fy }
}

function stopCamera() {
  cancelAnimationFrame(camAnim)
  camAnim = 0
}
function zoomAt(sx, sy, factor, pinch) {
  if (![sx, sy, factor].every(Number.isFinite) || factor <= 0) return // never turn the view into a non-number
  stopCamera()
  endFocus()
  // out to MIN_Z, or further if that's what it takes to see everything (and
  // never in, from out there, unless a pinch went out past it)
  const want = cam.z * factor
  const lo = want < MIN_Z ? Math.min(MIN_Z, everything()?.z ?? MIN_Z) : MIN_Z
  const floor = stretched ? lo : Math.min(lo, cam.z)
  let z = clamp(want, floor, MAX_Z)
  // A pinch goes on past a limit, harder the further it goes, and the view
  // springs back to it when the pinch is over (see scroll and pinch).
  if (pinch && z !== want) {
    const limit = want > MAX_Z ? MAX_Z : floor
    const away = want > MAX_Z ? factor > 1 : factor < 1
    const past = Math.max(0, Math.log(limit === MAX_Z ? cam.z / limit : limit / cam.z)) / STRETCH // 0 at the limit, 1 at the furthest
    z = away ? cam.z * factor ** Math.max(0, 1 - past) ** 2 : want
    stretched = { limit, x: sx, y: sy }
  }
  const p = toWorld(sx, sy)
  cam.x = sx - p.x * z
  cam.y = sy - p.y * z
  cam.z = z
  applyCamera()
}
const STRETCH = Math.log(1.25) // how far past a limit a pinch can go: a quarter
let stretched = null // the limit a pinch went past, and where
function springBack() {
  if (!stretched) return
  const { limit, x, y } = stretched
  stretched = null
  if ((limit === MAX_Z) !== (cam.z > limit)) return // (back within it already)
  const p = toWorld(x, y)
  animateCamera({ z: limit, x: x - p.x * limit, y: y - p.y * limit })
}
function panBy(dx, dy) {
  stopCamera()
  endFocus()
  cam.x -= dx
  cam.y -= dy
  applyCamera()
}
// A flicked canvas keeps going and slows to a stop, like a sheet slid across
// a table: the speed of the last tenth of a second carries on, losing most of
// it in about half a second. Anything you do stops it.
function glide(trail = []) {
  const last = trail.at(-1)
  const first = trail[0]
  if (reduceMotion || !last || last === first || performance.now() - last.t > 50) return
  let vx = (last.x - first.x) / (last.t - first.t)
  let vy = (last.y - first.y) / (last.t - first.t)
  if (Math.hypot(vx, vy) < 0.25) return // a slow drag ends where it was put down
  let t0 = performance.now()
  const step = t => {
    const dt = Math.min(32, t - t0)
    t0 = t
    cam.x += vx * dt
    cam.y += vy * dt
    applyCamera()
    const keep = Math.pow(0.995, dt)
    vx *= keep
    vy *= keep
    camAnim = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0
  }
  camAnim = requestAnimationFrame(step)
}
// Moves the world point at the centre of the screen, and zooms on a log scale.
function animateCamera(to, ms = 480) {
  stopCamera()
  if (reduceMotion) ms = 1
  const cx = innerWidth / 2
  const cy = innerHeight / 2
  const from = { ...cam }
  const c0 = { x: (cx - from.x) / from.z, y: (cy - from.y) / from.z }
  const c1 = { x: (cx - to.x) / to.z, y: (cy - to.y) / to.z }
  const t0 = performance.now()
  const step = now => {
    const t = Math.min(1, (now - t0) / ms)
    const k = 1 - Math.pow(1 - t, 3)
    cam.z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * k)
    cam.x = cx - (c0.x + (c1.x - c0.x) * k) * cam.z
    cam.y = cy - (c0.y + (c1.y - c0.y) * k) * cam.z
    if (t === 1) Object.assign(cam, { x: to.x, y: to.y, z: to.z }) // exactly there (the sums above can be a hair off it)
    applyCamera()
    camAnim = t < 1 ? requestAnimationFrame(step) : 0
  }
  camAnim = requestAnimationFrame(step)
}
const cameraOn = (box, z) => ({ z, x: innerWidth / 2 - (box.x + box.w / 2) * z, y: innerHeight / 2 - (box.y + box.h / 2) * z })

// Moves the camera as little as possible to bring a node on screen.
function reveal(id, margin = 64) {
  const n = state.nodes[id]
  if (!n) return
  const fit = Math.min((innerWidth - 2 * margin) / n.w, (innerHeight - 2 * margin) / (n.h + 30))
  if (cam.z > fit) return animateCamera(cameraOn(n, Math.max(fit, MIN_Z)))
  let { x, y } = cam
  const l = n.x * cam.z + x
  const r = (n.x + n.w) * cam.z + x
  const t = (n.y - 30) * cam.z + y
  const b = (n.y + n.h) * cam.z + y
  if (l < margin) x += margin - l
  else if (r > innerWidth - margin) x -= r - (innerWidth - margin)
  if (t < margin) y += margin - t
  else if (b > innerHeight - margin) y -= b - (innerHeight - margin)
  if (x !== cam.x || y !== cam.y) animateCamera({ z: cam.z, x, y })
}

// Everything on the canvas, and the zoom that shows all of it
function everything() {
  const nodes = Object.values(state.nodes)
  if (!nodes.length) return null
  const x0 = Math.min(...nodes.map(n => n.x))
  const y0 = Math.min(...nodes.map(n => n.y)) - 30
  const x1 = Math.max(...nodes.map(n => n.x + n.w))
  const y1 = Math.max(...nodes.map(n => n.y + n.h))
  return { box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, z: Math.min((innerWidth - 144) / (x1 - x0), (innerHeight - 144) / (y1 - y0)) }
}
function fitAll() {
  const all = everything()
  if (all) animateCamera(cameraOn(all.box, Math.min(all.z, 1)))
}

// Reading focus. Opening a page (or F, or double-clicking its name) brings it
// in front of you at 100%, with the pages joined to it (the one you came
// from, the ones opened from it) in the margin round it, in the corner of
// your eye, the lines to them running across. Moving the canvas yourself or
// clicking elsewhere ends it; F again also goes back to where you were.
let focusReturn = null
let focused = null
function focusNode(id, { toggle = true } = {}) {
  if (toggle && focused === id) return unfocus()
  const n = state.nodes[id]
  if (!n) return
  n.seen = Date.now() // for "recent" in /
  touch(id)
  wake(id)
  if (!focused) focusReturn = { cam: { ...cam }, id } // the view you were in, and the page you began reading from it
  fitPage(n)
  setFocused(id)
  keysTo(id)
  animateCamera(framing(n))
}
// A page bigger than a new page would be (laid on a larger screen, or before
// pages left a margin round them) shrinks to that size about its middle when
// you go to read it, as when the window changes size: read at 100%, with its
// margin.
function fitPage(n) {
  if (n.type !== 'page') return
  const size = pageSize()
  if (n.w <= size.w && n.h <= size.h) return
  const w = Math.min(n.w, size.w)
  const h = Math.min(n.h, size.h)
  Object.assign(n, { x: Math.round(n.x + (n.w - w) / 2), y: Math.round(n.y + (n.h - h) / 2), w, h })
  place(n)
  carry(n)
  drawEdges()
}
// The view that frames a thing for reading: never past 100% (an enlarged
// page has soft text), on whole pixels. What decides where it sits in the
// window: the things joined to it by a line that lie close by (within LAID,
// as a page opened from it is laid). Across, and again down: if they are on
// one side only, it goes over to the other side (EDGE from the window's
// edge), so that the window's room goes to the side they are on; on both
// sides, or neither, it sits in the middle. Worked out each time, from what
// is joined to it now.
function framing(n) {
  const z = clamp(Math.min(innerWidth / n.w, (innerHeight - NAME) / n.h, 1), MIN_Z, 1)
  const close = state.edges
    .map(e => (e.from === n.id ? e.to : e.to === n.id ? e.from : null))
    .map(id => id && state.nodes[id])
    .filter(o => o && o.type !== 'ghost' && apart(n, o) <= LAID)
  // where the page starts along one axis of the window, given the room left over
  const offset = (before, after, room) => {
    if (before === after || room < 2 * EDGE) return room / 2
    return before ? room - EDGE : EDGE
  }
  const left = offset(close.some(o => o.x + o.w <= n.x), close.some(o => o.x >= n.x + n.w), innerWidth - n.w * z)
  const top = offset(close.some(o => o.y + o.h <= n.y), close.some(o => o.y >= n.y + n.h), innerHeight - (n.h + NAME) * z) // (its name above it in view too)
  return { z, x: Math.round(left - n.x * z), y: Math.round(top + NAME * z - n.y * z) }
}
// how far apart two things lie, edge to edge (0 if they overlap)
const apart = (n, o) => Math.max(0, n.x - (o.x + o.w), o.x - (n.x + n.w), n.y - (o.y + o.h), o.y - (n.y + n.h))
// The window changing size (resized, full screen) while you read a page: the
// page is read as a tab, so it becomes a tab of the new size (reflowed, still
// at 100%, not scaled), centred, its name in view. Anything else you're
// looking at is only framed again.
let resizing = 0
addEventListener('resize', () => {
  cancelAnimationFrame(resizing)
  resizing = requestAnimationFrame(() => {
    const n = focused && state.nodes[focused]
    if (!n) return
    if (n.type === 'page') {
      Object.assign(n, pageSize())
      place(n)
      carry(n)
      drawEdges()
      save()
    }
    stopCamera()
    Object.assign(cam, framing(n))
    applyCamera()
  })
})
function setFocused(id) {
  if (focused) views.get(focused)?.el.classList.remove('focused')
  focused = id && state.nodes[id] ? id : null
  if (focused) views.get(focused).el.classList.add('focused')
  document.body.classList.toggle('focusing', !!focused)
}
function endFocus() {
  if (focused) setFocused(null)
}
function unfocus() {
  if (!focused) return false
  const id = focused
  setFocused(null)
  // Back to the view you were in when you began reading this page. If you
  // have walked on since, that view is behind you: you step back from the
  // page you are on, to see it among the pages it joins.
  animateCamera(focusReturn?.id === id ? focusReturn.cam : around(id))
  focusReturn = null
  return true
}
// The page a key means: the one under the pointer, else the one the keys are
// in (`from`), else the one nearest the middle of the view.
let hovered = null // the thing under the pointer (the canvas sees no moves inside a page, but sees it come in)
function hover(id) {
  if (hovered === id) return
  if (hovered) views.get(hovered)?.el.classList.remove('under')
  if (hovered && state.nodes[hovered]) hot(hovered, false)
  hovered = id
  if (id) views.get(id)?.el.classList.add('under')
  if (id) hot(id, true)
  followKeys()
}
// The keys follow the pointer: on a page, it has them, so space and the
// arrows scroll it and what you type goes there, with nothing to click; on
// the bare canvas, the canvas has them. Except while you are typing in a
// page (or a note, or /): they stay there till you click elsewhere. (At
// once: the canvas can't see the pointer move inside a page, so no wait
// could tell a pointer passing over one from one resting on it.)
let typingIn = null
function followKeys() {
  const id = hovered
  if ((typingIn && state.nodes[typingIn]) || gesture || !bar.hidden || isEditing(document.activeElement) || document.body.classList.contains('scrolling')) return
  if (state.nodes[id]?.type === 'page') {
    if (selected !== id) select(id)
    keysTo(id)
  } else if (!id && state.nodes[selected]?.type === 'page') select(null)
}
// what is under the pointer once things have moved under it (the browser
// tells the canvas only when the pointer moves)
function hoverAtPointer() {
  if (pointerAt) hover(document.elementFromPoint(pointerAt.x, pointerAt.y)?.closest('.node')?.dataset.id ?? null)
}
function pageNear(from) {
  if (state.nodes[hovered]?.type === 'page') return hovered
  if (from) return from
  const pages = Object.values(state.nodes).filter(n => n.type === 'page')
  const c = toWorld(innerWidth / 2, innerHeight / 2)
  return pages.filter(n => inView(n) > 0).sort((a, b) => Math.hypot(centreOf(a).x - c.x, centreOf(a).y - c.y) - Math.hypot(centreOf(b).x - c.x, centreOf(b).y - c.y))[0]?.id
}
// A page among the pages it joins (where it came from, where it led), with
// the room the canvas keeps around a place on every side
function around(id) {
  const near = [id, ...state.edges.filter(e => e.from === id || e.to === id).flatMap(e => [e.from, e.to])].map(x => state.nodes[x]).filter(Boolean)
  const x = Math.min(...near.map(n => n.x)) - PLACE.gap
  const y = Math.min(...near.map(n => n.y)) - NAME - PLACE.gap
  const box = { x, y, w: Math.max(...near.map(n => n.x + n.w)) + PLACE.gap - x, h: Math.max(...near.map(n => n.y + n.h)) + PLACE.gap - y }
  return cameraOn(box, clamp(Math.min(innerWidth / box.w, innerHeight / box.h), MIN_Z, 1))
}

// ------------------------------------------------------------------- layout
// Pages lie on the board as sheets. A page opened from another is laid down
// in one of the four spaces right beside it, so each shows in the other's
// margin while it is read (spotBeside); what is in the way makes room
// (planner), and comes back when there is room again (gather). A page's
// margin is for the pages it links, and only those (keepApart). What is
// taken out of a page (a clip, an image, a quote) is laid close to it
// (spotFrom). Places that aren't opened from another keep their room apart.
// Every distance on the table is in squares of the mat (SQ: MAT_CM, a
// centimetre at 100%, the grid you see), so they all fit together.
const SQ = MAT_CM
const sq = n => Math.round(n * SQ) // n squares, in whole pixels (a sheet at a fraction of one would blur)
const ROOM = sq(1) // around a piece, beside its page (and twice that between a piece and its page)
const PLACE = { gap: sq(12), room: sq(5) } // between places: far enough apart to read as separate walks, zoomed out
// A page opened from another and the page it came from, as sheets on a desk
const DESK = {
  gap: sq(1), // between them: a square of the mat, enough for the line from the link to read as a line across it
  show: sq(1), // of the page you came from, in view while you read: enough to know it is there, the page read stays the one in front of you
}
// Every distance a hand sets down is in squares of the mat (MAT_CM, a
// centimetre at 100%, the grid you see): the gap a square, its
// unsureness across the gap a quarter of that, along the sheet beside it
// up to eight squares; a piece within half a square.
// A sheet set down by hand lands near where it is aimed, never exactly there:
// a couple of pixels nearer or further, so the gap between them stays the
// least that shows, and anywhere up to eight squares along the sheet beside
// it, where there is room for that (byHandBeside): no two land alike, and the
// table isn't a grid. Where it landed is kept, as any place is.
const HAND = sq(1)
const NEAR = DESK.gap / 4
const ALONG = sq(8)
let rand = Math.random // the hand's unsureness: one source, so a check can put a repeatable one in its place
const byHand = (most = HAND) => Math.round((rand() * 2 - 1) * most)
// Close by: within four squares, edge to edge. A page opened from another is
// laid a square from it (and a pushed one not much further); one further off
// than this was moved away on purpose.
const LAID = sq(4)
const NAME = sq(0.75) // the height of a page's tab above it (style.css: --tab-h)
// The margin of the window round a page read, where the pages beside it show:
// a desk's gap and as much of the page there as DESK shows. Above, the page's
// own name comes first; below, the name of the page there (its title and
// pin) is part of what shows.
const MARGIN = { side: DESK.gap + DESK.show, top: NAME + DESK.gap + DESK.show, bottom: DESK.gap + NAME + DESK.show }
const EDGE = sq(0.5) // the least window left past a page read, on the side with nothing joined to it

function overlaps(r, room = ROOM) {
  for (const n of Object.values(state.nodes)) {
    if (r.x < n.x + n.w + room && r.x + r.w + room > n.x && r.y - NAME < n.y + n.h + room && r.y + r.h + room > n.y - NAME) return true
  }
  return false
}
const centreOf = n => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 })
// The direction to grow in from a node: away from the thing it came from.
function outward(from) {
  const edge = state.edges.find(e => e.to === from.id && state.nodes[e.from])
  if (!edge) return { x: 1, y: 0 }
  const a = centreOf(state.nodes[edge.from])
  const b = centreOf(from)
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return { x: (b.x - a.x) / len, y: (b.y - a.y) / len }
}
// Where something of `size` coming out of `from` belongs: on along the
// trail's direction, tilted toward `towardY` (a height on the canvas, e.g.
// the link that was clicked).
function aim(from, size, towardY, gap) {
  const dir = outward(from)
  const c = centreOf(from)
  const tilt = towardY == null ? 0 : clamp(Math.atan2(towardY - c.y, from.w) * 0.6, -0.5, 0.5)
  const base = Math.atan2(dir.y, dir.x) + (Math.abs(dir.x) > 0.7 ? Math.sign(dir.x) * tilt : 0)
  const reach = (Math.abs(Math.cos(base)) * (from.w + size.w) + Math.abs(Math.sin(base)) * (from.h + size.h)) / 2 + gap
  return { c, dir, base, reach, across: Math.abs(dir.x) >= Math.abs(dir.y) ? 'y' : 'x' }
}
// A free spot for something of `size` coming out of `from`: where it belongs
// if that is free, else fanning out from there.
function spotFrom(from, size, towardY, { gap = ROOM * 2, room = ROOM } = {}) {
  const { c, base, reach } = aim(from, size, towardY, gap)
  let fallback = null
  const turns = [0]
  for (let t = 0.2; t <= 2.6; t += 0.2) turns.push(t, -t)
  for (let ring = 0; ring < 8; ring++) {
    for (const turn of turns) {
      const a = base + turn
      const d = reach + ring * (Math.max(size.w, size.h) * 0.5 + room)
      const r = { x: Math.round(c.x + Math.cos(a) * d - size.w / 2), y: Math.round(c.y + Math.sin(a) * d - size.h / 2), ...size }
      if (overlaps(r, room)) continue
      if (!blocked(from, r)) return r
      fallback ??= r
    }
  }
  return fallback || spotFree(c.x + reach, c.y - size.h / 2, size, room)
}
// the page a page was opened from (by a link to it, not one joining it later)
const openerOf = id => state.edges.find(e => e.to === id && e.kind === 'link' && !e.joins && state.nodes[e.from])?.from
// whether two pages were opened from the same page: they lie round it, and meet at its corners
const kin = (a, b) => (o => !!o && o === openerOf(b))(openerOf(a))
// where a thing will be once `moved` (id -> { dx, dy }) has moved it
const movedBy = (n, moved) => (m => (m ? { ...n, x: n.x + m.dx, y: n.y + m.dy } : n))(moved.get(n.id))
// A page opened from another is set down right beside it, as a hand puts a
// sheet down by the one being read: a desk's gap from it, in one of its four
// spaces (to its right or left, below or above it), never at a corner and
// never on its way back (the side facing the page it came from). Each page's
// pages lie round it, so a walk is clusters within clusters: of spaces about
// as good, the one that keeps its family tightest (cramp), a hand's
// unsureness deciding between them (WEIGH), so that no two walks turn alike.
// What is in its way makes way (planner), and comes back when there is room
// again (gather).
const WEIGH = {
  level: 0.5, // a page a step further down the walk counts half as much for staying beside its page
  unsure: 0.6, // a hand's unsureness: decides between spaces about as good, never against a page more of spread
}
// A page's family: the page it was opened from (its pin), that page's own
// page, and the other pages opened from its pin. A walk is clusters within
// clusters: a page belongs with its family, not with the rest of the walk.
function familyOf(pin, self) {
  const up = openerOf(pin)
  const kin = state.edges.filter(e => e.from === pin && e.kind === 'link' && !e.joins && e.to !== self).map(e => e.to)
  return [pin, up, ...kin].filter(id => id && state.nodes[id] && !state.nodes[id].unsure)
}
// How spread out a family would be with `box` among it, across and down,
// counted in spaces (a page and its gap), squared, so that a family two by two
// is tighter than one three in a line. (`moved`: where things will be.)
function cramp(box, family, moved = new Map()) {
  const all = [...family.map(id => movedBy(state.nodes[id], moved)), box]
  const w = (Math.max(...all.map(n => n.x + n.w)) - Math.min(...all.map(n => n.x))) / (box.w + DESK.gap)
  const h = (Math.max(...all.map(n => n.y + n.h)) - Math.min(...all.map(n => n.y - NAME))) / (box.h + DESK.gap + NAME)
  return w * w + h * h
}
// how many steps down the walk a page is from where the walk began
function depthOf(id) {
  let d = 0
  for (let o = openerOf(id), seen = new Set(); o && !seen.has(o); seen.add(o), o = openerOf(o)) d++
  return d
}
// The side of a page that faces the page (or slip) it was opened from, as
// sideOf gives it: the way back. Its own pages never go there, whether or
// not anything lies there now. (`moved`: where things will be.)
function wayBack(page, moved = new Map()) {
  const opener = state.nodes[openerOf(page.id)]
  return opener ? sideOf(movedBy(page, moved), movedBy(opener, moved)) : null
}
// The spaces right beside a page, for something of `size`: a desk's gap from
// it, to its right and left (level with it), below and above (in its middle);
// not the one on its way back (`back`).
function spacesBeside(from, size, back) {
  const middle = from.x + Math.round((from.w - size.w) / 2)
  return [
    { i: 1, j: 0, x: from.x + from.w + DESK.gap, y: from.y },
    { i: -1, j: 0, x: from.x - DESK.gap - size.w, y: from.y },
    { i: 0, j: 1, x: middle, y: from.y + from.h + DESK.gap + NAME },
    { i: 0, j: -1, x: middle, y: from.y - DESK.gap - NAME - size.h },
  ].filter(s => !back || s.i !== back.x || s.j !== back.y).map(s => ({ ...s, box: { type: 'page', x: s.x, y: s.y, w: size.w, h: size.h } }))
}
// The side of `p` (as sideOf gives sides) whose space `q` lies in, or null:
// level with it along more than a hand's reach (beside a slip, along all of
// the shorter of the two), and nearer to it than its own depth.
function spaceOf(p, q) {
  if (overlap(p, q, 0)) return null
  const level = (lap, a, b) => lap > ALONG || lap >= Math.min(a, b)
  if (level(Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y), p.h, q.h) && Math.max(p.x - (q.x + q.w), q.x - (p.x + p.w)) < q.w) return { x: q.x > p.x ? 1 : -1, y: 0 }
  if (level(Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x), p.w, q.w) && Math.max(p.y - NAME - (q.y + q.h), q.y - NAME - (p.y + p.h)) < q.h) return { x: 0, y: q.y > p.y ? 1 : -1 }
  return null
}
const sameSide = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y
// the pages opened from a page (or slip)
const pagesOf = id => state.edges.filter(e => e.from === id && e.kind === 'link' && !e.joins && state.nodes[e.to]?.type === 'page').map(e => state.nodes[e.to])
// Setting a page down beside `from`, worked out on a plan before anything
// moves: a plan (`m`: id -> { dx, dy }) is how far each thing will have
// moved, and once made it is slid to (slide). The page set down (`n`) is a
// new one (no id yet; opening one again out of its slip `skip`, the slip's
// id), or one on the table, which takes with it what it leads on to. It is
// linked to `from` (and to what its slip links) and kin to `from`'s pages;
// everything else keeps apart as keepApart says. The way back never moves:
// `from`, the pages it came from, notes stuck on them.
function planner(from, skip) {
  const walk = walkOf(from.id)
  const back = new Set()
  for (let id = from.id; id && !back.has(id); id = openerOf(id)) back.add(id)
  for (const id of [...back]) for (const note of notesOn(id)) back.add(note.id)
  // what is on the table (a stuck note goes with what it is on; a page loading unseen isn't there yet),
  // furthest down its walk first: what a page leads on to gets out of the way before the page does
  const things = Object.values(state.nodes).filter(n => !n.unsure && n.id !== skip && !(n.on && state.nodes[n.on] && !back.has(n.id))).map(n => ({ n, d: depthOf(n.id) })).sort((a, b) => b.d - a.d).map(t => t.n)
  const isNew = n => n.id === skip
  const table = tableNow()
  const links = new Set([from.id, ...(skip ? linksOf(skip) : [])])
  const keep = (a, b) => (!isNew(a) && !isNew(b) ? table(a, b) : (o => keepApart(a, b, links.has(o.id) || openerOf(o.id) === from.id, walk.has(o.id)))(isNew(a) ? b : a))
  const at = (n, m) => movedBy(n, m)
  // the plan with `group` moved on by `d`
  const moving = (m, group, d) => {
    const next = new Map(m)
    for (const id of group) {
      const was = next.get(id) || { dx: 0, dy: 0 }
      next.set(id, { dx: was.dx + d.dx, dy: was.dy + d.dy })
    }
    return next
  }
  // whether `box` is clear of everything (but the ids in `but`) and of the boxes in `solid`
  const clear = (box, m, but, solid = []) => ![...things.filter(q => q.id !== box.id && !but.has(q.id)).map(q => at(q, m)), ...solid].some(q => q.id !== box.id && inWay(box, q, keep(box, q)))
  // What moves with a thing: what it leads on to, with notes stuck on them;
  // a thing of another walk takes its whole walk, so it keeps its shape.
  // Null if that would move the way back.
  const groupOf = n => {
    const parent = openerOf(n.id) || state.edges.find(e => e.to === n.id && !e.joins && state.nodes[e.from])?.from
    const group = new Set(walk.has(n.id) && parent ? [n.id, ...onward(n.id, parent)] : walkOf(n.id))
    for (const id of [...group]) for (const note of notesOn(id)) group.add(note.id)
    group.delete(skip)
    return [...group].some(id => back.has(id)) ? null : group
  }
  // The way back kept, for a page moved in plan `m`: it does not lie in its
  // page's space on that page's way back, and none of its own pages lies in
  // its space on its own.
  const onWayBack = (o, x, m) => (O => !!spaceOf(O, at(x, m)) && sameSide(sideOf(O, at(x, m)), wayBack(o, m)))(at(o, m))
  const keepsWayBack = (n, m) => n.type !== 'page' || (!(o => o && onWayBack(o, n, m))(state.nodes[openerOf(n.id)]) && !pagesOf(n.id).some(c => onWayBack(n, c, m)))
  // The spaces beside `o` for `n` (and `group`, what goes with it) as they
  // will be in `m`, all but `o`'s way back, each where a hand sets `n` down
  // in it; with `there` (the plan with it set down at a box, and where it and
  // its group then lie) and `free` (whether all of them are clear there of
  // everything else and of `solid`, and the way back is kept).
  const spaces = (o, n, group, m, solid) => {
    const N = isNew(n) ? n : at(n, m)
    const there = b => {
      const next = isNew(n) ? m : moving(m, group, { dx: b.x - N.x, dy: b.y - N.y })
      return { m: next, boxes: isNew(n) ? [b] : [...group].map(id => at(state.nodes[id], next)) }
    }
    const free = b => (t => t.boxes.every(x => clear(x, t.m, group, solid)) && (isNew(n) || keepsWayBack(n, t.m)))(there(b))
    return { there, free, options: spacesBeside(at(o, m), N, wayBack(o, m)).map(s => ({ ...s, box: { ...s.box, id: n.id } })).map(s => ({ s, hand: byHandBeside(s.box, s, free) })) }
  }
  // of boxes beside a page, the one that keeps `family` tightest, a hand's unsureness deciding between ones about as good
  const tightest = (boxes, family, m) => boxes.map(box => ({ box, w: cramp(box, family, m) + rand() * WEIGH.unsure })).reduce((a, b) => (b.w < a.w ? b : a)).box
  // A page that has lost its place goes to a free space beside its page
  // (with `group`): the plan with it there, or null.
  const placeAgain = (page, n, group, m, solid) => {
    const { there, free, options } = spaces(page, n, group, m, solid)
    const boxes = options.map(o => o.hand).filter(free)
    return boxes.length ? there(tightest(boxes, familyOf(page.id, n.id), m)).m : null
  }
  // `n` (with `group`) moved out of the way of `mover`, in plan `m`, never
  // into `solid` (what is set down, the way back), the mover or its own page,
  // and keeping the way back. A page of the walk that can get clear within a
  // hand's reach (ALONG), staying in the space of its page it is in, is
  // nudged just clear, the shortest way: it keeps its place. One that can't
  // has lost its place: it is placed again, in a free space beside its page;
  // else it slides one way just clear: along its page's edge (into a
  // corner), or on outward, by hand landing up to half of ALONG nearer level
  // with its page. Anything else (a piece, another walk) goes just clear the
  // shortest way. The plan with it moved, or null (also where a page would
  // lose its place while `keepPlaces`).
  const moveAway = (n, group, mover, m, solid, keepPlaces) => {
    const N = at(n, m)
    const set = keep(mover, n).set
    const ways = [
      { dx: mover.x + mover.w + set.x - N.x, dy: 0 },
      { dx: mover.x - set.x - (N.x + N.w), dy: 0 },
      { dx: 0, dy: mover.y + mover.h + set.y + NAME - N.y },
      { dx: 0, dy: mover.y - NAME - set.y - (N.y + N.h) },
    ].sort((a, b) => Math.abs(a.dx + a.dy) - Math.abs(b.dx + b.dy))
    const page = n.type === 'page' && walk.has(n.id) && state.nodes[openerOf(n.id)]
    const P = page && at(page, m)
    const hard = [...solid, mover, ...(P ? [P] : [])]
    const to = d => {
      const next = moving(m, group, d)
      const lands = [...group].map(id => at(state.nodes[id], next))
      return lands.every(x => !hard.some(h => h.id !== x.id && inWay(x, h, keep(x, h)))) && keepsWayBack(n, next) ? next : null
    }
    if (!P) return ways.reduce((next, d) => next || to(d), null)
    const side = spaceOf(P, N)
    for (const d of ways.filter(d => Math.abs(d.dx + d.dy) <= ALONG)) {
      const next = (!side || sameSide(spaceOf(P, { ...N, x: N.x + d.dx, y: N.y + d.dy }), side)) && to(d)
      if (next) return next
    }
    if (keepPlaces) return null
    const again = placeAgain(page, n, group, m, hard)
    if (again) return again
    const out = sideOf(P, N)
    const toward = (a, b) => Math.round(clamp((b - a) / (ALONG / 2), -1, 1) * rand() * (ALONG / 2)) // (no further than level with it)
    for (const d of ways) {
      const way = { x: Math.sign(d.dx), y: Math.sign(d.dy) }
      if (sameSide(way, { x: -out.x, y: -out.y })) continue // (never in toward its page)
      const byHand = !sameSide(way, out) ? d : out.x ? { dx: d.dx, dy: toward(centreOf(N).y, centreOf(P).y) } : { dx: toward(centreOf(N).x, centreOf(P).x), dy: d.dy }
      const next = to(byHand) || to(d)
      if (next) return next
    }
    return null
  }
  // Making way for what is set down (`placing`: where each piece of it will
  // lie; `still`: the ids of those already on the table) in plan `m`: each
  // thing in its way moves (moveAway), and whatever that lands in the way of
  // moves in turn. Nothing takes a space from anything, only free room, so it
  // ends. The plan, or null if it would move the way back (or, while
  // `keepPlaces`, put a page out of its place).
  const makeWay = (placing, still, m, keepPlaces) => {
    const solid = [...placing, ...[...back].map(id => state.nodes[id])]
    const queue = placing.map(box => ({ box, with: still })) // what has moved, and what moved with it
    const most = things.length * things.length // (each thing moved on by each other at most)
    for (let k = 0; k < queue.length; k++) {
      if (k > most) return null
      const { box, id, with: group } = queue[k]
      const mover = box || at(state.nodes[id], m)
      for (const n of things) {
        if (n.id === mover.id || group.has(n.id) || still.has(n.id) || !inWay(mover, at(n, m), keep(mover, n))) continue
        const moves = !back.has(n.id) && groupOf(n)
        if (!moves || moves.has(mover.id)) return null
        m = moveAway(n, moves, mover, m, solid, keepPlaces)
        if (!m) return null
        for (const id of moves) queue.push({ id, with: moves })
      }
    }
    return m
  }
  // How many pages plan `next` parts from their page (in one of its spaces
  // in `m`, in none in `next`), a page a step further down the walk counting
  // half as much; and how much less tight it leaves families: the page set
  // down's, and each moved page's. (`but`: ids not counted.)
  const parted = (next, m, but) => [...next.keys()].reduce((sum, id) => {
    const n = state.nodes[id]
    const o = state.nodes[openerOf(id)]
    return sum + (!but.has(id) && n.type === 'page' && o && spaceOf(at(o, m), at(n, m)) && !spaceOf(at(o, next), at(n, next)) ? WEIGH.level ** depthOf(id) : 0)
  }, 0)
  const strain = (box, family, next, m, but) => cramp(box, family, next) + [...next.keys()].filter(id => !but.has(id) && state.nodes[id].type === 'page' && openerOf(id)).reduce((sum, id) => {
    const kin = familyOf(openerOf(id), id)
    return sum + cramp(at(state.nodes[id], next), kin, next) - cramp(at(state.nodes[id], m), kin, m)
  }, 0)
  // Where `n` goes beside `from` in plan `m`, of its spaces of the classes
  // up to `most`: 1 free (a hand's place along it clear of everything), 2
  // open (no page linked to `from` lies in it: what is in the way is only
  // margins, or pages not linked to it), 3 held (one does). The lowest class
  // there is. A free space: the one that keeps its family tightest. An open
  // or held one: set down by hand where making way moves nothing out of its
  // place, if it can be, else where it is clear of the way back, and way
  // made; of those spaces the one that parts the fewest pages from their
  // page, then keeps families tightest, then moves the fewest things.
  // { box, m } or null.
  const setBeside = (n, m, most) => {
    const group = isNew(n) ? new Set() : groupOf(n)
    if (!group) return null
    const family = familyOf(from.id, n.id)
    const { there, free, options } = spaces(from, n, group, m, [])
    const clearOnes = options.map(o => o.hand).filter(free)
    if (clearOnes.length) return (box => ({ box, m: there(box).m }))(tightest(clearOnes, family, m))
    const O = at(from, m)
    const linked = linksOf(from.id)
    const held = s => things.some(q => q.type === 'page' && linked.has(q.id) && !group.has(q.id) && sameSide(spaceOf(O, at(q, m)), { x: s.i, y: s.j }))
    const made = (b, keepPlaces) => (t => (isNew(n) || keepsWayBack(n, t.m)) && (next => next && { m: next, box: b })(makeWay(t.boxes, group, t.m, keepPlaces)))(there(b))
    const offBack = b => there(b).boxes.every(x => ![...back].some(id => inWay(x, state.nodes[id], keep(x, state.nodes[id]))))
    const firstMade = s => made(byHandBeside(s.box, s, b => !!made(b, true)), true) || made(byHandBeside(s.box, s, offBack), false)
    const moves = next => [...next].filter(([id, d]) => !group.has(id) && !(was => was && was.dx === d.dx && was.dy === d.dy)(m.get(id))).length
    for (const cls of [2, 3].filter(c => c <= most)) {
      const ways = options.filter(o => held(o.s) === (cls === 3)).map(o => firstMade(o.s)).filter(Boolean)
      if (!ways.length) continue
      const best = ways
        .map(w => ({ w, parted: parted(w.m, m, group), tight: strain(w.box, family, w.m, m, group) + rand() * WEIGH.unsure, moves: moves(w.m) }))
        .reduce((a, b) => ((b.parted - a.parted || b.tight - a.tight || b.moves - a.moves) < 0 ? b : a))
      return { box: best.w.box, m: best.w.m }
    }
    return null
  }
  // A page out of its page's spaces (`from`'s) takes a free or an
  // open one, as a newly opened page would, with what it leads on to; else it
  // comes in toward `from` as far as it can while clear (all the way, else
  // three quarters, half, a quarter). One in a space is left where it is
  // (beside a slip, which holds no room, that is as near as a hand puts it),
  // unless what has changed round it leaves it out of place there: one of
  // its own pages on its way back (a page closed between them turns that
  // toward its slip), or it in something's way (a page opened again out of
  // its slip leaves the pages either side of it no longer linked).
  // The plan with it moved.
  const gatherIn = (p, m) => {
    const P = at(p, m)
    const O = at(from, m)
    const want = DESK.gap + NEAR * 2 // (as near as a hand puts it)
    const ex = Math.max(0, P.x - (O.x + O.w) - want) - Math.max(0, O.x - (P.x + P.w) - want)
    const ey = Math.max(0, P.y - NAME - (O.y + O.h) - want) - Math.max(0, O.y - NAME - (P.y + P.h) - want)
    if ((from.type === 'page' ? spaceOf(O, P) : !ex && !ey) && keepsWayBack(p, m) && clear(P, m, new Set())) return m
    const put = setBeside(p, m, 2)
    if (put) return put.m
    const group = groupOf(p)
    for (const f of [1, 0.75, 0.5, 0.25]) {
      const next = group && (ex || ey) && moving(m, group, { dx: -Math.round(ex * f), dy: -Math.round(ey * f) })
      if (next && [...group].every(id => clear(at(state.nodes[id], next), next, group)) && keepsWayBack(p, next)) return next
    }
    return m
  }
  return { setBeside, makeWay, gatherIn }
}
// Where a new page of `size` goes beside `from`: what is in the way slides
// aside (pushed by hand, a little further than it must). Only if no space
// beside it can be made room in at all, the nearest free spot to the first
// (each of them holds the way back: clear of every margin).
function spotBeside(from, size) {
  const put = planner(from).setBeside({ type: 'page', x: from.x, y: from.y, ...size }, new Map(), 3)
  if (!put) return (s => spotFree(s.x, s.y, size, MARGIN.bottom))(spacesBeside(from, size, wayBack(from))[0])
  slide(put.m, 1)
  return { x: put.box.x, y: put.box.y, ...size }
}
// Set down by hand in a space beside a page: anywhere up to ALONG along the
// page's edge, a pixel or two nearer or further (NEAR). Where that would land
// in something's way (`fits` says not), as far the other way, if that is
// clear; else slid along the edge from where it was aimed to the nearest
// place that is (a quarter square at a time, never past ALONG); else where
// it was aimed, and what is there makes way.
function byHandBeside(box, s, fits) {
  const along = s.i ? 'y' : 'x'
  const across = s.i ? 'x' : 'y'
  const shift = byHand(ALONG)
  const near = byHand(NEAR)
  const at = k => ({ ...box, [along]: box[along] + k, [across]: box[across] + near })
  const step = HAND / 4
  const slid = Array.from({ length: (2 * ALONG) / step + 1 }, (_, i) => -ALONG + i * step).sort((a, b) => Math.abs(a - shift) - Math.abs(b - shift))
  return at([shift, -shift, ...slid].find(k => fits(at(k))) ?? shift)
}
// Whether two things lie nearer than `r`, edge to edge, their names counted
// (`r`: one distance, or one across and one down).
function overlap(a, b, r) {
  const x = r.x ?? r
  const y = r.y ?? r
  return a.x < b.x + b.w + x && a.x + a.w + x > b.x && a.y - NAME < b.y + b.h + y && a.y + a.h + y > b.y - NAME
}
// A page's margin (what shows round it while it is read) is for the pages it
// links: the page it was opened from, the pages it opened, a page that linked
// to it later or it to them. Through a slip they count as linked still: a slip
// holds no room, so the pages either side of it are what the page was linked to.
function linksOf(id) {
  const links = new Set()
  const through = new Set([id])
  for (const at of through) {
    for (const e of state.edges) {
      const o = e.from === at ? e.to : e.to === at ? e.from : null
      if (!o || through.has(o) || !state.nodes[o]) continue
      if (state.nodes[o].type === 'ghost') through.add(o)
      else links.add(o)
    }
  }
  return links
}
// How two things keep apart on the table, edge to edge, across and down: how
// far one is set from the other when it has to move (`set`), and how near it
// may lie before it is in the other's way (`near`). Pieces, slips and notes
// keep a piece's room (ROOM), walks a place's room (PLACE), pages `linked` a
// desk's gap, and so do pages opened from the same page (callers count them
// as linked: they lie round their page and meet at its corners, each set
// down by hand, so a margin between them would leave no room in the space
// between two of them); all of those are set down by hand, a little nearer
// or further, so a thing is in the way only within half of it. Other pages
// of one walk (`walked`) keep out of each other's margin altogether, so a
// page's margin shows the pages it links and only those: a margin's side
// across, its foot down (the most it is either way: below a page the name
// of the page there shows too). A margin is the four bands beside a page,
// where the pages it links lie; its corners are no one's (round a page, the
// pages beside it meet there).
// (Pages of other walks are never linked: they keep out of each other's
// margins too, and keep a place's room as well.)
function keepApart(a, b, linked, walked) {
  const margin = { x: MARGIN.side, y: MARGIN.bottom }
  if (a.type === 'page' && b.type === 'page' && !linked) {
    if (walked) return { set: margin, near: 0, bands: margin }
    return { set: { x: Math.max(PLACE.room, margin.x), y: Math.max(PLACE.room, margin.y) }, near: PLACE.room / 2, bands: margin }
  }
  const r = a.type !== 'page' || b.type !== 'page' ? ROOM : DESK.gap
  return { set: { x: r, y: r }, near: r / 2 }
}
// Whether one thing is in another's way, as keepApart (`k`) says: too near
// (`near`, all round), or in its margin (`bands`, beside it)
const inWay = (a, b, k) => overlap(a, b, k.near) || (!!k.bands && beside(a, b, k.bands))
// Whether two things lie within `r` of each other beside each other: level
// with each other and nearer than r.x across, or one above the other and
// nearer than r.y down (on each other, too); not corner to corner.
function beside(a, b, r) {
  const across = a.x < b.x + b.w && b.x < a.x + a.w
  const level = a.y - NAME < b.y + b.h && b.y - NAME < a.y + a.h
  return (across && overlap(a, b, { x: 0, y: r.y })) || (level && overlap(a, b, { x: r.x, y: 0 }))
}
// keepApart for things on the table as it is now, the walks and links each
// worked out once (things are asked about many times while they are placed)
function tableNow() {
  const walks = new Map()
  const links = new Map()
  const walkKey = id => walks.get(id) ?? (walkOf(id).forEach(o => walks.set(o, id)), id)
  const linksAt = id => links.get(id) ?? links.set(id, linksOf(id)).get(id)
  return (a, b) => keepApart(a, b, linksAt(a.id).has(b.id) || kin(a.id, b.id), walkKey(a.id) === walkKey(b.id))
}
// Everything connected to a thing: its walk (both ways along every line) and the notes stuck on it
// (without `skip`: as it will be once that is gone).
function walkOf(id, skip) {
  const walk = new Set([id])
  for (const at of walk) {
    for (const e of state.edges) {
      if (e.from === at && state.nodes[e.to] && e.to !== skip) walk.add(e.to)
      if (e.to === at && state.nodes[e.from] && e.from !== skip) walk.add(e.from)
    }
    const n = state.nodes[at]
    if (n?.on && state.nodes[n.on]) walk.add(n.on)
    for (const note of notesOn(at)) walk.add(note.id)
  }
  return walk
}
// How much further than it must (`hand` 1) or how much short (`hand` -1) a
// hand pushes a thing that has to go `d`: up to a quarter square along the
// way it goes (and never more than a quarter of the way), and up to three
// pixels to one side.
function give(d, hand) {
  const len = Math.hypot(d.dx, d.dy)
  if (!len) return { dx: 0, dy: 0 }
  const along = hand * rand() * Math.min(HAND / 4, len / 4)
  const across = byHand(3)
  return { dx: (d.dx * along - d.dy * across) / len, dy: (d.dy * along + d.dx * across) / len }
}
// Each thing moved by hand its own way; things moved together (a page and
// what came from it, a note stuck on something) as one. A hand's give that
// would put a thing in something's way (keepApart) isn't taken: it goes
// exactly where it was going.
function byHandAll(moved, hand) {
  const gives = new Map() // one for each lot moving together (the same way, as far)
  const lot = d => `${d.dx},${d.dy}`
  for (const d of moved.values()) if (!gives.has(lot(d))) gives.set(lot(d), give(d, hand))
  const given = new Map([...moved].map(([id, d]) => (g => [id, { dx: d.dx + g.dx, dy: d.dy + g.dy }])(gives.get(lot(d)))))
  const keep = tableNow()
  const all = Object.values(state.nodes).filter(n => !n.unsure)
  const clash = (n, by) => all.some(q => q.id !== n.id && inWay(movedBy(n, by), movedBy(q, by), keep(n, q)))
  for (const [id, d] of moved) if (clash(state.nodes[id], given) && !clash(state.nodes[id], moved)) given.set(id, d)
  return given
}
// Things slide to where they now are, in step with the newcomer's arrival;
// their lines follow them. Moved by hand (`hand`: 1 pushed aside, -1 closing
// back up), no two go exactly as far (see give): pushed aside, a little
// further than they must; closing up, a little short. Never the other way, so
// none goes into what it was making room for or closing up on.
const sliding = new Map() // id -> where it is shown while it slides
function slide(moved, hand = 0) {
  if (hand) moved = byHandAll(moved, hand)
  for (const [id, { dx, dy }] of moved) {
    const n = state.nodes[id]
    n.x = Math.round(n.x + dx)
    n.y = Math.round(n.y + dy)
    place(n)
    if (reduceMotion) continue
    const run = views.get(id).el.animate([{ translate: `${-dx}px ${-dy}px` }, { translate: '0 0' }], { duration: 460, easing: 'cubic-bezier(.2,.9,.25,1)' })
    sliding.set(id, { run, dx, dy })
  }
  if (!sliding.size) return drawEdges()
  followSlides()
}
// lines follow what slides, a frame at a time, until it has all arrived
let following = false
function followSlides() {
  if (following) return
  following = true
  const follow = () => {
    for (const [id, s] of sliding) if (s.run.playState === 'finished' || s.run.playState === 'idle' || !state.nodes[id]) sliding.delete(id)
    renderEdges()
    if (sliding.size) requestAnimationFrame(follow)
    else following = false
  }
  requestAnimationFrame(follow)
}
// where a node is shown: during a slide, partway there
function shownAt(n) {
  const s = sliding.get(n.id)
  if (!s) return n
  const t = s.run.effect.getComputedTiming().progress ?? 1
  return { ...n, x: n.x - s.dx * (1 - t), y: n.y - s.dy * (1 - t) }
}

// The open spot nearest to (x, y), searched outward in rings.
function spotFree(x, y, size, room = ROOM) {
  const step = Math.max(48, room / 2)
  for (let r = 0; r <= 60; r++) {
    const ring = []
    if (!r) ring.push([0, 0])
    else for (let i = -r; i <= r; i++) ring.push([i, -r], [i, r], [-r, i], [r, i])
    ring.sort((a, b) => a[0] ** 2 + 1.4 * a[1] ** 2 - (b[0] ** 2 + 1.4 * b[1] ** 2))
    for (const [i, j] of ring) {
      const c = { x: Math.round(x + i * step), y: Math.round(y + j * step), ...size }
      if (!overlaps(c, room)) return c
    }
  }
  return { x: Math.round(x), y: Math.round(y), ...size }
}
// Whether the line between two boxes' centres passes through any other node.
function blocked(a, b) {
  const p = centreOf(a)
  const q = centreOf(b)
  const m = 24
  return Object.values(state.nodes).some(n => n.id !== a.id && segmentHitsBox(p.x, p.y, q.x, q.y, n.x - m, n.y - m, n.x + n.w + m, n.y + n.h + m))
}
// Liang–Barsky clipping of a segment against a box.
function segmentHitsBox(x1, y1, x2, y2, l, t, r, b) {
  let t0 = 0
  let t1 = 1
  const dx = x2 - x1
  const dy = y2 - y1
  for (const [p, q] of [[-dx, x1 - l], [dx, r - x1], [-dy, y1 - t], [dy, b - y1]]) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const u = q / p
      if (p < 0) t0 = Math.max(t0, u)
      else t1 = Math.min(t1, u)
      if (t0 > t1) return false
    }
  }
  return true
}

// --------------------------------------------------------------- nodes: data

function addNode(data) {
  const node = { id: uid(), z: ++topZ, created: Date.now(), ...data }
  state.nodes[node.id] = node
  mount(node)
  return node
}
function addEdge(data) {
  const edge = { id: uid(), ...data }
  state.edges.push(edge)
  bornAt.set(edge.id, performance.now())
  drawEdges()
  return edge
}
function removeNode(id) {
  const gone = state.nodes[id]
  if (!gone) return
  const at = slipAt(gone)
  const near = state.edges.filter(e => e.from === id || e.to === id).map(e => (e.from === id ? e.to : e.from)) // (the walks it was in)
  const ghost = at ? addNode({ type: 'ghost', url: gone.url, canonical: gone.canonical, title: gone.title, favicon: gone.favicon, bg: gone.bg, z: gone.z, ...at, ...GHOST, was: { w: gone.w, h: gone.h } }) : null
  drop(id, ghost?.id)
  if (ghost) appear(ghost.id)
  for (let g; (g = Object.values(state.nodes).find(n => n.type === 'ghost' && !holds(n.id))); ) drop(g.id) // (one left joining one thing or none goes)
  gather(new Set(near.filter(n => state.nodes[n]).flatMap(n => [...walkOf(n)])))
  drawEdges()
  knowDoors()
  commit({ kind: 'close', node: id, url: gone.url, title: gone.title })
}
// A thing off the canvas. Its lines go with it, or to `into`, which takes its
// place (and its mark in the page they come from).
function drop(id, into) {
  unmark(id)
  for (const note of notesOn(id)) unstick(note)
  state.edges = into ? state.edges.map(e => (e.from === id ? { ...e, from: into } : e.to === id ? { ...e, to: into } : e)) : state.edges.filter(e => e.from !== id && e.to !== id)
  delete state.nodes[id]
  unmount(id)
  if (selected === id) selected = null
  if (focused === id) setFocused(null)
  if (into) for (const e of state.edges) if (e.to === into) markTaken(e.from, new Set([into]))
}
// which side of `from` a thing lies on, along the axis it is further along
function sideOf(from, n) {
  const dx = centreOf(n).x - centreOf(from).x
  const dy = centreOf(n).y - centreOf(from).y
  return Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 }
}
// A ghost takes up only its own room: it lies where the page's thread came
// in (its pin level with the pins of the pages either side); the walk then
// gathers in round it (gather).
// (left by hand: a few pixels off either way, a scrap of its own each time
// for a page, the same however often it is asked where)
function ghostAt(n, side) {
  const level = n.y - NAME / 2 - GHOST.h / 2 // (its pin where the page's was)
  const off = k => Math.round((tabAt(n.id + k) - 0.5) * HAND / 2) // up to an eighth of a square either way
  const at = side.x > 0 ? { x: n.x, y: level } : side.x < 0 ? { x: n.x + n.w - GHOST.w, y: level } : { x: n.x + n.w / 2 - GHOST.w / 2, y: side.y > 0 ? level : n.y + n.h - GHOST.h }
  return { x: Math.round(at.x + off('x')), y: Math.round(at.y + off('y')) }
}
// what a thing leads on to, and not back to where it came from
function onward(id, from) {
  const back = walkOf(from, id)
  return [...walkOf(id)].filter(o => o !== id && !back.has(o) && state.nodes[o].on !== id) // (a note stuck on it is left where it was)
}
// A walk gathers back in whenever it changes (a page opened, closed or
// opened again): where there is room now, a page moved out of its place
// comes back into it (planner: gatherIn), pages nearest the start of the walk
// first, all in one slide, each closing up a little short of where it goes.
// So what a closed page had pushed aside comes back, and nothing keeps room
// for a slip: a slip stays where its page's thread came in, and the walk
// closes up round it. (`walk`: ids)
function gather(walk) {
  let moved = new Map()
  const pages = [...walk].map(id => state.nodes[id]).filter(n => n?.type === 'page').sort((a, b) => depthOf(a.id) - depthOf(b.id))
  for (const p of pages) {
    const o = state.nodes[openerOf(p.id)]
    if (o) moved = planner(o).gatherIn(p, moved)
  }
  slide(moved, -1)
}
// A page closed while it joins two or more things (the page it came from,
// pages it led on to, pieces cut from it, a page that linked to it later)
// leaves its name where it lay, a slip, so they stay joined and the walk
// still shows how you came to what came after: a page you started from as
// much as one in the middle. A slip is only ever between things: left joining
// one, or none, it goes. A click opens the page again where it was.
const holds = id => new Set(state.edges.flatMap(e => (e.from === id ? [e.to] : e.to === id ? [e.from] : [])).filter(o => state.nodes[o])).size >= 2
// Where a closed page's slip lies, if it leaves one: where the line it came by
// came in, else (a page you started from) where its pin was.
function slipAt(n) {
  if (n.type !== 'page' || !holds(n.id)) return null
  const from = state.nodes[state.edges.find(e => e.to === n.id && state.nodes[e.from])?.from]
  return ghostAt(n, from ? sideOf(from, n) : PINNED)
}
const PINNED = { x: 0, y: 1 } // (a page's pin is in the middle of its head: from there it hangs down)
// What is left of a page: its address, where the walk passed
// through it (its line runs on through: renderEdges).
const GHOST = { w: sq(6), h: sq(0.75), pin: sq(0.4) }
function mountGhost(node, view) {
  view.el.title = node.title || addressOf(node.url)
  view.el.append(el('span', 'slip', addressOf(node.url)))
}
function reopen(id) {
  const g = state.nodes[id]
  const w = g.was?.w || pageSize().w
  const h = g.was?.h || pageSize().h
  const from = state.nodes[state.edges.find(e => e.to === id && state.nodes[e.from])?.from]
  const side = from ? sideOf(from, g) : PINNED
  // the page opens out from where its ghost is pinned, away from where it was
  // come to from; what it led on to moves back out of its way. Where the way
  // back is in its way (the walk has moved round the slip since), it is set
  // down beside its page as a page opened from it is.
  const box = { id, type: 'page', w, h, x: Math.round(side.x > 0 ? g.x : side.x < 0 ? g.x + g.w - w : g.x + g.w / 2 - w / 2), y: Math.round(side.y < 0 ? g.y + g.h - h : g.y + g.h / 2 + NAME / 2) }
  // (opened out by hand: it lands a little off, away from where it came from, never back into it)
  box.x += side.x ? Math.round(side.x * rand() * NEAR) : byHand(NEAR)
  box.y += side.y ? Math.round(side.y * rand() * NEAR) : byHand(NEAR)
  const plan = planner(from || g, id) // (the page takes its slip's id until it is laid)
  const moved = plan.makeWay([box], new Set(), new Map())
  const put = moved ? { box, m: moved } : plan.setBeside(box, new Map(), 3) || { box, m: new Map() }
  const page = addNode({ type: 'page', url: g.url, canonical: g.canonical, title: g.title, favicon: g.favicon, bg: g.bg, x: put.box.x, y: put.box.y, w, h })
  drop(id, page.id)
  slide(put.m, 1)
  gather(walkOf(page.id))
  drawEdges()
  appear(page.id)
  commit({ kind: 'open', node: page.id, url: page.url })
  travel(page.id)
  return page.id
}
// Starting over: the canvas empties in one step, and Undo brings it all back
// (the canvas's history keeps it either way).
function reset() {
  cutWith(false) // (starting over puts the tools down)
  placeNote(false)
  if (!Object.keys(state.nodes).length) return
  for (const id of Object.keys(state.nodes)) unmount(id)
  state.nodes = {}
  state.edges = []
  selected = null
  setFocused(null)
  drawEdges()
  input.value = '' // starting over starts with an empty box
  commit({ kind: 'reset' })
  toast('started over', { label: 'undo', run: undo })
}
// Closing something by hand: gone, with a moment to take it back.
function close(id) {
  const n = state.nodes[id]
  const v = views.get(id)
  if (!n || !v || v.closing) return
  const from = state.nodes[state.edges.find(e => e.to === id)?.from]
  // Closing what you are looking at doesn't leave you facing an empty table:
  // the page you are reading, or anything with nothing else left in view (a
  // piece you were looking at, say). You go back along the trail to where it
  // came from, as it shrinks back into it (else to the page you read before).
  const reading = focused === id || coverage(n) > 0.5
  const alone = !Object.values(state.nodes).some(o => o.id !== id && inView(o) >= 0.5) // (nothing else even half in view)
  const back = (reading || alone) && (from?.id || Object.values(state.nodes).filter(p => p.type === 'page' && p.id !== id && p.seen).sort((a, b) => b.seen - a.seen)[0]?.id)
  const gone = () => removeNode(id)
  v.closing = true // (from here it is going: closing it again does nothing)
  if (back) {
    select(back)
    focusNode(back, { toggle: false })
  }
  if (reduceMotion) return gone()
  // back into where it came from (the page it was opened or cut from), the
  // way it grew out of it; things with no origin just shrink where they are,
  // as does a page that leaves a ghost (into its ghost)
  const slip = slipAt(n)
  const to = slip ? { x: slip.x + GHOST.w / 2, y: slip.y + GHOST.h / 2 } : from ? exitPoint(from, centreOf(from), centreOf(n), 0) : centreOf(n)
  v.el.style.pointerEvents = 'none'
  v.el.animate(
    [
      { transformOrigin: '0 0', transform: 'none', opacity: 1 },
      { transformOrigin: '0 0', opacity: 1, offset: 0.6 },
      { transformOrigin: '0 0', transform: `translate(${to.x - n.x}px, ${to.y - n.y}px) scale(0.06)`, opacity: 0 },
    ],
    { duration: 260, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' },
  ).finished.then(gone, gone)
}
// how much of a thing is on the screen, 0 to 1
function inView(n) {
  const a = toScreen(n.x, n.y)
  const w = Math.max(0, Math.min(innerWidth, a.x + n.w * cam.z) - Math.max(0, a.x))
  const h = Math.max(0, Math.min(innerHeight, a.y + n.h * cam.z) - Math.max(0, a.y))
  return (w * h) / (n.w * n.h * cam.z * cam.z || 1)
}
// how much of the screen a thing covers, 0 to 1
function coverage(n) {
  const a = toScreen(n.x, n.y)
  const w = Math.max(0, Math.min(innerWidth, a.x + n.w * cam.z) - Math.max(0, a.x))
  const h = Math.max(0, Math.min(innerHeight, a.y + n.h * cam.z) - Math.max(0, a.y))
  return (w * h) / (innerWidth * innerHeight)
}
function post(id, msg) {
  views.get(id)?.frame?.contentWindow?.postMessage({ cb: 1, ...msg }, '*')
}
function select(id) {
  if (selected === id) return
  if (selected) views.get(selected)?.el.classList.remove('selected')
  selected = id
  if (id) views.get(id)?.el.classList.add('selected')
  // the keys go with what's selected: a page left behind doesn't keep them
  if (!(id && views.get(id)?.el.contains(document.activeElement))) keysToCanvas()
}
// Where the keys are. A page you arrive at gets them, as a tab you go to does
// (so space and the arrows scroll it); one you leave gives them back to the
// canvas. Never while you're typing in the canvas's own find box or a note.
function keysTo(id) {
  const frame = state.nodes[id]?.type === 'page' && views.get(id)?.listening && views.get(id).frame
  if (!frame) return keysToCanvas()
  const active = document.activeElement
  if (active === input ? !bar.hidden : isEditing(active)) return
  // The canvas can't see whether a page has the keys: the frame can be the
  // active element after the keys have left it (Chrome: a press on the canvas
  // that it keeps for itself, or a loading page arriving). Focusing it again
  // then does nothing, so it lets go of it first.
  if (active === frame) frame.blur()
  frame.focus({ preventScroll: true })
}
function keysToCanvas() {
  const active = document.activeElement
  if (active?.tagName !== 'IFRAME') return // the canvas has them
  active.blur()
  window.focus() // (WebKit: a frame that a click put the keys in keeps them when blurred)
}

function front(id) {
  const n = state.nodes[id]
  if (!n) return
  if (n.z !== topZ) {
    n.z = ++topZ
    views.get(id).el.style.zIndex = n.z
  }
  // what is stuck to a thing stays on top of it
  for (const note of notesOn(id)) {
    note.z = ++topZ
    views.get(note.id).el.style.zIndex = note.z
  }
  save()
}

// ---------------------------------------------------------------- nodes: DOM

function mount(node) {
  const root = el('div', `node ${node.type}`)
  const view = { el: root, history: [], docReady: false, restored: restoring }
  views.set(node.id, view)
  if (node.type === 'page') mountPage(node, view)
  else if (node.type === 'clip') mountClip(node, view)
  else if (node.type === 'embed') mountEmbed(node, view)
  else if (node.type === 'note') mountNote(node, view)
  else if (node.type === 'image') mountImage(node, view)
  else if (node.type === 'ghost') mountGhost(node, view)
  root.dataset.id = node.id
  const sides = node.type === 'ghost' ? [] : node.type === 'note' || node.type === 'clip' ? ['e', 'w'] : node.type === 'image' ? ['ne', 'nw', 'se', 'sw'] : ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
  for (const dir of sides) {
    const handle = el('div', `rz rz-${dir}`)
    handle.addEventListener('pointerdown', e => startResize(e, node.id, dir))
    root.append(handle)
  }
  root.addEventListener('pointerdown', e => nodePointerDown(e, node.id))
  root.addEventListener('dblclick', e => nodeDoubleClick(e, node.id))
  root.addEventListener('pointerenter', () => hover(node.id))
  root.addEventListener('pointerleave', () => hovered === node.id && hover(null))
  world.append(root)
  place(node)
  updateName(node.id)
  return view
}
function unmount(id) {
  const v = views.get(id)
  views.delete(id) // (first: taking a note out while it is being written blurs it, and an empty note goes on blur)
  v?.el.remove()
  // (its kept copy stays while undo can bring it back: copies of pages gone
  // from the canvas are let go at the next start, when undo starts afresh)
}
function place(node) {
  const v = views.get(node.id)
  const auto = node.type === 'note'
  if (auto) v.el.classList.toggle('stuck', !!node.on) // (on something, its bottom curls off it: style.css)
  Object.assign(v.el.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: auto ? '' : `${node.h}px`, zIndex: node.z })
  // a note is as tall as its words; when the canvas is restored (at start, on
  // undo) notes are measured together once all is in place: one layout of
  // the canvas, not one for each note
  if (auto && !restoring) node.h = v.el.offsetHeight || node.h
  if (auto && node.tilt != null) v.el.style.setProperty('--tilt', `${node.tilt}deg`) // (as it was turned, after undo too)
}
function frame(sandbox, src) {
  const f = el('iframe')
  f.setAttribute('sandbox', sandbox)
  f.setAttribute('allow', ALLOW)
  if (src) f.src = src
  return f
}
function grabHandle() {
  const g = el('div', 'grab')
  g.title = 'Drag to move'
  return g
}

// A page: the site itself, its head above it with its title and
// its address, each part of which is a place (addressParts). The head is
// where you hold it.
const COLOUR = /^rgba?\([\d., ]+\)$/ // (a page's own background, as it says it)
// A page's head is in the page's own colour (as last seen: a page coming back
// has it before it loads), its words dark or light on it as they read best.
function paintTab(n, v) {
  const rgb = COLOUR.test(n.bg) && n.bg.match(/[\d.]+/g).map(Number)
  const solid = rgb && (rgb[3] ?? 1) > 0.5
  v.el.style.setProperty('--tab', solid ? n.bg : '')
  const light = solid && 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 140
  v.el.style.setProperty('--tab-ink', solid ? (light ? '#2b241c' : '#f6f1e8') : '')
}
const tabAt = id => 0.25 + 0.5 * ([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 1000) / 1000 // (a number of a thing's own, 0.25 to 0.75: how a hand left it)
function mountPage(node, view) {
  const name = el('div', 'bar')
  const address = el('div', 'address') // its levels above the page are places to go up to (style.css)
  const title = el('div', 'title')
  name.append(title, address)
  const body = el('div', 'body')
  const kept = restoring && keptCopies.get(node.id)
  // restored out of reach: it loads when it comes within reach (tend), by the
  // app's own rule (a browser's lazy loading differs: Safari waits until on screen)
  const f = kept || (restoring && !inReach(node)) ? null : liveFrame(node)
  // until the page first shows itself: which place this is, not a white void
  const arriving = el('div', 'arriving')
  const mark = el('img')
  mark.onerror = () => mark.remove()
  mark.src = node.favicon || iconOf(node.url)
  const label = el('span', null, addressOf(node.url))
  label.prepend(mark) // (beside the name, not taking room: the name stays where it is whether the icon comes or not)
  arriving.append(label)
  body.append(...(f ? [f] : []), arriving)
  view.el.append(name, body)
  paintTab(node, view)
  Object.assign(view, { frame: f, body, title, address, when })
  view.el.classList.add('loading')
  if (kept) showCopy(node.id, kept)
  touch(node.id)
  body.addEventListener('pointerdown', () => view.frame || wake(node.id))
}
// A page opened from a page is asked for as from that page, as a link
// followed in a tab is: a webring's "next" knows whose site you were on. The
// add-on is given a rule for it first: what the canvas asks of that site in a
// frame (the page, and where the site sends it on to) carries it, until the
// page has loaded.
const cameFrom = new Map() // page address -> the telling, and then what takes it back
function tellFrom(url, from) {
  const referrer = referrerOf(from, url)
  if (!referrer) return null
  const name = `from ${uid()}`
  const rule = { action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value: referrer }] }, condition: { resourceTypes: ['sub_frame'], requestDomains: [new URL(url).hostname], initiatorDomains: [location.hostname] } }
  let told = true
  const untell = () => told && ((told = false), bridge('rules', { remove: [name] }).catch(() => {}))
  return bridge('rules', { set: { [name]: rule } }, 2000).then(() => untell, () => {})
}
// What a browser tells a site about the page a link on it was followed from
// (its default policy): within a site the whole address, else only the site;
// nothing from https to http.
function referrerOf(from, to) {
  const f = URL.parse(from)
  const t = URL.parse(to)
  if (!f || !t || (f.protocol === 'https:' && t.protocol === 'http:')) return null
  f.hash = ''
  return f.origin === t.origin ? f.href : `${f.origin}/`
}
const PAGE_NAME = 'canvas-browser-page' // the add-on runs inject.js in frames named so, and in frames inside them
function liveFrame(node) {
  const f = frame(PAGE_SANDBOX)
  f.name = PAGE_NAME
  const told = cameFrom.get(node.url)
  cameFrom.delete(node.url)
  const go = untell => {
    f.src = frameAddress(node.url)
    if (!untell) return
    f.addEventListener('load', untell, { once: true })
    setTimeout(untell, 10_000) // (a page that never finishes loading)
  }
  told ? told.then(go) : go()
  // whether the page in it hands the keys over (inject.js): a page that
  // couldn't load (the browser's own error page) has nothing in it that does
  f.addEventListener('load', () => {
    const v = views.get(node.id)
    if (v) [v.listening, v.heard] = [!!v.heard, false]
    setLoading(node.id, false)
  })
  return f
}

// ------------------------------------------------------------------- sleep
// A live page costs about 120 MB. One you can't see and aren't using sleeps:
// its own script hands over a copy of itself as it is (markup and live
// styles, no scripts, scrolled to where it was), the copy stands in where
// nothing can run, and the live page unloads. Coming near wakes it: the live
// page loads behind the copy and replaces it once it is ready and scrolled
// to the same place. If waking is unnoticeable there is nothing to gain by
// keeping a page you can't see awake, so there is no count of pages to keep.
// Never asleep: the page being read or selected, anything playing.
//   Out of reach = more than a screen away: one pan or flick moves you about
//   a screen, and a page takes a second or two to wake, so nearer than that
//   it might not be ready when you get there.
//   AWAY = how long a page must be out of reach before it sleeps, so that
//   glancing away and straight back doesn't sleep and wake it for nothing.
//   ?sleeptest makes it 0, to try to catch sleeping pages; ⌥S then shows
//   which pages are asleep.
const AWAY = 30_000
const away = new Map() // page id -> since when it has been out of reach
const playing = new Set()
const touch = id => away.delete(id)
function sleep(id) {
  const v = views.get(id)
  if (!v?.frame || v.still || !v.docReady || v.sleeping) return
  v.sleeping = true
  post(id, { type: 'snapshot' })
  v.unanswered = setTimeout(() => (v.sleeping = false), 6000) // a page that doesn't answer stays awake
}
function stillFrom(id, d) {
  const v = views.get(id)
  if (!v?.frame || v.still || !v.sleeping) return
  // It answered. Its copy loads its pictures and fonts from the site, which
  // can take longer than the page took to answer: that is waited for.
  clearTimeout(v.unanswered)
  if (d.busy) {
    v.sleeping = false
    away.set(id, Date.now()) // still changing: alive, so it stays awake a while longer
    return
  }
  const { still, exact } = copyFrame(d)
  still.addEventListener('load', () => {
    requestAnimationFrame(() => {
      // gone, or come back to while its copy was made: it stays as it is
      if (!state.nodes[id] || !maySleep(state.nodes[id])) {
        still.remove()
        if (v.still === still) v.still = null
        v.sleeping = false
        return
      }
      v.frame.remove()
      v.frame = null
      v.docReady = false
      v.sleeping = false
      v.el.classList.add('asleep')
      v.pageText = { url: state.nodes[id].url, text: d.text } // what it said as it fell asleep
      keepCopy(id, d, exact)
    })
  }, { once: true })
  v.still = still
  v.body.append(still)
}
// A page's copy as it was: the exact one (XHTML) if the page could give one
// (it checks that it reads back), else the HTML one; scripts can't run in it;
// scrolled to where the page was.
function copyFrame(d) {
  const still = frame('allow-same-origin')
  still.className = 'still'
  const exact = !!d.xml
  if (exact) {
    still.src = URL.createObjectURL(new Blob([d.xml], { type: 'application/xhtml+xml' }))
    still.addEventListener('load', () => URL.revokeObjectURL(still.src), { once: true })
  } else {
    // as a document of its own, not srcdoc: a srcdoc document is never in
    // quirks mode, and an old page without a doctype is laid out by quirks
    still.src = URL.createObjectURL(new Blob([d.html], { type: 'text/html' }))
    still.addEventListener('load', () => URL.revokeObjectURL(still.src), { once: true })
  }
  still.addEventListener('load', () => still.contentWindow.scrollTo(d.sx, d.sy), { once: true })
  return { still, exact }
}
// Copies outlive a reload: a page restored later shows as it was at once,
// instead of loading from nothing when you reach it, and / finds it by its
// words. One per page; only used while the page is still at the same address.
const keptCopies = new Map() // page id -> its copy, read at start
const copyKey = id => `${STORE} ${id}` // each canvas keeps its own
function keepCopy(id, d, exact) {
  const n = state.nodes[id]
  if (!n || writer !== STORE) return // (another tab keeps this canvas: see own)
  idb('stills', 'readwrite', s => s.put({ url: n.url, ...(exact ? { xml: d.xml } : { html: d.html }), sx: d.sx, sy: d.sy, text: d.text }, copyKey(id))).catch(() => {})
}
// the copies of pages no longer on this canvas
function forgetCopies() {
  idb('stills', 'readwrite', s => {
    const keys = s.getAllKeys()
    keys.onsuccess = () => keys.result.forEach(k => k.startsWith(`${STORE} `) && !state.nodes[k.slice(STORE.length + 1)] && s.delete(k))
    return keys
  }).catch(() => {})
}
// A page not loaded (restored, or brought back by undo, out of reach) shown
// as its kept copy until it wakes.
function showCopy(id, kept) {
  const v = views.get(id)
  if (!v?.body || v.frame || v.still) return
  v.still = copyFrame(kept).still
  v.pageText = { url: kept.url, text: kept.text || '' }
  v.body.append(v.still)
  v.el.classList.remove('loading')
  v.el.classList.add('asleep', 'arrived')
}
function wake(id) {
  const v = views.get(id)
  const n = state.nodes[id]
  if (!v || v.frame || n?.type !== 'page') return
  if (!v.still) {
    // restored and never loaded (it was out of reach): it loads now
    v.frame = liveFrame(n)
    v.body.prepend(v.frame)
    return touch(id)
  }
  v.restored = true // scrolls to where it was when it says it's ready
  v.frame = liveFrame(n)
  v.body.prepend(v.frame) // behind the copy
  touch(id)
}
// The copy goes once the live page is ready and has scrolled to where it
// was. Woken to go to words found further on, the live page shows another
// place than its copy: the copy goes at once, a jump, rather than blur two
// places of the page together.
function awake(id, elsewhere) {
  const v = views.get(id)
  const still = v?.still
  if (!still) return
  v.still = null
  v.el.classList.remove('asleep')
  setTimeout(() => (elsewhere ? still.remove() : still.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).finished.then(() => still.remove())), 250)
}
// Within reach: no more than a screen away from what's in view.
function inReach(n) {
  const margin = Math.max(innerWidth, innerHeight) / cam.z // a screen away, in canvas units
  const view = { x: -cam.x / cam.z - margin, y: -cam.y / cam.z - margin, w: innerWidth / cam.z + 2 * margin, h: innerHeight / cam.z + 2 * margin }
  return n.x < view.x + view.w && n.x + n.w > view.x && n.y < view.y + view.h && n.y + n.h > view.y
}
const maySleep = n => !inReach(n) && n.id !== focused && n.id !== selected && !playing.has(n.id)
function tend() {
  const now = Date.now()
  const pages = Object.values(state.nodes).filter(n => n.type === 'page' && views.get(n.id))
  // zoomed out, pages are pictures: a sleeping one's copy will do until you come back in
  for (const n of pages) if (inReach(n) && !views.get(n.id).frame && (cam.z >= OVERVIEW_Z || !views.get(n.id).still)) wake(n.id)
  for (const n of pages) {
    if (!maySleep(n)) away.delete(n.id)
    else if (!away.has(n.id)) away.set(n.id, now)
    else if (views.get(n.id).frame && now - away.get(n.id) >= AWAY) sleep(n.id)
  }
}
setInterval(tend, 10_000)

// A clipped element: a copy of it with its computed styles and the page's
// fonts. It is still a piece of web page: text selects, links open beside it.
const CLIP_SCRIPT = `(() => {
  const send = (type, d = {}) => parent.postMessage({ cb: 1, type, ...d }, '*')
  addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href]')
    if (!a || !/^https?:/.test(a.href)) return
    e.preventDefault()
    const r = a.getBoundingClientRect()
    send('open', { url: a.href, text: (a.textContent || '').trim().slice(0, 120), rect: { x: r.left, y: r.top, w: r.width, h: r.height }, quiet: e.metaKey || e.ctrlKey })
  }, true)
  addEventListener('pointerdown', () => send('touch'), true)
  addEventListener('wheel', e => {
    if (!e.ctrlKey) return
    e.preventDefault()
    send('zoom', { dy: e.deltaY, x: e.clientX, y: e.clientY })
  }, { passive: false })
  // a box of its own that was scrolled in the page is scrolled as it was (again once its pictures have their sizes)
  const scrolled = () => document.querySelectorAll('[data-cb-scroll]').forEach(e => e.scrollTo(...e.getAttribute('data-cb-scroll').split(' ').map(Number)))
  scrolled()
  addEventListener('load', scrolled)
  // the clip's height follows its content (including the element's margins)
  const root = document.body.firstElementChild
  if (!root) return
  const size = () => send('size', { h: Math.ceil(root.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(root).marginBottom) || 0)) })
  new ResizeObserver(size).observe(root)
  addEventListener('load', size)
})()`
const escAttr = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
// Clips are kept as XHTML (an element serialised as XML, which names its
// namespace), parsed back exactly; older clips were kept as HTML.
const XHTML = /^<[^>]*\sxmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/
function clipDocument(n) {
  const fonts = (n.fonts || '').replace(/<\//g, '<\\/')
  const bg = String(n.bg || 'transparent').replace(/[<>;{}]/g, '')
  const html = n.html
  const content = XHTML.test(html)
    ? `<script>{const x=${JSON.stringify(html).replace(/</g, '\\u003c')};const d=new DOMParser().parseFromString(x,'application/xhtml+xml');if(d.querySelector('parsererror'))document.body.innerHTML=x;else document.body.prepend(document.importNode(d.documentElement,true))}<\/script>`
    : html
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${escAttr(n.url)}" target="_blank"><style>${fonts}</style><style>html,body{margin:0;padding:0}body{background:${bg};overflow:hidden}</style></head><body>${content}<script>${CLIP_SCRIPT}<\/script></body></html>`
}
function mountClip(node, view) {
  // A world of its own (no allow-same-origin): whatever a clip holds can't
  // reach the canvas, only send it messages.
  // Its fonts still load: the add-on lets any origin read font files (see RULES).
  const f = frame('allow-scripts allow-popups allow-popups-to-escape-sandbox allow-presentation')
  if (node.html) f.srcdoc = clipDocument(node)
  view.el.append(f, sourceChip(node), grabHandle())
  view.frame = f
}
// An embedded player or widget (YouTube, Bandcamp, ...) clipped from a page.
function mountEmbed(node, view) {
  // only a real web address: a javascript: one would run as the canvas
  const f = frame('allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation allow-forms', webOnly(node.src))
  view.el.append(f, sourceChip(node), grabHandle())
  view.frame = f
}
function mountNote(node, view) {
  if (node.url) view.el.classList.add('quote')
  view.el.style.setProperty('--tilt', `${node.tilt ?? (tabAt(node.id) - 0.5) * 6}deg`) // (stuck down by hand: never quite straight; see draggedTilt)
  const text = el('div', 'text', node.text || '')
  text.contentEditable = 'plaintext-only'
  text.spellcheck = false
  text.addEventListener('input', () => {
    view.shown = null // its words are now as typed (see showWriting)
    node.text = text.innerText
    node.h = view.el.offsetHeight
    drawEdges()
    save()
  })
  text.addEventListener('blur', () => {
    if (!state.nodes[node.id]) return
    if (!(node.text || '').trim()) return removeNode(node.id)
    commit({ kind: 'write', node: node.id, text: node.text.slice(0, 200) })
    showWriting(node.id)
    if (kindOf(node) === 'collect') teach('collect', 'copies gather here')
  })
  view.el.append(text)
  if (node.url) view.el.append(sourceChip(node))
  view.text = text
  showWriting(node.id)
}

// A note says what it is with its first line: "collect" gathers what you copy
// from pages. Addresses written in a note are doors: a click goes to the place,
// where it already is on the canvas, else beside the note. Shown when the note
// isn't being written in; writing it is plain text.
const KINDS = ['collect']
const kindOf = n => (k => (KINDS.includes(k) ? k : null))((n.text || '').split('\n')[0].trim().toLowerCase())
const WRITTEN = /\bhttps?:\/\/[^\s<>"]+|\b(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+(?:[/?#][^\s<>"]*)?/gi
function showWriting(id) {
  const n = state.nodes[id]
  const v = views.get(id)
  if (n?.type !== 'note' || !v?.text || document.activeElement === v.text) return
  v.el.classList.toggle('kind', !!kindOf(n))
  const s = n.text || ''
  // words already shown this way stay as they are (an undo shows every note again)
  const shown = `${!!tlds} ${s}`
  if (v.shown === shown) return
  const parts = []
  let at = 0
  for (const m of s.matchAll(WRITTEN)) {
    const written = m[0].replace(/[.,;:!?)\]'"”’]+$/, '')
    const url = /^https?:/i.test(written) ? written : `https://${written}`
    if (s[m.index - 1] === '@' || !realHost(hostWritten(written.replace(/^https?:\/\//i, '')))) continue // an email, or not a real domain
    const door = el('span', 'door', written)
    door.dataset.url = url
    parts.push(s.slice(at, m.index), door)
    at = m.index + written.length
  }
  parts.push(s.slice(at))
  v.text.replaceChildren(...parts.filter(p => p !== ''))
  v.shown = shown
  knowDoors(v.text)
}
// what the canvas knows of an address: whether it is here, and its title
function knowDoors(root = world) {
  const doors = root.querySelectorAll('.door')
  if (!doors.length) return
  // the pages by their document's address, as sameDoc compares them (the first page wins, as with find)
  const docOf = url => url.split('#')[0].replace(/\/$/, '')
  const pages = new Map()
  for (const n of Object.values(state.nodes)) if (n.type === 'page' && n.url && !pages.has(docOf(n.url))) pages.set(docOf(n.url), n)
  for (const door of doors) {
    const page = door.dataset.url && pages.get(docOf(door.dataset.url))
    door.classList.toggle('here', !!page)
    const title = page ? `${page.title || addressOf(page.url)} · on the canvas` : `Open ${addressOf(door.dataset.url)} beside`
    if (door.title !== title) door.title = title
  }
}
function throughDoor(noteId, url, stay) {
  const page = pageAt(url, state.nodes[noteId])
  if (page) goToPage(page.id, stay)
  else openBeside(noteId, { url, quiet: stay })
}
// What you copy from a page joins the collect note touched last, with the
// address it came from (an address, so it is a door back).
function collect(fromId, text) {
  const note = Object.values(state.nodes).filter(n => n.type === 'note' && kindOf(n) === 'collect').sort((a, b) => (b.z || 0) - (a.z || 0))[0]
  const from = state.nodes[fromId]
  text = (text || '').trim()
  if (!note || !text || !from?.url) return
  const entry = `${text}\n— ${addressOf(from.url).replace(/\s/g, encodeURIComponent)}` // (a space would end it as a door)
  if (note.text.trimEnd().endsWith(entry)) return
  note.text = `${note.text.trimEnd()}\n\n${entry}`
  const v = views.get(note.id)
  if (v) {
    if (document.activeElement === v.text) v.text.textContent = note.text
    showWriting(note.id)
    place(note)
    drawEdges()
    pulse(note.id)
  }
  if (!onScreen(note)) toast('kept in your collect note', { label: 'show', run: () => travel(note.id) })
  commit({ kind: 'collect', node: note.id, from: fromId, text: text.slice(0, 200) })
}
const onScreen = n => (a => a.x < innerWidth && a.y < innerHeight && a.x + n.w * cam.z > 0 && a.y + n.h * cam.z > 0)(toScreen(n.x, n.y))
function mountImage(node, view) {
  // what a transparent image sat on in its page, so it looks as it did there
  if (node.bg && node.bg !== 'transparent') view.el.style.background = node.bg
  const img = el('img')
  img.draggable = false
  // shown as its page showed it (else it fills the frame, cropped to fit)
  const look = node.look || {}
  Object.assign(img.style, { objectFit: look.fit || '', objectPosition: look.at || '', imageRendering: look.rendering || '', filter: look.filter || '' })
  if (node.src) img.src = node.src
  view.el.classList.add('loading')
  img.onload = () => {
    if (views.get(node.id) !== view) return // gone from the canvas meanwhile
    view.el.classList.remove('loading')
    if (node.sized) return
    fitContent(node)
    place(node)
    drawEdges()
    save()
  }
  view.el.append(img)
  view.img = img
  if (node.url) view.el.append(sourceChip(node))
}
// A size that comes from what a thing shows, until you give it one (resize):
// an image's from its picture (no wider than 420), a player's height from its
// shape at its width. (A note's and a clip's height follow their content: see
// place, and 'size'.)
function fitContent(n) {
  if (n.sized) return
  const img = n.type === 'image' && views.get(n.id)?.img
  if (img?.naturalWidth) {
    n.w = Math.min(img.naturalWidth, 420)
    n.h = Math.round((n.w * img.naturalHeight) / img.naturalWidth) || n.h
  } else if (n.ratio) n.h = Math.round(n.w * n.ratio)
}

// Clips, images and quotes say where they came from, above them: click it
// to go to the page.
function sourceChip(node) {
  const chip = el('button', 'chip')
  chip.append(el('span', null, 'from ' + hostOf(node.url))) // (the site; the whole address on hover)
  chip.title = node.url
  chip.addEventListener('pointerdown', e => e.stopPropagation())
  chip.addEventListener('click', e => {
    e.stopPropagation()
    goToSource(node.id)
  })
  return chip
}
function goToSource(id) {
  const edge = state.edges.find(e => e.to === id && state.nodes[e.from])
  if (edge) {
    select(edge.from)
    front(edge.from)
    reveal(edge.from)
    post(edge.from, { type: 'reveal', child: id })
    flash(edge.from, id)
    return
  }
  const n = state.nodes[id]
  if (!webOnly(n.url)) return
  const page = addNode({ type: 'page', url: n.url, title: n.title || '', ...spotFree(n.x - pageSize().w - PLACE.gap, n.y, pageSize(), PLACE.room) })
  addEdge({ from: page.id, to: id, kind: 'clip', fromUrl: n.url, selector: n.selector })
  appear(page.id)
  select(page.id)
  reveal(page.id)
  commit({ kind: 'open', node: page.id, url: n.url, why: 'source of a clip' })
}
// Briefly marks, in the source page, where something came from (the
// pointer leaving it as the view goes to the page doesn't end that: see hot).
const flashing = new Set() // the things whose source is marking them for a moment
function flash(sourceId, childId) {
  flashing.add(childId)
  post(sourceId, { type: 'flash', child: childId, on: true })
  setTimeout(() => {
    flashing.delete(childId)
    if (!hotNodes.has(childId)) post(sourceId, { type: 'flash', child: childId, on: false })
  }, 1400)
}

function updateName(id) {
  const n = state.nodes[id]
  const v = views.get(id)
  if (!n || !v) return
  if (n.type !== 'page') return
  // the address is the page's name (its title: what the page itself says, and
  // in /); rebuilt only when it changed: a page tells the canvas its name often
  if (v.named !== n.url) {
    v.named = n.url
    v.address.replaceChildren(...addressParts(n.url))
    v.address.title = (() => { try { return decodeURI(n.url) } catch { return n.url } })() // (the whole of it, where one line can't hold it)
  }
  // your copy: the head says so, and lets you look at the original and back
  const changed = !!n.edits && Object.keys(n.edits).length > 0
  if (changed && !v.copy) {
    v.copy = el('button', 'copy')
    v.copy.addEventListener('pointerdown', e => e.stopPropagation())
    v.copy.addEventListener('click', e => (e.stopPropagation(), lookAt(id, !state.nodes[id].original)))
    v.title.after(v.copy)
  }
  if (v.copy) {
    v.copy.hidden = !changed
    v.copy.textContent = n.original ? 'original · see yours' : 'yours · see original'
  }
  // its title printed at its head, as a browser prints a page (its address until it says one)
  const title = n.title || addressOf(n.url)
  if (v.title.textContent !== title) v.title.textContent = title
  // doors in notes say whether this place is here and what it is called
  if (v.door !== `${n.url} ${n.title}`) {
    v.door = `${n.url} ${n.title}`
    knowDoors()
  }
}
function reload(id) {
  const v = views.get(id)
  if (!v?.frame) return
  v.frame.src = frameAddress(state.nodes[id].url)
  setLoading(id, true)
}
// Up to a level of the page's address: the page there, if it is on the
// canvas already, else a new place beside, as a link opens (with ⌘, without
// going there).
function climb(id, url, stay) {
  const there = pageAt(url, state.nodes[id])
  if (there) goToPage(there.id, stay)
  else openBeside(id, { url, quiet: stay })
}
// A place is on the canvas once: going to an address that is here already goes
// to its page (the one nearest `near`, if it is here twice).
function pageAt(url, near) {
  const c = { x: near.x + near.w / 2, y: near.y + near.h / 2 }
  const away = n => Math.hypot(n.x + n.w / 2 - c.x, n.y + n.h / 2 - c.y)
  return Object.values(state.nodes)
    .filter(n => n.type === 'page' && n !== near && !n.unsure && atPlace(n, url))
    .sort((a, b) => away(a) - away(b))[0]
}
// whether a page is at a place: its address, or the place it says it is
const atPlace = (n, url) => samePlace(n.url, url) || (!!n.canonical && samePlace(n.canonical, url))
// (with ⌘ you stay, and it shows where it is)
function goToPage(id, stay) {
  front(id)
  pulse(id)
  if (!stay) travel(id)
  else if (!onScreen(state.nodes[id])) toast('already on your canvas', { label: 'show', run: () => travel(id) })
}
function setLoading(id, on) {
  const el = views.get(id)?.el
  el?.classList.toggle('loading', on)
  if (!on) el?.classList.add('arrived')
}

// -------------------------------------------------------------------- sound

// Sounds (sound.js) only for your own actions, timed to what is seen: a page
// taps down as it lands; a clip is cut, then settles; what is closed slides
// away. On, quietly, until turned off with the speaker button.
const SOUND_KEY = 'canvas-browser:sound'
let soundOn = localStorage.getItem(SOUND_KEY) !== 'off'
const LANDS = { 'open-beside': 0.26, open: 0.1, paste: 0.1, drop: 0.1 } // when each kind of arrival lands
function soundFor(what) {
  if (!soundOn || document.hidden) return
  if (what.kind in LANDS) SOUND.play('lay', { delay: LANDS[what.kind] })
  else if (what.kind === 'take') {
    SOUND.play('snip')
    SOUND.play('settle', { delay: 0.42 })
  } else if (what.kind === 'close') SOUND.play('away')
}
function setSound(on) {
  soundOn = on
  localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
  $('#sound').classList.toggle('off', !on)
  $('#sound').title = on ? 'sounds on' : 'sounds off'
  if (on) SOUND.play('lay')
}

// ------------------------------------------------------------------- motion

function appear(id) {
  if (!reduceMotion) views.get(id)?.el.animate([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.9,.3,1)' })
}
// A page opened beside is set down by hand: held a little above the table
// (its shadow further below it), it comes from the link it was opened from,
// a hand's short move however far it lies, and lands in the time the sheets
// moving over for it take; then it lies flat.
function layDown(id, p) {
  if (reduceMotion) return
  const n = state.nodes[id]
  const el = views.get(id).el
  const k = Math.min(1, LAID / (Math.hypot(p.x - n.x, p.y - n.y) || 1))
  el.classList.add('lifted')
  el.animate(
    [
      { transform: `translate(${Math.round((p.x - n.x) * k)}px, ${Math.round((p.y - n.y) * k)}px)`, opacity: 0 },
      { opacity: 1, offset: 0.3 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: 460, easing: 'cubic-bezier(.2,.9,.25,1)' },
  ).finished.then(() => gesture?.node === id || el.classList.remove('lifted'), () => {})
}
// A clip lifts out of its page and settles where it lands.
function liftFrom(id, p) {
  if (reduceMotion) return
  const n = state.nodes[id]
  const dx = p.x - n.x
  const dy = p.y - n.y
  views.get(id).el.animate(
    [
      { transform: `translate(${dx}px, ${dy}px)` },
      { transform: `translate(${dx * 0.85}px, ${dy * 0.85 - 18}px) scale(1.04)`, offset: 0.25 },
      { transform: 'none' },
    ],
    { duration: 640, easing: 'cubic-bezier(.2,.9,.25,1)' },
  )
}
function pulse(id) {
  if (!reduceMotion) views.get(id)?.el.animate([{ transform: 'none' }, { transform: 'scale(1.015)' }, { transform: 'none' }], { duration: 360, easing: 'ease-out' })
}

// -------------------------------------------------------------------- lines
// A connection: a line in a colour joining two things (a page and the page a
// link in it opened, a piece and the page it was cut from), drawn over them as
// with a felt pen, from one to the other, following both as they move.

const SVG = 'http://www.w3.org/2000/svg'
const bornAt = new Map() // edge id -> when it was made, to fade new lines in
const hotNodes = new Set()

let edgeFrame = 0
// A line is a way: pressed, it takes you to its other end from where you are
// (the end that fills more of the screen, if one fills a quarter of it), and
// pressed again from there, back. Zoomed out, where neither is where you are,
// to the end further from where you pressed. A press that moved is a pan, not
// a click.
let pressedAt = null
edgesSvg.addEventListener('pointerdown', e => (pressedAt = { x: e.clientX, y: e.clientY }))
edgesSvg.addEventListener('click', e => {
  const edge = state.edges.find(x => x.id === e.target.closest('g')?.dataset.id)
  const points = edge && drawn.get(edge.id)?.points
  if (!points || !pressedAt || Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > 3) return
  const [a, b] = [edge.from, edge.to].map(id => coverage(state.nodes[id]))
  if (Math.max(a, b) >= 0.25) return travel(a >= b ? edge.to : edge.from)
  const p = toWorld(e.clientX, e.clientY)
  const [s, t] = [points[0], points.at(-1)]
  travel(Math.hypot(p.x - s.x, p.y - s.y) < Math.hypot(p.x - t.x, p.y - t.y) ? edge.to : edge.from)
})
function drawEdges() {
  if (!edgeFrame) edgeFrame = requestAnimationFrame(renderEdges)
}
// Each line as drawn (its group and what was last written to it), so a frame
// only touches the lines that changed: while things slide or are carried, the
// rest of the canvas's lines stay as they are.
const drawn = new Map() // edge id -> { group, colour, cls, line, points }
function renderEdges() {
  edgeFrame = 0
  const seen = new Set()
  colourLines()
  for (const [edge, g] of shapes()) {
    seen.add(edge.id)
    let d = drawn.get(edge.id)
    if (!d) {
      const group = document.createElementNS(SVG, 'g')
      group.dataset.id = edge.id
      group.innerHTML = '<path class="line"/><path class="way"/><circle class="pass"/><path class="head" d="M-7,-4.5 L0,0 L-7,4.5"/>' // (way: where a pointer takes the line, wider than it; pass: a slip it runs through; head: where it arrives)
      edgesSvg.append(group)
      if (!reduceMotion && performance.now() - (bornAt.get(edge.id) || 0) < 300) group.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: 140, fill: 'backwards' })
      d = { group }
      drawn.set(edge.id, d)
    }
    const colour = edge.kind === 'link' ? LINES[edge.line] : ''
    if (d.colour !== colour) d.group.style.setProperty('--thread', (d.colour = colour))
    if (d.cls !== edge.kind) d.group.setAttribute('class', (d.cls = edge.kind))
    d.points = g.points
    const line = `M${g.points.map(q => `${Math.round(q.x)},${Math.round(q.y)}`).join(' L')}`
    if (d.line !== line) {
      for (const path of d.group.querySelectorAll('path.line, path.way')) path.setAttribute('d', (d.line = line))
      const [s0] = g.points
      const e = g.points.at(-1)
      const at = (q, turn = 0) => `translate(${Math.round(q.x)}px, ${Math.round(q.y)}px) rotate(${Math.round(turn)}deg)`
      const pass = d.group.querySelector('.pass')
      pass.classList.toggle('open', g.pass) // (where a line starts: a solid point at a page, an open one at a slip it runs through)
      pass.setAttribute('cx', Math.round(s0.x))
      pass.setAttribute('cy', Math.round(s0.y))
      const head = d.group.querySelector('.head')
      const before = g.points.findLast(q => q.x !== e.x || q.y !== e.y) || s0
      head.style.display = g.arrow ? '' : 'none'
      head.style.transform = at(e, (Math.atan2(e.y - before.y, e.x - before.x) * 180) / Math.PI)
    }
  }
  for (const [id, d] of drawn) {
    if (seen.has(id)) continue
    d.group.remove()
    drawn.delete(id)
    routes.delete(id)
  }
}
// A line continues or branches. The first page opened from a page continues
// the line that page came by, in its colour; each further page opened from it
// starts a line of its own, in the colour least in use on the board (other
// than the one going on through the page). From a page nothing led to (an
// address typed, a search), the first page opened takes the colour least in
// use, and that is the line that goes on. A link to a page already on the
// board (`joins`) is in the colour of the line its page came by (from a page
// nothing led to: the least in use). Each link is given its colour once, in
// the order the links were made, and keeps it (`edge.line`). (Pieces keep
// their linen thread: cut, not followed.)
const LINES =['#e2553f', '#2a9d8f', '#3f6fd8', '#eea02b', '#8f5cd6', '#e0628c', '#5aa443'] // (vermilion, teal, cobalt, saffron, violet, rose, leaf: apart from each other, and from the board and white pages)
function colourLines() {
  const opened = e => e.kind === 'link' && !e.joins
  const waiting = state.edges.filter(e => e.kind === 'link' && e.line == null)
  if (!waiting.length) return
  const used = LINES.map(() => 0)
  for (const e of state.edges) if (e.line != null) used[e.line]++
  const least = but => used.reduce((m, n, i) => (i !== but && n < used[m] ? i : m), but === 0 ? 1 : 0) // (the first such, if several)
  const give = (e, seen = new Set()) => {
    if (e.line != null || seen.has(e)) return e.line
    seen.add(e)
    const came = state.edges.find(x => x.to === e.from && opened(x))
    const first = state.edges.find(x => x.from === e.from && opened(x))
    e.line = e.joins || e === first ? (came && give(came, seen)) ?? least() : least(give(first, seen))
    used[e.line]++
    return e.line
  }
  for (const e of waiting) give(e)
  save()
}
// ------------------------------------------------------------------ lines
// A line joins a page to the page opened from it, in its colour (colourLines),
// drawn on top of everything. It says: from this page, that one.
// - It leaves the one page on the side facing the other and arrives at the
//   other on the side facing back: left and right if the two lie level (their
//   tops to bottoms overlap), top and bottom if one lies above the other, and
//   corner to corner across the way they are further apart, turning between.
// - On each side it is at the middle of the stretch the two pages share, so
//   two lying beside each other are joined straight across the gap; with none
//   shared, at the middle of the side. Lines meeting a page at one point are
//   set apart along its side (endsApart).
// - It arrives with an open arrowhead pointing in. A slip (a page closed
//   between) is a point it passes through.
// - In between it takes the shortest way with the fewest turns through the
//   open space between pages, along the middles of the gaps, never through a
//   page (route); lines sharing a stretch run beside each other (spread).
// A piece's line is the same, from its page to the piece.
const extent = n => ({ l: n.x, r: n.x + n.w, t: n.y - (n.type === 'page' ? NAME : 0), b: n.y + n.h }) // (a page with its head)
const passOf = g => ({ x: Math.round(g.x + GHOST.pin), y: Math.round(g.y) }) // a slip's point: at its top, left of its name, so the name hangs under the line and no line runs through its words
const pagesNow = () => Object.values(state.nodes).filter(n => n.type === 'page' && !n.unsure).map(n => ({ id: n.id, ...extent(shownAt(n)) }))
// The line through the middle of the open space on one side of a page (or a
// piece): halfway to the page facing it there, if one is within two gaps,
// else a gap out. Lines run along these.
function clearOf(o, side, pages) {
  const [across, dir] = { l: ['x', -1], r: ['x', 1], t: ['y', -1], b: ['y', 1] }[side]
  const at = o[side]
  const facing = pages
    .filter(w => w.id !== o.id && (across === 'x' ? w.t < o.b && w.b > o.t : w.l < o.r && w.r > o.l))
    .map(w => w[{ l: 'r', r: 'l', t: 'b', b: 't' }[side]])
    .filter(v => (v - at) * dir >= 0 && Math.abs(v - at) <= 2 * DESK.gap)
  const near = facing.length ? facing.reduce((m, v) => (Math.abs(v - at) < Math.abs(m - at) ? v : m)) : at + 2 * dir * DESK.gap
  return Math.round((at + near) / 2)
}
// Where a line leaves `from` and arrives at `to`: for each, the side it
// meets, the point on it (`at`), and where along that side the other lies
// (`toward`). A slip is its point.
function ends(from, to) {
  const box = n => (n.type === 'ghost' ? (p => ({ l: p.x, r: p.x, t: p.y, b: p.y }))(passOf(n)) : extent(n))
  const [a, b] = [box(from), box(to)]
  const level = a.t < b.b && a.b > b.t
  const above = a.l < b.r && a.r > b.l
  const across = level || (!above && Math.max(b.l - a.r, a.l - b.r) >= Math.max(b.t - a.b, a.t - b.b)) ? 'x' : 'y'
  const [lo, hi, side] = across === 'x' ? ['t', 'b', (b.l + b.r) / 2 >= (a.l + a.r) / 2 ? 'r' : 'l'] : ['l', 'r', (b.t + b.b) / 2 >= (a.t + a.b) / 2 ? 'b' : 't']
  const shared = level || above ? [Math.max(a[lo], b[lo]), Math.min(a[hi], b[hi])] : null // (the stretch along the facing sides that both have)
  const end = (o, n, side, other) => {
    const along = Math.round(shared ? (shared[0] + shared[1]) / 2 : (o[lo] + o[hi]) / 2)
    return { id: n.id, box: { id: n.id, ...o }, side, slip: n.type === 'ghost', at: across === 'x' ? { x: o[side], y: along } : { x: along, y: o[side] }, toward: (other[lo] + other[hi]) / 2 }
  }
  return [end(a, from, side, b), end(b, to, { l: 'r', r: 'l', t: 'b', b: 't' }[side], a)]
}
// Lines that would meet a page on one side nearer each other than lines
// running beside each other are set apart along it by that step, in the order
// of where they go (so they don't cross): around the point they share, or,
// if one of them is a straight line across a gap, around where that one is,
// so it stays straight. A straight line set apart moves at both ends.
function endsApart(list) {
  const bySide = new Map()
  for (const e of list) bySide.set(`${e.id} ${e.side}`, [...(bySide.get(`${e.id} ${e.side}`) || []), e])
  for (const all of bySide.values()) {
    const along = 'lr'.includes(all[0].side) ? 'y' : 'x'
    all.sort((m, n) => m.at[along] - n.at[along])
    for (let i = 0, j; i < all.length; i = j) {
      for (j = i + 1; j < all.length && all[j].at[along] - all[j - 1].at[along] < BESIDE; j++);
      const lot = all.slice(i, j).sort((m, n) => m.toward - n.toward)
      const place = k => k - (lot.length - 1) / 2
      const straight = lot.filter(e => e.mate)
      const mid = straight.length === 1 ? straight[0].at[along] - place(lot.indexOf(straight[0])) * BESIDE : lot.reduce((s, e) => s + e.at[along], 0) / lot.length
      lot.forEach((e, k) => {
        e.at = { ...e.at, [along]: Math.round(mid + place(k) * BESIDE) }
        if (e.mate && !e.mate.slip) e.mate.at = { ...e.mate.at, [along]: e.at[along] }
      })
    }
  }
}
// Every line's way across the board as things lie now: edge -> { points,
// pass, arrow }. Two ends facing each other across open space are joined
// straight (`mate`: each other's other end); otherwise each sets off from the
// middle of the gap off its side (clearOf), and route finds the way between.
function shapes() {
  const pages = pagesNow()
  const lines = []
  const straight = (s, e, across, along) => s.at[along] === e.at[along] && (e.at[across] - s.at[across]) * ('rb'.includes(s.side) ? 1 : -1) > 0 && !pages.some(o => o.id !== s.id && o.id !== e.id && closeTo(o, s.at.x, s.at.y, e.at.x, e.at.y))
  for (const edge of state.edges) {
    const [from, to] = [edge.from, edge.to].map(id => state.nodes[id] && shownAt(state.nodes[id]))
    if (!from || !to) continue
    const [s, e] = ends(from, to)
    const axes = 'lr'.includes(s.side) ? ['x', 'y'] : ['y', 'x']
    if (straight(s, e, ...axes)) [s.mate, e.mate] = [e, s]
    lines.push({ edge, from, to, s, e, axes })
  }
  endsApart(lines.flatMap(l => [l.s, l.e]).filter(e => !e.slip))
  const all = new Map()
  for (const { edge, from, to, s, e, axes } of lines) {
    const off = end => (end.slip ? end.at : { ...end.at, [axes[0]]: clearOf(end.box, end.side, pages) })
    // (a line doesn't touch a page: it starts and ends off its side by the step lines keep from each other)
    const stood = end => (end.slip ? end.at : { ...end.at, [axes[0]]: end.at[axes[0]] + ('rb'.includes(end.side) ? BESIDE : -BESIDE) })
    const points = straight(s, e, ...axes) ? [stood(s), stood(e)] : [stood(s), ...route(edge.id, off(s), off(e), pages), stood(e)]
    all.set(edge, { points, pass: from.type === 'ghost', arrow: to.type !== 'ghost' })
  }
  spread([...all.values()])
  return all
}
// The way from `p` to `q` through the open space: along the middles of the
// gaps (clearOf each side of each page near), clear of every page by a
// third of a square, the shortest counting each turn as two squares more.
// Across a page only where there is no way round (pages lying on each
// other): that costs as much as a thousand squares. Worked out once for
// where things lie (`routes`).
const TURN = sq(2)
const THROUGH = sq(1000)
const CLEAR = DESK.gap / 3 // between a line and a page it passes: a third of the gap, so a line along its middle has room on both sides
// whether the straight stretch from (x1, y1) to (x2, y2) comes nearer the box `o` than CLEAR
const closeTo = (o, x1, y1, x2, y2) => Math.max(x1, x2) > o.l - CLEAR && Math.min(x1, x2) < o.r + CLEAR && Math.max(y1, y2) > o.t - CLEAR && Math.min(y1, y2) < o.b + CLEAR
const routes = new Map() // edge id -> { key, way }
function route(id, p, q, pages) {
  const key = `${p.x},${p.y},${q.x},${q.y};${pages.map(o => `${Math.round(o.l)},${Math.round(o.t)},${Math.round(o.r)},${Math.round(o.b)}`).join(';')}`
  const known = routes.get(id)
  if (known?.key === key) return known.way
  const span = { w: pageSize().w * 1.5, h: pageSize().h * 1.5 } // (only what lies within a page or so of the way)
  const near = pages.filter(o => o.r > Math.min(p.x, q.x) - span.w && o.l < Math.max(p.x, q.x) + span.w && o.b > Math.min(p.y, q.y) - span.h && o.t < Math.max(p.y, q.y) + span.h)
  const xs = [...new Set([p.x, q.x, ...near.flatMap(o => [clearOf(o, 'l', near), clearOf(o, 'r', near)])])].sort((m, n) => m - n)
  const ys = [...new Set([p.y, q.y, ...near.flatMap(o => [clearOf(o, 't', near), clearOf(o, 'b', near)])])].sort((m, n) => m - n)
  const blocked = (x1, y1, x2, y2) => near.some(o => closeTo(o, x1, y1, x2, y2))
  const start = [xs.indexOf(p.x), ys.indexOf(p.y)]
  const goal = [xs.indexOf(q.x), ys.indexOf(q.y)]
  const seen = new Set()
  const open = heap((m, n) => m.cost - n.cost)
  open.push({ i: start[0], j: start[1], d: -1, cost: 0, from: null })
  let found = null
  while (open.size()) {
    const at = open.pop()
    const k = `${at.i},${at.j},${at.d}`
    if (seen.has(k)) continue
    seen.add(k)
    if (at.i === goal[0] && at.j === goal[1]) {
      found = at
      break
    }
    for (const [d, di, dj] of [[0, 1, 0], [1, -1, 0], [2, 0, 1], [3, 0, -1]]) {
      const i = at.i + di
      const j = at.j + dj
      if (i < 0 || j < 0 || i >= xs.length || j >= ys.length) continue
      const cost = at.cost + Math.abs(xs[i] - xs[at.i]) + Math.abs(ys[j] - ys[at.j]) + (at.d >= 0 && at.d !== d ? TURN : 0) + (blocked(xs[at.i], ys[at.j], xs[i], ys[j]) ? THROUGH : 0)
      open.push({ i, j, d, cost, from: at })
    }
  }
  const all = []
  for (let at = found; at; at = at.from) all.unshift({ x: xs[at.i], y: ys[at.j] })
  const way = all.filter((m, n) => n === 0 || n === all.length - 1 || !((all[n - 1].x === m.x && all[n + 1].x === m.x) || (all[n - 1].y === m.y && all[n + 1].y === m.y))) // (its corners)
  routes.set(id, { key, way })
  return way
}
// a heap: the least (by `less`) first
function heap(less) {
  const a = []
  const swap = (i, j) => ([a[i], a[j]] = [a[j], a[i]])
  return {
    size: () => a.length,
    push(v) {
      a.push(v)
      for (let i = a.length - 1, up; i && less(a[i], a[(up = (i - 1) >> 1)]) < 0; i = up) swap(i, up)
    },
    pop() {
      const top = a[0]
      const last = a.pop()
      if (!a.length) return top
      a[0] = last
      for (let i = 0; ; ) {
        const l = 2 * i + 1
        const m = [l, l + 1].filter(k => k < a.length).reduce((m, k) => (less(a[k], a[m]) < 0 ? k : m), i)
        if (m === i) break
        swap(i, m)
        i = m
      }
      return top
    },
  }
}
// Lines along the same stretch of a gap run beside each other, either side of
// its middle, BESIDE apart; one alone keeps the middle. (Only stretches
// between pages: where a line leaves and arrives stays.)
const BESIDE = DESK.gap / 6 // a sixth of the gap: about twice a line's width (style.css) at 100%, so lines beside each other read as two
function spread(shapes) {
  const stretches = []
  for (const g of shapes) for (let k = 1; k < g.points.length - 2; k++) {
    const [p, q] = [g.points[k], g.points[k + 1]]
    const down = p.x === q.x
    if (!down && p.y !== q.y) continue
    stretches.push({ g, k, axis: down ? 'x' : 'y', at: down ? p.x : p.y, lo: Math.min(down ? p.y : p.x, down ? q.y : q.x), hi: Math.max(down ? p.y : p.x, down ? q.y : q.x) })
  }
  const done = new Set()
  for (const r of stretches) {
    if (done.has(r)) continue
    const lot = [r] // every stretch along the same line overlapping it, and those overlapping them
    for (const o of lot) for (const m of stretches) if (!lot.includes(m) && m.g !== o.g && m.axis === o.axis && m.at === o.at && m.lo < o.hi && m.hi > o.lo) lot.push(m)
    for (const m of lot) done.add(m)
    lot.forEach((m, i) => {
      const off = (i - (lot.length - 1) / 2) * BESIDE
      for (const k of [m.k, m.k + 1]) m.g.points[k] = { ...m.g.points[k], [m.axis]: m.at + off }
    })
  }
}
function exitPoint(n, from, to, gap) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const t = Math.min(dx ? (n.w / 2 + gap) / Math.abs(dx) : Infinity, dy ? (n.h / 2 + gap) / Math.abs(dy) : Infinity)
  return { x: from.x + dx * t, y: from.y + dy * t }
}
// Hovering a thing lights up its lines and, in its source page, where it came from.
function hot(id, on) {
  on ? hotNodes.add(id) : hotNodes.delete(id)
  if (on || !flashing.has(id)) for (const e of state.edges) if (e.to === id) post(e.from, { type: 'flash', child: id, on })
  drawEdges()
}
// A page marks what was taken from it that is on the canvas (links followed,
// pieces cut): all of it once the page is ready, or `only` what has just come
// back (undo, redo).
function markTaken(id, only) {
  const n = state.nodes[id]
  if (!views.get(id)?.docReady) return // (marked once it is)
  for (const edge of state.edges) {
    if (edge.from !== id || !state.nodes[edge.to] || !sameDoc(edge.fromUrl, n.url) || (only && !only.has(edge.to))) continue
    if (edge.selector) post(id, { type: 'track', child: edge.to, selector: edge.selector })
    else if (edge.url) post(id, { type: 'track', child: edge.to, url: edge.url, link: edge.kind === 'link' })
  }
}
// A thing leaving the canvas: the page it came from lets go of its mark (and
// of its outline, if it was under the pointer).
function unmark(id) {
  if (hotNodes.has(id)) hot(id, false)
  for (const e of state.edges) if (e.to === id && state.nodes[e.from]) post(e.from, { type: 'untrack', child: id })
}

// ------------------------------------------------- opening beside, clipping

// A link that lands at its own path names a place (http becoming https, the
// site's new domain, a trailing slash don't change that); one that lands at
// another path ("random", a webring's "next", or the page moved on since) may
// land somewhere else next time.
const pathOf = url => { try { return new URL(url).pathname.replace(/\/$/, '') } catch { return url } }
const landsAsLinked = (link, now) => pathOf(link) === pathOf(now)
function openBeside(parentId, d) {
  const parent = state.nodes[parentId]
  if (!parent || !webOnly(d.url)) return
  // a link this page already opened, to a page still where it landed: that
  // page, not a second one. Unless the link went somewhere other than its own
  // path ("random", a ring's "next"): it may land elsewhere this time.
  const kind = 'link'
  const existing = state.edges.find(e => {
    const child = state.nodes[e.to]
    return e.from === parentId && e.kind === kind && sameUrl(e.url, d.url) && child && sameUrl(child.url, e.landed || child.url) && landsAsLinked(e.url, child.url)
  })
  if (existing) {
    if (d.req) post(parentId, { type: 'track', child: existing.to, req: d.req, link: true })
    front(existing.to)
    pulse(existing.to)
    if (d.quiet) return existing.to // ⌘-click stays where you are
    select(existing.to)
    focusNode(existing.to, { toggle: false })
    return existing.to
  }
  const at = d.rect ? frameToWorld(parentId, d.rect.x + d.rect.w, d.rect.y + d.rect.h / 2) : { x: parent.x + parent.w, y: parent.y + 40 }
  // a link to a place already on the canvas: a line to that page, not a second one
  const there = pageAt(d.url, parent)
  if (there) return joinTo(parentId, there.id, d)
  // a link to a place closed into a slip on the canvas: it opens there again
  const slip = Object.values(state.nodes).find(n => n.type === 'ghost' && atPlace(n, d.url))
  if (slip) return joinTo(parentId, reopen(slip.id), d)
  // a link whose address is a page's on the canvas but for words its `?`
  // adds or leaves out (a ?ref=…): only the page can say whether it is that
  // place. It loads unseen until it has (or for a moment at most), then is
  // laid down, or its line goes to the page that is there; its link shows it
  // was followed at once. (One that asks the same thing with another answer,
  // ?id=2 for ?id=1, is another place: laid down at once.)
  if (Object.values(state.nodes).some(n => n.type === 'page' && n.id !== parentId && !n.unsure && mayBe(n.url, d.url))) {
    const id = addNode({ type: 'page', url: d.url, title: d.text || '', x: parent.x, y: parent.y, ...pageSize(), unsure: true }).id
    views.get(id).el.classList.add('unsure')
    unsure.set(id, { parentId, d, at, wait: setTimeout(() => settle(id), UNSURE_MS) })
    if (d.req) post(parentId, { type: 'track', child: id, req: d.req, link: true })
    return id
  }
  return layBeside(parentId, d, at)
}
const UNSURE_MS = 2500 // how long a page may take to say where it is before it is laid down anyway
const unsure = new Map() // id -> { parentId, d, at, wait }: pages loading unseen until they say where they are
const noQuery = url => url.split(/[?#]/)[0]
// Whether an address may be a place on the canvas (`url`) for all the address
// says: the same path, and every word of its `?` either one there too with
// the same value, or one of them only (added or left out).
function mayBe(url, link) {
  if (!samePlace(noQuery(url), noQuery(link))) return false
  const asked = u => { try { return new URL(u).searchParams } catch { return new URLSearchParams() } }
  const a = asked(url)
  const b = asked(link)
  return [...a.keys()].every(k => !b.has(k) || b.getAll(k).join() === a.getAll(k).join())
}
// The page has said where it is (or taken too long to): into the canvas.
function settle(id) {
  const u = unsure.get(id)
  if (!u) return
  unsure.delete(id)
  clearTimeout(u.wait)
  const n = state.nodes[id]
  if (!n || !state.nodes[u.parentId]) return n && drop(id)
  delete n.unsure
  views.get(id).el.classList.remove('unsure')
  const there = Object.values(state.nodes).find(o => o.type === 'page' && o.id !== id && !o.unsure && [n.url, n.canonical].some(url => url && atPlace(o, url)))
  if (!there) return layBeside(u.parentId, u.d, u.at, id)
  post(u.parentId, { type: 'untrack', child: id }) // (its link's mark goes to the page there)
  drop(id)
  joinTo(u.parentId, there.id, u.d)
}
// A link to a page already on the canvas: a line to it (one line between two
// pages, whichever way it was first walked), and you go there.
function joinTo(parentId, toId, d) {
  const parent = state.nodes[parentId]
  if (!state.edges.some(e => (e.from === parentId && e.to === toId) || (e.from === toId && e.to === parentId))) {
    addEdge({ from: parentId, to: toId, kind: 'link', url: d.url, fromUrl: parent.url, linkText: d.text || undefined, joins: true })
    commit({ kind: 'link', from: parentId, node: toId, url: d.url })
  }
  if (d.req && state.edges.some(e => e.from === parentId && e.to === toId)) post(parentId, { type: 'track', child: toId, req: d.req, link: true })
  goToPage(toId, d.quiet)
  return toId
}
// A new page for a link: laid down beside the page it was followed in (the
// page `id`, if it is already loading), and you go there (unless ⌘).
function layBeside(parentId, d, at, id) {
  const parent = state.nodes[parentId]
  const spot = spotBeside(parent, pageSize())
  if (parent.type === 'page') cameFrom.set(d.url, tellFrom(d.url, parent.url))
  const child = id ? Object.assign(state.nodes[id], { x: spot.x, y: spot.y }) : addNode({ type: 'page', url: d.url, title: d.text || '', ...spot })
  if (id) place(child)
  addEdge({ from: parentId, to: child.id, kind: 'link', url: d.url, fromUrl: parent.url, linkText: d.text || undefined })
  gather(walkOf(child.id)) // (where there is room now, what was pushed out comes back in)
  if (d.req) post(parentId, { type: 'track', child: child.id, req: d.req, link: true })
  layDown(child.id, at)
  if (!d.quiet) {
    select(child.id)
    focusNode(child.id, { toggle: false })
  }
  commit({ kind: 'open-beside', node: child.id, from: parentId, url: d.url, link: d.text || undefined })
  teach('clip', 'C clips from any page')
  return child.id
}

// Cutting is one tool, not a button on each page: picked up (the ✂ below,
// C), any page shows what is under the pointer to cut, until it is put
// down (the ✂ again, Esc). A page starting meanwhile is told too (see hello).
let cutting = false
function cutWith(on) {
  cutting = on
  if (on && writing) writeWith(false) // (one tool in hand)
  document.body.classList.toggle('clipping', on) // (its tool lit: style.css)
  for (const [id, v] of views) if (v.frame && v.docReady) post(id, { type: on ? 'clip-start' : 'clip-stop', quiet: true })
}
const startClip = () => cutWith(!cutting) // (as C)

// ----------------------------------------------- your copy of a page
// The pencil (W) is one tool, as the ✂ is: picked up, every page is paper you
// write on (inject.js writeOn): retype its words, strike out (⌘⇧X), mark
// (⌘⇧H), make a link of your own from words you chose (⌘K: to a page on the
// canvas or an address). What you change is your copy of the page: kept with
// it (n.edits: each block you changed, as it now is) and put back each time
// it loads. Its head says so, and lets you look at the original (n.original)
// and back. The page on the web is as it was.
let writing = false
function writeWith(on) {
  writing = on
  if (on && cutting) cutWith(false) // (one tool in hand)
  document.body.classList.toggle('writing', on)
  for (const [id, v] of views) if (v.frame && v.docReady) post(id, { type: 'write', on })
}
// what a page you changed is, as you made it (unless you are looking at the original)
function putYoursBack(id) {
  const n = state.nodes[id]
  if (n?.edits && !n.original) post(id, { type: 'yours', changes: n.edits })
}
function lookAt(id, original) {
  const n = state.nodes[id]
  n.original = original || undefined
  updateName(id)
  save()
  reload(id) // (as it is on the web, or as you made it)
}
// ⌘K in a page, words chosen: where they link to (the go box, choosing a place on
// the canvas or typing an address); the link is put in your copy, and a line
// goes from the page to that place, as a link you followed would, yours
let linking = null // the page whose words are being linked
function linkFrom(id) {
  if (state.nodes[id]?.type !== 'page') return
  linking = id
  openBar()
}
function linkWords(id, url, toId) {
  const n = state.nodes[id]
  post(id, { type: 'link-words', url })
  if (toId && toId !== id && !state.edges.some(e => (e.from === id && e.to === toId) || (e.from === toId && e.to === id))) {
    addEdge({ from: id, to: toId, kind: 'link', url, fromUrl: n.url, joins: true, own: true })
    commit({ kind: 'link', from: id, node: toId, url, own: true })
  }
  setTimeout(() => markTaken(id), 300) // (its line from where the words are)
}

// A note is put anywhere: the note picked up (the note below), the next click
// puts it there, stuck to the page or piece under it (at that spot) or on the
// canvas by itself.
let placingNote = false
function placeNote(on) {
  placingNote = on
  document.body.classList.toggle('placing-note', on)
}
addEventListener('pointerdown', e => {
  if (!placingNote || e.button !== 0 || e.target.closest('#tools')) return
  e.preventDefault()
  e.stopPropagation()
  placeNote(false)
  const p = toWorld(e.clientX, e.clientY)
  const note = addNode({ type: 'note', text: '', x: Math.round(p.x - 20), y: Math.round(p.y - 20), w: NOTE_W, h: 60, z: ++topZ })
  const on = underNote(note)
  if (on) stick(note, on)
  appear(note.id)
  select(note.id)
  views.get(note.id).text.focus()
}, true)

// Puts something taken from a page (a clip, an image, a quote) beside it.
// Cut while holding ⌥ (`stay`): the view doesn't move, so you can keep reading
// and cutting; the piece flies out to its place and the page marks what went.
function takeOut(sourceId, data, rect, size, { stay } = {}) {
  const src = state.nodes[sourceId]
  const from = rect ? frameToWorld(sourceId, rect.x, rect.y) : { x: src.x + src.w, y: src.y + 40 }
  const spot = spotFrom(src, size, from.y)
  spot.x += byHand(HAND / 2) // (set down by hand, as a page is)
  spot.y += byHand(HAND / 2)
  const node = addNode({ url: src.url, title: src.title, favicon: src.favicon, ...data, ...spot })
  addEdge({ from: sourceId, to: node.id, kind: 'clip', fromUrl: src.url, selector: data.selector })
  if (data.selector) post(sourceId, { type: 'track', child: node.id, selector: data.selector })
  if (rect) liftFrom(node.id, from)
  else appear(node.id)
  if (!stay) {
    select(node.id)
    reveal(node.id)
  }
  commit({ kind: 'take', node: node.id, as: data.type, from: sourceId, url: src.url, text: data.text?.slice(0, 200) })
  if (stay) teach('held', 'let go of ⌥ to stop')
  else if (data.selector) teach('hold', '⌥-click clips too')
  else teach('note', 'N adds a note')
  return node
}
function makeClip(sourceId, d) {
  const size = { w: Math.max(40, d.w), h: Math.max(24, d.h) }
  const common = { url: d.url, text: d.text, selector: d.selector }
  const how = { stay: !!d.held }
  if (d.kind === 'words') return takeOut(sourceId, { type: 'note', text: d.text }, d.rect, { w: 320, h: 100 }, how)
  if (d.kind === 'image') takeOut(sourceId, { type: 'image', src: d.src, bg: d.bg, look: d.look, sized: true, ...common }, d.rect, size, how)
  else if (d.kind === 'embed') takeOut(sourceId, { type: 'embed', src: d.src, ...common }, d.rect, size, how)
  else takeOut(sourceId, { type: 'clip', html: d.html, fonts: d.fonts, bg: d.bg, ...common }, d.rect, size, how)
}

// A page that says it is a video or music page and names its embeddable
// player (og:video / twitter:player) is shown as that player: the site made
// it for exactly this, and the full page is one click away (open in a tab).
function showPlayer(id, d) {
  const n = state.nodes[id]
  const ratio = d.player.w && d.player.h ? d.player.h / d.player.w : 9 / 16
  unmount(id)
  Object.assign(n, { type: 'embed', src: d.player.src, url: d.url, title: d.title || n.title, favicon: d.favicon || n.favicon, ratio })
  fitContent(n)
  delete n.sx
  delete n.sy
  mount(n)
  knowDoors() // no longer a page for doors to lead to
  if (focused === id) {
    setFocused(null)
    focusNode(id, { toggle: false })
  }
  select(id)
  drawEdges()
  save()
}

// ---------------------------------------------------------------- places
// the same place, however its address was written (scheme, www., escapes, a last slash)
function samePlace(a, b) {
  const key = url => {
    try {
      const u = new URL(url)
      return (u.host.replace(/^www\./, '') + decodeURI(u.pathname).replace(/\/$/, '') + u.search).toLowerCase()
    } catch {
      return url
    }
  }
  return key(a) === key(b)
}
// The icon of a place whose page names none: its site's /favicon.ico
const iconOf = url => `https://${hostOf(url)}/favicon.ico`

// ------------------------------------------------------------- pointer input

let gesture = null
function beginGesture(e, data) {
  gesture = { id: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false, ...data }
  document.body.classList.add('busy')
  canvas.setPointerCapture?.(e.pointerId)
}

// Pages, clips and embeds are live: they are moved by their name or handle
// (or from anywhere when zoomed far out). Notes and images move from anywhere.
function nodePointerDown(e, id) {
  if (e.button !== 0 || space) return
  const n = state.nodes[id]
  select(id)
  keysToCanvas() // a press on its name (or on it from far out) handles it as a thing: Backspace closes it
  front(id)
  const live = n.type === 'page' || n.type === 'clip' || n.type === 'embed'
  if (live && !e.target.closest('.bar, .grab') && cam.z >= OVERVIEW_Z) return
  if (n.type === 'note' && document.activeElement === views.get(id).text) return
  e.preventDefault()
  e.stopPropagation()
  const slash = cam.z >= OVERVIEW_Z && e.target.closest('.sep[data-dir]')
  if (slash) return showPlaces(id, slash)
  const door = n.type === 'note' || cam.z >= OVERVIEW_Z ? e.target.closest('.up, .door') : null // a way up from any page big enough to read (zoomed out, a name moves its page)
  beginGesture(e, { kind: 'move', node: id, x0: n.x, y0: n.y, to: door?.dataset.url })
}
function nodeDoubleClick(e, id) {
  if (e.target.closest('.chip, .door, .sep') || (cam.z >= OVERVIEW_Z && e.target.closest('.up'))) return // (a way up, where the levels are)
  const n = state.nodes[id]
  if (e.target.closest('.bar') || n.type === 'image' || cam.z < OVERVIEW_Z) focusNode(id)
}

function startResize(e, id, dir) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const n = state.nodes[id]
  select(id)
  front(id)
  beginGesture(e, { kind: 'resize', node: id, dir, x0: n.x, y0: n.y, w0: n.w, h0: n.h })
}
// From any edge or corner, like a window. Images keep their proportions;
// clips and notes only change width (their height follows their content).
function resize(n, g, dx, dy) {
  const { dir, x0, y0, w0, h0 } = g
  const [minW, minH] = { page: [360, 240], clip: [80, 0], embed: [160, 90], note: [140, 0], image: [60, 40] }[n.type]
  let w = w0
  let h = h0
  if (dir.includes('e')) w = w0 + dx
  if (dir.includes('w')) w = w0 - dx
  if (dir.includes('s')) h = h0 + dy
  if (dir.includes('n')) h = h0 - dy
  w = Math.max(minW, Math.round(w))
  h = n.type === 'image' ? Math.round((w * h0) / w0) : Math.max(minH, Math.round(h))
  if (fromContent(n)) n.sized = true // its size is yours now
  n.w = w
  n.x = dir.includes('w') ? x0 + w0 - w : x0
  if (n.type === 'note' || n.type === 'clip') return
  n.h = h
  n.y = dir.includes('n') ? y0 + h0 - h : y0
}

const onEmptyCanvas = e => e.target === canvas || e.target === world || e.target === edgesSvg
canvas.addEventListener('pointerdown', e => {
  if ((e.button !== 0 && e.button !== 1) || (!onEmptyCanvas(e) && !space)) return
  if (isEditing(document.activeElement)) document.activeElement.blur()
  beginGesture(e, { kind: 'pan' })
  document.body.classList.add('panning')
})
addEventListener('pointermove', e => {
  if (!gesture || e.pointerId !== gesture.id) return
  const dx = e.clientX - gesture.sx
  const dy = e.clientY - gesture.sy
  if (!gesture.moved && Math.hypot(dx, dy) < 3) return
  gesture.moved = true
  if (gesture.kind === 'pan') {
    stopCamera()
    endFocus()
    // the canvas moves as far as the pointer has since it was pressed (Safari
    // merges pointer events and keeps only the last one's movement, so adding
    // up movements falls behind)
    gesture.from ||= { x: cam.x - gesture.sx, y: cam.y - gesture.sy }
    cam.x = gesture.from.x + e.clientX
    cam.y = gesture.from.y + e.clientY
    applyCamera()
    const now = performance.now()
    gesture.trail = [...(gesture.trail || []).filter(p => now - p.t < 100), { t: now, x: e.clientX, y: e.clientY }]
    return
  }
  // a thing being carried is lifted off the table
  if (gesture.kind === 'move' && !gesture.lifted) {
    gesture.lifted = true
    views.get(gesture.node)?.el.classList.add('lifted')
  }
  const n = state.nodes[gesture.node]
  if (!n) return
  if (gesture.kind === 'move') {
    n.x = Math.round(gesture.x0 + dx / cam.z)
    n.y = Math.round(gesture.y0 + dy / cam.z)
  } else resize(n, gesture, dx / cam.z, dy / cam.z)
  place(n)
  carry(n)
  drawEdges()
})
addEventListener('pointerup', e => {
  if (!gesture || e.pointerId !== gesture.id) return
  const g = gesture
  gesture = null
  document.body.classList.remove('busy', 'panning')
  if (g.kind === 'pan' && !g.moved) {
    select(null)
    endFocus()
    if (Object.keys(state.nodes).length) closeBar()
  }
  if (g.kind === 'pan' && g.moved) glide(g.trail)
  // and set down again
  if (g.lifted) views.get(g.node)?.el.classList.remove('lifted')
  const at = state.nodes[g.node]
  if (g.kind === 'move' && !g.moved && g.to) at?.type === 'note' ? throughDoor(g.node, g.to, e.metaKey || e.ctrlKey) : climb(g.node, g.to, e.metaKey || e.ctrlKey)
  else if (g.kind === 'move' && !g.moved && at?.type === 'ghost') reopen(g.node)
  else if (g.kind === 'move' && !g.moved && at?.type === 'note') {
    const t = views.get(g.node).text
    t.focus()
    placeCaret(t, e.clientX, e.clientY)
  }
  const moved = state.nodes[g.node]
  if (g.moved && g.kind === 'move' && moved?.type === 'note') draggedTilt(moved, g, e)
  if (g.moved && g.kind === 'move' && moved?.type === 'note' && !moved.url) {
    const target = underNote(moved)
    if (target) {
      stick(moved, target)
      front(target)
    } else unstick(moved)
  }
  if (g.moved && g.kind !== 'pan') commit({ kind: g.kind, node: g.node })
})
// A note pushed across the table by a finger turns as it goes: held off its
// middle, the part held leads and the rest trails behind (the turn is the
// cross of where it was held, from its middle, and the way it went). It
// settles at up to four degrees either way; a short nudge turns it only a
// little from how it lay (the whole turn once moved three squares or more).
function draggedTilt(n, g, e) {
  const v = views.get(n.id)
  const r = v.el.getBoundingClientRect()
  const hx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
  const hy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
  const dx = e.clientX - g.sx
  const dy = e.clientY - g.sy
  const len = Math.hypot(dx, dy)
  if (!len) return
  const turn = clamp((hx * dy - hy * dx) / len, -1, 1) * 4
  const was = n.tilt ?? (tabAt(n.id) - 0.5) * 6
  const k = Math.min(1, len / (sq(3) * cam.z))
  n.tilt = Math.round((was + (turn - was) * k) * 10) / 10
  v.el.style.setProperty('--tilt', `${n.tilt}deg`)
}
function placeCaret(t, x, y) {
  const pos = document.caretPositionFromPoint?.(x, y)
  const range = document.createRange()
  if (pos && t.contains(pos.offsetNode)) range.setStart(pos.offsetNode, pos.offset)
  else {
    range.selectNodeContents(t)
    range.collapse(false)
  }
  getSelection().removeAllRanges()
  getSelection().addRange(range)
}

// Text written straight onto the canvas: double-click empty canvas, or the
// text button (it lands in the middle of the screen).
// --------------------------------------------------------- along the trail
// [ goes back up the trail to the page this one was opened (or cut) from;
// ⌥→ goes down again, to what you came back from (or the newest page opened here).
const cameBackFrom = new Map()
function stepTrail(dir) {
  const here = focused || selected
  if (!here || !state.nodes[here]) return
  let to = null
  if (dir < 0) {
    to = state.edges.find(e => e.to === here && state.nodes[e.from])?.from
    if (to) cameBackFrom.set(to, here)
  } else {
    const down = state.edges.filter(e => e.from === here && state.nodes[e.to])
    const back = cameBackFrom.get(here)
    to = down.some(e => e.to === back) ? back : down.filter(e => e.kind === 'link').map(e => e.to).sort((a, b) => (state.nodes[b].created || 0) - (state.nodes[a].created || 0))[0]
  }
  if (!to) return
  select(to)
  focusNode(to, { toggle: false })
}

// ------------------------------------------------------------- sticky notes
// A note is a small sheet of paper. Stuck to a thing (a page, a clip, an
// image) it sits over that thing's corner and moves with it; dragged off, it
// lies loose on the table; dragged onto something, it sticks there. When the
// thing it was on is closed, the note stays, loose: nothing written is lost.
const NOTE_W = 200
const notesOn = id => Object.values(state.nodes).filter(n => n.type === 'note' && n.on === id)
function stick(note, target) {
  Object.assign(note, { on: target.id, dx: note.x - target.x, dy: note.y - target.y })
}
function unstick(note) {
  delete note.on
  delete note.dx
  delete note.dy
}
// keeps the notes on a thing with it as it moves or changes size
function carry(target) {
  for (const note of notesOn(target.id)) {
    note.x = target.x + Math.min(note.dx, target.w - 40)
    note.y = target.y + note.dy
    place(note)
  }
}
// what a note dropped here sticks to: the topmost thing under its middle
function underNote(note) {
  const cx = note.x + note.w / 2
  const cy = note.y + Math.min(note.h / 2, 30)
  return Object.values(state.nodes)
    .filter(n => n.type !== 'note' && cx >= n.x && cx <= n.x + n.w && cy >= n.y - 20 && cy <= n.y + n.h)
    .sort((a, b) => (b.z || 0) - (a.z || 0))[0]
}
canvas.addEventListener('dblclick', e => {
  if (!onEmptyCanvas(e)) return // a thing's own double-click
  // pressing a thing hands the pointer to the canvas (so it can be carried),
  // so a double-click on it lands here too: what's under the pointer decides
  const under = document.elementFromPoint(e.clientX, e.clientY)
  const root = under?.closest('.node')
  const id = root && [...views].find(([, v]) => v.el === root)?.[0]
  if (id) nodeDoubleClick({ target: under }, id)
})

// The canvas only moves by its camera. The browser would otherwise scroll it
// to bring a focused page into view (a click, a clip, a page focusing its
// own search box), shifting everything out from under the pointer.
for (const scroller of [canvas, document.documentElement, document.body]) {
  scroller.addEventListener('scroll', () => {
    if (scroller.scrollTop || scroller.scrollLeft) scroller.scrollTo(0, 0)
  })
}
addEventListener('scroll', () => {
  if (scrollX || scrollY) scrollTo(0, 0)
})

// ---------------------------------------------------------- scroll and pinch
// What the browser does, which all of this follows: it sends a scroll (the
// fingers' and the glide after) to what it began on, the canvas or one page's
// frame, and a page only while the pointer is over it.
// So a scroll goes to what it begins over, as a Mac's scroll goes to the
// window under the pointer, and is that's until it is over (the browser
// keeps a scroll, glide and all, with what it began on):
//   over a page: it scrolls the page (the page under the pointer takes it;
//     style.css).
//   anywhere else: it pans the mat. While the mat rolls, no page takes the
//     pointer (nor the keys), so scrolls one after another keep rolling it
//     over pages; once it has stopped (the glide's last pixel-or-two steps
//     are stopped: a still board to the eye), or the hand moves the pointer,
//     the page under the pointer takes the next.
//   zoomed far out (overview), where pages are pictures: it pans the mat.
// A pinch anywhere zooms the mat, about the pointer (so what it began on stays
// under it), and past a zoom limit springs back when it is over.
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  if (e.ctrlKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01), true)
  else panBy(e.deltaX, e.deltaY)
  scrolled(Math.hypot(e.deltaX, e.deltaY) > STOPPED || e.ctrlKey)
}, { passive: false })
const STOPPED = 2 // px a step: a glide this slow reads as a board come to rest
let scrollEnd = 0
function scrolled(moving) {
  if (!moving && !document.body.classList.contains('scrolling')) return
  document.body.classList.add('scrolling')
  if (!moving) return
  clearTimeout(scrollEnd)
  scrollEnd = setTimeout(scrollOver, STILL)
}
function scrollOver() {
  clearTimeout(scrollEnd)
  document.body.classList.remove('scrolling')
  hoverAtPointer()
  followKeys() // (the page now under the pointer has them)
  springBack()
}
// the hand moving the pointer (not the browser saying where it is now that
// things moved under it, which is no movement)
addEventListener('pointermove', e => {
  if ((e.movementX || e.movementY) && document.body.classList.contains('scrolling')) scrollOver()
}, { passive: true })

// Holding space pans from anywhere, even over pages.
let space = false
addEventListener('keydown', e => {
  if (e.code !== 'Space' || e.repeat || isEditing(e.target)) return
  e.preventDefault()
  space = true
  document.body.classList.add('space')
})
addEventListener('keyup', e => {
  if (e.code !== 'Space') return
  space = false
  document.body.classList.remove('space')
})
addEventListener('pointerdown', e => {
  if (!space) return
  e.preventDefault()
  e.stopPropagation()
  beginGesture(e, { kind: 'pan' })
}, true)

// ------------------------------------------------- what else is in a folder

// A slash in a page's address, pressed: what the folder before it holds, as
// a file explorer shows a folder: what the folder's own page links to under
// it (inject.js "places"), each one step in, and the page itself, marked. A
// click goes there (climb: the page there, if it is on the canvas, else
// beside). The folder's page is read as it is when it is on the canvas and
// loaded (what its scripts built included); otherwise the page pressed in
// fetches it, as text only. What a folder's page holds is kept for the
// session, so the list opens at once with what is kept, and fills in when the
// page has been read.
let placesOpen = null // { id, dir, el, at: its slash's place on the screen }
const folderPages = new Map() // a folder's address -> what its page links to under it (null: being read)
function showPlaces(id, slash) {
  closePlaces()
  const dir = slash.dataset.dir
  const menu = el('div', 'places')
  document.body.append(menu)
  placesOpen = { id, dir, el: menu, at: slash.getBoundingClientRect() }
  const n = state.nodes[id]
  const live = [n, pageAt(dir, n)].find(p => p && atPlace(p, dir) && views.get(p.id)?.docReady)
  const asker = live || (views.get(id)?.docReady && n)
  if (asker && (live || !folderPages.has(dir))) {
    if (!folderPages.get(dir)) folderPages.set(dir, null)
    post(asker.id, { type: 'places', folder: dir, live: !!live })
  }
  listPlaces()
}
function listPlaces() {
  const { id, dir, el: menu } = placesOpen
  const n = state.nodes[id]
  const held = folderPages.get(dir)
  const step = rest => rest.split(/[/?#]/)[0] // one step in: to the next slash
  const inside = new Map() // name -> address, one step in from `dir`
  for (const url of [...(held || []), n.url]) {
    if (!url.toLowerCase().startsWith(dir.toLowerCase())) continue
    const rest = url.slice(dir.length)
    const name = step(rest)
    if (!name) continue
    const folder = rest[name.length] === '/'
    const key = name + (folder ? '/' : '')
    if (!inside.has(key)) inside.set(key, dir + key)
  }
  const here = step(n.url.slice(dir.length))
  const scrolled = menu.scrollTop // (kept as rows come in)
  menu.replaceChildren()
  for (const [key, url] of [...inside].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
    const row = el('button', key.replace(/\/$/, '') === here ? 'here' : null, (() => { try { return decodeURIComponent(key) } catch { return key } })())
    row.title = addressOf(url)
    row.addEventListener('click', () => (closePlaces(), climb(id, url, false)))
    menu.append(row)
  }
  if (held === null) menu.append(el('div', 'remark', 'looking for more…'))
  else if (held === undefined) menu.append(el('div', 'remark', 'the page isn’t loaded'))
  else if (![...inside.keys()].some(key => key.replace(/\/$/, '') !== here)) menu.append(el('div', 'remark', 'nothing else listed here'))
  menu.scrollTop = scrolled
  // under its slash, and moved left and up by as much as it would pass the
  // window's edges (measured at the left, where nothing narrows it)
  menu.style.left = '0px'
  const { at } = placesOpen
  Object.assign(menu.style, {
    left: `${Math.round(Math.max(0, Math.min(at.left, innerWidth - menu.offsetWidth)))}px`,
    top: `${Math.round(Math.max(0, Math.min(at.bottom + 4, innerHeight - menu.offsetHeight)))}px`,
  })
}
function closePlaces() {
  placesOpen?.el.remove()
  placesOpen = null
}
addEventListener('pointerdown', e => placesOpen && !e.target.closest('.places, .sep') && closePlaces(), true)
addEventListener('keydown', e => e.key === 'Escape' && placesOpen && closePlaces(), true)
addEventListener('wheel', e => placesOpen && !e.target.closest?.('.places') && closePlaces(), { capture: true, passive: true }) // (a scroll over the list scrolls the list; one anywhere else puts it away)

// ------------------------------------------------------------------ keyboard

// A key press by name: 'c', '[', 'z', 'shift+z',
// A letter or digit as typed, or by the key it is on where ⌥ or ⇧
// changed what it types (⌥N types a tilde, ⇧2 an @); other characters as
// typed, ⇧ included (⌘+ is 'mod++'). inject.js names them the same way.
function keyName(e) {
  const on = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1].toLowerCase()
  const key = /^[a-z0-9]$/i.test(e.key) ? e.key.toLowerCase() : on || (e.key || '').toLowerCase() // (autofill's keydown has no key)
  const typed = key.length === 1 && !on
  return [(e.metaKey || e.ctrlKey) && 'mod', e.altKey && 'alt', e.shiftKey && !typed && 'shift', key].filter(Boolean).join('+')
}
// The canvas's commands. They work wherever the keys are: on the canvas, and
// in a page, which hands them over (inject.js; the canvas tells each page
// which they are). Where text is being typed (the find box, a note, a text
// field in a page) only those marked `typing` do: there ⌘Z undoes the typing
// and C types a C.
const COMMANDS = {
  // the tools are a key each, as at a desk: C the ✂, N a note, / where to go
  c: { run: () => cutWith(!cutting) },
  w: { run: () => writeWith(!writing) },
  'mod+k': { typing: true, run: from => linkFrom(from || selected) },
  n: { run: () => placeNote(!placingNote) },
  '/': { run: () => openBar() },
  f: { run: from => { const id = pageNear(from); if (id) focusNode(id) } }, // read it (F again: back)
  r: { run: from => { const id = pageNear(from); if (id) reload(id) } }, // load it again
  x: { run: from => { const id = (state.nodes[hovered] && hovered) || from || selected || pageNear(); if (id) close(id) } }, // put away what is under the pointer (Z brings it back)
  l: { run: from => { const id = pageNear(from); if (id) chooseAddress(id) } }, // its link, copied
  // ⌘+ ⌘− ⌘0 are the browser's zoom: here they zoom the canvas (else the
  // browser would scale the whole app, tools and all). Not on the keys sheet:
  // zooming is the trackpad's.
  'mod+=': { typing: true, run: () => zoomAt(innerWidth / 2, innerHeight / 2, 1.25) },
  'mod++': { typing: true, run: () => zoomAt(innerWidth / 2, innerHeight / 2, 1.25) },
  'mod+-': { typing: true, run: () => zoomAt(innerWidth / 2, innerHeight / 2, 0.8) },
  'mod+0': {
    typing: true,
    run: () => {
      const p = toWorld(innerWidth / 2, innerHeight / 2)
      animateCamera({ z: 1, x: innerWidth / 2 - p.x, y: innerHeight / 2 - p.y })
    },
  },
  // back and forward along the trail: [ ]
  '[': { run: () => stepTrail(-1) },
  ']': { run: () => stepTrail(1) },
  z: { run: () => undo() },
  'shift+z': { run: () => redo() },
  '?': { run: () => showKeys(document.querySelector('#keys').hidden) },
}
// L copies a page's link: its whole address, printed in its head and
// selected, as text is, shows what was copied. It can't be edited: a page's address is
// where it is (/ goes somewhere else). Choosing anything else, a click, or Esc
// lets it go.
let linked = null
function chooseAddress(id) {
  const n = state.nodes[id]
  const v = views.get(id)
  if (!v?.address) return
  letGoAddress()
  linked = id
  keysToCanvas() // (so it is copied here, and ⌘C copies it again, not something in the page)
  v.address.classList.add('chosen')
  v.address.textContent = (() => { try { return decodeURI(n.url) } catch { return n.url } })()
  const range = document.createRange()
  range.selectNodeContents(v.address)
  getSelection().removeAllRanges()
  getSelection().addRange(range)
  navigator.clipboard.writeText(n.url).then(() => toast('link copied'), () => document.execCommand('copy')) // (else as ⌘C would, below)
}
function letGoAddress() {
  const v = views.get(linked)
  const n = state.nodes[linked]
  linked = null
  if (!v?.address) return
  v.address.classList.remove('chosen')
  if (n) v.address.replaceChildren(...addressParts(n.url))
}
document.addEventListener('selectionchange', () => {
  if (linked && !views.get(linked)?.address.contains(getSelection().anchorNode)) letGoAddress()
})
// copied, it is the address itself (not as it reads, decoded)
addEventListener('copy', e => {
  const n = state.nodes[linked]
  if (!n || !e.clipboardData) return
  e.preventDefault()
  e.clipboardData.setData('text/plain', n.url)
  toast('link copied')
})
// The keys, on a sheet: ? shows it, ? again, Esc or a click anywhere puts it away.
function showKeys(on) {
  document.querySelector('#keys').hidden = !on
  if (on) keysToCanvas() // (so Esc, pressed with the keys in a page, reaches the sheet)
}
addEventListener('pointerdown', e => e.target.closest?.('#help') || showKeys(false), true)
document.querySelector('#help').addEventListener('click', () => showKeys(document.querySelector('#keys').hidden))
// what a page is told: each command's name, and whether it works while typing
const PAGE_KEYS = Object.fromEntries(Object.entries(COMMANDS).map(([name, c]) => [name, !!c.typing]))
addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey
  const command = COMMANDS[keyName(e)]
  if (command && (command.typing || !isEditing(e.target))) {
    e.preventDefault()
    return command.run()
  }
  if (e.target === input) return
  // ⌫ puts away what is selected, from the canvas only: never from inside a
  // page, where it is pressed meaning the page's own (Z brings it back)
  if ((e.key === 'Backspace' || e.key === 'Delete') && selected && !isEditing(e.target)) {
    e.preventDefault()
    return close(selected)
  }
  if (isEditing(e.target)) {
    if (e.key === 'Escape') {
      e.target.blur()
      keysTo(focused) // done writing: back to what you're reading
    }
    return
  }
  if (e.key === 'Escape' && !document.querySelector('#keys').hidden) return showKeys(false)
  if (e.key === 'Escape' && (cutting || placingNote || writing)) return cutWith(false), placeNote(false), writeWith(false) // a tool put down
  if (e.key === 'Escape' && linked) return getSelection().removeAllRanges()
})

// ------------------------------------------------------- messages from frames

// What stands for something you did in a page (following a link, a
// cut, a copy, dragging something out) is taken only from the page you are
// doing it in, while you do it: the canvas is active (a click or key in a page
// activates its ancestors too, per HTML: for about 5 s in Chrome and Safari;
// a page's script acting on its own has none), and the page has the keys (a
// press in a page gives it them: see inject.js). So a click elsewhere doesn't
// let another page act. (A drag that only passes over a page carries nothing:
// that is heard any time.)
const byYou = d => ['open', 'clip', 'copied'].includes(d.type) || (d.type === 'drag' && !!(d.url || d.img || d.text))
// which thing a message came from: its frame's window, remembered once found
const senders = new WeakMap() // window -> node id
addEventListener('message', e => {
  const d = e.data
  if (!d || d.cb !== 1 || typeof d.type !== 'string') return
  let id = senders.get(e.source) ?? null
  if (!id || views.get(id)?.frame?.contentWindow !== e.source) {
    id = null
    for (const [nid, v] of views) if (v.frame?.contentWindow === e.source) id = nid
    if (id) senders.set(e.source, id)
  }
  const n = id && state.nodes[id]
  if (!n) return
  const v = views.get(id)
  if (byYou(d) && !(navigator.userActivation?.isActive && document.activeElement === v.frame)) return

  switch (d.type) {
    case 'meta': {
      if (n.type !== 'page' || !webOnly(d.url)) break
      if (d.player?.src && /^https:/.test(d.player.src)) {
        showPlayer(id, d)
        break
      }
      // the page's own history, to know whether it went somewhere within itself
      if (v.history.at(-2) === d.url) v.history.pop()
      else if (v.history.at(-1) !== d.url) v.history.push(d.url)
      n.url = d.url
      // where it says it is, when that is its own path (which of its `?` matters);
      // one naming another path or site (page 2 calling itself page 1, a copy
      // naming the original) is a claim about another place, not this one
      n.canonical = d.canonical && webOnly(d.canonical) && samePlace(noQuery(d.canonical), noQuery(d.url)) ? d.canonical : undefined
      const into = state.edges.find(e => e.to === id && e.kind === 'link' && !e.landed)
      if (into) into.landed = d.url // where its link led (openBeside: is it still there)
      if (unsure.has(id)) settle(id)
      n.title = d.title || n.title
      n.favicon = d.favicon || n.favicon
      if (COLOUR.test(d.bg)) n.bg = d.bg
      paintTab(n, v)
      updateName(id)
      setLoading(id, false)
      if (!v.docReady) {
        v.docReady = true
        putYoursBack(id)
        teach('beside', '⌘-click opens without going · [ goes back')
        if (v.seek) post(id, { type: 'find', pattern: v.seek }) // words chosen in /, in place of where it was
        else if (v.restored && (n.sx || n.sy)) post(id, { type: 'scroll-to', x: n.sx || 0, y: n.sy || 0 })
        v.restored = false
        awake(id, !!v.seek)
        v.seek = null
        markTaken(id)
      }
      save()
      break
    }
    case 'text': // what it says, for /
      v.pageText = { url: d.url, text: String(d.text) }
      break
    case 'hello': // a page starting is told the canvas's commands, which it hands over when pressed in it
      v.heard = v.listening = true
      if (cutting) post(id, { type: 'clip-start', quiet: true }) // (the ✂ in hand: this page shows what to cut too)
      if (writing) post(id, { type: 'write', on: true }) // (the pencil in hand: this page is paper too)
      post(id, { type: 'keys', keys: PAGE_KEYS })
      if (id === focused) keysTo(id) // the page you're reading, arrived: the keys it was given while loading
      break
    case 'navigating':
      v.docReady = false
      v.el.classList.remove('cutting') // (the page's ✂ goes with it)
      // a folder's page it was still reading, which it won't answer: asked again next time
      for (const [folder, urls] of folderPages) if (urls === null && folder.startsWith(`${new URL(n.url).origin}/`)) folderPages.delete(folder)
      setLoading(id, true)
      break
    case 'took-focus': {
      // a page took the keys without a press in it: they go back where they
      // were (the find box being typed in, the note or page selected, else the canvas)
      const owner = selected || focused
      if (!bar.hidden) input.focus({ preventScroll: true })
      else if (owner !== id) views.get(owner)?.text ? views.get(owner).text.focus({ preventScroll: true }) : keysTo(owner)
      break
    }
    case 'cutting':
      v.el.classList.toggle('cutting', !!d.on)
      // the ✂ put down in a page is put down everywhere; after a cut it is still in hand
      if (!d.on && cutting) d.why === 'cut' ? post(id, { type: 'clip-start', quiet: true }) : d.why === 'put-down' && cutWith(false)
      break
    case 'touch':
      touch(id)
      showKeys(false) // (a press in a page, as one on the canvas)
      if (!gesture) releaseHolds()
      if (focused && focused !== id) endFocus()
      select(id)
      front(id)
      if (Object.keys(state.nodes).length) closeBar()
      break
    case 'snapshot':
      stillFrom(id, d)
      break
    case 'copied':
      collect(id, d.text)
      break
    case 'typing':
      typingIn = d.on ? id : typingIn === id ? null : typingIn
      break
    case 'holding':
      holdingIn = id
      break
    case 'show-piece':
      if (!state.nodes[d.child]) break
      select(d.child)
      reveal(d.child)
      pulse(d.child)
      break
    case 'yours':
      if (!writing || n.original || !d.changes || typeof d.changes !== 'object') break
      n.edits = { ...n.edits, ...Object.fromEntries(Object.entries(d.changes).filter(([k, html]) => /^[\d.]*$/.test(k) && typeof html === 'string')) }
      updateName(id)
      save()
      break
    case 'places': {
      // what a folder's page links to under it (a page tells only of its own
      // site; a page script from an older add-on doesn't say which folder:
      // the one whose list is open)
      const folder = d.folder ?? placesOpen?.dir
      if (typeof folder !== 'string' || !folder.startsWith(`${new URL(n.url).origin}/`)) break
      folderPages.set(folder, Array.isArray(d.urls) ? d.urls.filter(u => typeof u === 'string') : [])
      if (placesOpen?.dir === folder) listPlaces()
      break
    }
    case 'media':
      d.playing ? playing.add(id) : playing.delete(id)
      break
    case 'scroll':
      Object.assign(n, { sx: d.x, sy: d.y })
      save()
      break
    case 'open':
      openBeside(id, d)
      break
    case 'zoom': {
      const p = Number.isFinite(d.x) && Number.isFinite(d.y) ? (w => toScreen(w.x, w.y))(frameToWorld(id, d.x, d.y)) : pointerAt || { x: innerWidth / 2, y: innerHeight / 2 }
      zoomAt(p.x, p.y, Math.exp(-d.dy * 0.01), true)
      scrolled(false)
      break
    }
    case 'key': // one of the canvas's commands, pressed in the page (a press: not the page's own script)
      if (!Object.hasOwn(COMMANDS, d.key) || !navigator.userActivation?.isActive) break
      COMMANDS[d.key].run(id) // (the page it was pressed in is where it acts; what's selected stays as you chose)
      break
    case 'clip':
      makeClip(id, d)
      break
    case 'size':
      if (n.type === 'clip' && d.h > 0 && Math.abs(d.h - n.h) > 1) {
        n.h = d.h
        place(n)
        drawEdges()
        save()
      }
      break
    case 'drag':
      if (d.url || d.img || d.text) dragging = { from: id, ...d }
      document.body.classList.add('dragging')
      break
    case 'dragend':
      setTimeout(() => {
        document.body.classList.remove('dragging')
        dragging = null
      }, 60)
      break
  }
})

// Letting go of ⌥ while the canvas has the keys: the page holding a frame lets go too.
let holdingIn = null
addEventListener('keyup', e => {
  if (e.key !== 'Alt' || !holdingIn) return
  post(holdingIn, { type: 'let-go' })
  holdingIn = null
})

// ----------------------------------------------------- dropping and pasting

let dragging = null // what is being dragged out of a page, as that page reported it
addEventListener('dragenter', () => document.body.classList.add('dragging'))
addEventListener('dragleave', e => {
  if (!e.relatedTarget && !dragging) document.body.classList.remove('dragging')
})
// Pages stop taking the pointer only while something is held (space, a
// drag, a move or resize). If the end of that is missed (the key or button
// was released over a page, or the window lost focus), any later pointer
// movement or scroll in the canvas ends it, so pages never stay dead.
function releaseHolds() {
  if (gesture) return
  space = false
  dragging = null
  document.body.classList.remove('space', 'dragging', 'busy', 'panning')
}
addEventListener('blur', releaseHolds)
// A press in a page (the canvas sees only its keys leave for the page's
// frame): that page is the one picked, as a click on its name picks it.
// Unless nothing in it hands the keys over (a page that couldn't load):
// they come back, so X and the rest still work.
addEventListener('blur', () => setTimeout(() => {
  const f = document.activeElement
  if (f?.tagName !== 'IFRAME' || !document.hasFocus()) return
  const id = f.closest('.node')?.dataset.id
  const v = views.get(id)
  if (!v || v.frame !== f) return
  if (state.nodes[id].type === 'page' && !v.listening) keysToCanvas()
  else if (navigator.userActivation?.isActive) select(id), front(id)
}))
addEventListener('pointermove', e => {
  if (!e.buttons && !space) releaseHolds()
}, { passive: true })
addEventListener('pointercancel', () => {
  gesture = null
  releaseHolds()
})
addEventListener('dragover', e => {
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
})
addEventListener('drop', e => {
  e.preventDefault()
  document.body.classList.remove('dragging')
  const info = dragging || {}
  dragging = null
  let { url, img, text } = info
  const dt = e.dataTransfer
  if (!url && !img && !text && dt) {
    const file = [...dt.files].find(f => f.type.startsWith('image/'))
    if (file) return addImageFile(file, toWorld(e.clientX, e.clientY))
    const uri = dt.getData('text/uri-list').split('\n').find(l => l && !l.startsWith('#'))
    const plain = dt.getData('text/plain').trim()
    const src = /<img[^>]+src="([^"]+)"/i.exec(dt.getData('text/html'))?.[1]
    if (src && !uri) img = src
    else if (uri) url = uri
    else if (looksLikeUrl(plain)) url = toUrl(plain)
    else text = plain
  }
  const p = toWorld(e.clientX, e.clientY)
  const from = info.from && state.nodes[info.from] ? info.from : null
  const fromUrl = from ? state.nodes[from].url : undefined
  let node
  if (webOnly(url)) {
    node = addNode({ type: 'page', url, title: info.label || '', x: Math.round(p.x - 60), y: Math.round(p.y - 12), ...pageSize() })
    if (from) {
      addEdge({ from, to: node.id, kind: 'link', url, fromUrl })
      post(from, { type: 'track', child: node.id, url, link: true })
    }
  } else if (img) {
    node = addNode({ type: 'image', src: img, url: fromUrl, x: Math.round(p.x - 120), y: Math.round(p.y - 80), w: 240, h: 160 })
    if (from) addEdge({ from, to: node.id, kind: 'clip', fromUrl })
  } else if (text) {
    node = addNode({ type: 'note', text, url: fromUrl, x: Math.round(p.x - 140), y: Math.round(p.y - 30), w: 320, h: 80 })
    if (from) addEdge({ from, to: node.id, kind: 'clip', fromUrl })
  }
  if (!node) return
  appear(node.id)
  select(node.id)
  commit({ kind: 'drop', node: node.id, as: node.type, url: node.url || node.src, from: from || undefined })
})

// Paste a link, image or text onto the canvas, where the pointer is.
let pointerAt = null
addEventListener('pointermove', e => (pointerAt = { x: e.clientX, y: e.clientY }), { passive: true })
addEventListener('paste', e => {
  if (isEditing(e.target) || !e.clipboardData) return
  e.preventDefault()
  const at = pointerAt || { x: innerWidth / 2, y: innerHeight / 2 }
  const p = toWorld(at.x, at.y)
  const file = [...e.clipboardData.files].find(f => f.type.startsWith('image/'))
  if (file) return addImageFile(file, p)
  const text = e.clipboardData.getData('text/plain').trim()
  if (!text) return
  const node = looksLikeUrl(text)
    ? addNode({ type: 'page', url: toUrl(text), title: '', ...spotFree(p.x - pageSize().w / 2, p.y - pageSize().h / 3, pageSize(), PLACE.room) })
    : addNode({ type: 'note', text, x: Math.round(p.x - 20), y: Math.round(p.y - 20), w: 280, h: 60 })
  appear(node.id)
  select(node.id)
  closeBar(true)
  if (node.type === 'page') focusNode(node.id, { toggle: false })
  commit({ kind: 'paste', node: node.id, as: node.type, url: node.url, text: node.text?.slice(0, 200) })
})
// Images from the clipboard or Finder are stored in the canvas, scaled down.
function addImageFile(file, p) {
  const img = new Image()
  img.onload = () => {
    const scale = Math.min(1, 1400 / img.naturalWidth)
    const c = document.createElement('canvas')
    c.width = Math.round(img.naturalWidth * scale)
    c.height = Math.round(img.naturalHeight * scale)
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    URL.revokeObjectURL(img.src)
    const w = Math.min(420, c.width)
    const node = addNode({ type: 'image', src: c.toDataURL('image/webp', 0.86), sized: true, x: Math.round(p.x - 20), y: Math.round(p.y - 20), w, h: Math.round((w * c.height) / c.width) })
    appear(node.id)
    select(node.id)
    closeBar(true)
    commit({ kind: 'paste', node: node.id, as: 'image' })
  }
  img.src = URL.createObjectURL(file)
}

// ------------------------------------------------------------- the open bar

function setupBar() {
  const heads = bar.querySelector('.heads')
  heads.append(el('div', 'lead', 'or start somewhere:'))
  for (const [label, url] of TRAILHEADS) {
    const b = el('button', null, label)
    b.addEventListener('click', () => go(url))
    heads.append(b)
  }
  input.addEventListener('input', showFinds)
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      choose(chosen + (e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      finds[chosen]?.go()
    } else if (e.key === 'Escape') {
      closeBar()
      keysTo(focused) // back to what you're reading
    }
  })
  input.addEventListener('blur', () =>
    setTimeout(() => {
      if (document.activeElement !== input && Object.keys(state.nodes).length) closeBar()
    }, 120),
  )
  // the tools, each the same as its key, on what the key would act on
  for (const b of document.querySelectorAll('#tools [data-key]')) b.addEventListener('click', () => COMMANDS[b.dataset.key].run(selected))
  $('#reset').addEventListener('click', reset)
  $('#sound').addEventListener('click', () => setSound(!soundOn))
  $('#sound').classList.toggle('off', !soundOn)
  $('#sound').title = soundOn ? 'sounds on' : 'sounds off'
}
function go(text) {
  input.value = ''
  const c = toWorld(innerWidth / 2, innerHeight / 2)
  // a place already on the canvas: you go to it (closed into a slip: it opens there again)
  const url = toUrl(text)
  const there = pageAt(url, { x: c.x, y: c.y, w: 0, h: 0 })
  const slip = !there && Object.values(state.nodes).find(n => n.type === 'ghost' && atPlace(n, url))
  if (there || slip) {
    closeBar(true)
    return there ? goToPage(there.id) : reopen(slip.id)
  }
  // a new walk: in the middle of what you see if that is free, else in the
  // nearest space a page's width clear of everything (forty times the gap
  // between pages of a walk), so it starts a cluster of its own and doesn't
  // read as part of the walk beside it
  const node = addNode({ type: 'page', url, title: '', ...spotFree(c.x - pageSize().w / 2, c.y - pageSize().h / 2, pageSize(), Math.max(PLACE.gap, pageSize().w)) })
  appear(node.id)
  select(node.id)
  closeBar(true)
  focusNode(node.id, { toggle: false })
  commit({ kind: 'open', node: node.id, url: node.url, typed: text.trim() })
}
function openBar() {
  bar.hidden = false
  bar.classList.toggle('linking', !!linking)
  input.placeholder = linking ? 'link these words to…' : 'go somewhere'
  bar.classList.toggle('home', !Object.keys(state.nodes).length)
  input.focus()
  input.select()
  showFinds()
}

// ---------------------------------------------------- finding anything (/)
// One box: what you type is matched against everything on the canvas (names,
// addresses, the link words that led to a page, notes, the text of clips),
// then against the words inside its pages, and Enter flies there. With
// nothing typed it shows where you were last. The last row is always the
// web: the address typed, or a small-web search.
const KIND = { page: 'page', clip: 'clip', note: 'note', image: 'image', embed: 'player' }
let finds = []
let chosen = 0
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// What was typed, as a page may have it written: in any case, with any space
// between its words, straight or curly quotes, from the start of a word.
const typedIn = q => new RegExp(`(?<![\\p{L}\\p{N}])${q.trim().split(/\s+/).map(w => escRe(w).replace(/'/g, "['‘’]").replace(/"/g, '["“”]')).join('\\s+')}`, 'iu')
// What a page says (the live page's words, or its sleeping copy's), while it
// is still at the address it said them at.
const textOf = n => (t => (t && sameDoc(t.url, n.url) ? t.text : ''))(views.get(n.id)?.pageText)
// A thing's name: its own words (a note's, what a clip or a picture says),
// else its page's title or address. The page a piece came from is where it
// is from: still found by, after its name.
function words(n) {
  const via = state.edges.find(e => e.to === n.id && e.linkText)?.linkText || ''
  const where = n.url ? addressOf(n.url) : ''
  const own = n.type === 'page' ? '' : n.text || ''
  return { name: own || n.title || where, rest: [where, via, own && (n.title || '')].join(' ') }
}
// what can be gone to: what is on the canvas (while it starts, what it keeps isn't yet)
const shown = () => Object.values(state.nodes).filter(n => views.has(n.id))
// Things found, best first: { n, hit } (hit: where in a page's words, for those found only there).
function findOnCanvas(q) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const typed = typedIn(q)
  // An address typed is a place: the page at it comes before everything that
  // has the words (a page further in, a note that mentions it). Its fragment
  // doesn't matter, nor its scheme when none was typed.
  const bare = !/^https?:\/\//i.test(q)
  const asTyped = url => (a => (bare ? a.replace(/^http:\/\//, '') : a))(addressOf(url.split('#')[0]))
  const place = looksLikeUrl(q) && asTyped(toUrl(q))
  const at = []
  const scored = []
  const inText = [] // found only in a page's words: after everything found by its name, address, notes
  for (const n of shown()) {
    const recent = (n.seen || n.created || 0) / 1e13
    if (place && n.type === 'page' && asTyped(n.url) === place) {
      at.push({ n, score: recent })
      continue
    }
    const { name, rest } = words(n)
    const nameL = name.toLowerCase()
    const all = `${nameL} ${rest.toLowerCase()}`
    if (!terms.every(t => all.includes(t))) {
      const text = textOf(n)
      const m = text && typed.exec(text)
      if (m) inText.push({ n, score: recent, hit: { text, at: m.index, length: m[0].length } })
      continue
    }
    // in the name beats elsewhere; at the start of a word beats inside one
    let score = 0
    for (const t of terms) score += nameL.includes(t) ? (new RegExp(`(^|\\W)${escRe(t)}`).test(nameL) ? 3 : 2) : 1
    scored.push({ n, score: score + recent })
  }
  const best = list => list.sort((a, b) => b.score - a.score)
  return [...best(at), ...best(scored), ...best(inText)]
}
function showFinds() {
  const q = input.value.trim()
  const list = bar.querySelector('.finds')
  const things = q ? findOnCanvas(q) : shown().filter(n => n.seen).sort((a, b) => b.seen - a.seen).map(n => ({ n }))
  // the same page in two places is one row (two would look the same): it goes to the nearer one
  const centre = toWorld(innerWidth / 2, innerHeight / 2)
  const away = n => Math.hypot(n.x + n.w / 2 - centre.x, n.y + n.h / 2 - centre.y)
  const rows = new Map()
  for (const f of things) {
    const key = f.n.type === 'page' ? addressOf(f.n.url) : f.n.id
    if (!rows.has(key) || away(f.n) < away(rows.get(key).n)) rows.set(key, f)
  }
  finds = [...rows.values()].slice(0, 7).map(({ n, hit }) => ({ n, hit, go: () => (travel(n.id), hit && seek(n.id, typedIn(q))) }))
  if (linking) finds = finds.filter(f => f.n.type === 'page' && f.n.id !== linking).map(f => ({ ...f, go: () => ((l => (closeBar(true), linkWords(l, f.n.url, f.n.id)))(linking)) }))
  const bang = bangOf(q)
  if (bang && !bangs) loadBangs().then(list => ((bangList = list), showFinds()))
  const known = bang && bangList[bang[1].toLowerCase()]
  const label = looksLikeUrl(q) ? `go to ${q}` : known ? (bang[2] ? `${known[1]}: “${bang[2]}”` : `go to ${known[1]}`) : `search “${q}”`
  if (q && linking) finds.push({ web: true, go: () => (l => (closeBar(true), linkWords(l, toUrl(q))))(linking), label: looksLikeUrl(q) ? `link to ${q}` : `link to a search for “${q}”` })
  else if (q) finds.push({ web: true, go: () => (bang && !bangs ? loadBangs().then(list => ((bangList = list), go(q))) : go(q)), label })
  list.replaceChildren(...finds.map((f, i) => {
    const row = el('button', 'find')
    if (f.web) row.append(el('span', 'glyph', looksLikeUrl(q) ? '↗' : '⌕'), el('span', 'name', f.label))
    else {
      const { name } = words(f.n)
      const mark = f.n.favicon && f.n.type !== 'note' ? Object.assign(el('img', 'fav'), { src: f.n.favicon, onerror() { this.replaceWith(el('span', 'glyph', '·')) } }) : el('span', 'glyph', f.n.type === 'note' ? '✎' : f.n.type === 'clip' ? '✂' : '·')
      row.append(mark, el('span', 'name', name.replace(/\s+/g, ' ').slice(0, 90)), whereOf(f.n))
      if (f.hit) row.append(inContext(f.hit))
    }
    row.addEventListener('pointerenter', () => choose(i))
    row.addEventListener('mousedown', e => e.preventDefault()) // keep the typing where it is
    row.addEventListener('click', () => f.go())
    return row
  }))
  list.classList.toggle('recent', !q && finds.length > 0)
  choose(0)
}
// Words found in a page, in their sentence: from where it starts if that is
// near, else from a few words before them, so they come early in the line
// (a third of it at most), then on to the end of what the line shows.
const LINE = 90 // characters a row's line holds
function inContext({ text, at, length }) {
  const before = text.slice(Math.max(0, at - LINE / 3), at)
  // where the sentence starts: after a line break, or a stop and a capital (not "e.g. this")
  const start = Math.max(before.lastIndexOf('\n') + 1, ...[...before.matchAll(/[.!?]\s+(?=\p{Lu})/gu)].map(m => m.index + m[0].length))
  const lead = start ? before.slice(start) : at > LINE / 3 ? `…${before.replace(/^\S*\s?/, '')}` : before
  const said = el('span', 'said', lead.replace(/\s+/g, ' ').trimStart())
  said.append(el('mark', null, text.slice(at, at + length).replace(/\s+/g, ' ')), text.slice(at + length, at + length + LINE).split('\n')[0].replace(/\s+/g, ' '))
  return said
}
// what kind of thing it is, and its whole address
function whereOf(n) {
  const where = el('span', 'where', `${KIND[n.type] || ''}${n.url ? ' · ' : ''}`)
  if (n.url) where.append(...addressParts(n.url))
  return where
}
function choose(i) {
  if (!finds.length) return
  chosen = (i + finds.length) % finds.length
  bar.querySelectorAll('.find').forEach((r, j) => r.classList.toggle('chosen', j === chosen))
}
function travel(id) {
  input.value = ''
  closeBar(true)
  select(id)
  front(id)
  focusNode(id, { toggle: false })
}
// Words found in a page: it brings them to its middle and marks them, as a
// link to words in a page (#:~:text=) does; a page that is asleep or still
// loading does it as soon as it's ready.
function seek(id, typed) {
  const v = views.get(id)
  if (v?.docReady) post(id, { type: 'find', pattern: typed.source })
  else if (v) v.seek = typed.source
}
function closeBar(force) {
  if (force || Object.keys(state.nodes).length) bar.hidden = true
  if (bar.hidden) linking = null
}
function refreshChrome() {
  if (!Object.keys(state.nodes).length) openBar()
  // things arrived: the empty canvas's start box
  // goes, unless something is being typed in it
  else if (!bar.hidden && bar.classList.contains('home') && !input.value) closeBar()
}

// -------------------------------------------------------------------- start

setupBar()
const ready = start()
async function start() {
  // Starting waits for storage, and what you do meanwhile (typing opens the
  // bar) is a step from the canvas as it starts.
  lastSnap = snapshot()
  // the heavy content kept in IndexedDB comes back first
  const held = Object.values(state.nodes).filter(n => n.held)
  const contents = await Promise.all(held.map(n => idb('content', 'readonly', s => s.get(n.id)).catch(() => null)))
  held.forEach((n, i) => {
    if (!contents[i]) return
    heavyContent.set(n.id, contents[i])
    heavy(n)
  })
  for (const node of Object.values(state.nodes)) if (lost(node)) delete state.nodes[node.id]
  state.edges = state.edges.filter(e => state.nodes[e.from] && state.nodes[e.to])
  lastSnap = snapshot() // (less what can't be shown)
  const pages = Object.values(state.nodes).filter(n => n.type === 'page')
  const copies = await Promise.all(pages.map(n => idb('stills', 'readonly', s => s.get(copyKey(n.id))).catch(() => null)))
  pages.forEach((n, i) => copies[i]?.url === n.url && keptCopies.set(n.id, copies[i]))
  await addonReady // pages can be shown (see the add-on)
  teach('keys', '? shows the keys')
  // Each thing on its own: one that can't be shown (an unforeseen bug, or
  // data no check above knows) is left out, with a warning, and the rest start.
  const before = Object.keys(state.nodes).length
  restoring = true
  for (const node of Object.values(state.nodes)) {
    if (views.has(node.id)) continue // (what was made meanwhile is there already)
    try {
      mount(node)
    } catch (err) {
      console.warn('not shown:', node.type, node.id, err)
      unmount(node.id)
      delete state.nodes[node.id]
    }
  }
  restoring = false
  for (const node of Object.values(state.nodes)) if (node.type === 'note') place(node) // one layout for all of them
  if (Object.keys(state.nodes).length < before) {
    state.edges = state.edges.filter(e => state.nodes[e.from] && state.nodes[e.to])
    lastSnap = snapshot() // (less what couldn't be shown)
  }
  keptCopies.clear()
  applyCamera()
  drawEdges()
  refreshChrome()
  tend() // what's in view wakes now, behind its copy
  forgetCopies()
}
