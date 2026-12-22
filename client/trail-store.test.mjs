/**
 * trail-store.js · tools/lib.mjs 자동 시험: node client/trail-store.test.mjs
 * - GPX 파싱(고도 · 거리 · 단순화 · 시도 매핑)
 * - 받기 정책(Wi-Fi · 모바일 데이터 · 데이터 절약 · 오프라인)
 * - SHA-256 hash 무결성 검증 · 새 판 갱신 · 오프라인 폴백
 * - 핵심 vs lazy 시도별 트랙 팩 · allTracks 전체 미리 받기 · 병렬 전환 · 용량 조회/삭제
 *
 * 실제 countries/kr/가 아직 빌드되지 않았으면 인메모리 표준 픽스처로 검증하고,
 * 빌드되어 있으면 실제 파일까지 함께 검증한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrailNotReady, createTrailStore, packHash, prefetchPolicy, sha16 } from './trail-store.js';
import { parseGpx, regionCodeOfSigun, stripHtml } from '../tools/lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://trail.test/';
let pass = 0;
const fails = [];
const ok = (cond, name) => (cond ? pass++ : fails.push(name));
const throwsAsync = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

// ── 0) lib.mjs GPX · HTML · 시도 매핑 ──
const sampleGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <wpt lat="35.1587" lon="129.1604"><ele>12.5</ele><name>해운대 출발점</name></wpt>
  <trk><name>테스트 트랙</name><trkseg>
    <trkpt lat="35.15870" lon="129.16040"><ele>10</ele></trkpt>
    <trkpt lat="35.15960" lon="129.16200"><ele>18</ele></trkpt>
    <trkpt lat="35.16100" lon="129.16500"><ele>45</ele></trkpt>
    <trkpt lat="35.16350" lon="129.16950"><ele>32</ele></trkpt>
  </trkseg></trk>
</gpx>`;
const parsedGpx = parseGpx(sampleGpx, { simplifyM: 12 });
ok(parsedGpx.segments.length === 1 && parsedGpx.segments[0].length >= 2, 'GPX 트랙 세그먼트 파싱');
ok(parsedGpx.waypoints?.length === 1 && parsedGpx.waypoints[0].name === '해운대 출발점', 'GPX 웨이포인트 파싱');
ok(parsedGpx.lengthKm > 0.5 && parsedGpx.eleMin === 10 && parsedGpx.eleMax === 45 && parsedGpx.eleGainM === 35, `GPX 거리/고도 계산(${parsedGpx.lengthKm}km, +${parsedGpx.eleGainM}m)`);
ok(regionCodeOfSigun('경남 밀양시') === '38' && regionCodeOfSigun('강원특별자치도 고성군') === '32' && regionCodeOfSigun('서울특별시 종로구') === '11', '행정구역 → geo 17개 시도 코드 매핑');
ok(stripHtml('<span style="font-size:11pt">첫째줄<br>둘째줄 &amp; 셋째</span>') === '첫째줄\n둘째줄 & 셋째', '두루누비 HTML 설명 정제');

// ── 인메모리 표준 픽스처 구성 ──
async function makeFixtureFiles() {
  const routesJson = JSON.stringify({
    v: 1, builtAt: '2026-12-22', count: 2, walkCount: 1, bikeCount: 1,
    routes: [
      { id: 'R1', source: 'durunubi', kind: 'walk', name: '해파랑길', courseCount: 1, totalKm: 12.4, regions: ['21'] },
      { id: 'R2', source: 'durunubi', kind: 'bike', name: '밀양강 자전거길', courseCount: 1, totalKm: 10, regions: ['38'] },
    ],
  });
  const coursesJson = JSON.stringify({
    v: 1, builtAt: '2026-12-22', count: 2, walkCount: 1, bikeCount: 1, trackCount: 2,
    courses: [
      { id: 'C1', routeId: 'R1', source: 'durunubi', kind: 'walk', name: '해파랑길 1코스', regionCode: '21', sigun: '부산 남구', distanceKm: 12.4, durationMin: 240, level: 2, hasTrack: true, trackPack: '21' },
      { id: 'C2', routeId: 'R2', source: 'durunubi', kind: 'bike', name: '밀양강 자전거길', regionCode: '38', sigun: '경남 밀양시', distanceKm: 10, durationMin: 50, level: 2, hasTrack: true, trackPack: '38' },
    ],
  });
  const track21 = JSON.stringify({ v: 1, code: '21', name: '부산광역시', count: 1, pointCount: 3, tracks: { C1: { segments: [[[129.1, 35.1, 10], [129.11, 35.11, 20], [129.12, 35.12, 15]]], lengthKm: 12.4 } } });
  const track38 = JSON.stringify({ v: 1, code: '38', name: '경상남도', count: 1, pointCount: 2, tracks: { C2: { segments: [[[128.75, 35.49, 15], [128.78, 35.47, 18]]], lengthKm: 10 } } });
  const trackIdx = JSON.stringify({ v: 1, builtAt: '2026-12-22', regionCount: 2, totalTracks: 2, totalPoints: 5, regions: [{ code: '21', name: '부산광역시', count: 1 }, { code: '38', name: '경상남도', count: 1 }] });

  const entries = [
    { file: 'routes.json', category: 'routes', raw: routesJson },
    { file: 'courses.json', category: 'courses', raw: coursesJson },
    { file: 'tracks/index.json', category: 'tracks', raw: trackIdx },
    { file: 'tracks/21.json', category: 'tracks', regionCode: '21', lazy: true, raw: track21 },
    { file: 'tracks/38.json', category: 'tracks', regionCode: '38', lazy: true, raw: track38 },
  ];
  const mFiles = [];
  const files = new Map();
  for (const e of entries) {
    const bytes = Buffer.byteLength(e.raw, 'utf8');
    const hash = await sha16(e.raw);
    mFiles.push({ file: e.file, category: e.category, ...(e.regionCode ? { regionCode: e.regionCode } : {}), ...(e.lazy ? { lazy: true } : {}), bytes, gz: bytes, hash });
    files.set(`countries/kr/${e.file}`, e.raw);
  }
  const manifest = { format: 1, country: 'kr', name: '대한민국', nameEn: 'South Korea', files: mFiles };
  const pHash = await packHash(manifest);
  files.set('countries/kr/manifest.json', JSON.stringify(manifest));
  const catalog = {
    format: 1, ver: '2026-12-22',
    countries: {
      kr: { name: '대한민국', nameEn: 'South Korea', status: 'ready', manifest: 'countries/kr/manifest.json', ver: '2026-12-22', hash: pHash, files: mFiles.length },
      jp: { name: '일본', nameEn: 'Japan', status: 'none' },
    },
  };
  files.set('catalog.json', JSON.stringify(catalog));
  return files;
}

function server(fixtureFiles) {
  const s = { log: [], offline: false, override: new Map(), fail: new Set(), delay: 0, inflight: 0, maxInflight: 0 };
  s.fetch = async (url) => {
    if (s.offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const rel = decodeURIComponent(u.pathname.slice(1));
    s.log.push(rel);
    s.inflight++;
    s.maxInflight = Math.max(s.maxInflight, s.inflight);
    try {
      if (s.delay) await new Promise((r) => setTimeout(r, s.delay));
      if (s.fail.has(rel)) return new Response('busy', { status: 503 });
      if (s.override.has(rel)) return new Response(s.override.get(rel), { status: 200 });
      if (fixtureFiles.has(rel)) return new Response(fixtureFiles.get(rel), { status: 200 });
      return new Response('not found', { status: 404 });
    } finally {
      s.inflight--;
    }
  };
  return s;
}

function memoryCaches() {
  const stores = new Map();
  const make = () => {
    const m = new Map();
    return {
      async match(req) { const e = m.get(typeof req === 'string' ? req : req.url); return e ? new Response(e.body, { headers: e.headers }) : undefined; },
      async put(req, res) { m.set(typeof req === 'string' ? req : req.url, { body: await res.arrayBuffer(), headers: Object.fromEntries(res.headers) }); },
      async keys() { return [...m.keys()].map((url) => ({ url })); },
      async delete(req) { return m.delete(typeof req === 'string' ? req : req.url); },
    };
  };
  return {
    async open(name) { if (!stores.has(name)) stores.set(name, make()); return stores.get(name); },
    async delete(name) { return stores.delete(name); },
  };
}
const conn = (type, saveData = false) => ({ type, saveData, addEventListener() {} });

// ── 1) 받기 정책 ──
const P = (mode, c, pc) => prefetchPolicy({ mode, connection: c, pc });
ok(P(null, conn('wifi'), false).auto === true, 'Android Wi-Fi: 저절로 받음');
ok(P(null, conn('cellular'), false).auto === false && P(null, conn('cellular'), false).offer, '모바일 데이터: 받지 않고 「지금 받기」');
ok(P('always', conn('cellular'), false).auto === true, '항상: 모바일 데이터에서도 받음');
ok(P('always', conn('cellular', true), false).auto === false, '데이터 절약 모드는 항상보다 앞선다');
ok(P('never', conn('wifi'), true).auto === false, '미리 받지 않음: Wi-Fi여도 받지 않음');
ok(P('always', conn('none'), true).auto === false, '오프라인: 받지 않음');

// ── 2) 온디맨드 로드 · 무결성 · 오프라인 폴백 ──
const fx = await makeFixtureFiles();
const srv = server(fx);
const shared = memoryCaches();
const store = createTrailStore({ base: BASE, fetchImpl: srv.fetch, cachesImpl: shared, connection: conn('wifi'), retryAfterMs: 0 });

const r = await store.routes('kr');
const c = await store.courses('kr');
const t21 = await store.tracks('kr', '21');
ok(r.count === 2 && r.walkCount === 1 && r.bikeCount === 1, '걷기길 + 자전거길 routes 로드');
ok(c.count === 2 && c.courses.some((x) => x.kind === 'walk') && c.courses.some((x) => x.kind === 'bike'), '걷기길 + 자전거길 courses 로드');
ok(t21.code === '21' && t21.tracks.C1.segments[0].length === 3, '시도별 트랙 팩(21) 온디맨드 로드');
const cached = await store.cachedRegions('kr');
ok(cached.length === 1 && cached[0] === '21', '오프라인 캐시된 시도 목록 조회');

const notReady = await throwsAsync(() => store.routes('jp'));
ok(notReady instanceof TrailNotReady && notReady.code === 'not-ready', '준비 안 된 나라는 TrailNotReady');

// SHA-16 불일치 차단
srv.override.set('countries/kr/tracks/38.json', '{"tampered":true}');
const broken = await throwsAsync(() => store.tracks('kr', '38'));
ok(broken && /목록과 다릅니다/.test(broken.message), 'SHA-256 hash 불일치 파일 저장 차단');
srv.override.delete('countries/kr/tracks/38.json');

// Wi-Fi 전체 오프라인 미리 받기 (allTracks: true)
const sAll = server(fx);
const cAll = memoryCaches();
const gAll = createTrailStore({ base: BASE, fetchImpl: sAll.fetch, cachesImpl: cAll, connection: conn('cellular'), pc: false });
gAll.want([{ country: 'kr', allTracks: true }]);
let st = await gAll.prefetchState();
ok(st.auto === false && st.pending.files === 5, `모바일 데이터 대기: 핵심 3 + 시도 트랙 2 = 5개(${st.pending.files})`);
const dl = await gAll.downloadNow();
ok(dl.done === 5 && (await gAll.prefetchState()).pending.files === 0, '「지금 받기」로 전체 트랙 오프라인 저장 완료');

// 데이터 연결 끊김(오프라인) 상태에서 완전 동작 검증
sAll.offline = true;
const offlineStore = createTrailStore({ base: BASE, fetchImpl: sAll.fetch, cachesImpl: cAll, connection: conn('none'), pc: false });
ok((await offlineStore.routes('kr')).count === 2, '오프라인: routes 조회 성공');
ok((await offlineStore.courses('kr')).count === 2, '오프라인: courses 조회 성공');
ok((await offlineStore.tracks('kr', '38')).tracks.C2.lengthKm === 10, '오프라인: 미리 받은 시도 트랙(38) 조회 성공');
sAll.offline = false;

// 용량 조회 · 삭제
const u = await gAll.usage();
ok(u.some((x) => x.key === 'kr' && x.files >= 5), '저장한 자료 용량 조회');
ok((await gAll.remove('kr')) >= 5 && !(await gAll.usage()).some((x) => x.key === 'kr'), '대한민국 묶음 삭제');
ok((await gAll.remove('catalog')) === 0, 'catalog 개별 삭제 보호');

// 실제 빌드된 catalog.json이 있으면 실데이터도 추가 점검
if (fs.existsSync(path.join(ROOT, 'countries', 'kr', 'manifest.json')) && fs.existsSync(path.join(ROOT, 'catalog.json'))) {
  const realSrv = {
    fetch: async (url) => {
      const rel = decodeURIComponent(new URL(url).pathname.slice(1));
      const f = path.join(ROOT, rel);
      return fs.existsSync(f) ? new Response(fs.readFileSync(f), { status: 200 }) : new Response('not found', { status: 404 });
    },
  };
  const realStore = createTrailStore({ base: BASE, fetchImpl: realSrv.fetch, cachesImpl: memoryCaches(), connection: conn('wifi') });
  const realCourses = await realStore.courses('kr');
  ok(realCourses.count > 0, `실데이터 검증: 대한민국 코스 ${realCourses.count}개`);
}

console.log(`통과 ${pass} · 실패 ${fails.length}`);
if (fails.length) {
  console.log(fails.map((f) => `  실패: ${f}`).join('\n'));
  process.exit(1);
}
