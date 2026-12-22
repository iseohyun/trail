/**
 * 정적 둘레길 · 트랙 자료 받기 · 가공 · 목록 도구가 함께 쓰는 공통 함수.
 * 외부 npm 패키지 없이 Node.js 내장 모듈만으로 동작한다.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(TOOL_DIR, '..');
export const SOURCES = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'sources.json'), 'utf8'));
export const USER_AGENT = 'trail-data-fetch/1.0 (+static trail database)';

/** geo 저장소와 동일한 대한민국 17개 시도 코드 (통계청 코드 기준) */
export const KR_PROVINCES = [
  { code: '11', name: '서울특별시', short: '서울', aliases: ['서울특별시', '서울시', '서울'] },
  { code: '21', name: '부산광역시', short: '부산', aliases: ['부산광역시', '부산시', '부산'] },
  { code: '22', name: '대구광역시', short: '대구', aliases: ['대구광역시', '대구시', '대구'] },
  { code: '23', name: '인천광역시', short: '인천', aliases: ['인천광역시', '인천시', '인천'] },
  { code: '24', name: '광주광역시', short: '광주', aliases: ['광주광역시', '광주시', '광주'] },
  { code: '25', name: '대전광역시', short: '대전', aliases: ['대전광역시', '대전시', '대전'] },
  { code: '26', name: '울산광역시', short: '울산', aliases: ['울산광역시', '울산시', '울산'] },
  { code: '29', name: '세종특별자치시', short: '세종', aliases: ['세종특별자치시', '세종시', '세종'] },
  { code: '31', name: '경기도', short: '경기', aliases: ['경기도', '경기'] },
  { code: '32', name: '강원특별자치도', short: '강원', aliases: ['강원특별자치도', '강원도', '강원'] },
  { code: '33', name: '충청북도', short: '충북', aliases: ['충청북도', '충북'] },
  { code: '34', name: '충청남도', short: '충남', aliases: ['충청남도', '충남'] },
  { code: '35', name: '전북특별자치도', short: '전북', aliases: ['전북특별자치도', '전라북도', '전북'] },
  { code: '36', name: '전라남도', short: '전남', aliases: ['전라남도', '전남'] },
  { code: '37', name: '경상북도', short: '경북', aliases: ['경상북도', '경북'] },
  { code: '38', name: '경상남도', short: '경남', aliases: ['경상남도', '경남'] },
  { code: '39', name: '제주특별자치도', short: '제주', aliases: ['제주특별자치도', '제주도', '제주시', '서귀포시', '제주'] },
];

const PROVINCE_BY_CODE = new Map(KR_PROVINCES.map((p) => [p.code, p]));
export const provinceNameOf = (code) => PROVINCE_BY_CODE.get(code)?.name ?? (code === '99' ? '기타' : code);
export const provinceShortOf = (code) => PROVINCE_BY_CODE.get(code)?.short ?? (code === '99' ? '기타' : code);

/** 행정구역 문자열(예: "경남 밀양시", "강원특별자치도 고성군") → geo 17개 시도 코드 */
export function regionCodeOfSigun(sigun) {
  const s = String(sigun || '').trim();
  if (!s) return '99';
  const head = s.split(/[\s,/·]+/)[0];
  for (const p of KR_PROVINCES) {
    if (p.aliases.some((a) => head === a || head.startsWith(a))) return p.code;
  }
  for (const p of KR_PROVINCES) {
    if (p.aliases.some((a) => s.includes(a))) return p.code;
  }
  return '99';
}

// ───────────────────────── 인자 · 캐시 ─────────────────────────

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 2) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    }
  }
  return out;
}

/** 원본 캐시 폴더: --cache → TRAIL_CACHE → 저장소 옆 ../trail-cache */
export function cacheDir(args = {}) {
  const dir = path.resolve(args.cache || process.env.TRAIL_CACHE || path.join(REPO_ROOT, '..', 'trail-cache'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ───────────────────────── 파일 · 해시 · 날짜 ─────────────────────────

export const readJson = (file, fallback = null) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);

export function writeJson(file, data, pretty = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pretty ? `${JSON.stringify(data, null, 2)}\n` : JSON.stringify(data));
  return fs.statSync(file).size;
}

/** SHA-256 앞 16자리 (geo · transit 저장소와 동일 규칙) */
export const sha16 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

/** 오늘 날짜(한국 날짜 YYYY-MM-DD) */
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KO_REGION = new Intl.DisplayNames(['ko'], { type: 'region' });
const EN_REGION = new Intl.DisplayNames(['en'], { type: 'region' });

export function countryNameKo(iso2) {
  try {
    const code = iso2.toUpperCase();
    const name = KO_REGION.of(code);
    if (!name || name === code) return null;
    return { name, nameEn: EN_REGION.of(code) };
  } catch {
    return null;
  }
}

// ───────────────────────── .env · 공공데이터포털 API ─────────────────────────

export function loadEnv(file = path.join(REPO_ROOT, '.env')) {
  const out = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let val = m[2];
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      out[m[1]] = val;
    }
  }
  return { ...out, ...process.env };
}

/**
 * data.go.kr 일반 인증키 읽기.
 * URL-Encoded 키(%2B, %2F, %3D 등 포함)를 넣었더라도 자동 디코딩해 URLSearchParams 이중 인코딩을 방지한다.
 */
export function getDataGoKrKey() {
  const raw = loadEnv().DATA_GO_KR_KEY?.trim();
  if (!raw) {
    throw new Error('DATA_GO_KR_KEY가 없습니다. .env.example을 복사해 .env에 공공데이터포털 일반 인증키를 설정하세요.');
  }
  if (/%[0-9A-Fa-f]{2}/.test(raw)) {
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return raw;
}

let lastRequestAt = 0;
async function politeWait(delayMs) {
  const wait = lastRequestAt + delayMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

export async function fetchDataGoKr(url, params = {}, {
  key = getDataGoKrKey(),
  cacheFile = null,
  force = false,
  delayMs = 150,
  tries = 4,
  format = 'json',
  timeoutMs = 20000,
} = {}) {
  if (cacheFile && !force && fs.existsSync(cacheFile)) {
    const text = fs.readFileSync(cacheFile, 'utf8');
    return format === 'json' ? JSON.parse(text) : text;
  }
  const u = new URL(url);
  u.searchParams.set('serviceKey', key);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  const safeLabel = `${u.origin}${u.pathname}?${[...u.searchParams.entries()].filter(([k]) => k !== 'serviceKey').map(([k, v]) => `${k}=${v}`).join('&')}`;
  for (let attempt = 1; ; attempt++) {
    await politeWait(delayMs);
    try {
      const res = await fetch(u, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
      let parsed = text;
      if (format === 'json') {
        try {
          parsed = JSON.parse(text);
        } catch {
          if (text.includes('SERVICE_KEY_IS_NOT_REGISTERED') || text.includes('LIMITED_NUMBER_OF_SERVICE_REQUESTS') || text.includes('NO_OPENAPI_SERVICE_ERROR')) {
            throw new Error(`API 오류: ${text.slice(0, 220)}`);
          }
          throw Object.assign(new Error(`JSON 파싱 실패: ${text.slice(0, 160)}`), { retry: true });
        }
        const hdr = parsed?.response?.header;
        if (hdr && hdr.resultCode && hdr.resultCode !== '00' && hdr.resultCode !== '0000') {
          throw new Error(`API resultCode=${hdr.resultCode} (${hdr.resultMsg})`);
        }
      }
      if (cacheFile) {
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        const tmp = `${cacheFile}.part`;
        fs.writeFileSync(tmp, format === 'json' ? JSON.stringify(parsed) : text, 'utf8');
        fs.renameSync(tmp, cacheFile);
      }
      return parsed;
    } catch (err) {
      if (!err.retry && attempt >= 2 && !/timeout|fetch failed|ECONNRESET|ETIMEDOUT/i.test(err.message)) {
        throw new Error(`${safeLabel} → ${err.message}`);
      }
      if (attempt >= tries) throw new Error(`${safeLabel} → ${err.message}`);
      await sleep(1500 * attempt);
    }
  }
}

export function apiItemsOf(res) {
  const items = res?.response?.body?.items;
  if (!items) return [];
  if (Array.isArray(items)) return items;
  if (Array.isArray(items.item)) return items.item;
  if (items.item && typeof items.item === 'object') return [items.item];
  return [];
}

/** 텍스트 파일(GPX 등)을 예절 대기와 재시도로 내려받는다 */
export async function downloadText(url, file, { force = false, delayMs = 150, tries = 4, timeoutMs = 20000 } = {}) {
  if (!force && fs.existsSync(file) && fs.statSync(file).size > 40) {
    return { skipped: true, bytes: fs.statSync(file).size };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  for (let attempt = 1; ; attempt++) {
    await politeWait(delayMs);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.trim()) throw new Error('빈 응답');
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, file);
      return { skipped: false, bytes: Buffer.byteLength(text, 'utf8') };
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      if (!err.retry && attempt >= 2 && !/timeout|fetch failed|ECONNRESET|ETIMEDOUT/i.test(err.message)) {
        throw new Error(`${url}: ${err.message}`);
      }
      if (attempt >= tries) throw new Error(`${url}: ${err.message}`);
      await sleep(1200 * attempt);
    }
  }
}

// ───────────────────────── HTML · XML · GPX 파서 ─────────────────────────

export function unescapeXml(s) {
  return String(s ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

/** 두루누비 API의 HTML 설명문(<br>, <span> 등)을 읽기 좋은 평문으로 정제 */
export function stripHtml(s) {
  if (!s) return '';
  return unescapeXml(
    String(s)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ───────────────────────── 기하 · 고도 · GPX 단순화 ─────────────────────────

export const roundTo = (v, digits = 5) => Math.round(v * 10 ** digits) / 10 ** digits;

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

export function haversineM(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLng = (lng2 - lng1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Douglas-Peucker 선 단순화 (pts: [[lng, lat] | [lng, lat, ele], ...]). 고도(ele) 보존. */
export function simplifyPolyline(pts, tolM = 12) {
  const n = pts.length;
  if (n < 3) return pts;
  let midLat = 0;
  for (let i = 0; i < n; i++) midLat += pts[i][1];
  midLat /= n;
  const cosLat = Math.cos(midLat * RAD) || 1e-6;
  const M_PER_DEG = 111320;
  const t2 = tolM * tolM;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0] * cosLat * M_PER_DEG;
    const ay = pts[a][1] * M_PER_DEG;
    const dx = pts[b][0] * cosLat * M_PER_DEG - ax;
    const dy = pts[b][1] * M_PER_DEG - ay;
    const L = dx * dx + dy * dy;
    let maxD2 = 0;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] * cosLat * M_PER_DEG;
      const py = pts[i][1] * M_PER_DEG;
      const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      const ex = ax + t * dx - px;
      const ey = ay + t * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 > maxD2) { maxD2 = d2; maxI = i; }
    }
    if (maxD2 > t2 && maxI > a && maxI < b) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

function parsePtList(xml, tag) {
  const pts = [];
  const re = new RegExp(`<${tag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`, 'gi');
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
    const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
    if (!latM || !lonM) continue;
    const lat = Number(latM[1]);
    const lng = Number(lonM[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) continue;
    const eleM = body.match(/<ele>\s*([^<\s]+)\s*<\/ele>/i);
    const ele = eleM && Number.isFinite(Number(eleM[1])) ? Math.round(Number(eleM[1]) * 10) / 10 : null;
    const nameM = body.match(/<name>([\s\S]*?)<\/name>/i);
    const pt = ele !== null ? [roundTo(lng, 5), roundTo(lat, 5), ele] : [roundTo(lng, 5), roundTo(lat, 5)];
    if (tag === 'wpt') {
      pts.push({
        lng: pt[0],
        lat: pt[1],
        ...(ele !== null ? { ele } : {}),
        ...(nameM ? { name: stripHtml(nameM[1]) } : {}),
      });
    } else {
      pts.push(pt);
    }
  }
  return pts;
}

/**
 * GPX XML 문자열 → 구간별 좌표 · 웨이포인트 · 거리 · 고도 · 경계상자(bbox).
 * 원본 좌표로 거리와 상승/하강 고도를 먼저 잰 뒤, 저장용 선만 simplifyM(기본 12m)으로 줄인다.
 */
export function parseGpx(xml, { simplifyM = 12 } = {}) {
  const rawSegments = [];
  const segRe = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
  let sm;
  while ((sm = segRe.exec(xml))) {
    const pts = parsePtList(sm[1], 'trkpt');
    if (pts.length >= 2) rawSegments.push(pts);
  }
  if (!rawSegments.length) {
    const fallbackTrk = parsePtList(xml, 'trkpt');
    if (fallbackTrk.length >= 2) rawSegments.push(fallbackTrk);
  }
  if (!rawSegments.length) {
    const rtePts = parsePtList(xml, 'rtept');
    if (rtePts.length >= 2) rawSegments.push(rtePts);
  }
  const rawWaypoints = parsePtList(xml, 'wpt').filter((w) => w.name);
  const seqPrefixCount = new Map();
  for (const w of rawWaypoints) {
    const m = w.name.trim().match(/^(.+?)[-_ ]\d+$/);
    if (m) seqPrefixCount.set(m[1], (seqPrefixCount.get(m[1]) || 0) + 1);
  }
  const waypoints = rawWaypoints.filter((w) => {
    const n = w.name.trim();
    if (/^(?:GPX|WPT|PT|TP|TRK|P|W)[-_ ]?\d+$/i.test(n) || /^\d+$/.test(n)) return false;
    const m = n.match(/^(.+?)[-_ ]\d+$/);
    if (m && (seqPrefixCount.get(m[1]) || 0) >= 8) return false;
    return true;
  });

  let rawPointCount = 0;
  let totalM = 0;
  let eleMin = Infinity;
  let eleMax = -Infinity;
  let eleGainM = 0;
  let eleLossM = 0;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;

  for (const seg of rawSegments) {
    rawPointCount += seg.length;
    let lastAnchorEle = null;
    for (let i = 0; i < seg.length; i++) {
      const [lng, lat, ele] = seg[i];
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (i > 0) totalM += haversineM(seg[i - 1][1], seg[i - 1][0], lat, lng);
      if (ele !== undefined) {
        if (ele < eleMin) eleMin = ele;
        if (ele > eleMax) eleMax = ele;
        if (lastAnchorEle === null) {
          lastAnchorEle = ele;
        } else {
          const diff = ele - lastAnchorEle;
          if (Math.abs(diff) >= 3) {
            if (diff > 0) eleGainM += diff;
            else eleLossM += -diff;
            lastAnchorEle = ele;
          }
        }
      }
    }
  }

  const segments = rawSegments.map((seg) => (simplifyM > 0 ? simplifyPolyline(seg, simplifyM) : seg));
  const pointCount = segments.reduce((s, seg) => s + seg.length, 0);
  const first = segments[0]?.[0] ?? null;
  const lastSeg = segments[segments.length - 1];
  const last = lastSeg?.[lastSeg.length - 1] ?? null;

  return {
    segments,
    ...(waypoints.length ? { waypoints } : {}),
    rawPointCount,
    pointCount,
    lengthKm: roundTo(totalM / 1000, 2),
    ...(Number.isFinite(eleMin) ? { eleMin: Math.round(eleMin), eleMax: Math.round(eleMax), eleGainM: Math.round(eleGainM), eleLossM: Math.round(eleLossM) } : {}),
    ...(first ? { start: [first[0], first[1]] } : {}),
    ...(last ? { end: [last[0], last[1]] } : {}),
    ...(Number.isFinite(west) ? { bbox: [roundTo(west, 5), roundTo(south, 5), roundTo(east, 5), roundTo(north, 5)] } : {}),
  };
}

export function mergeBbox(a, b) {
  if (!a) return b ? [...b] : null;
  if (!b) return [...a];
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}
