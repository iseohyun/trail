/**
 * 코스 사연 묶기: stories/kr/*.json(사람이 고치는 원본) → countries/kr/stories.json + manifest.json 항목
 * 글은 출처를 읽고 새로 쓴 것만 넣는다(원문을 옮기지 않는다). 사연마다 출처 주소가 하나 이상 있어야 한다.
 *
 * 쓰는 법: node tools/build-kr-stories.mjs  (build-kr-durunubi.mjs를 돌렸으면 그 뒤에 다시, 그다음 catalog.mjs)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { REPO_ROOT, readJson, sha16, today, writeJson } from './lib.mjs';

const srcDir = path.join(REPO_ROOT, 'stories', 'kr');
const krDir = path.join(REPO_ROOT, 'countries', 'kr');
const outFile = path.join(krDir, 'stories.json');
const manifestFile = path.join(krDir, 'manifest.json');

const { courses } = readJson(path.join(krDir, 'courses.json'));
const order = new Map(courses.map((c, i) => [c.id, i]));
const problems = [];
const seen = new Set();
const stories = [];

for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.json')).sort()) {
  for (const s of readJson(path.join(srcDir, file))) {
    const at = `${file} ${s.id}`;
    if (!s.id || seen.has(s.id)) problems.push(`${at}: id가 없거나 겹침`);
    seen.add(s.id);
    if (!order.has(s.courseId)) problems.push(`${at}: 없는 코스 ${s.courseId}`);
    if (!s.title || !s.text) problems.push(`${at}: 제목 또는 글이 없음`);
    if (!s.sources?.length || s.sources.some((x) => !x.title || !/^https?:\/\//.test(x.url))) problems.push(`${at}: 출처가 없거나 주소가 틀림`);
    const { id, courseId, title, place, kind, text, sources } = s;
    stories.push({ id, courseId, title, ...(place ? { place } : {}), ...(kind ? { kind } : {}), text: String(text).trim(), sources });
  }
}
if (problems.length) {
  console.error(`문제 ${problems.length}개:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
stories.sort((a, b) => order.get(a.courseId) - order.get(b.courseId) || a.id.localeCompare(b.id));

const old = readJson(outFile, null);
const builtAt = old && JSON.stringify(old.stories) === JSON.stringify(stories) ? old.builtAt : today();
const courseCount = new Set(stories.map((s) => s.courseId)).size;
writeJson(outFile, { v: 1, builtAt, count: stories.length, courseCount, stories }, false);

const buf = fs.readFileSync(outFile);
const manifest = readJson(manifestFile);
const entry = { file: 'stories.json', category: 'stories', count: stories.length, sources: ['stories'], bytes: buf.length, gz: zlib.gzipSync(buf).length, hash: sha16(buf) };
const i = manifest.files.findIndex((f) => f.file === entry.file);
if (i >= 0) manifest.files[i] = entry;
else manifest.files.splice(manifest.files.findIndex((f) => f.file === 'courses.json') + 1, 0, entry);
writeJson(manifestFile, manifest, true);
console.log(`사연 ${stories.length}개 · 코스 ${courseCount}개`);
