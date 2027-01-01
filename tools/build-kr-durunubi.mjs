/**
 * 수집된 두루누비 원천 데이터(<캐시>/raw/durunubi/) + GPX → 정적 둘레길 데이터베이스(countries/kr/) 빌드.
 *
 * 산출물:
 *   countries/kr/routes.json             (core) 전국 길(테마) 마스터
 *   countries/kr/courses.json            (core) 전국 코스 메타데이터 (geo 17개 시도 코드 매핑)
 *   countries/kr/tracks/index.json       (core) 시도별 트랙 팩 색인
 *   countries/kr/tracks/<code>.json      (lazy) 시도별 트랙 좌표 · 고도 프로필
 *   countries/kr/manifest.json           (묶음 목록 + SHA-16 hash · bytes · gz)
 *
 * 쓰는 법:
 *   node tools/build-kr-durunubi.mjs [--cache=경로] [--simplify=12]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  KR_PROVINCES,
  REPO_ROOT,
  SOURCES,
  cacheDir,
  mergeBbox,
  parseArgs,
  parseGpx,
  provinceNameOf,
  provinceShortOf,
  readJson,
  regionCodeOfSigun,
  roundTo,
  sha16,
  stripHtml,
  today,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const SIMPLIFY_M = Number(args.simplify ?? 12);
const rawDir = path.join(cacheDir(args), 'raw', 'durunubi');
const routesRaw = readJson(path.join(rawDir, 'routes-raw.json'));
const coursesRaw = readJson(path.join(rawDir, 'courses-raw.json'));

if (!routesRaw || !coursesRaw) {
  throw new Error(`원천 데이터가 없습니다(${rawDir}). 먼저 node tools/fetch-kr-durunubi.mjs를 실행하세요.`);
}

const gpxDir = path.join(rawDir, 'gpx');

/**
 * 원본(두루누비 API)의 시군이 틀린 코스 바로잡기. 시군은 시작점 기준이다.
 * raw가 원본 값과 다르면(원본이 고쳐졌으면) 보정하지 않고 원본을 쓴다.
 */
const SIGUN_FIXES = new Map([
  // DMZ 평화의 길 19-1코스(우회로): 철원 와수리 → 화천 명월2리
  ['T_CRS_MNG0000005701', { raw: '서울 강동구', sigun: '강원 철원군' }],
  // DMZ 평화의 길 31-1코스(우회로): 고성 진부령미술관 → 소똥령마을
  ['T_CRS_MNG0000005702', { raw: '서울 강남구', sigun: '강원 고성군' }],
  // 서해랑길 85코스: 전 구간이 평택
  ['T_CRS_MNG0000005359', { raw: '충남 아산시', sigun: '경기 평택시' }],
  // 서해랑길 76코스: 경로가 서산
  ['T_CRS_MNG0000005350', { raw: '충남 태안군', sigun: '충남 서산시' }],
  // 남파랑길 3코스: 중구에서 시작해 서구 · 사하구로
  ['T_CRS_MNG0000005118', { raw: '부산 영도구', sigun: '부산 중구' }],
]);

function sigunOf(id, raw) {
  const fix = SIGUN_FIXES.get(id);
  if (!fix) return raw;
  if (raw === fix.raw) return fix.sigun;
  console.warn(`  시군 보정 건너뜀(${id}): 원본이 '${raw}'(으)로 바뀜 — SIGUN_FIXES에서 지워도 되는지 확인`);
  return raw;
}

const kindOf = (brdDiv) => (String(brdDiv).toUpperCase() === 'DNBW' ? 'bike' : 'walk');

const parseNum = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

const parseDateCompact = (v) => {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

// 1) 길(route) 중복 제거 및 정규화
const routeMap = new Map();
for (const r of routesRaw.items ?? []) {
  const id = String(r.routeIdx ?? '').trim();
  if (!id || routeMap.has(id)) continue;
  routeMap.set(id, {
    id,
    source: 'durunubi',
    kind: kindOf(r.brdDiv),
    name: stripHtml(r.themeNm) || id,
    summary: stripHtml(r.linemsg),
    description: stripHtml(r.themedescs),
    createdAt: parseDateCompact(r.createdtime),
    updatedAt: parseDateCompact(r.modifiedtime || r.modifitedtime),
    courseCount: 0,
    totalKm: 0,
    regions: new Set(),
    bbox: null,
  });
}

// 2) 코스 + GPX 처리
const courseSeen = new Set();
const courses = [];
const tracksByRegion = new Map(); // regionCode -> { [courseId]: trackObj }
let gpxLoaded = 0;
let gpxMissing = 0;
let totalPoints = 0;

for (const c of coursesRaw.items ?? []) {
  const id = String(c.crsIdx ?? '').trim();
  if (!id || courseSeen.has(id)) continue;
  courseSeen.add(id);

  const routeId = String(c.routeIdx ?? '').trim();
  const kind = kindOf(c.brdDiv);
  const sigun = sigunOf(id, stripHtml(c.sigun));
  const regionCode = regionCodeOfSigun(sigun);

  // GPX 파싱
  const gpxFile = path.join(gpxDir, `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.gpx`);
  let gpx = null;
  if (fs.existsSync(gpxFile)) {
    try {
      const parsed = parseGpx(fs.readFileSync(gpxFile, 'utf8'), { simplifyM: SIMPLIFY_M });
      if (parsed.segments.length) {
        gpx = parsed;
        gpxLoaded++;
        totalPoints += parsed.pointCount;
      }
    } catch (err) {
      console.warn(`  GPX 파싱 오류(${id}): ${err.message}`);
    }
  }
  if (!gpx) gpxMissing++;

  const apiDist = parseNum(c.crsDstnc);
  const distanceKm = apiDist && apiDist > 0 ? roundTo(apiDist, 2) : (gpx?.lengthKm ?? 0);
  const durationMin = parseNum(c.crsTotlRqrmHour);
  const level = parseNum(c.crsLevel);

  const course = {
    id,
    routeId: routeId || null,
    source: 'durunubi',
    kind,
    name: stripHtml(c.crsKorNm) || id,
    regionCode,
    sigun,
    distanceKm,
    ...(durationMin ? { durationMin: Math.round(durationMin) } : {}),
    ...(level ? { level } : {}),
    cycle: stripHtml(c.crsCycle) || null,
    hasTrack: Boolean(gpx),
    trackPack: gpx ? regionCode : null,
    ...(gpx?.start ? { start: gpx.start } : {}),
    ...(gpx?.end ? { end: gpx.end } : {}),
    ...(gpx?.bbox ? { bbox: gpx.bbox } : {}),
    ...(gpx?.eleMin !== undefined ? { eleMin: gpx.eleMin, eleMax: gpx.eleMax, eleGainM: gpx.eleGainM, eleLossM: gpx.eleLossM } : {}),
    summary: stripHtml(c.crsSummary),
    contents: stripHtml(c.crsContents),
    tourInfo: stripHtml(c.crsTourInfo),
    travelerInfo: stripHtml(c.travelerinfo),
    updatedAt: parseDateCompact(c.modifiedtime || c.modifitedtime || c.createdtime),
  };
  courses.push(course);

  if (gpx) {
    if (!tracksByRegion.has(regionCode)) tracksByRegion.set(regionCode, {});
    tracksByRegion.get(regionCode)[id] = {
      segments: gpx.segments,
      ...(gpx.waypoints ? { waypoints: gpx.waypoints } : {}),
      lengthKm: gpx.lengthKm,
      ...(gpx.eleMin !== undefined ? { eleMin: gpx.eleMin, eleMax: gpx.eleMax, eleGainM: gpx.eleGainM, eleLossM: gpx.eleLossM } : {}),
    };
  }

  // 상위 길 집계 갱신
  if (routeId) {
    if (!routeMap.has(routeId)) {
      routeMap.set(routeId, {
        id: routeId,
        source: 'durunubi',
        kind,
        name: course.name.replace(/\s*\d+\s*코스.*$/, '') || course.name,
        summary: '',
        description: '',
        createdAt: null,
        updatedAt: course.updatedAt,
        courseCount: 0,
        totalKm: 0,
        regions: new Set(),
        bbox: null,
      });
    }
    const r = routeMap.get(routeId);
    r.courseCount++;
    r.totalKm = roundTo(r.totalKm + distanceKm, 2);
    if (regionCode !== '99') r.regions.add(regionCode);
    if (gpx?.bbox) r.bbox = mergeBbox(r.bbox, gpx.bbox);
  }
}

// 정렬
const routes = [...routeMap.values()]
  .map((r) => ({
    ...r,
    regions: [...r.regions].sort(),
  }))
  .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ko') : a.kind === 'walk' ? -1 : 1));

courses.sort((a, b) => {
  if (a.kind !== b.kind) return a.kind === 'walk' ? -1 : 1;
  if (a.regionCode !== b.regionCode) return a.regionCode.localeCompare(b.regionCode);
  return a.name.localeCompare(b.name, 'ko');
});

// 3) countries/kr/ 출력
const krDir = path.join(REPO_ROOT, 'countries', 'kr');
const tracksDir = path.join(krDir, 'tracks');
fs.rmSync(tracksDir, { recursive: true, force: true });
fs.mkdirSync(tracksDir, { recursive: true });

const builtAt = today();
const manifestFiles = [];

function emit(relFile, data, meta = {}) {
  const full = path.join(krDir, relFile);
  writeJson(full, data, false);
  const buf = fs.readFileSync(full);
  manifestFiles.push({
    file: relFile,
    ...meta,
    bytes: buf.length,
    gz: zlib.gzipSync(buf).length,
    hash: sha16(buf),
  });
}

const walkRoutes = routes.filter((r) => r.kind === 'walk').length;
const bikeRoutes = routes.filter((r) => r.kind === 'bike').length;
const walkCourses = courses.filter((c) => c.kind === 'walk').length;
const bikeCourses = courses.filter((c) => c.kind === 'bike').length;

emit('routes.json', {
  v: 1,
  builtAt,
  count: routes.length,
  walkCount: walkRoutes,
  bikeCount: bikeRoutes,
  routes,
}, { category: 'routes', count: routes.length, sources: ['durunubi'] });

emit('courses.json', {
  v: 1,
  builtAt,
  count: courses.length,
  walkCount: walkCourses,
  bikeCount: bikeCourses,
  trackCount: gpxLoaded,
  courses,
}, { category: 'courses', count: courses.length, sources: ['durunubi'] });

// 시도별 트랙 팩 (lazy)
const orderCodes = [...KR_PROVINCES.map((p) => p.code), '99'];
const regionIndex = [];
for (const code of orderCodes) {
  const pack = tracksByRegion.get(code);
  if (!pack) continue;
  const ids = Object.keys(pack);
  if (!ids.length) continue;
  const ptCount = ids.reduce((s, id) => s + pack[id].segments.reduce((ss, seg) => ss + seg.length, 0), 0);
  const relFile = `tracks/${code}.json`;
  emit(relFile, {
    v: 1,
    code,
    name: provinceNameOf(code),
    short: provinceShortOf(code),
    builtAt,
    count: ids.length,
    pointCount: ptCount,
    tracks: pack,
  }, { category: 'tracks', regionCode: code, count: ids.length, lazy: true, sources: ['durunubi'] });

  const lastEntry = manifestFiles[manifestFiles.length - 1];
  regionIndex.push({
    code,
    name: provinceNameOf(code),
    short: provinceShortOf(code),
    count: ids.length,
    pointCount: ptCount,
    bytes: lastEntry.bytes,
    gz: lastEntry.gz,
  });
}

emit('tracks/index.json', {
  v: 1,
  builtAt,
  regionCount: regionIndex.length,
  totalTracks: gpxLoaded,
  totalPoints,
  simplifyM: SIMPLIFY_M,
  regions: regionIndex,
}, { category: 'tracks', count: gpxLoaded, sources: ['durunubi'] });

// 4) countries/kr/manifest.json
const duru = SOURCES.sources.durunubi;
const manifest = {
  format: 1,
  country: 'kr',
  name: '대한민국',
  nameEn: 'South Korea',
  builtAt,
  sources: [
    {
      id: 'durunubi',
      name: duru.name,
      categories: ['routes', 'courses', 'tracks'],
      version: duru.version,
      license: duru.license,
      licenseUrl: duru.licenseUrl,
      attribution: duru.attribution,
    },
  ],
  files: manifestFiles,
};
writeJson(path.join(krDir, 'manifest.json'), manifest, true);

console.log(`빌드 완료: 길 ${routes.length}개(걷기 ${walkRoutes} · 자전거 ${bikeRoutes}), 코스 ${courses.length}개(걷기 ${walkCourses} · 자전거 ${bikeCourses})`);
console.log(`트랙: GPX 성공 ${gpxLoaded}개 · 누락 ${gpxMissing}개 · 시도 팩 ${regionIndex.length}개 · 총 좌표점 ${totalPoints.toLocaleString()}개`);
console.log('다음 단계: node tools/catalog.mjs');
