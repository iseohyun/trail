# 정적 둘레길 · 트랙 자료 저장소 (trail)

웹 앱(`dullegil` 등)에서 Wi-Fi 등에서 미리 내려받아 **데이터 연결이 없는 현장에서도** 바로 쓸 수 있는 정적 둘레길 · 걷기길 · 자전거길 데이터베이스입니다.

`iseohyun/geo` · `iseohyun/transit`과 완전히 동일한 규격(`catalog.json` · 묶음별 `manifest.json` · SHA-256 앞 16자리 검증 · `?v=<hash>` 캐시 무효화)과 동일한 광역 행정코드(`kr` 17개 시도 `11~39`)를 따릅니다.

- 주소(`base`): `https://iseohyun.github.io/trail/`
- 자료 목록: `https://iseohyun.github.io/trail/catalog.json`
- 확인 화면: `https://iseohyun.github.io/trail/client/demo.html`

## 구조

| 경로 | 구분 | 내용 |
|---|---|---|
| `catalog.json` | 진입 | 나라별 판(`ver`) · `hash` · `core`/`lazy` 크기 · 출처 요약 |
| `sources.json` | 원본 목록 | 원본 API/파일 주소 · 판 · 라이선스 · 화면 출처 표기 |
| `countries/kr/routes.json` | `core` | 전국 길(테마) 마스터 목록 (걷기길 `walk` · 자전거길 `bike`, 출처 태그 포함) |
| `countries/kr/courses.json` | `core` | 전국 코스 메타데이터 (거리 · 소요시간 · 난이도 · 순환형태 · 시도코드 · 시작/끝 좌표 · `bbox` · 상승고도 · 요약/관광/여행자정보) |
| `countries/kr/stories.json` | `core` | 코스 사연(지명 유래 · 전설 · 역사 · 인물). 출처를 읽고 새로 쓴 글이며 사연마다 출처 주소가 있음 |
| `countries/kr/tracks/index.json` | `core` | 시도별 트랙 팩 색인 (코스 수 · 포인트 수 · 용량) |
| `countries/kr/tracks/<시도코드>.json` | `lazy` | 시도별 트랙 좌표 `[[lng, lat, ele?], ...]` 및 고도 프로필 (Douglas-Peucker 단순화, 1e-5° 정밀도) |
| `client/trail-store.js` | 브라우저 모듈 | 의존성 0 ES 모듈 (Cache Storage `trail-v1`, SHA-16 검증, Wi-Fi 미리 받기, 오프라인 폴백) |
| `stories/kr/` | 사연 원본 | 사람이 고치는 길별 사연 파일. `tools/build-kr-stories.mjs`가 `countries/kr/stories.json`으로 묶음 |
| `tools/` | 수집 · 가공 | 외부 npm 의존성 없는 순수 Node.js 도구 (`tools/README.md`) |

## 앱에서 받기

```js
import { createTrailStore } from './trail-store.js';

const trail = createTrailStore({
  base: 'https://iseohyun.github.io/trail/',
  getMode: () => settings.mapPrefetch, // 'wifi' | 'always' | 'never' | null
});

const routes = await trail.routes('kr');
const courses = await trail.courses('kr');
const seoulTracks = await trail.tracks('kr', '11');

// Wi-Fi에서 전국(또는 관심 시도) 트랙을 미리 내려받아 오프라인 현장 이용
trail.want([{ country: 'kr', allTracks: true }]);
// 또는 특정 시도만: trail.want([{ country: 'kr', tracks: ['11', '32', '39'] }]);
```

## 로컬 수집 · 빌드 · 검증

```powershell
# 1. .env.example → .env 복사 후 DATA_GO_KR_KEY(일반 인증키 Decoding) 입력
# 2. 두루누비 걷기길(DNWW) + 자전거길(DNBW) + GPX 전량 수집
node tools/fetch-kr-durunubi.mjs
# 3. 정적 JSON + 시도별 트랙 팩 빌드
node tools/build-kr-durunubi.mjs
# 4. 코스 사연 묶기 (3번을 돌리면 목록이 새로 써지므로 그 뒤에 다시)
node tools/build-kr-stories.mjs
# 5. catalog.json 생성 및 검증
node tools/catalog.mjs
node tools/catalog.mjs --check
node client/trail-store.test.mjs
node tools/serve.mjs   # http://localhost:8792/client/demo.html
```

## 라이선스

코드(`tools/` · `client/`)는 MIT 라이선스입니다([LICENSE](LICENSE)). 데이터 파일은 `sources.json`에 명시된 각 공공기관 원본 라이선스를 따릅니다.
