/**
 * 정적 둘레길 · 트랙 자료 받기 — geo/client/geo-store.js · transit/client/transit-store.js와
 * 같은 규칙을 따르는 브라우저 ES 모듈(의존성 없음).
 * 앱은 원본(공공데이터포털 · 산림청 · 지자체)이 아니라 trail 저장소의 catalog.json과 거기 적힌 파일만 받는다.
 *
 *   import { createTrailStore } from './trail-store.js';
 *   const trail = createTrailStore({
 *     base: TRAIL_BASE,                         // 자료 저장소 주소(catalog.json이 있는 곳, GitHub Pages)
 *     getMode: () => settings.mapPrefetch,      // 'wifi' | 'always' | 'never' | null
 *   });
 *   const routes = await trail.routes('kr');             // 전국 길(테마) 마스터
 *   const courses = await trail.courses('kr');           // 전국 코스 메타데이터
 *   const idx = await trail.trackIndex('kr');            // 시도별 트랙 팩 색인
 *   const seoul = await trail.tracks('kr', '11');        // 서울 트랙 좌표 + 고도(lazy)
 *   trail.want([{ country: 'kr', allTracks: true }]);    // Wi-Fi에서 전체 트랙 오프라인 미리 받기
 *   const st = await trail.prefetchState();
 *   await trail.downloadNow();
 *   await trail.usage(); await trail.remove('kr');
 *
 * 저장: Cache Storage(trail-v1). 파일마다 받은 판(hash)을 응답 머리에 함께 적고, 쓸 때 목록의 hash와 맞춘다.
 * 받은 파일은 SHA-256 앞 16자리가 목록과 같을 때만 저장한다(중간에 끊긴 파일 · 다른 판이 섞이지 않게).
 */

export const CACHE_NAME = 'trail-v1';
const H_HASH = 'x-trail-hash';
const H_BYTES = 'x-trail-bytes';
const H_SAVED = 'x-trail-saved';
const HOUR = 3600 * 1000;

export function prefetchPolicy({ mode = null, connection, pc = false } = {}) {
  const type = connection?.type;
  if (connection?.saveData) return { auto: false, reason: 'save-data', offer: true };
  if (mode === 'never') return { auto: false, reason: 'never', offer: true };
  if (type === 'none') return { auto: false, reason: 'offline' };
  if (mode === 'always') return { auto: true, reason: 'always' };
  if (type === 'wifi' || type === 'ethernet') return { auto: true, reason: 'wifi' };
  if (type === 'cellular' || type === 'bluetooth' || type === 'wimax') return { auto: false, reason: 'metered', offer: true };
  if (pc) return { auto: true, reason: 'pc' };
  if (mode === 'wifi') return { auto: false, reason: 'unknown-wifi', offer: true };
  return { auto: false, reason: 'unknown', ask: true, offer: true };
}

export function detectPC(nav = globalThis.navigator, mm = globalThis.matchMedia) {
  if (typeof nav?.userAgentData?.mobile === 'boolean') return !nav.userAgentData.mobile;
  return mm ? !mm('(pointer: coarse)').matches : false;
}

export async function sha16(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const packHash = (m) => sha16(m.files.map((f) => `${f.file}:${f.hash}`).join('\n'));

export class TrailNotReady extends Error {
  constructor(cc) {
    super(`${cc}: 둘레길 자료 준비 안 됨`);
    this.code = 'not-ready';
    this.country = cc;
  }
}

export function createTrailStore({
  base,
  getMode = () => null,
  cacheName = CACHE_NAME,
  fetchImpl = (...a) => fetch(...a),
  cachesImpl = globalThis.caches,
  connection = globalThis.navigator?.connection,
  pc = detectPC(),
  catalogMaxAgeMs = 12 * HOUR,
  retryAfterMs = 30 * 1000,
  memoryMaxBytes = 24 * 1024 * 1024,
  onlineTarget = globalThis,
  onChange = () => {},
} = {}) {
  if (!base) throw new Error('base(자료 저장소 주소)가 없습니다');
  const root = new URL(base, globalThis.location?.href).href.replace(/\/?$/, '/');
  const urlOf = (p) => new URL(p, root).href;
  const pathOf = (url) => url.slice(root.length).replace(/\?.*$/, '');

  let catalog = null;
  let catalogAt = 0;
  let catalogLoading = null;
  const manifests = new Map();
  const mem = new Map();
  let memBytes = 0;
  const loading = new Map();
  const failed = new Map();
  let wants = [];
  let running = null;
  let forced = false;
  let abort = null;
  let boost = null;
  let timer = null;
  let persisted = false;
  const progress = { done: 0, total: 0, bytes: 0, errors: [] };

  const open = () => cachesImpl.open(cacheName);
  const policy = () => prefetchPolicy({ mode: getMode(), connection, pc });
  const dec = (buf) => new TextDecoder().decode(buf);
  const stored = (buf, head = {}) =>
    new Response(buf, { headers: { 'content-type': 'application/json', [H_SAVED]: new Date().toISOString(), [H_BYTES]: String(buf.byteLength), ...head } });

  function getCatalog({ force = false } = {}) {
    if (catalog && !force && Date.now() - catalogAt < catalogMaxAgeMs) return Promise.resolve(catalog);
    catalogLoading ??= (async () => {
      const c = await open();
      try {
        const res = await fetchImpl(urlOf('catalog.json'), { cache: 'no-cache' });
        if (!res.ok) throw new Error(`catalog.json: HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        catalog = JSON.parse(dec(buf));
        catalogAt = Date.now();
        await c.put(urlOf('catalog.json'), stored(buf));
      } catch (err) {
        const hit = await c.match(urlOf('catalog.json'));
        if (!hit) throw err;
        catalog = await hit.json();
        catalogAt = Date.now() - catalogMaxAgeMs + 60 * 1000;
      }
      return catalog;
    })().finally(() => { catalogLoading = null; });
    return catalogLoading;
  }

  async function get(path, hash, init) {
    const res = await fetchImpl(`${urlOf(path)}?v=${hash}`, init);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.arrayBuffer();
  }

  async function sameHash(path, hash, buf) {
    const got = await sha16(buf);
    if (got !== hash) throw new Error(`${path}: 받은 파일이 목록과 다릅니다(${got} ≠ ${hash})`);
  }

  function obtain(path, hash, check, use) {
    const key = `${path}?v=${hash}`;
    if (!loading.has(key)) {
      const p = (async () => {
        const c = await open();
        const url = urlOf(path);
        const hit = await c.match(url);
        if (hit && hit.headers.get(H_HASH) === hash) return use(await hit.arrayBuffer());
        const f = failed.get(path);
        if (f && Date.now() - f.at < retryAfterMs) {
          if (!hit) throw f.err;
        } else {
          try {
            const buf = await get(path, hash);
            await check(buf);
            await c.put(url, stored(buf, { [H_HASH]: hash }));
            failed.delete(path);
            onChange({ type: 'saved', path });
            return use(buf);
          } catch (err) {
            failed.set(path, { at: Date.now(), err });
            if (!hit) throw err;
          }
        }
        return hit.json();
      })().finally(() => loading.delete(key));
      loading.set(key, p);
    }
    return loading.get(key);
  }

  function forget(path) {
    const old = mem.get(path);
    if (old) {
      mem.delete(path);
      memBytes -= old.bytes;
    }
  }

  function keep(path, hash, buf) {
    const data = JSON.parse(dec(buf));
    forget(path);
    if (buf.byteLength <= memoryMaxBytes / 4) {
      mem.set(path, { hash, data, bytes: buf.byteLength });
      memBytes += buf.byteLength;
      for (const [k, v] of mem) {
        if (memBytes <= memoryMaxBytes) break;
        mem.delete(k);
        memBytes -= v.bytes;
      }
    }
    return data;
  }

  function load(path, hash) {
    const m = mem.get(path);
    if (m?.hash === hash) {
      mem.delete(path);
      mem.set(path, m);
      return Promise.resolve(m.data);
    }
    return obtain(path, hash, (buf) => sameHash(path, hash, buf), (buf) => keep(path, hash, buf));
  }

  function manifestOf(entry) {
    const known = manifests.get(entry.manifest);
    if (known?.hash === entry.hash) return Promise.resolve(known.m);
    return obtain(
      entry.manifest,
      entry.hash,
      async (buf) => {
        if ((await packHash(JSON.parse(dec(buf)))) !== entry.hash) {
          throw new Error(`${entry.manifest}: 자료 목록(catalog.json)과 맞지 않습니다`);
        }
      },
      (buf) => {
        const m = JSON.parse(dec(buf));
        manifests.set(entry.manifest, { hash: entry.hash, m });
        return m;
      },
    );
  }

  const dirOf = (entry) => entry.manifest.replace(/manifest\.json$/, '');

  async function countryEntry(cc) {
    const code = String(cc || '').toLowerCase();
    const cat = await getCatalog();
    const e = cat.countries?.[code];
    if (!e || e.status !== 'ready') throw new TrailNotReady(code);
    return e;
  }

  // ── 지금 필요한 것 ──

  async function country(cc, relPath) {
    const e = await countryEntry(cc);
    const m = await manifestOf(e);
    const norm = String(relPath || '').replace(/^\/+/, '');
    const f = m.files.find((x) => x.file === norm);
    return f ? load(dirOf(e) + f.file, f.hash) : null;
  }

  const routes = (cc = 'kr') => country(cc, 'routes.json');
  const courses = (cc = 'kr') => country(cc, 'courses.json');
  const trackIndex = (cc = 'kr') => country(cc, 'tracks/index.json');
  const tracks = (cc = 'kr', regionCode) =>
    country(cc, regionCode ? `tracks/${String(regionCode).trim()}.json` : 'tracks/index.json');

  /** 기기에 오프라인 저장된 트랙 시도 코드 목록을 돌려준다 */
  async function cachedRegions(cc = 'kr') {
    const e = await countryEntry(cc);
    const m = await manifestOf(e);
    const c = await open();
    const out = [];
    for (const f of m.files) {
      if (!f.regionCode || f.category !== 'tracks') continue;
      const hit = await c.match(urlOf(dirOf(e) + f.file));
      if (hit && hit.headers.get(H_HASH) === f.hash) out.push(String(f.regionCode));
    }
    return out;
  }

  // ── 미리 받기 (Wi-Fi 등 오프라인 준비) ──

  /**
   * 항목 예:
   * - { country: 'kr' }                       → 핵심(routes · courses · tracks/index)만
   * - { country: 'kr', allTracks: true }      → 핵심 + 전국 모든 시도 트랙 팩
   * - { country: 'kr', tracks: ['11', '32'] } → 핵심 + 지정 시도 트랙 팩
   */
  function want(list) {
    wants = Array.isArray(list) ? list : [list];
    schedule();
  }

  async function plan() {
    const cat = await getCatalog();
    const c = await open();
    const todo = new Map();
    const add = async (p, f) => {
      if (todo.has(p)) return;
      const hit = await c.match(urlOf(p));
      if (!hit || hit.headers.get(H_HASH) !== f.hash) todo.set(p, { path: p, hash: f.hash, bytes: f.bytes, gz: f.gz });
    };
    for (const w of wants) {
      if (!w?.country) continue;
      const e = cat.countries?.[String(w.country).toLowerCase()];
      if (e?.status !== 'ready') continue;
      const m = await manifestOf(e);
      const trackSet = Array.isArray(w.tracks) ? new Set(w.tracks.map((x) => String(x))) : null;
      for (const f of m.files) {
        if (w.files) {
          if (!w.files.includes(f.file)) continue;
        } else if (f.lazy) {
          const wantAll = Boolean(w.allTracks);
          const byRegion = trackSet && f.regionCode && trackSet.has(String(f.regionCode));
          if (!wantAll && !byRegion) continue;
        } else if (w.categories && !w.categories.includes(f.category)) {
          continue;
        }
        await add(dirOf(e) + f.file, f);
      }
    }
    return [...todo.values()];
  }

  async function prefetchState() {
    const p = policy();
    const todo = await plan();
    return {
      ...p,
      running: Boolean(running),
      forced,
      progress: { ...progress },
      pending: {
        files: todo.length,
        bytes: todo.reduce((s, t) => s + t.bytes, 0),
        gz: todo.reduce((s, t) => s + (t.gz ?? t.bytes), 0),
      },
    };
  }

  async function save(path, hash, init) {
    const c = await open();
    const url = urlOf(path);
    const hit = await c.match(url);
    if (hit && hit.headers.get(H_HASH) === hash) return;
    const buf = await get(path, hash, init);
    await sameHash(path, hash, buf);
    await c.put(url, stored(buf, { [H_HASH]: hash }));
    failed.delete(path);
    onChange({ type: 'saved', path });
  }

  function run({ force = false } = {}) {
    if (running) {
      if (force && !forced) {
        forced = true;
        boost?.();
      }
      return running;
    }
    forced = force;
    running = (async () => {
      if (!forced && !policy().auto) return { done: 0, left: null, reason: policy().reason };
      if (!persisted) {
        persisted = true;
        await globalThis.navigator?.storage?.persist?.().catch(() => {});
      }
      const todo = await plan();
      abort = new AbortController();
      Object.assign(progress, { done: 0, total: todo.length, bytes: 0, errors: [] });
      onChange({ type: 'start', total: todo.length });
      let next = 0;
      const worker = async (priority) => {
        while (next < todo.length) {
          if (abort.signal.aborted || (!forced && !policy().auto)) return;
          const t = todo[next++];
          try {
            await save(t.path, t.hash, { signal: abort.signal, priority });
            progress.done++;
            progress.bytes += t.bytes;
            onChange({ type: 'progress', ...progress });
          } catch (err) {
            if (abort.signal.aborted) return;
            progress.errors.push(`${t.path}: ${err.message}`);
          }
        }
      };
      const workers = [];
      const add = (n, priority) => {
        for (let i = 0; i < n; i++) workers.push(worker(priority));
      };
      add(forced ? 4 : 1, forced ? 'auto' : 'low');
      boost = () => add(3, 'auto');
      for (let i = 0; i < workers.length; i++) await workers[i];
      return { done: progress.done, left: todo.length - progress.done, errors: progress.errors };
    })().finally(() => {
      running = null;
      abort = null;
      boost = null;
      forced = false;
      onChange({ type: 'end', ...progress });
    });
    return running;
  }

  const downloadNow = () => run({ force: true });
  const stop = () => abort?.abort();

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => (globalThis.requestIdleCallback ?? ((f) => f()))(() => run().catch(() => {})), 1500);
  }
  connection?.addEventListener?.('change', () => {
    if (running && !forced && !policy().auto) abort?.abort();
    else if (!running) schedule();
  });
  onlineTarget?.addEventListener?.('online', () => {
    failed.clear();
    if (!running) schedule();
  });

  // ── 저장한 자료 ──

  const groupOf = (p) => (p.startsWith('countries/') ? p.split('/')[1] : p.split('/')[0].replace(/\.json$/, ''));

  async function usage() {
    const c = await open();
    const groups = new Map();
    for (const req of await c.keys()) {
      const key = groupOf(pathOf(req.url));
      const res = await c.match(req);
      const g = groups.get(key) ?? { key, files: 0, bytes: 0 };
      g.files++;
      g.bytes += Number(res?.headers.get(H_BYTES) || 0);
      groups.set(key, g);
    }
    const label = { catalog: '자료 목록' };
    return [...groups.values()]
      .map((g) => ({ ...g, name: label[g.key] ?? catalog?.countries?.[g.key]?.name ?? g.key }))
      .sort((a, b) => b.bytes - a.bytes);
  }

  async function remove(key) {
    if (key === 'catalog') return 0;
    const c = await open();
    let n = 0;
    for (const req of await c.keys()) if (groupOf(pathOf(req.url)) === key) n += (await c.delete(req)) ? 1 : 0;
    for (const p of [...mem.keys()]) if (groupOf(p) === key) forget(p);
    for (const mp of [...manifests.keys()]) if (groupOf(mp) === key) manifests.delete(mp);
    onChange({ type: 'removed', key, files: n });
    return n;
  }

  async function clear() {
    const ok = await cachesImpl.delete(cacheName);
    manifests.clear();
    mem.clear();
    memBytes = 0;
    failed.clear();
    catalogAt = 0;
    onChange({ type: 'cleared' });
    return ok;
  }

  return {
    catalog: getCatalog,
    country,
    routes,
    courses,
    trackIndex,
    tracks,
    cachedRegions,
    want,
    plan,
    prefetchState,
    downloadNow,
    run,
    stop,
    usage,
    remove,
    clear,
    policy,
  };
}
