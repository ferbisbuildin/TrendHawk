# 🦅 TrendHawk — breakout topics for creators

TrendHawk tells YouTubers, TikTokers and influencers **what to post next**. It finds topics that are suddenly
accelerating across YouTube, TikTok, Instagram, X, Reddit, Google and the news. Then an AI agent digs into each one and
hands back ready-to-film ideas: hooks, formats, best platform, hashtags and how soon to post.

## Three ways to use it

| Mode | Input | What happens |
|---|---|---|
| **My profile** | `instagram.com/you`, `tiktok.com/@you`, `youtube.com/@you`, `x.com/you` (or a handle + platform) | Reads your recent posts with Scrapingdog's profile APIs, works out your niche, style and audience, then finds breakout topics **that fit you** and personalises every idea. |
| **Niche** | e.g. `gaming`, `AI tools` — or blank | Sweeps this week's content in the niche and pulls out what is suddenly spiking. A blank niche also uses Google's live *Trending Now* feed. |
| **Track topics** | `gta 6 clipping, smart rings` | Measures specific topics you're considering. |

## How it works

1. **Discover.** Fresh content from this week comes in from several sources:
   - YouTube uploads (Scrapingdog YouTube Search, *this week* filter)
   - TikTok, Instagram, X and Reddit posts (Scrapingdog Google Search `site:` + past-week filter, plus the TikTok Post API for real captions and hashtags)
   - Google News
   - Google Trends rising and *breakout* searches (SerpApi)

   The LLM extracts specific breakout topics from all of this. Without an LLM key, statistical phrase extraction is used instead.
2. **Measure.** Every topic is checked live on 7 surfaces and scored 0-100:
   - **Velocity**: is it accelerating? This is the share of the past month's content that is from the last 7 days, measured against the 23% steady-state rate, across sources. Google Trends growth is included when SerpApi is set.
   - **Buzz**: how much fresh content exists.
   - **Spread**: how many platforms it's on.
   - **Demand**: views, plays and likes on recent content.
   - **Room**: how much space is left for new creators (few uploads and no mega-hits yet).

   Each topic gets a stage: Early, Rising, Exploding, Saturated or Cooling.
3. **Investigate.** A tool-using AI agent (any free OpenAI-compatible LLM, Gemini by default) pulls extra live evidence where it needs it. It then writes a creator brief:
   - a verdict (🔥 make it now / worth a test / skip)
   - why it's trending, with numbers
   - competition and the gap left open
   - 3 video ideas with hooks
   - hashtags, best platforms and the posting window

   If the LLM is unavailable, a rule-based brief is written instead.

4. **Write my script** (button on any topic): studies the top videos on the topic. It reads their **transcripts** (to see what the first 30 seconds say), their **most-liked comments** (what viewers loved, asked and complained about), likes, views and comment counts (YouTube Video, Transcript and Comments APIs), plus TikTok play counts. It shows that evidence, then writes a **timed, ready-to-shoot script** (hook, beats with voiceover, on-screen text and visuals, CTA, caption, hashtags), personalised to the creator when the scan came from their profile.

Every API response is cached on disk (`CACHE_TTL_HOURS`), scans are saved to history, and top picks can be pushed to Telegram.

## Setup

```bash
npm install
cp .env.example .env     # then fill in the keys
npm run dev              # http://localhost:3000
```

| Variable | Required | Notes |
|---|---|---|
| `SCRAPINGDOG_API_KEY` | ✅ | All social, search, news, profile, transcript and comment data |
| `SCRAPINGDOG_API_KEYS` | optional | Extra keys, comma-separated. Used round-robin; a key that is out of credits or invalid is skipped automatically. |
| `SERPAPI_API_KEY` | recommended | Google Trends interest + rising/breakout searches. Without it, velocity comes from content timestamps. |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `CEREBRAS_API_KEY`, `OPENROUTER_API_KEY` | at least one recommended | Free LLM providers, tried in `LLM_PROVIDER_ORDER`. If one is busy, rate-limited or down, the next one takes over, even in the middle of an agent run. Groq is the fastest. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | optional | Push the top picks after every scan |
| `SCRAPINGDOG_CONCURRENCY`, `MAX_CANDIDATES`, `CACHE_TTL_HOURS` | optional | Tuning |

## Notes from testing against the live APIs

- Scrapingdog's Google Trends endpoint returns HTTP 400 on some plans, so it's auto-disabled per scan and SerpApi is used instead.
- Google `site:` filtering is occasionally ignored, so result hosts are verified and an alternate query is tried.
- The TikTok Post API needs `username` + `post_id`, and its stats live under `stats` (not `statistics`, as the docs say).
- `/instagram` is deprecated in favour of `/instagram/profile`. YouTube transcripts live at `/youtube/transcripts` (the docs page is missing).
- Google AI Mode (`/google/ai_mode`) is used during discovery to ask Google what is going viral in the niche this week. The X Post API adds real view and like counts for X posts.
- Empty YouTube pages and transient `400 "please try again"` responses are retried and never cached.
