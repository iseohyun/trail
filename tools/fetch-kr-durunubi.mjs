/**
 * 한국관광공사 두루누비 정보 서비스 Open API(TourAPI v4.1) 전량 수집기.
 * - 걷기길(DNWW) + 자전거길(DNBW) 길 목록(routeList) · 코스 목록(courseList) · 모든 코스의 GPX 파일(gpxpath)을
 *   <캐시>/raw/durunubi/ 에 저장한다.
 * - 이미 받은 파일은 건너뛰어 중단 후 재실행 시 안전하게 이어받는다.
 *
 * 쓰는 법:
 *   node tools/fetch-kr-durunubi.mjs [--force] [--skip-gpx] [--only=DNWW|DNBW] [--limit=N] [--concurrency=3] [--cache=경로]
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  SOURCES,
  apiItemsOf,
  cacheDir,
  downloadText,
  fetchDataGoKr,
  getDataGoKrKey,
  parseArgs,
  writeJson,
} from './lib.mjs';

const args = parseArgs();
const FORCE = Boolean(args.force);
const SKIP_GPX = Boolean(args['skip-gpx']);
const LIMIT = args.limit ? Number(args.limit) : Infinity;
const CONCURRENCY = Math.max(1, Math.min(6, Number(args.concurrency) || 3));
const DIVS = args.only ? [String(args.only).toUpperCase()] : ['DNWW', 'DNBW'];

const endpoint = SOURCES.sources.durunubi.endpoint;
const key = getDataGoKrKey();
const baseDir = path.join(cacheDir(args), 'raw', 'durunubi');
fs.mkdirSync(baseDir, { recursive: true });

async function fetchPaged(op, brdDiv) {
  const numOfRows = 100;
  const all = [];
  let pageNo = 1;
  let totalCount = Infinity;

  while ((pageNo - 1) * numOfRows < totalCount) {
    const cacheFile = path.join(baseDir, 'pages', `${op}_${brdDiv}_p${String(pageNo).padStart(3, '0')}.json`);
    const res = await fetchDataGoKr(
      `${endpoint}/${op}`,
      {
        numOfRows,
        pageNo,
        MobileOS: 'ETC',
        MobileApp: 'Dullegil',
        _type: 'json',
        brdDiv,
      },
      { key, cacheFile, force: FORCE, delayMs: 150 },
    );
    const body = res?.response?.body ?? {};
    totalCount = Number(body.totalCount ?? 0);
    const items = apiItemsOf(res);
    all.push(...items);
    console.log(`  [${op}/${brdDiv}] page ${pageNo} → +${items.length} (누적 ${all.length}/${totalCount})`);
    if (!items.length || items.length < numOfRows) break;
    pageNo++;
  }
  return all;
}

console.log(`두루누비 API 수집 시작 (구분: ${DIVS.join(', ')}, 캐시: ${baseDir})`);

const routeSeen = new Set();
const courseSeen = new Set();
const routes = [];
const courses = [];

for (const div of DIVS) {
  const r = await fetchPaged('routeList', div);
  for (const item of r) {
    const id = String(item.routeIdx ?? '').trim();
    if (id && !routeSeen.has(id)) { routeSeen.add(id); routes.push(item); }
  }
  const c = await fetchPaged('courseList', div);
  for (const item of c) {
    const id = String(item.crsIdx ?? '').trim();
    if (id && !courseSeen.has(id)) { courseSeen.add(id); courses.push(item); }
  }
}

writeJson(path.join(baseDir, 'routes-raw.json'), { fetchedAt: new Date().toISOString(), count: routes.length, items: routes }, true);
writeJson(path.join(baseDir, 'courses-raw.json'), { fetchedAt: new Date().toISOString(), count: courses.length, items: courses }, true);
console.log(`목록 저장 완료: 길 ${routes.length}개 · 코스 ${courses.length}개`);

if (SKIP_GPX) {
  console.log('--skip-gpx 옵션으로 GPX 다운로드를 건너뜁니다.');
  process.exit(0);
}

const gpxDir = path.join(baseDir, 'gpx');
fs.mkdirSync(gpxDir, { recursive: true });

const targets = courses
  .filter((c) => c.crsIdx && c.gpxpath && /^https?:\/\//i.test(String(c.gpxpath).trim()))
  .slice(0, LIMIT);

console.log(`GPX 파일 수집 시작: 대상 ${targets.length}개 (동시 ${CONCURRENCY})`);

let next = 0;
let done = 0;
let skipped = 0;
const errors = [];

async function worker() {
  while (next < targets.length) {
    const c = targets[next++];
    const id = String(c.crsIdx).replace(/[^A-Za-z0-9._-]/g, '_');
    const url = String(c.gpxpath).trim();
    const outFile = path.join(gpxDir, `${id}.gpx`);
    try {
      const r = await downloadText(url, outFile, { force: FORCE, delayMs: 120 });
      if (r.skipped) skipped++;
      else done++;
      const total = done + skipped + errors.length;
      if (total % 50 === 0 || total === targets.length) {
        console.log(`  GPX 진행: ${total}/${targets.length} (신규 ${done} · 캐시 ${skipped} · 실패 ${errors.length})`);
      }
    } catch (err) {
      errors.push({ crsIdx: c.crsIdx, name: c.crsKorNm, url, error: err.message });
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
writeJson(path.join(baseDir, 'gpx-errors.json'), { at: new Date().toISOString(), count: errors.length, errors }, true);
console.log(`GPX 수집 완료: 신규 ${done} · 기존 캐시 ${skipped} · 실패 ${errors.length}`);
if (errors.length) {
  console.log(`  실패 상세는 ${path.join(baseDir, 'gpx-errors.json')} 참고`);
}
