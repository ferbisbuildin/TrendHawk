# 🦅 TrendHawk — Catch the trend before your feed does

TrendHawk tells YouTubers, TikTokers and Instagram creators **what to post next**. It spots topics that are suddenly
accelerating across YouTube, TikTok, Instagram, X, Reddit, Google and the news. An AI agent then digs into each one and
hands back a **creator brief**: why it's trending, how crowded it is, how soon to post, and video ideas with hooks.
One click turns any topic into a **ready-to-shoot script**, built from what is *actually working*: the hooks of the
top videos (from their transcripts) and what viewers loved, asked and complained about in the most-liked comments.

All social, search and video data comes from **[Scrapingdog](https://www.scrapingdog.com) APIs**. The AI runs on
**free LLM tiers** (Groq, Gemini, OpenRouter, Cerebras) with automatic fallback.

---

## Why

Creators find out about trends when the trend is already everywhere, and by then the window has closed.
Clipping GTA 6 streams, a viral Fortnite finale, a new gadget: the first creators in win the views.
The signals do exist early, but they're scattered across six platforms and buried in timestamps and comments.

TrendHawk joins those dots:

- **Is it actually accelerating?** It measures the share of this month's posts and videos that landed in the last 7 days, across platforms.
- **Is anyone watching?** It looks at views, plays and likes on recent content.
- **Is there room for me?** It counts how many creators already covered it and how big their videos are.
- **What should I say?** It pulls real hooks from top transcripts and real reactions from top comments.

---

## How it works (4 steps)

```mermaid
flowchart LR
    A["👤 Creator input<br/>profile link · niche · topics"] --> B["1 · Discover<br/>breakout topics"]
    B --> C["2 · Measure<br/>7 platforms, live"]
    C --> D["3 · Investigate<br/>AI agent + tools"]
    D --> E["📋 Ranked topics<br/>+ creator briefs"]
    E -- "✍️ Write my script" --> F["4 · Script writer<br/>transcripts + comments"]
    F --> G["🎬 Ready-to-shoot script"]
```

| Mode | Input | What happens |
|---|---|---|
| **My profile** | `instagram.com/you`, `tiktok.com/@you`, `youtube.com/@you`, `x.com/you` (or a handle + platform) | Reads the creator's recent posts with Scrapingdog's profile APIs, works out their **niche, style and audience**, then finds breakout topics *that fit them*. Every brief and script is personalised. |
| **Niche** | e.g. `gaming`, `AI tools`, `skincare`, or blank | Sweeps this week's content in the niche. Blank means "what's breaking out anywhere" (adds Google's live Trending Now feed). |
| **Track topics** | `gta 6 clipping, smart rings` | Measures specific topics a creator is considering. |

---

## Screenshots (real data, live APIs)

| Landing | Results |
|---|---|
| ![landing](docs/screenshots/01-landing.png) | ![results](docs/screenshots/02-results.png) |
| Full-bleed video hero, dot-matrix headline, one search bar for profile / niche / topics, live count-up stats. | Glass panels over the dimmed video: ranked topics with verdicts and five scores, the creator brief, video ideas and the script writer. |

| Mobile | Mobile menu |
|---|---|
| ![mobile](docs/screenshots/03-mobile.png) | ![mobile menu](docs/screenshots/04-mobile-menu.png) |
| Same composition at 390 px: burger, stacked search, 2×2 stats. | White sheet menu with the three-dot active marker; the burger turns into a ✕. |

---

## Technical architecture

```mermaid
flowchart TB
    subgraph UI["Next.js 16 App (React 19, Tailwind 4)"]
        P["page.tsx<br/>tabs · live feed · results · history"]
        TC["TopicCard"]
        BP["BriefPanel"]
        SP["ScriptPanel"]
    end

    subgraph API["Route handlers (NDJSON streaming)"]
        R1["POST /api/scan"]
        R2["POST /api/script"]
        R3["GET /api/scans · /api/scans/[id]"]
        R4["GET /api/status"]
    end

    subgraph CORE["src/lib"]
        PL["pipeline.ts<br/>orchestrates a scan"]
        PR["profile.ts<br/>creator profile + niche"]
        DI["discover.ts<br/>breakout-topic extraction"]
        SO["sources.ts<br/>one function per data source"]
        SC["score.ts<br/>momentum + 5 scores + stage"]
        AG["agent.ts<br/>tool-using investigator"]
        SW["script.ts<br/>script writer"]
        LL["llm.ts<br/>multi-provider fallback"]
        SD["scrapingdog.ts<br/>key pool · retries · cache"]
    end

    subgraph EXT["External"]
        DOG[("Scrapingdog APIs")]
        LLM[("Groq · Gemini · OpenRouter · Cerebras")]
        TG[("Telegram Bot API")]
        GT[("Google Trends RSS")]
    end

    DISK[("Disk cache + scan history<br/>.trendhawk/")]

    P --> R1 & R2 & R3 & R4
    R1 --> PL
    R2 --> SW
    PL --> PR & DI & SO & SC & AG
    PR & DI & SO & SW & AG --> SD
    DI & AG & SW & PR --> LL
    SD --> DOG
    SD <--> DISK
    PL --> DISK
    LL --> LLM
    PL --> TG
    DI --> GT
```

### Scan flow (what happens after you press the button)

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser
    participant S as /api/scan
    participant P as pipeline
    participant D as Scrapingdog
    participant A as AI agent (LLM)

    U->>S: POST {mode, input, geo}
    S-->>U: stream opens (NDJSON)
    opt Profile mode
        P->>D: instagram/profile · tiktok/profile · youtube/channel · x/profile
        P->>A: infer niche, sub-niches, style, audience
        S-->>U: event: profile
    end
    par Discover (this week's content)
        P->>D: YouTube search (this week) · Google site: TikTok/Reddit/X/Instagram (past week)
        P->>D: Google search · Google News · Google AI Mode ("what's going viral in <niche>?")
        P->>D: TikTok Post API (captions + hashtags)
    end
    P->>A: extract specific breakout topics
    S-->>U: event: candidates
    loop every topic, in parallel
        P->>D: YouTube (month + all) · TikTok · Instagram · X · Reddit · Google · News
        P->>D: TikTok Post / X Post APIs (real plays & views), Link Resolver for redirects
        P->>P: momentum → velocity, buzz, spread, demand, opportunity → stage
        S-->>U: event: scored
    end
    loop top 4 topics
        P->>A: investigate (may call search_platform tools)
        A->>D: extra live lookups
        S-->>U: event: agent steps, then brief
    end
    P->>P: rank by verdict, then score · save to history · Telegram alert
    S-->>U: event: done
```

### Script writer flow

```mermaid
flowchart LR
    T["Topic"] --> Y["YouTube search<br/>this month + all-time"]
    Y --> F{"Relevant?<br/>≥60% topic words"}
    F -- yes --> V["Top 4 videos"]
    F -- no --> X["discarded"]
    V --> V1["youtube/video<br/>views · likes · comments"]
    V --> V2["youtube/transcripts<br/>first 30s = hook"]
    V --> V3["youtube/comments<br/>most-liked"]
    T --> TT["TikTok posts<br/>plays · likes · hashtags"]
    T --> IG["Instagram posts<br/>likes · comments · captions"]
    V1 & V2 & V3 & TT & IG --> L["LLM analysis"]
    L --> O1["Hooks that worked"]
    L --> O2["What viewers loved"]
    L --> O3["Viewer questions = content gaps"]
    L --> O4["Complaints · patterns · keywords"]
    L --> S["Timed script<br/>hook · beats (VO / text / shot) · CTA · caption · hashtags"]
```

### Scoring model

```mermaid
flowchart TB
    subgraph M["Momentum (per source)"]
        m1["YouTube: week ÷ month uploads"]
        m2["TikTok / Instagram / X / Reddit: week ÷ month posts"]
        m3["News: 30d vs 12mo, 7d vs 30d"]
        m4["Google Trends growth (when the plan supports it)"]
    end
    M -->|"weighted geometric mean<br/>(1.0× = steady 23% week-share)"| G["growth ×"]
    G --> V["Velocity"]
    B["Buzz — fresh volume"] --> T
    S["Spread — platforms active"] --> T
    D["Demand — views/plays/likes"] --> T
    O["Room — few creators, no mega-hits"] --> T
    V --> T["Score 0-100<br/>0.32·V + 0.16·B + 0.14·S + 0.16·D + 0.22·O"]
    T --> ST{"Stage"}
    ST --> s1["Early"] & s2["Rising"] & s3["Exploding"] & s4["Saturated"] & s5["Cooling"]
```

Small samples are shrunk toward "steady", so 1 post out of 1 this week isn't read as an explosion. A topic with lots of content that is slowing down is labelled **Cooling**, not Early.

### Reliability: free LLMs and API keys

```mermaid
flowchart LR
    C["chat()"] --> Q{"≤2 in flight"}
    Q --> M1["Groq gpt-oss-120b"]
    M1 -- "429 per-minute" --> M2["Groq qwen3.8-27b"]
    M2 -- "429" --> M3["Groq gpt-oss-20b"]
    M3 -- "429" --> M4["OpenRouter :free models"]
    M4 -- "429 / quota" --> M5["Gemini (flash → flash-lite)"]
    M5 -- "all cooling" --> W["wait for soonest retry-after<br/>(up to 2 min)"] --> M1
    M1 & M2 & M3 & M4 & M5 -- "200" --> OK["answer"]
```

- **Cooldowns are per model.** They honour the provider's `retry-after`; daily-quota models are parked for an hour.
- **Agent runs survive a mid-run switch.** Tool histories are flattened to text when the conversation moves to another provider.
- **No LLM at all? Nothing breaks.** Rule-based discovery, briefs and scripts take over.
- **Scrapingdog keys** (`SCRAPINGDOG_API_KEYS`) are used round-robin. A key that returns 401/402/403 or "out of credits" is retired for an hour, and concurrency scales with the number of live keys.

---

## What uses Scrapingdog (real API calls)

Every row below was called live during development and its response shape verified. The quirks are noted.

| Capability | Scrapingdog API | Credits | Used for |
|---|---|---|---|
| Google results, `site:` searches for TikTok, Instagram, X and Reddit | `google` | 5 | Fresh posts per platform (past week/month); hosts are verified because `site:` is sometimes ignored |
| Google's own AI answer with sources | `google/ai_mode` | 10 | Discovery: "what is going viral in *niche* this week?" |
| Redirect → real URL | `google_goto` (Link Resolver) | 0 | Turns `google.com/url?…` results into TikTok and X post URLs |
| News | `google_news/v2` | 5 | Recency (7d / 30d / 12mo) and evidence |
| YouTube search | `youtube/search` (`sp=EgIIAw==` week, `EgIIBA==` month) | 5 | Fresh uploads with views and age |
| YouTube video | `youtube/video` | 5 | Likes, views, comment count for script references |
| YouTube transcripts | `youtube/transcripts` | 5 | Hooks: what the first 30 seconds say |
| YouTube comments | `youtube/comments` | 5 | Most-liked comments: what viewers loved and asked |
| YouTube channel | `youtube/channel` (`@handle` works) | 5 | Creator profile: description, subscribers, Shorts views |
| TikTok post | `tiktok/post` (`username` + `post_id`) | 5 | Real plays, likes and hashtags (live field is `stats`, docs say `statistics`) |
| TikTok profile | `tiktok/profile` | 5 | Creator profile: bio, followers, likes |
| Instagram profile | `instagram/profile` (`/instagram` is deprecated) | 15 | Creator profile + 12 latest posts (captions, hashtags, dates) |
| Instagram comments | `instagram/comments?url=` | 15 | Post likes, comment count, caption and comments (script writer) |
| X post | `x/post` (`tweetId`) | 5 | Real views and likes for X posts |
| X profile | `x/profile` | 5 | Creator profile |
| Google Trends | `google_trends` | 5 | Optional bonus signal; returns HTTP 400 on some plans, so it's skipped automatically |

A typical niche scan costs about **300–500 credits** (8 topics × 7 platforms + discovery + agent lookups). A script costs about **100 credits**. Every response is cached on disk for `CACHE_TTL_HOURS`, so a repeat demo is nearly free.

---

## Repository map

| Path | What |
|---|---|
| `src/app/page.tsx` | The whole UI: mode tabs, live progress feed, profile card, ranked topics, brief panel, history |
| `src/app/api/scan/route.ts` | `POST` — runs a scan and streams NDJSON events |
| `src/app/api/script/route.ts` | `POST` — writes a script for a topic; streams progress, then saves it into the scan |
| `src/app/api/scans/…` | Scan history list and detail |
| `src/app/api/status/route.ts` | Which keys and providers are live |
| `src/components/` | `TopicCard`, `BriefPanel`, `ScriptPanel`, shared UI bits (`ui.tsx`) |
| `src/lib/pipeline.ts` | Orchestrates profile → discover → measure → investigate → save → alert |
| `src/lib/profile.ts` | Parses profile links; fetches Instagram/TikTok/YouTube/X profiles; infers niche and style |
| `src/lib/discover.ts` | Breakout-topic extraction (LLM, with statistical fallback) |
| `src/lib/sources.ts` | One function per data source; returns normalised signals or `null` (never throws) |
| `src/lib/score.ts` | Momentum, the five scores, stage |
| `src/lib/agent.ts` | Tool-using investigator agent + rule-based fallback brief |
| `src/lib/script.ts` | Script writer: reference videos, transcripts, comments, Instagram, TikTok → script |
| `src/lib/llm.ts` | OpenAI-compatible multi-provider client with per-model cooldowns |
| `src/lib/scrapingdog.ts` | Scrapingdog client: key pool, concurrency, retries, empty-page detection, disk cache |
| `src/lib/parse.ts` | Relative/absolute dates, counts ("1.2M"), snippet engagement, hosts |
| `src/lib/notify.ts` | Telegram alert with the top picks |
| `docs/screenshots/` | README screenshots |

---

## Run it

```bash
git clone <this repo> && cd trendhawk
npm install
cp .env.example .env      # add at least SCRAPINGDOG_API_KEY and one free LLM key
npm run dev               # http://localhost:3000
```

Production build: `npm run build && npm start`.

## Environment

| Variable | Required | Notes |
|---|---|---|
| `SCRAPINGDOG_API_KEY` | ✅ | All social, search, video, transcript, comment and profile data |
| `SCRAPINGDOG_API_KEYS` | optional | Extra keys, comma-separated, rotated automatically |
| `SCRAPINGDOG_CONCURRENCY` | optional | Parallel requests per key (default 3; most plans allow 5) |
| `GROQ_API_KEY` | recommended | Fastest free LLM (console.groq.com) |
| `OPENROUTER_API_KEY` | optional | Free `:free` models only (openrouter.ai) |
| `GEMINI_API_KEY` | optional | Free Gemini (aistudio.google.com) |
| `CEREBRAS_API_KEY` | optional | Free tier with high limits (cloud.cerebras.ai) |
| `LLM_PROVIDER_ORDER` | optional | e.g. `groq,openrouter,gemini` |
| `*_MODEL` | optional | Pin a model per provider (`GROQ_MODEL`, `GEMINI_MODEL`, …) |
| `MAX_CANDIDATES` | optional | Topics measured per scan (default 8, max 12) |
| `CACHE_TTL_HOURS` | optional | Response cache lifetime (default 12) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | optional | Push the top picks after every scan |
| `SCAN_LIMIT_PER_HOUR`, `SCRIPT_LIMIT_PER_HOUR` | optional | Per-IP rate limits (defaults 12 and 30) |

Any key variable can hold several comma-separated keys.

---

## Status

| Piece | State |
|---|---|
| Niche scan (discover → measure → investigate) | ✅ working on live data; ~70–90 s for 8 topics |
| Profile scan (Instagram verified with a real account) | ✅ niche, style and audience detected; personalised briefs and scripts |
| Track topics | ✅ |
| AI agent briefs with tool calls | ✅ 4 parallel briefs succeed under free-tier rate limits (stress-tested) |
| Script writer (YouTube transcripts + comments, TikTok, Instagram) | ✅ grounded in real hooks and comments; off-topic videos filtered out |
| Free-LLM fallback (Groq → OpenRouter → Gemini → rules) | ✅ |
| Scrapingdog key rotation | ✅ |
| Scan history + Telegram alerts | ✅ |
| Unit tests (Vitest) | ✅ 35 passing |
| Per-IP rate limiting | ✅ |
| Google Trends | Optional. Used automatically when the Scrapingdog plan includes it; otherwise velocity comes from content timestamps. |

## Testing

```bash
npm test          # 35 unit tests (Vitest) — no network, no API keys needed
npm run lint
npx tsc --noEmit
npm run build
```

The unit tests cover:
- date and count parsing
- the momentum and scoring model (stages: Early / Rising / Exploding / Cooling)
- profile-link parsing for every platform
- the script relevance filter
- JSON extraction from LLM output
- statistical topic extraction, including numbered names like "GTA 6"
- the rate limiter

Tests run with all API keys blanked, so they can never spend credits.

End-to-end coverage:
- Every Scrapingdog endpoint was called live, and each parser was written against the real response.
- Full scans were run in a browser: niche, profile, tracked topics and the script writer.
- Scans were also run headless across all 8 supported countries.

## Security

- `POST /api/scan` and `POST /api/script` are rate-limited per client IP (`SCAN_LIMIT_PER_HOUR`, default 12; `SCRIPT_LIMIT_PER_HOUR`, default 30), so a public deployment can't be used to drain Scrapingdog or LLM credits.
- API keys live only in `.env` (git-ignored); the browser never sees them.
- Only `:free` OpenRouter models are ever selected, so the OpenRouter key can't incur charges.
