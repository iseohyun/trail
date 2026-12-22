/**
 * 자료 목록(catalog.json) 만들기: 앱이 받을 수 있는 정적 둘레길 · 트랙 자료와 그 판 · 크기 · 출처를 한 파일에 적는다.
 * 앱은 원본(공공데이터포털 · 산림청 · 지자체)이 아니라 이 목록과 여기 적힌 파일만 받는다.
 *
 * 쓰는 법: node tools/catalog.mjs [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { REPO_ROOT, SOURCES, countryNameKo, parseArgs, readJson, sha16, today, writeJson } from './lib.mjs';

const args = parseArgs();
const CHECK = Boolean(args.check);
const TODAY = today();
const catalogFile = path.join(REPO_ROOT, 'catalog.json');
const prev = readJson(catalogFile, null);
const problems = [];

const rel = (p) => path.relative(REPO_ROOT, p).split(path.sep).join('/');
const sum = (list, k) => list.reduce((s, f) => s + (f[k] ?? 0), 0);

function jsonFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsonFiles(p, base));
    else if (e.name.endsWith('.json') && p !== path.join(base, 'manifest.json')) {
      out.push(path.relative(base, p).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

function pack(dir) {
  const mf = path.join(dir, 'manifest.json');
  const m = readJson(mf);
  if (!m?.files?.length) throw new Error(`${rel(mf)}: 없거나 files가 비었습니다`);
  const listed = new Set(m.files.map((f) => f.file));
  for (const f of jsonFiles(dir)) {
    if (!listed.has(f)) problems.push(`${rel(dir)}/${f}: manifest.json에 없는 파일`);
  }
  let changed = false;
  for (const f of m.files) {
    const file = path.join(dir, f.file);
    if (!fs.existsSync(file)) {
      problems.push(`${rel(file)}: manifest.json에 있지만 파일이 없음`);
      continue;
    }
    const buf = fs.readFileSync(file);
    if (f.bytes !== undefined && f.bytes !== buf.length) {
      problems.push(`${rel(file)}: 크기 ${buf.length}B, manifest.json은 ${f.bytes}B`);
    }
    const hash = sha16(buf);
    const gz = zlib.gzipSync(buf).length;
    if (f.hash !== hash || f.gz !== gz || f.bytes !== buf.length) {
      Object.assign(f, { bytes: buf.length, gz, hash });
      changed = true;
    }
  }
  if (changed) {
    if (CHECK) problems.push(`${rel(mf)}: 파일 hash · gz가 낡음(--check 없이 돌리면 고침)`);
    else writeJson(mf, m, true);
  }
  return {
    m,
    manifest: rel(mf),
    hash: sha16(m.files.map((f) => `${f.file}:${f.hash}`).join('\n')),
    files: m.files.length,
    bytes: sum(m.files, 'bytes'),
    gz: sum(m.files, 'gz'),
  };
}

const verOf = (old, hash) => (old?.hash === hash && old?.ver ? old.ver : TODAY);

const countriesDir = path.join(REPO_ROOT, 'countries');
const countryDirs = new Map();
for (const cc of fs.existsSync(countriesDir) ? fs.readdirSync(countriesDir).sort() : []) {
  const d = path.join(countriesDir, cc);
  if (!fs.statSync(d).isDirectory()) continue;
  if (!fs.existsSync(path.join(d, 'manifest.json'))) {
    problems.push(`${rel(d)}: manifest.json이 없는 폴더`);
  } else {
    countryDirs.set(cc, d);
  }
}

const allCountryCodes = [...new Set([...Object.keys(SOURCES.countries ?? {}), ...countryDirs.keys()])].sort();
const countries = {};
for (const cc of allCountryCodes) {
  const dir = countryDirs.get(cc);
  const srcMeta = SOURCES.countries?.[cc];
  const cldr = countryNameKo(cc);
  if (!dir) {
    countries[cc] = {
      name: srcMeta?.name ?? cldr?.name ?? cc,
      nameEn: srcMeta?.nameEn ?? cldr?.nameEn ?? cc.toUpperCase(),
      status: 'none',
    };
    continue;
  }
  const p = pack(dir);
  const old = prev?.countries?.[cc];
  const coreList = p.m.files.filter((f) => !f.lazy);
  const lazyList = p.m.files.filter((f) => f.lazy);
  const categories = [...new Set(p.m.files.map((f) => f.category).filter(Boolean))];
  const sources = [...new Set([
    ...(p.m.sources ?? []).map((s) => s.id),
    ...p.m.files.flatMap((f) => f.sources ?? (f.source ? [f.source] : [])),
  ])];
  countries[cc] = {
    name: p.m.name ?? srcMeta?.name ?? cldr?.name ?? cc,
    nameEn: p.m.nameEn ?? srcMeta?.nameEn ?? cldr?.nameEn ?? cc.toUpperCase(),
    status: 'ready',
    manifest: p.manifest,
    ver: verOf(old, p.hash),
    hash: p.hash,
    files: p.files,
    bytes: p.bytes,
    gz: p.gz,
    ...(lazyList.length ? {
      core: { files: coreList.length, bytes: sum(coreList, 'bytes'), gz: sum(coreList, 'gz') },
      lazy: { files: lazyList.length, bytes: sum(lazyList, 'bytes'), gz: sum(lazyList, 'gz') },
    } : {}),
    categories,
    sources,
  };
}

const sourcesSummary = Object.fromEntries(
  Object.entries(SOURCES.sources).map(([id, s]) => [
    id,
    {
      name: s.name,
      kind: s.kind,
      status: s.status,
      phase: s.phase,
      version: s.version,
      license: s.license,
      attribution: s.attribution,
      home: s.home,
    },
  ]),
);

const body = {
  format: 1,
  title: '정적 둘레길 · 트랙 자료 목록 (trail)',
  about: '앱은 원본(공공데이터포털 · 산림청 · 지자체)이 아니라 이 목록과 여기 적힌 파일만 받는다. 경로는 이 파일의 주소를 기준으로 하고, 파일을 받을 때 ?v=<hash>를 붙인다.',
  statusLabels: { ready: '받을 수 있음', none: '준비 안 됨' },
  sources: sourcesSummary,
  countries,
};

const strip = (c) => c && JSON.stringify({ ...c, ver: undefined });
const catalog = {
  format: 1,
  ver: prev && strip(prev) === strip(body) ? prev.ver : TODAY,
  ...body,
};

const readyCountries = Object.values(countries).filter((c) => c.status === 'ready');
const totalFiles = sum(readyCountries, 'files');
const totalBytes = sum(readyCountries, 'bytes');
const totalGz = sum(readyCountries, 'gz');
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)}MB` : `${(n / 1024).toFixed(1)}KB`);

console.log(`묶음: 나라 ${readyCountries.length}/${allCountryCodes.length}개 받을 수 있음(${Object.keys(countries).filter((k) => countries[k].status === 'ready').join(', ') || '없음'})`);
console.log(`합계: 파일 ${totalFiles}개 · ${kb(totalBytes)} (gzip ${kb(totalGz)})`);

if (problems.length) {
  console.error(`문제 ${problems.length}개:\n  ${problems.slice(0, 40).join('\n  ')}`);
  process.exit(1);
}
if (CHECK) {
  const same = prev && JSON.stringify(prev) === JSON.stringify(catalog);
  console.log(same ? '검사: catalog.json이 최신입니다' : '검사: catalog.json이 낡았습니다(--check 없이 돌리면 고침)');
  process.exit(same ? 0 : 1);
}
const size = writeJson(catalogFile, catalog, true);
console.log(`catalog.json ${kb(size)} (gzip ${kb(zlib.gzipSync(fs.readFileSync(catalogFile)).length)}) · 판 ${catalog.ver}`);
