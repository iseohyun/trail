# 정적 둘레길 · 트랙 자료 수집 · 가공 · 목록 도구

외부 npm 패키지 없이 Node.js 내장 모듈(`fs`, `zlib`, `crypto`, `http`, `fetch`)만으로 동작합니다.
원본 API 응답과 GPX 캐시는 저장소 밖 캐시 폴더(`../trail-cache`)에 두고, 정제된 정적 JSON만 `countries/`에 씁니다.

## 환경 설정

1. `.env.example`을 `.env`로 복사합니다.
2. `DATA_GO_KR_KEY=` 뒤에 공공데이터포털 일반 인증키(Decoding 권장, Encoding도 자동 처리)를 적습니다.
   (`.env`는 `.gitignore` 대상이며 절대 커밋되지 않습니다.)

## 실행 순서

```powershell
# 1단계: 두루누비 걷기길(DNWW) + 자전거길(DNBW) 목록 및 전체 GPX 캐시 수집
node tools/fetch-kr-durunubi.mjs

# 2단계: 수집된 원천 데이터 → countries/kr/{routes,courses}.json + tracks/<시도코드>.json 빌드
node tools/build-kr-durunubi.mjs

# 3단계: stories/kr/*.json → countries/kr/stories.json (2단계 뒤에는 반드시 다시)
node tools/build-kr-stories.mjs

# 4단계: catalog.json 생성 및 무결성 검증
node tools/catalog.mjs
node tools/catalog.mjs --check
node client/trail-store.test.mjs

# 로컬 확인 서버 (http://localhost:8792/client/demo.html)
node tools/serve.mjs
```

## 옵션

- `fetch-kr-durunubi.mjs`:
  - `--only=DNWW` 또는 `--only=DNBW`: 걷기길/자전거길 중 하나만 수집
  - `--skip-gpx`: 목록만 수집하고 GPX 다운로드 생략
  - `--limit=20`: GPX 다운로드 테스트용 개수 제한
  - `--concurrency=3`: 동시 GPX 다운로드 수 (1~6)
  - `--force`: 캐시를 무시하고 다시 받기
- `build-kr-durunubi.mjs`:
  - `--simplify=12`: Douglas-Peucker 허용 오차(미터, 기본 12m)
  - 원본의 시군이 틀린 코스는 이 파일의 `SIGUN_FIXES`에 적어 바로잡습니다(시작점 기준).
